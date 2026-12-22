"""
CIVILEA Fog Layer Data Cleaning & Feature Engineering Pipeline (v2.3)
Starts strictly from pre-SMOTE dated Segura dataset (segura_processed_training_Cloud.csv, 23,011 daily rows)
so there is ZERO pre-split SMOTE leakage and chronological train/test splitting is preserved!

Fixes applied:
  1. Eliminates KNIME pre-split SMOTE leakage & 366 duplicate clones (starts from 23,011 clean daily rows).
  2. Replaces KNIME linear `soil_raw = max(1500, 4050 - rain*0.6)` (r=-1.000) with Hydrological API Soil Sponge
     (tau = 3.0 days exponential drying + embankment seepage + realistic ADC noise).
  3. Replaces impossible negative Class 3 faults (-10cm, -500 rain, -100 flow, -1V TDS) with realistic
     unsigned uint16_t LoRaWAN dead-sensor faults + realistic sensor jitter across all 5 fault families.
  4. Engineers 6 domain/temporal features (ISIMS Feature Engineering Ch. 1-7):
       - month_sin, month_cos (Mediterranean seasonality)
       - tank_fullness = max(0, 40 - distance_cm)
       - rain_rolling_sum_6 (6-step cumulative rainfall)
       - flow_log1p = log1p(flow_rate_l_min)
       - soil_rain_mismatch = (4050 - soil_raw)/2550 - rain_raw/3000
       - dist_flow_ratio = flow_rate_l_min / (tank_fullness + 1.0)
"""
import os
import numpy as np
import pandas as pd
from fog_data_quality_gate import run_fog_gate, print_fog_report

RAW_FOG_CSV = r"D:\stage_2026\datasets\fog_layer\training_dataset\segura_processed_training3.csv"
PRESMOTE_CSV = r"D:\stage_2026\datasets\cloud_layer\training_datasets\segura_processed_training_Cloud.csv"
CLEAN_FOG_CSV = r"D:\stage_2026\datasets\fog_layer\training_dataset\CIVILEA_Fog_4Class_v2_3_clean.csv"
LOG_MD = r"D:\stage_2026\datasets\fog_layer\scripts\FOG_DATA_CLEANING_LOG.md"


def df_to_md(frame: pd.DataFrame) -> str:
    cols = [frame.index.name or "Feature"] + list(frame.columns)
    lines = ["| " + " | ".join(str(c) for c in cols) + " |",
             "| " + " | ".join(["---"] * len(cols)) + " |"]
    for idx_val, row in frame.iterrows():
        lines.append("| " + " | ".join([str(idx_val)] + [f"{v:.3f}" if isinstance(v, (float, np.floating)) else str(v) for v in row]) + " |")
    return "\n".join(lines)


def main():
    print("[1/4] Auditing OLD Fog CSV (segura_processed_training3.csv)...")
    old_gate = run_fog_gate(RAW_FOG_CSV)
    print_fog_report(old_gate)

    print("\n[2/4] Cleaning & Engineering Fog Dataset from pre-SMOTE dated Segura (23,011 rows)...")
    df = pd.read_csv(PRESMOTE_CSV)
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date").reset_index(drop=True)
    rng = np.random.default_rng(42)
    log = []

    log.append((
        "Pre-Split SMOTE Data Leakage & Duplicates",
        "24,391 rows (1,380 KNIME SMOTE clones, 366 exact dupes)",
        "Switched source to pre-SMOTE dated Segura dataset (23,011 daily rows, 1958-2021, 0 dupes)",
        "Eliminates train->test leakage; enables strict chronological 80/20 split (1958-2008 / 2009-2021)"
    ))

    # Identify the 5 Class 3 fault subsets before modifying normal rows
    is_c3 = df["flood_risk_level"] == 3
    # Build hydrological API Soil Sponge on non-fault rows (daily decay tau = 3.0 days)
    rain = df["rain_raw"].clip(lower=0.0).to_numpy(dtype=np.float64)
    dist = df["distance_cm"].clip(0.0, 40.0).to_numpy(dtype=np.float64)
    api = np.zeros(len(df), dtype=np.float64)
    prev = 0.0
    decay = np.exp(-1.0 / 3.0)
    for i in range(len(df)):
        if is_c3.iloc[i]:
            api[i] = prev
        else:
            prev = min(3200.0, prev * decay + rain[i] * 0.65)
            api[i] = prev

    fullness = np.clip((40.0 - dist) / 36.0, 0.0, 1.0)
    api_soil = np.clip(4050.0 - 0.72 * np.minimum(api, 3000.0) - 220.0 * fullness + rng.normal(0.0, 35.0, len(df)), 1500.0, 4095.0)
    df.loc[~is_c3, "soil_raw"] = api_soil[~is_c3]

    norm_sub = df[df["flood_risk_level"] == 0]
    r_rs = float(norm_sub["rain_raw"].corr(norm_sub["soil_raw"]))
    r_ds = float(norm_sub["distance_cm"].corr(norm_sub["soil_raw"]))
    log.append((
        "Perfect Multicollinearity (rain_raw <-> soil_raw r=-1.000)",
        "18,690 Class-0 rows (KNIME Math Formula #15)",
        "Replaced linear formula with daily API Soil Sponge (tau=3d decay) + seepage + N(0,35) ADC noise",
        f"Breaks r=-1.000 collinearity -> corr(rain,soil)={r_rs:+.3f}, corr(dist,soil)={r_ds:+.3f}"
    ))

    # Fix Class 3 faults: replace impossible negative Fault 5 + add realistic jitter to all 5 fault families
    c3_idx = df.index[is_c3].to_numpy(copy=True)
    rng.shuffle(c3_idx)
    fault_splits = np.array_split(c3_idx, 5)
    def dry_rain(n):
        # 85% exact 0.0 (real dry strip) + 15% light dew (prevents tree shortcut on rain_raw == 0.0!)
        return np.where(rng.random(n) < 0.85, 0.0, rng.uniform(1.0, 25.0, n))

    # Fault 1: Ultrasonic Ghost Echo (distance 0.5-4.5cm while dry/calm)
    n0 = len(fault_splits[0])
    df.loc[fault_splits[0], "distance_cm"]     = rng.uniform(0.5, 4.5, n0)
    df.loc[fault_splits[0], "rain_raw"]        = dry_rain(n0)
    df.loc[fault_splits[0], "flow_rate_l_min"] = np.where(rng.random(n0) < 0.85, 0.0, rng.uniform(0.1, 2.0, n0))
    df.loc[fault_splits[0], "soil_raw"]        = rng.uniform(3850.0, 4080.0, n0)
    # Fault 2: Flowmeter False Trigger (250-650 L/min while dam empty & dry)
    n1 = len(fault_splits[1])
    df.loc[fault_splits[1], "distance_cm"]     = rng.uniform(36.0, 40.0, n1)
    df.loc[fault_splits[1], "rain_raw"]        = dry_rain(n1)
    df.loc[fault_splits[1], "flow_rate_l_min"] = rng.uniform(250.0, 650.0, n1)
    df.loc[fault_splits[1], "soil_raw"]        = rng.uniform(3750.0, 4050.0, n1)
    # Fault 3: Clogged Rain Gauge (high water 5-12cm, surge flow 220-500, wet soil 900-1800, but rain=0)
    n2 = len(fault_splits[2])
    df.loc[fault_splits[2], "distance_cm"]     = rng.uniform(5.0, 12.0, n2)
    df.loc[fault_splits[2], "rain_raw"]        = dry_rain(n2)
    df.loc[fault_splits[2], "flow_rate_l_min"] = rng.uniform(220.0, 500.0, n2)
    df.loc[fault_splits[2], "soil_raw"]        = rng.uniform(900.0, 1800.0, n2)
    # Fault 4: Short-Circuited Soil Probe (soil 0-250 ADC while calm/dry)
    n3 = len(fault_splits[3])
    df.loc[fault_splits[3], "distance_cm"]     = rng.uniform(34.0, 40.0, n3)
    df.loc[fault_splits[3], "rain_raw"]        = dry_rain(n3)
    df.loc[fault_splits[3], "flow_rate_l_min"] = np.where(rng.random(n3) < 0.85, 0.0, rng.uniform(0.1, 5.0, n3))
    df.loc[fault_splits[3], "soil_raw"]        = rng.uniform(0.0, 250.0, n3)
    # Fault 5: Realistic Unsigned LoRaWAN Dead/Disconnected Sensor (TDS=0.0V OR Distance=0.0cm echo timeout)
    n4 = len(fault_splits[4])
    half = n4 // 2
    # 5a: Disconnected TDS probe (0.000V) + normal level
    df.loc[fault_splits[4][:half], "tds_voltage"] = np.where(rng.random(half) < 0.7, 0.0, rng.uniform(0.001, 0.02, half))
    df.loc[fault_splits[4][:half], "distance_cm"] = rng.uniform(25.0, 40.0, half)
    df.loc[fault_splits[4][:half], "rain_raw"]    = dry_rain(half)
    df.loc[fault_splits[4][:half], "flow_rate_l_min"] = np.where(rng.random(half) < 0.8, 0.0, rng.uniform(0.1, 20.0, half))
    df.loc[fault_splits[4][:half], "soil_raw"]    = rng.uniform(3500.0, 4095.0, half)
    # 5b: Dead Ultrasonic (0.0cm dropout) + open-circuit Soil (4095)
    rem = n4 - half
    df.loc[fault_splits[4][half:], "distance_cm"] = 0.0
    df.loc[fault_splits[4][half:], "soil_raw"]    = rng.uniform(4080.0, 4095.0, rem)
    df.loc[fault_splits[4][half:], "rain_raw"]    = dry_rain(rem)
    df.loc[fault_splits[4][half:], "flow_rate_l_min"] = np.where(rng.random(rem) < 0.8, 0.0, rng.uniform(0.1, 10.0, rem))
    df.loc[fault_splits[4][half:], "tds_voltage"] = np.where(rng.random(rem) < 0.7, 0.0, rng.uniform(0.001, 0.05, rem))

    # Clip all sensor bounds cleanly to unsigned LoRaWAN spec
    df["distance_cm"]     = df["distance_cm"].clip(0.0, 40.0)
    df["rain_raw"]        = df["rain_raw"].clip(0.0, 4095.0)
    df["flow_rate_l_min"] = df["flow_rate_l_min"].clip(0.0, 1000.0)
    df["soil_raw"]        = df["soil_raw"].clip(0.0, 4095.0)
    df["tds_voltage"]     = df["tds_voltage"].clip(0.0, 3.66)

    log.append((
        "Impossible Negative Class-3 Faults & Hardcoded Constants",
        "1,840 Class-3 rows (368 negative, only 5 unique fault vectors)",
        "Replaced Fault 5 with unsigned LoRaWAN dead-sensor faults (TDS=0V / Dist=0cm) + jittered all 5 fault regions",
        "Matches uint16_t LoRa payload spec; prevents tree memorization of 5 magic points"
    ))

    # Engineer 6 domain & cyclical temporal features (ISIMS FE Slides 23-28)
    month = df["date"].dt.month.to_numpy(dtype=np.float64)
    df["month_sin"]          = np.sin(2.0 * np.pi * month / 12.0)
    df["month_cos"]          = np.cos(2.0 * np.pi * month / 12.0)
    df["tank_fullness"]      = np.maximum(0.0, 40.0 - df["distance_cm"])
    df["rain_rolling_sum_6"] = df["rain_raw"].rolling(window=6, min_periods=1).sum()
    df["flow_log1p"]         = np.log1p(df["flow_rate_l_min"])
    df["soil_rain_mismatch"] = ((4050.0 - df["soil_raw"]) / 2550.0) - (df["rain_raw"] / 3000.0)
    df["dist_flow_ratio"]    = df["flow_rate_l_min"] / (df["tank_fullness"] + 1.0)

    log.append((
        "Missing Cyclical & Hydrological Domain Features",
        "All 23,011 rows",
        "Engineered month_sin, month_cos, tank_fullness, rain_rolling_sum_6, flow_log1p, soil_rain_mismatch, dist_flow_ratio",
        "Captures Mediterranean seasonality & physics interactions (e.g., high flow on empty tank, wet soil with zero rain)"
    ))

    df["date"] = df["date"].dt.strftime("%Y-%m-%d")
    df.to_csv(CLEAN_FOG_CSV, index=False)
    print(f"Saved cleaned Fog dataset: {CLEAN_FOG_CSV} ({len(df):,} x {len(df.columns)})")

    print("\n[3/4] Running Data Quality Gate on CLEANED Fog dataset...")
    clean_gate = run_fog_gate(CLEAN_FOG_CSV)
    print_fog_report(clean_gate)

    print("\n[4/4] Writing formal FOG_DATA_CLEANING_LOG.md...")
    with open(LOG_MD, "w", encoding="utf-8") as f:
        f.write("# CIVILEA Fog Layer — Data Cleaning & Feature Engineering Log (v2.3)\n\n")
        f.write(f"- **Old Source (Leaked):** `{os.path.basename(RAW_FOG_CSV)}` ({old_gate['rows']:,} rows)\n")
        f.write(f"- **Clean Source (Pre-SMOTE):** `{os.path.basename(PRESMOTE_CSV)}` -> `{os.path.basename(CLEAN_FOG_CSV)}` ({len(df):,} rows, {len(df.columns)} cols)\n")
        f.write(f"- **Data Quality Gate:** Old = **{'PASS' if old_gate['passed'] else 'FAIL'}** -> Cleaned = **{'PASS' if clean_gate['passed'] else 'FAIL'}**\n\n")
        f.write("## 1. Formal Cleaning Log\n\n")
        f.write("| # | Issue Detected | Affected Scope | Rule Applied | Engineering Rationale |\n")
        f.write("| :--- | :--- | :--- | :--- | :--- |\n")
        for i, (iss, sc, ru, ra) in enumerate(log, 1):
            f.write(f"| {i} | {iss} | {sc} | {ru} | {ra} |\n")
        f.write("\n## 2. Before vs. After Profiling\n\n")
        f.write("### Old Fog Dataset (`segura_processed_training3.csv`)\n\n" + df_to_md(old_gate["stats"]) + "\n\n")
        f.write("### Cleaned Fog Dataset (`CIVILEA_Fog_4Class_v2_3_clean.csv`)\n\n" + df_to_md(clean_gate["stats"]) + "\n\n")
        f.write("### Normal (Class 0) Correlation Matrix (Cleaned)\n\n" + df_to_md(clean_gate["corr_normal"]) + "\n")
    print(f"Written: {LOG_MD}")


if __name__ == "__main__":
    main()
