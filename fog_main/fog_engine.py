from collections import deque
from datetime import datetime, timezone
import json
import paho.mqtt.client as mqtt
import pandas as pd
import requests
import xgboost as xgb
from kafka import KafkaConsumer

import decoder
import storage

# =========================================================================
# 1. NETWORK & TOPIC CONFIGURATION (Barrage Beni M'Tir Prototype)
# =========================================================================
KAFKA_BROKER = "kafka.treetronix.com:9095"
KAFKA_TOPIC = "AS.Treetronix.v1"
TARGET_DEVEUI = "4422222222222244"

CLOUD_BROKER = "broker.hivemq.com"
CLOUD_PORT = 1883
CLOUD_TOPIC_TELEMETRY = "civilea/cloud/telemetry"
CLOUD_TOPIC_ALERTS = "civilea/cloud/alerts"
CLOUD_TOPIC_MAINT = "civilea/cloud/maintenance"

RENDER_API_URL = "https://dam-monitor-fg5p.onrender.com/predict"

# 36-step rolling buffer for 7-feature states (36 * 7 = 252 values)
telemetry_sequence_buffer = deque(maxlen=36)


def process_payload(raw_bytes: bytes, station_eui: str, model, cloud_client):
    """Unpack 14B LoRa telemetry, classify via 4-class XGBoost, isolate Class 3 faults, and route to Cloud."""
    try:
        record = decoder.decode_lora_payload(raw_bytes)
        if record is None:
            return

        features = {
            "distance_cm": record["distance_cm"],
            "rain_raw": record["rain_raw"],
            "flow_rate_l_min": record["flow_rate_l_min"],
            "soil_raw": record["soil_raw"],
            "tds_voltage": record["tds_voltage"],
        }

        input_df = pd.DataFrame([features])
        prediction = int(model.predict(input_df)[0])
        alerts = record.get("alerts", {})
        overflow_flag = bool(alerts.get("overflow", False))
        anomaly_flag = bool(alerts.get("ai_anomaly", False))

        # Hardware failsafe override: if physical XKC-Y25 switch is HIGH, escalate to Class 2 Danger
        if overflow_flag and prediction != 3:
            prediction = 2

        timestamp = datetime.now(timezone.utc).isoformat()
        print(
            f"\n[{timestamp}] Node: {station_eui} | Station: {record['station_id']} | "
            f"Class {prediction} | Overflow={overflow_flag}"
        )

        # Save every packet locally in SQLite (Store-and-Forward)
        storage.save_telemetry(record, prediction)

        # -----------------------------------------------------------------
        # ROLLING BUFFER & RENDER CLOUD INFERENCE (CLASS 3 FAULTS GUARDED!)
        # -----------------------------------------------------------------
        if prediction != 3:
            feature_vector_7 = [
                float(record["distance_cm"]),
                float(record["rain_raw"]),
                float(record["flow_rate_l_min"]),
                float(record["soil_raw"]),
                float(record["tds_voltage"]),
                float(record["edge_ai_score"]),  # Fixed: passes real edge_ai_score at index 5
                float(prediction),
            ]
            telemetry_sequence_buffer.append(feature_vector_7)
            print(f"[BUFFER] Clean reading cached ({len(telemetry_sequence_buffer)}/36)")

            if len(telemetry_sequence_buffer) == 36:
                flat_252 = [val for step in telemetry_sequence_buffer for val in step]
                render_payload = {
                    "sequence": flat_252,
                    "layer2_risk": prediction,
                    "station_id": str(record.get("station_id", "0")),
                    "overflow_alert": overflow_flag,
                    "ai_anomaly_alert": anomaly_flag,
                }
                try:
                    res = requests.post(RENDER_API_URL, json=render_payload, timeout=60)
                    if res.status_code == 200:
                        print("[RENDER SUCCESS]", res.json())
                    else:
                        print(f"[RENDER ERROR {res.status_code}]: {res.text}")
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

    print("[SYSTEM] Loading 4-Class XGBoost Gatekeeper Model...")
    model = xgb.XGBClassifier()
    model.load_model("fog_gatekeeper_xgboost.json")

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
