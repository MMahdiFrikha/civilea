from collections import deque
from datetime import datetime, timezone
import json
import math
import os
import time
import paho.mqtt.client as mqtt
import pandas as pd
import requests
import xgboost as xgb
from kafka import KafkaConsumer

import decoder
import storage

# Persistent HTTP Keep-Alive session for Render Cloud API (cuts TLS handshake overhead)
http_session = requests.Session()

# Load local .env file if present (zero external dependency)
_env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
if os.path.exists(_env_path):
    with open(_env_path, encoding="utf-8") as _ef:
        for _line in _ef:
            _line = _line.strip()
            if _line and not _line.startswith("#") and "=" in _line:
                _k, _v = _line.split("=", 1)
                os.environ.setdefault(_k.strip(), _v.strip())

# =========================================================================
# 1. NETWORK & TOPIC CONFIGURATION (Loaded from .env / Environment)
# =========================================================================
KAFKA_BROKER = os.getenv("KAFKA_BROKER", "kafka.treetronix.com:9095")
KAFKA_TOPIC = os.getenv("KAFKA_TOPIC", "AS.Treetronix.v1")
TARGET_DEVEUI = os.getenv("TARGET_DEVEUI", "4422222222222244")

CLOUD_BROKER = os.getenv("CLOUD_BROKER", "broker.hivemq.com")
CLOUD_PORT = int(os.getenv("CLOUD_PORT", "1883"))
CLOUD_TOPIC_TELEMETRY = "civilea/cloud/telemetry"
CLOUD_TOPIC_ALERTS = "civilea/cloud/alerts"
CLOUD_TOPIC_MAINT = "civilea/cloud/maintenance"

RENDER_API_URL = os.getenv("RENDER_API_URL", "https://dam-monitor-fg5p.onrender.com/predict")

# 36-step rolling buffer for 7-feature states (36 * 7 = 252 values)
telemetry_sequence_buffer = deque(maxlen=36)
recent_rain_buffer = deque(maxlen=6)
prev_raw_features = None  # Tracks previous packet for v2.5 live velocity deltas (delta_dist/soil/rain/flow/tds)


def process_payload(raw_bytes: bytes, station_eui: str, model, cloud_client):
    """Unpack 14B LoRa telemetry, classify via 4-class XGBoost, isolate Class 3 faults, and route to Cloud."""
    global prev_raw_features
    try:
        record = decoder.decode_lora_payload(raw_bytes)
        if record is None:
            return

        # Defense-in-depth frame sanity check (allows explicit -1.0cm ESP32 ultrasonic timeout sentinel!)
        if (
            record["station_id"] != 0
            or record["distance_cm"] < -1.5
            or record["distance_cm"] > 100.0
            or record["soil_raw"] > 5000
            or record["rain_raw"] > 5000
        ):
            print(
                f"[FRAME REJECTED] Corrupt/misaligned payload: station={record['station_id']} "
                f"dist={record['distance_cm']} soil={record['soil_raw']} rain={record['rain_raw']} "
                f"hex={raw_bytes.hex()}"
            )
            return

        features = {
            "distance_cm": float(record["distance_cm"]),
            "rain_raw": float(record["rain_raw"]),
            "flow_rate_l_min": float(record["flow_rate_l_min"]),
            "soil_raw": float(record["soil_raw"]),
            "tds_voltage": float(record["tds_voltage"]),
        }

        # Engineer 12 derived features (7 domain/cyclical + 5 velocity deltas) for v2.5 17-feature Fog XGBoost
        now_utc = datetime.now(timezone.utc)
        month = now_utc.month
        is_dist_timeout = abs(features["distance_cm"] - (-1.0)) < 1e-4
        tank_fullness = 0.0 if is_dist_timeout else max(0.0, 40.0 - features["distance_cm"])
        rain_sum_6_preview = sum(recent_rain_buffer) + features["rain_raw"]
        if len(recent_rain_buffer) == recent_rain_buffer.maxlen:
            rain_sum_6_preview -= recent_rain_buffer[0]

        prev = prev_raw_features if prev_raw_features is not None else features
        model_features = {
            **features,
            "month_sin": math.sin(2.0 * math.pi * month / 12.0),
            "month_cos": math.cos(2.0 * math.pi * month / 12.0),
            "tank_fullness": tank_fullness,
            "rain_rolling_sum_6": rain_sum_6_preview,
            "flow_log1p": math.log1p(max(0.0, features["flow_rate_l_min"])),
            "soil_rain_mismatch": ((4050.0 - features["soil_raw"]) / 2550.0) - (features["rain_raw"] / 3000.0),
            "dist_flow_ratio": features["flow_rate_l_min"] / (tank_fullness + 1.0),
            "delta_dist": features["distance_cm"] - prev["distance_cm"],
            "delta_soil": features["soil_raw"] - prev["soil_raw"],
            "delta_rain": features["rain_raw"] - prev["rain_raw"],
            "delta_flow": features["flow_rate_l_min"] - prev["flow_rate_l_min"],
            "delta_tds": features["tds_voltage"] - prev["tds_voltage"],
        }
        prev_raw_features = features.copy()

        t_xgb = time.perf_counter()
        input_df = pd.DataFrame([model_features])
        prediction = int(model.predict(input_df)[0])
        xgb_ms = (time.perf_counter() - t_xgb) * 1000.0

        alerts = record.get("alerts", {})
        overflow_flag = bool(alerts.get("overflow", False))
        anomaly_flag = bool(alerts.get("ai_anomaly", False))

        # Hardware failsafe override: if physical XKC-Y25 switch is HIGH, escalate to Class 2 Danger
        if overflow_flag and prediction != 3:
            prediction = 2

        timestamp = now_utc.isoformat()
        print(
            f"\n[{timestamp}] Node: {station_eui} | Stn: {record['station_id']} | Class {prediction} | "
            f"Dist={record['distance_cm']:.1f}cm Flow={record['flow_rate_l_min']:.2f}L/m "
            f"Rain={record['rain_raw']} Soil={record['soil_raw']} TDS={record['tds_voltage']:.3f}V "
            f"AI={record['edge_ai_score']:.2f} Ovfl={overflow_flag}"
        )

        # Save every packet locally in SQLite (Store-and-Forward)
        t_db = time.perf_counter()
        storage.save_telemetry(record, prediction)
        db_ms = (time.perf_counter() - t_db) * 1000.0
        print(f"[BENCHMARK] Fog XGBoost={xgb_ms:.2f}ms | SQLite={db_ms:.2f}ms")

        # Guard Cloud 36-step buffer against Class 3 hardware faults
        if prediction != 3:
            recent_rain_buffer.append(float(record["rain_raw"]))
            tank_fullness = max(0.0, 40.0 - float(record["distance_cm"]))
            rain_rolling_sum_6 = sum(recent_rain_buffer)
            # Exact 7-feature order expected by Cloud MinMaxScaler:
            # [flow_rate_l_min, distance_cm, rain_raw, soil_raw, tds_voltage, tank_fullness, rain_rolling_sum_6]
            feature_vector_7 = [
                float(record["flow_rate_l_min"]),
                float(record["distance_cm"]),
                float(record["rain_raw"]),
                float(record["soil_raw"]),
                float(record["tds_voltage"]),
                float(tank_fullness),
                float(rain_rolling_sum_6),
            ]
            telemetry_sequence_buffer.append(feature_vector_7)
            print(f"[BUFFER] Clean reading cached ({len(telemetry_sequence_buffer)}/36)")

            if len(telemetry_sequence_buffer) == 36:
                flat_252 = [val for step in telemetry_sequence_buffer for val in step]
                render_payload = {
                    "sequence": flat_252,
                    "layer2_risk": prediction,
                    "station_id": "0",  # Mapped to Barrage Beni M'Tir Station 0 in dim_station
                    "edge_ai_score": float(record["edge_ai_score"]),
                    "overflow_alert": overflow_flag,
                    "ai_anomaly_alert": anomaly_flag,
                }
                try:
                    t_render = time.perf_counter()
                    res = http_session.post(RENDER_API_URL, json=render_payload, timeout=60)
                    render_ms = (time.perf_counter() - t_render) * 1000.0
                    if res.status_code == 200:
                        print(f"[RENDER SUCCESS] ({render_ms:.1f}ms)", res.json())
                    else:
                        print(f"[RENDER ERROR {res.status_code}] ({render_ms:.1f}ms): {res.text}")
                except requests.exceptions.Timeout:
                    print("[RENDER TIMEOUT] Cold start in progress.")
                except Exception as req_err:
                    print(f"[RENDER NETWORK ERROR]: {req_err}")
        else:
            print("[GATEKEEPER] Class 3 Fault isolated — skipped Cloud 36-step buffer.")

        # -----------------------------------------------------------------
        # CLOUD MQTT GATEWAY PUBLISHING (QoS-Tiered HiveMQ)
        # -----------------------------------------------------------------
        cloud_payload = json.dumps({
            "timestamp": timestamp,
            "station_id": record["station_id"],
            "telemetry": features,
            "alerts": alerts,
            "classification": prediction,
        })

        if prediction == 0:
            cloud_client.publish(CLOUD_TOPIC_TELEMETRY, cloud_payload, qos=0)
        elif prediction == 1:
            cloud_client.publish(CLOUD_TOPIC_TELEMETRY, cloud_payload, qos=1)
        elif prediction == 2:
            cloud_client.publish(CLOUD_TOPIC_ALERTS, cloud_payload, qos=2)
        elif prediction == 3:
            maint_payload = json.dumps({
                "timestamp": timestamp,
                "station_id": record["station_id"],
                "error": "Sensor Fault / Out of Bounds",
                "raw_data": features,
            })
            cloud_client.publish(CLOUD_TOPIC_MAINT, maint_payload, qos=1)

    except Exception as err:
        print(f"[Error] Engine exception processing payload: {err}")


def main():
    print("[SYSTEM] Initializing local SQLite storage...")
    storage.init_db()

    print("[SYSTEM] Loading 4-Class XGBoost Gatekeeper Model (v2.5 17-feature Temporal)...")
    model = xgb.XGBClassifier()
    model_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fog_gatekeeper_xgboost_v2_5.json")
    model.load_model(model_path)

    cloud_client = mqtt.Client(
        callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        client_id="RPi_Fog_Router",
    )
    cloud_client.connect(CLOUD_BROKER, CLOUD_PORT, 60)
    cloud_client.loop_start()

    consumer = KafkaConsumer(
        KAFKA_TOPIC,
        bootstrap_servers=[KAFKA_BROKER],
        auto_offset_reset="latest",
        enable_auto_commit=True,
        group_id="rpi-civilea-fog-consumer",
    )
    print(f"[SYSTEM] Fog Engine LIVE on '{KAFKA_TOPIC}'...")

    try:
        for message in consumer:
            try:
                data = json.loads(message.value.decode("utf-8"))
                uplink = data.get("DevEUI_uplink", data)
                dev_eui = uplink.get("DevEUI", "")
                if TARGET_DEVEUI and dev_eui.upper() != TARGET_DEVEUI.upper():
                    continue
                payload_hex = uplink.get("payload_hex", uplink.get("payload", ""))
                if not payload_hex:
                    continue
                process_payload(bytes.fromhex(payload_hex), dev_eui, model, cloud_client)
            except Exception as msg_err:
                print(f"[Error] Message parse error: {msg_err}")
    except KeyboardInterrupt:
        print("\n[SYSTEM] Shutting down Fog Engine gracefully...")
        consumer.close()
        cloud_client.disconnect()


if __name__ == "__main__":
    main()
