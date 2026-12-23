from collections import OrderedDict, deque
from datetime import datetime, timezone
import json
import math
import os
import time
import numpy as np
import paho.mqtt.client as mqtt
import pandas as pd
import requests
import xgboost as xgb
from kafka import KafkaConsumer

import decoder
import storage

# Persistent HTTP Keep-Alive session for Render Cloud API (cuts TLS handshake overhead)
http_session = requests.Session()

CTX_17_ORDER = [
    "month_sin", "month_cos", "tank_fullness", "rain_rolling_sum_6",
    "flow_log1p", "soil_rain_mismatch", "dist_flow_ratio",
    "delta_dist", "delta_soil", "delta_rain", "delta_flow", "delta_tds",
    "delta_dist_5", "std_dist_6", "min_dist_6", "mean_soil_6", "std_soil_6",
]


class OpenSetNNRuntime:
    """Pure-NumPy inference runtime for M6 47-dim Multi-Task Open-Set Sequence Neural Network."""
    def __init__(self, npz_path: str):
        d = np.load(npz_path)
        for k in ["W1", "b1", "W2", "b2", "W3", "b3", "Wc", "bc", "Wd1", "bd1", "Wd2", "bd2", "mean_", "scale_"]:
            setattr(self, k, d[k].astype(np.float32))
        self.tau_ood = float(d["tau_ood"][0])

    def predict_proba_and_mse(self, x_raw_47: np.ndarray):
        x = np.clip((x_raw_47 - self.mean_) / self.scale_, -10.0, 10.0).astype(np.float32)
        a1 = np.maximum(0.0, x @ self.W1 + self.b1)
        a2 = np.maximum(0.0, a1 @ self.W2 + self.b2)
        a3 = np.maximum(0.0, a2 @ self.W3 + self.b3)
        logits = a3 @ self.Wc + self.bc
        s = logits - np.max(logits, axis=1, keepdims=True)
        e = np.exp(np.clip(s, -20.0, 20.0))
        probs = e / np.sum(e, axis=1, keepdims=True)
        ad1 = np.maximum(0.0, a3 @ self.Wd1 + self.bd1)
        xhat = ad1 @ self.Wd2 + self.bd2
        mse = float(np.mean((x - xhat) ** 2))
        return probs[0], mse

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
# Fixed-interval time-bucket cadence for Cloud 36-step forecasting (60s bench default; set 3600 for 1h field mode)
# Decouples irregular event-driven anomaly bursts from uniform-horizon forecasting!
FORECAST_BUCKET_SEC = max(10, int(os.getenv("FORECAST_BUCKET_SEC", "60")))

# Time-bucketed 36-step rolling table: bucket_id -> 7-feature vector (guarantees uniform step spacing)
forecast_time_buckets: "OrderedDict[int, list[float]]" = OrderedDict()
recent_rain_buffer = deque(maxlen=6)
recent_raw_6 = deque(maxlen=6)  # 6-step raw window [dist, rain, flow, soil, tds] for M6 47-dim Sequence NN & multi-scale stats


def _upsert_time_bucket(now_ts: float, vec7: list[float]) -> tuple[list[list[float]], int, bool]:
    """Insert or coalesce a clean reading into fixed FORECAST_BUCKET_SEC time buckets.
    - Multiple burst packets arriving inside the same bucket overwrite that bucket (zero time compression).
    - Short gaps (1..6 missed buckets) are linearly interpolated so every step in the 36-step window
      represents an exact uniform FORECAST_BUCKET_SEC interval.
    """
    bucket_id = int(now_ts // FORECAST_BUCKET_SEC)
    coalesced = bucket_id in forecast_time_buckets

    if forecast_time_buckets and not coalesced:
        last_bid = next(reversed(forecast_time_buckets))
        gap = bucket_id - last_bid
        if 1 < gap <= 6:
            prev_vec = forecast_time_buckets[last_bid]
            for k in range(1, gap):
                alpha = k / float(gap)
                interp = [round(prev_vec[j] + alpha * (vec7[j] - prev_vec[j]), 4) for j in range(7)]
                forecast_time_buckets[last_bid + k] = interp

    forecast_time_buckets[bucket_id] = vec7
    while len(forecast_time_buckets) > 36:
        forecast_time_buckets.popitem(last=False)

    ordered = list(forecast_time_buckets.values())
    buf_len = len(ordered)
    if buf_len < 36:
        padded_36 = [ordered[0]] * (36 - buf_len) + ordered
    else:
        padded_36 = ordered[-36:]
    return padded_36, buf_len, coalesced


def process_payload(raw_bytes: bytes, station_eui: str, model, nn_runtime, cloud_client):
    """Unpack 14B LoRa telemetry, classify via M6 Open-Set Ensemble (XGB+NN), isolate Class 3 faults, and route to Cloud."""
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

        cur_row_5 = [
            features["distance_cm"], features["rain_raw"], features["flow_rate_l_min"],
            features["soil_raw"], features["tds_voltage"],
        ]
        recent_raw_6.append(cur_row_5)
        arr_raw = np.asarray(list(recent_raw_6), dtype=np.float64)
        if len(arr_raw) < 6:
            win6 = np.vstack([np.tile(arr_raw[0], (6 - len(arr_raw), 1)), arr_raw])
        else:
            win6 = arr_raw
        prev_row_5 = win6[-2]

        # Engineer 22 Multi-Scale Temporal features + 47-dim Sequence NN vector (100% learned, zero manual guards!)
        now_utc = datetime.now(timezone.utc)
        month = now_utc.month
        is_dist_timeout = abs(features["distance_cm"] - (-1.0)) < 1e-4
        tank_fullness = 0.0 if is_dist_timeout else max(0.0, 40.0 - features["distance_cm"])
        rain_sum_6 = float(np.sum(np.maximum(0.0, win6[:, 1])))

        model_features = {
            **features,
            "month_sin": math.sin(2.0 * math.pi * month / 12.0),
            "month_cos": math.cos(2.0 * math.pi * month / 12.0),
            "tank_fullness": tank_fullness,
            "rain_rolling_sum_6": rain_sum_6,
            "flow_log1p": math.log1p(max(0.0, features["flow_rate_l_min"])),
            "soil_rain_mismatch": ((4050.0 - features["soil_raw"]) / 2550.0) - (features["rain_raw"] / 3000.0),
            "dist_flow_ratio": features["flow_rate_l_min"] / (tank_fullness + 1.0),
            "delta_dist": features["distance_cm"] - float(prev_row_5[0]),
            "delta_soil": features["soil_raw"] - float(prev_row_5[3]),
            "delta_rain": features["rain_raw"] - float(prev_row_5[1]),
            "delta_flow": features["flow_rate_l_min"] - float(prev_row_5[2]),
            "delta_tds": features["tds_voltage"] - float(prev_row_5[4]),
            "delta_dist_5": features["distance_cm"] - float(win6[0, 0]),
            "std_dist_6": float(np.std(win6[:, 0])),
            "min_dist_6": float(np.min(win6[:, 0])),
            "mean_soil_6": float(np.mean(win6[:, 3])),
            "std_soil_6": float(np.std(win6[:, 3])),
        }

        w_log = win6.copy()
        w_log[:, 2] = np.log1p(np.maximum(0.0, w_log[:, 2]))
        ctx17 = np.array([model_features[k] for k in CTX_17_ORDER], dtype=np.float32)
        nn_vec_47 = np.concatenate([w_log.flatten().astype(np.float32), ctx17]).reshape(1, 47)

        t_inf = time.perf_counter()
        input_df = pd.DataFrame([model_features])
        p_xgb = model.predict_proba(input_df)[0]
        p_nn, recon_mse = nn_runtime.predict_proba_and_mse(nn_vec_47)
        p_ens = 0.55 * p_xgb + 0.45 * p_nn
        ood_triggered = recon_mse > nn_runtime.tau_ood
        prediction = 3 if ood_triggered else int(np.argmax(p_ens))
        inf_ms = (time.perf_counter() - t_inf) * 1000.0

        # Prevent Class 3 hardware faults from poisoning the 6-step sequence window (enables instant recovery once sensor is fixed)
        if prediction == 3 and len(recent_raw_6) > 0:
            recent_raw_6.pop()

        alerts = record.get("alerts", {})
        overflow_flag = bool(alerts.get("overflow", False))
        anomaly_flag = bool(alerts.get("ai_anomaly", False))

        # Hardware failsafe override: if physical XKC-Y25 switch is HIGH, escalate to Class 2 Danger
        if overflow_flag and prediction != 3:
            prediction = 2

        timestamp = now_utc.isoformat()
        print(
            f"\n[{timestamp}] Node: {station_eui} | Stn: {record['station_id']} | Class {prediction}"
            f"{' (Open-Set OOD)' if ood_triggered else ''} | "
            f"Dist={record['distance_cm']:.1f}cm Flow={record['flow_rate_l_min']:.2f}L/m "
            f"Rain={record['rain_raw']} Soil={record['soil_raw']} TDS={record['tds_voltage']:.3f}V "
            f"AI={record['edge_ai_score']:.2f} Ovfl={overflow_flag}"
        )

        # Save every packet locally in SQLite (Store-and-Forward)
        t_db = time.perf_counter()
        storage.save_telemetry(record, prediction)
        db_ms = (time.perf_counter() - t_db) * 1000.0
        print(f"[BENCHMARK] Fog M6(XGB+NN)={inf_ms:.2f}ms (MSE={recon_mse:.3f}/tau={nn_runtime.tau_ood:.3f}) | SQLite={db_ms:.2f}ms")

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
            padded_36, buf_len, was_coalesced = _upsert_time_bucket(now_utc.timestamp(), feature_vector_7)
            print(
                f"[BUFFER] Time-bucketed ({FORECAST_BUCKET_SEC}s/step): {buf_len}/36 buckets"
                f"{' [coalesced burst in active bucket]' if was_coalesced else ''}"
            )

            flat_252 = [val for step in padded_36 for val in step]
            # Option A (Flow-Synced Gate): 0% Closed when outflow <= 0.1 L/min, proportional to YF-S201 discharge otherwise
            flow_now = float(record["flow_rate_l_min"])
            est_valve_pct = 0 if flow_now <= 0.1 else int(min(100, max(5, round((flow_now / 120.0) * 100.0))))
            render_payload = {
                "sequence": flat_252,
                "layer2_risk": prediction,
                "station_id": "0",  # Mapped to Barrage Beni M'Tir Station 0 in dim_station
                "edge_ai_score": float(record["edge_ai_score"]),
                "overflow_alert": overflow_flag,
                "ai_anomaly_alert": anomaly_flag,
                "valve_opening_pct": est_valve_pct,
                "step_interval_sec": FORECAST_BUCKET_SEC,
            }
            try:
                t_render = time.perf_counter()
                res = http_session.post(RENDER_API_URL, json=render_payload, timeout=60)
                render_ms = (time.perf_counter() - t_render) * 1000.0
                if res.status_code == 200:
                    print(f"[RENDER SUCCESS] ({render_ms:.1f}ms, buf={buf_len}/36)", res.json())
                else:
                    print(f"[RENDER ERROR {res.status_code}] ({render_ms:.1f}ms): {res.text}")
            except requests.exceptions.Timeout:
                print("[RENDER TIMEOUT] Cold start in progress.")
            except Exception as req_err:
                print(f"[RENDER NETWORK ERROR]: {req_err}")
        else:
            print("[GATEKEEPER] Class 3 Fault isolated — excluded from clean 36-step buffer; logging fault to Render.")
            # Forward Class 3 fault to Render so Supabase logs telemetry + maintenance alert while Cloud skips ML forecast
            fault_vec_7 = [
                float(record["flow_rate_l_min"]),
                float(record["distance_cm"]),
                float(record["rain_raw"]),
                float(record["soil_raw"]),
                float(record["tds_voltage"]),
                0.0 if is_dist_timeout else max(0.0, 40.0 - float(record["distance_cm"])),
                float(sum(recent_rain_buffer)) if recent_rain_buffer else float(max(0.0, record["rain_raw"])),
            ]
            flow_now = float(record["flow_rate_l_min"])
            est_valve_pct = 0 if flow_now <= 0.1 else int(min(100, max(5, round((flow_now / 120.0) * 100.0))))
            fault_payload = {
                "sequence": fault_vec_7 * 36,
                "layer2_risk": 3,
                "station_id": "0",
                "edge_ai_score": float(record["edge_ai_score"]),
                "overflow_alert": overflow_flag,
                "ai_anomaly_alert": anomaly_flag,
                "valve_opening_pct": est_valve_pct,
            }
            try:
                t_render = time.perf_counter()
                res = http_session.post(RENDER_API_URL, json=fault_payload, timeout=60)
                render_ms = (time.perf_counter() - t_render) * 1000.0
                if res.status_code == 200:
                    print(f"[RENDER FAULT LOGGED] ({render_ms:.1f}ms)", res.json())
                else:
                    print(f"[RENDER FAULT ERROR {res.status_code}] ({render_ms:.1f}ms): {res.text}")
            except Exception as req_err:
                print(f"[RENDER FAULT NETWORK ERROR]: {req_err}")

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

    base_dir = os.path.dirname(os.path.abspath(__file__))
    print("[SYSTEM] Loading Fog v2.6 (M6) Pure Learned Open-Set Ensemble (Multi-Scale XGB + 47-dim Sequence NN)...")
    model = xgb.XGBClassifier()
    model.load_model(os.path.join(base_dir, "fog_m6_xgboost.json"))
    nn_runtime = OpenSetNNRuntime(os.path.join(base_dir, "fog_m6_openset_nn.npz"))
    print(f"[SYSTEM] M6 Open-Set NN loaded (tau_99.8 = {nn_runtime.tau_ood:.4f}).")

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
                process_payload(bytes.fromhex(payload_hex), dev_eui, model, nn_runtime, cloud_client)
            except Exception as msg_err:
                print(f"[Error] Message parse error: {msg_err}")
    except KeyboardInterrupt:
        print("\n[SYSTEM] Shutting down Fog Engine gracefully...")
        consumer.close()
        cloud_client.disconnect()


if __name__ == "__main__":
    main()
