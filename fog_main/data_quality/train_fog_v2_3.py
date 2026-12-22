"""
CIVILEA Fog Layer v2.3 — Leak-Free Chronological XGBoost Training & Benchmark
Runs directly inside Raspberry Pi ~/civilea_fog/venv to guarantee exact runtime parity.

Compares on the EXACT same untouched chronological test set (2009-2021, 4,603 days, ZERO leakage):
  1. OLD v2.2 model (fog_gatekeeper_xgboost.json, trained on KNIME pre-SMOTEd CSV, 5 raw features)
  2. v2.3-A (Clean data, chronological 80/20 split, class-weighted XGBoost, 5 raw features)
  3. v2.3-B (Clean data, chronological 80/20 split, class-weighted XGBoost, 12 engineered features)
Plus: 10 real-world prototype hardware scenarios & Raspberry Pi inference latency benchmark.
"""
import os
import time
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import accuracy_score, f1_score, classification_report, confusion_matrix
from sklearn.utils.class_weight import compute_sample_weight

CLEAN_CSV = os.path.expanduser("~/civilea_fog/CIVILEA_Fog_4Class_v2_3_clean.csv")
OLD_MODEL = os.path.expanduser("~/civilea_fog/fog_gatekeeper_xgboost.json")
OUT_MODEL = os.path.expanduser("~/civilea_fog/fog_gatekeeper_xgboost_v2_3.json")

RAW_5 = ["distance_cm", "rain_raw", "flow_rate_l_min", "soil_raw", "tds_voltage"]
ENG_12 = RAW_5 + [
    "month_sin", "month_cos", "tank_fullness", "rain_rolling_sum_6",
    "flow_log1p", "soil_rain_mismatch", "dist_flow_ratio",
]


def bench_model(name: str, model, X_test: pd.DataFrame, y_test: np.ndarray):
    t0 = time.perf_counter()
    y_pred = model.predict(X_test)
    total_ms = (time.perf_counter() - t0) * 1000.0
    # Single-packet inference latency (200 iterations)
    row1 = X_test.iloc[[0]]
    lat = []
    for _ in range(100):
        ts = time.perf_counter()
        model.predict(row1)
        lat.append((time.perf_counter() - ts) * 1000.0)
    acc = accuracy_score(y_test, y_pred)
    macro_f1 = f1_score(y_test, y_pred, average="macro")
    c3_f1 = f1_score((y_test == 3).astype(int), (y_pred == 3).astype(int))
    c2_f1 = f1_score((y_test == 2).astype(int), (y_pred == 2).astype(int))
    print(f"\n=== {name} ===")
    print(f"  Accuracy={acc:.2%} | Macro-F1={macro_f1:.2%} | Class-2(Danger) F1={c2_f1:.2%} | Class-3(Fault) F1={c3_f1:.2%}")
    print(f"  Pi Single-Packet Latency: avg={np.mean(lat):.2f}ms, p95={np.percentile(lat, 95):.2f}ms (batch={total_ms:.1f}ms)")
    print(classification_report(y_test, y_pred, digits=4, zero_division=0))
    print("  Confusion Matrix:\n", confusion_matrix(y_test, y_pred))
    return acc, macro_f1, c2_f1, c3_f1, float(np.mean(lat))


def build_eng_row(dist, rain, flow, soil, tds, month=12, rain_sum6=None):
    if rain_sum6 is None:
        rain_sum6 = rain * 2.0
    tf = max(0.0, 40.0 - dist)
    return {
        "distance_cm": dist,
        "rain_raw": rain,
        "flow_rate_l_min": flow,
        "soil_raw": soil,
        "tds_voltage": tds,
        "month_sin": np.sin(2.0 * np.pi * month / 12.0),
        "month_cos": np.cos(2.0 * np.pi * month / 12.0),
        "tank_fullness": tf,
        "rain_rolling_sum_6": rain_sum6,
        "flow_log1p": np.log1p(max(0.0, flow)),
        "soil_rain_mismatch": ((4050.0 - soil) / 2550.0) - (rain / 3000.0),
        "dist_flow_ratio": flow / (tf + 1.0),
    }


def main():
    print("[1/4] Loading CLEANED Fog dataset & strict chronological 80/20 split...")
    df = pd.read_csv(CLEAN_CSV)
    split = int(len(df) * 0.80)
    train_df = df.iloc[:split].reset_index(drop=True)
    test_df = df.iloc[split:].reset_index(drop=True)
    print(f"  Train: {len(train_df):,} ({train_df['date'].iloc[0]} -> {train_df['date'].iloc[-1]})")
    print(f"  Test : {len(test_df):,} ({test_df['date'].iloc[0]} -> {test_df['date'].iloc[-1]})")
    print("  Train classes:", train_df["flood_risk_level"].value_counts().sort_index().to_dict())
    print("  Test  classes:", test_df["flood_risk_level"].value_counts().sort_index().to_dict())

    y_train = train_df["flood_risk_level"].to_numpy()
    y_test = test_df["flood_risk_level"].to_numpy()

    # 1. Evaluate OLD v2.2 model on untouched clean test set
    if os.path.exists(OLD_MODEL):
        old_m = xgb.XGBClassifier()
        old_m.load_model(OLD_MODEL)
        bench_model("OLD v2.2 Model (Leaked KNIME SMOTE, 5 Raw Features)", old_m, test_df[RAW_5], y_test)
    else:
        old_m = None

    # Balanced sample weights strictly on TRAIN split (zero synthetic leakage!)
    sw = compute_sample_weight(class_weight="balanced", y=y_train)

    # 2. Train v2.3-A (Clean, Leak-Free, 5 Raw Features)
    print("\n[2/4] Training v2.3-A (Leak-Free Class-Weighted XGBoost, 5 Raw Features)...")
    m_5 = xgb.XGBClassifier(
        objective="multi:softmax", num_class=4, max_depth=5, n_estimators=180,
        learning_rate=0.08, subsample=0.85, colsample_bytree=0.85, random_state=42,
        eval_metric="mlogloss", n_jobs=4
    )
    m_5.fit(train_df[RAW_5], y_train, sample_weight=sw)
    bench_model("v2.3-A (Clean, Leak-Free, 5 Raw Features)", m_5, test_df[RAW_5], y_test)

    # 3. Train v2.3-B (Clean, Leak-Free, 12 Engineered Features)
    print("\n[3/4] Training v2.3-B (Leak-Free Class-Weighted XGBoost, 12 Engineered Features)...")
    m_12 = xgb.XGBClassifier(
        objective="multi:softmax", num_class=4, max_depth=5, n_estimators=200,
        learning_rate=0.08, subsample=0.85, colsample_bytree=0.85, random_state=42,
        eval_metric="mlogloss", n_jobs=4
    )
    m_12.fit(train_df[ENG_12], y_train, sample_weight=sw)
    bench_model("v2.3-B (Clean, Leak-Free, 12 Engineered Features)", m_12, test_df[ENG_12], y_test)

    # Feature importance
    imp = sorted(zip(ENG_12, m_12.feature_importances_), key=lambda x: -x[1])
    print("\n  Top Feature Importances (v2.3-B):")
    for fname, val in imp:
        print(f"    {fname:22s}: {val:.4f}")

    # Save v2.3-B model
    m_12.save_model(OUT_MODEL)
    print(f"\nSaved v2.3 Fog model to: {OUT_MODEL}")

    # 4. 10 Real-World Hardware Scenario Sanity Check (OLD v2.2 vs v2.3-B)
    print("\n[4/4] 10 Real-World Prototype Scenarios (OLD v2.2 vs v2.3-B):")
    hw_cases = [
        ("Normal Dry Calm",             (38.5,    0,   0.0, 4050, 1.40), 0),
        ("Normal Post-Rain Soil Lag",   (36.0,    0,  10.0, 3400, 1.50), 0),
        ("Warning: Moderate Storm",     (14.0, 2300, 150.0, 2700, 2.00), 1),
        ("Danger: Critical Flood",      ( 7.5, 2400, 380.0, 1900, 2.70), 2),
        ("Fault 1: Ultrasonic Ghost",   ( 2.5,    0,   0.0, 4020, 1.60), 3),
        ("Fault 2: Flowmeter False",    (39.0,    0, 420.0, 3950, 1.60), 3),
        ("Fault 3: Clogged Rain Gauge", ( 8.5,    0, 340.0, 1300, 2.30), 3),
        ("Fault 4: Shorted Soil Probe", (38.0,    0,   0.0,   80, 1.50), 3),
        ("Fault 5a: Disconnected TDS",  (35.0,    0,   2.0, 3950, 0.00), 3),
        ("Fault 5b: Dead Ultrasonic",   ( 0.0,    0,   0.0, 4090, 0.01), 3),
    ]
    old_ok, new_ok = 0, 0
    for lbl, (d, r, fl, s, t), exp in hw_cases:
        p_old = int(old_m.predict(pd.DataFrame([dict(zip(RAW_5, [d, r, fl, s, t]))]))[0]) if old_m else -1
        p_new = int(m_12.predict(pd.DataFrame([build_eng_row(d, r, fl, s, t)]))[0])
        old_ok += int(p_old == exp)
        new_ok += int(p_new == exp)
        print(f"  {lbl:28s} | Exp={exp} | OLD v2.2={p_old} {'OK' if p_old==exp else 'MISS'} | v2.3-B={p_new} {'OK' if p_new==exp else 'MISS'}")
    print(f"  Hardware Suite Score: OLD v2.2 = {old_ok}/10 | v2.3-B = {new_ok}/10")


if __name__ == "__main__":
    main()
