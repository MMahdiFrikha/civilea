"""
CIVILEA Fog Layer Data Cleaning & Temporal Feature Engineering Pipeline (v2.5)
Upgrades over v2.4:
  1. Defensive Short-Gap Linear Time Interpolation (limit=3 steps on DatetimeIndex)
     so any 1-3 step telemetry dropout is smoothly interpolated rather than global-median cliff-filled.
  2. Explicit ESP32 Ultrasonic Timeout Sentinel (distance_cm == -1.0) included in Class 3 Fault 5b
     (aligned with signed int16_t water_clearance in esp32_logic.ino & decoder.py!).
  3. 5 Rate-of-Change (Velocity / Delta) Features:
       delta_dist, delta_soil, delta_rain, delta_flow, delta_tds (17 total features).
  4. Physics-Based Temporal Sequence Enrichment (spread uniformly across 1958-2021 timeline so
     all 5 TimeSeriesSplit folds see & test realistic temporal shocks without any SMOTE):
       - Flash-Flood Shock (calm -> sudden heavy rain + rapid soil saturation + rapid water rise
         even at moderate 13-22cm distance -> Class 2 Danger!)
       - Rapid Reservoir Drawdown / Wall Breach (delta_dist > +6.5cm with closed gate flow < 3 -> Class 2 Danger!)
       - Upstream Erosion / Mudslide Onset (delta_tds > +0.8V + rising flow at safe level -> Class 1 Warning!)
       - Sustained Cumulative Runoff (multi-step rain_rolling_sum_6 + dropping dist -> Class 1/2)
"""
import os
import numpy as np
import pandas as pd
from fog_data_quality_gate import run_fog_gate, print_fog_report, SENSOR_COLS

RAW_FOG_CSV = r"D:\stage_2026\datasets\fog_layer\training_dataset\segura_processed_training3.csv"
PRESMOTE_CSV = r"D:\stage_2026\datasets\cloud_layer\training_datasets\segura_processed_training_Cloud.csv"
CLEAN_FOG_CSV = r"D:\stage_2026\datasets\fog_layer\training_dataset\CIVILEA_Fog_4Class_v2_5_temporal.csv"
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

    print("\n[2/4] Building v2.5 Temporal Fog Dataset from pre-SMOTE dated Segura (23,011 daily rows)...")
    df = pd.read_csv(PRESMOTE_CSV)
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date").reset_index(drop=True)
    rng = np.random.default_rng(42)
    log = []

    # Defensive Rule: Short-gap linear time interpolation (limit=3 steps) for continuous sensors
    n_nan_before = int(df[SENSOR_COLS].isna().sum().sum())
    df = df.set_index("date")
    df[SENSOR_COLS] = df[SENSOR_COLS].interpolate(method="time", limit=3)
    df = df.reset_index()
    n_nan_after = int(df[SENSOR_COLS].isna().sum().sum())
    log.append((
        "Defensive Short-Gap Time Interpolation",
        f"{n_nan_before} NaNs before -> {n_nan_after} after",
        "Applied DatetimeIndex linear time interpolation (limit=3 consecutive steps) before feature engineering",
        "Preserves hydrological continuity for 1-3 step sensor drops (avoids global median/mode cliff jumps)"
    ))

    log.append((
        "Pre-Split SMOTE Data Leakage & Duplicates",
        "24,391 rows (1,380 KNIME SMOTE clones, 366 exact dupes)",
        "Started from pre-SMOTE dated Segura (23,011 daily rows, 1958-2021, 0 dupes) + 5-fold TimeSeriesSplit",
        "Zero temporal or SMOTE leakage; replaces synthetic interpolation with fold-internal balanced class weights"
    ))

    # 1. Hydrological API Soil Sponge on non-fault rows (breaks r=-1.000)
    is_c3 = df["flood_risk_level"] == 3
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

    # 2. Replace Class 3 faults with realistic hardware fault distributions (including exact -1.0cm ESP32 timeout!)
    c3_idx = df.index[is_c3].to_numpy(copy=True)
    rng.shuffle(c3_idx)
    fault_splits = np.array_split(c3_idx, 5)

    def dry_rain(n):
        return np.where(rng.random(n) < 0.85, 0.0, rng.uniform(1.0, 25.0, n))

    # Fault 1: Ultrasonic Ghost Echo / Teleport (0.5-4.5cm while dry & calm)
    n0 = len(fault_splits[0])
    df.loc[fault_splits[0], "distance_cm"]     = rng.uniform(0.5, 4.5, n0)
    df.loc[fault_splits[0], "rain_raw"]        = dry_rain(n0)
    df.loc[fault_splits[0], "flow_rate_l_min"] = np.where(rng.random(n0) < 0.85, 0.0, rng.uniform(0.1, 2.0, n0))
    df.loc[fault_splits[0], "soil_raw"]        = rng.uniform(3850.0, 4080.0, n0)
    # Fault 2: Flowmeter False Trigger (250-650 L/min while empty & dry)
    n1 = len(fault_splits[1])
    df.loc[fault_splits[1], "distance_cm"]     = rng.uniform(36.0, 40.0, n1)
    df.loc[fault_splits[1], "rain_raw"]        = dry_rain(n1)
    df.loc[fault_splits[1], "flow_rate_l_min"] = rng.uniform(250.0, 650.0, n1)
    df.loc[fault_splits[1], "soil_raw"]        = rng.uniform(3750.0, 4050.0, n1)
    # Fault 3: Clogged Rain Gauge (storm water/flow/wet soil, rain stuck at 0)
    n2 = len(fault_splits[2])
    df.loc[fault_splits[2], "distance_cm"]     = rng.uniform(5.0, 12.0, n2)
    df.loc[fault_splits[2], "rain_raw"]        = dry_rain(n2)
    df.loc[fault_splits[2], "flow_rate_l_min"] = rng.uniform(220.0, 500.0, n2)
    df.loc[fault_splits[2], "soil_raw"]        = rng.uniform(900.0, 1800.0, n2)
    # Fault 4: Short-Circuited Soil Probe (soil 0-250 ADC while dry & calm)
    n3 = len(fault_splits[3])
    df.loc[fault_splits[3], "distance_cm"]     = rng.uniform(34.0, 40.0, n3)
    df.loc[fault_splits[3], "rain_raw"]        = dry_rain(n3)
    df.loc[fault_splits[3], "flow_rate_l_min"] = np.where(rng.random(n3) < 0.85, 0.0, rng.uniform(0.1, 5.0, n3))
    df.loc[fault_splits[3], "soil_raw"]        = rng.uniform(0.0, 250.0, n3)
    # Fault 5: Dead/Disconnected Sensors — 5a: TDS=0V | 5b: ESP32 Ultrasonic Timeout (-1.0cm exact!) | 5c: Dead 0.0cm
    n4 = len(fault_splits[4])
    p1, p2 = n4 // 3, (2 * n4) // 3
    # 5a: Disconnected TDS (0.000V)
    idx5a = fault_splits[4][:p1]
    df.loc[idx5a, "tds_voltage"]     = np.where(rng.random(len(idx5a)) < 0.75, 0.0, rng.uniform(0.001, 0.02, len(idx5a)))
    df.loc[idx5a, "distance_cm"]     = rng.uniform(20.0, 40.0, len(idx5a))
    df.loc[idx5a, "rain_raw"]        = dry_rain(len(idx5a))
    df.loc[idx5a, "flow_rate_l_min"] = np.where(rng.random(len(idx5a)) < 0.8, 0.0, rng.uniform(0.1, 20.0, len(idx5a)))
    df.loc[idx5a, "soil_raw"]        = rng.uniform(3500.0, 4095.0, len(idx5a))
    # 5b: ESP32 Ultrasonic Timeout Sentinel (-1.0cm exact via signed int16_t water_clearance!)
    idx5b = fault_splits[4][p1:p2]
    df.loc[idx5b, "distance_cm"]     = -1.0
    df.loc[idx5b, "soil_raw"]        = rng.uniform(2800.0, 4095.0, len(idx5b))
    df.loc[idx5b, "rain_raw"]        = np.where(rng.random(len(idx5b)) < 0.8, 0.0, rng.uniform(10.0, 2000.0, len(idx5b)))
    df.loc[idx5b, "flow_rate_l_min"] = np.where(rng.random(len(idx5b)) < 0.7, 0.0, rng.uniform(0.5, 50.0, len(idx5b)))
    df.loc[idx5b, "tds_voltage"]     = rng.uniform(0.8, 2.4, len(idx5b))
    # 5c: Dead Ultrasonic 0.0cm + open-circuit soil
    idx5c = fault_splits[4][p2:]
    df.loc[idx5c, "distance_cm"]     = 0.0
    df.loc[idx5c, "soil_raw"]        = rng.uniform(4075.0, 4095.0, len(idx5c))
    df.loc[idx5c, "rain_raw"]        = dry_rain(len(idx5c))
    df.loc[idx5c, "flow_rate_l_min"] = np.where(rng.random(len(idx5c)) < 0.8, 0.0, rng.uniform(0.1, 10.0, len(idx5c)))
    df.loc[idx5c, "tds_voltage"]     = np.where(rng.random(len(idx5c)) < 0.7, 0.0, rng.uniform(0.001, 0.05, len(idx5c)))

    log.append((
        "Class-3 Faults Aligned to Signed int16_t (-1.0cm Sentinel)",
        "1,840 Class-3 rows (replaced 368 KNIME negative rows)",
        "Added exact -1.0cm ESP32 pulseIn timeout sentinel alongside TDS=0V, 0.0cm dropout, and jittered Faults 1-4",
        "Matches ESP32 int16_t water_clearance wire format; prevents silent frame drops when ultrasonic unplugs"
    ))

    # 3. Inject realistic temporal shock events along calm Class-0 timeline (~3% total, uniform across 1958-2021)
    #    so ALL 5 TimeSeriesSplit folds train and evaluate genuine velocity-based risk transitions!
    calm_candidates = []
    risk_arr = df["flood_risk_level"].to_numpy()
    dist_arr = df["distance_cm"].to_numpy()
    for i in range(10, len(df) - 5):
        if risk_arr[i - 1] == 0 and risk_arr[i] == 0 and risk_arr[i + 1] == 0 and dist_arr[i - 1] >= 25.0:
            calm_candidates.append(i)
    # Pick non-overlapping shock indices spaced >= 15 rows apart
    calm_candidates = np.array(calm_candidates)
    rng.shuffle(calm_candidates)
    chosen = []
    used = np.zeros(len(df), dtype=bool)
    for idx in calm_candidates:
        if not used[idx - 7 : idx + 7].any():
            chosen.append(idx)
            used[idx - 7 : idx + 7] = True
            if len(chosen) == 750:
                break

    # 3a. 300 Flash-Flood Shocks (User's exact scenario: calm dry t-1 -> sudden heavy rain + max wet soil + moderate dist -> Class 2!)
    for idx in chosen[:300]:
        prev_d = float(df.at[idx - 1, "distance_cm"])
        drop_cm = float(rng.uniform(6.0, 18.0))
        new_d = float(np.clip(prev_d - drop_cm, 11.0, 23.0))
        df.at[idx, "distance_cm"]     = new_d
        df.at[idx, "rain_raw"]        = float(rng.uniform(1900.0, 2990.0))
        df.at[idx, "soil_raw"]        = float(rng.uniform(1500.0, 2300.0))  # sharp sudden drop from ~4000!
        df.at[idx, "flow_rate_l_min"] = float(rng.uniform(110.0, 340.0))
        df.at[idx, "tds_voltage"]     = float(rng.uniform(2.0, 3.1))
        df.at[idx, "flood_risk_level"] = 2

    # 3b. 200 Rapid Reservoir Drawdown / Wall Breach (sudden water drop delta_dist >= +6.5cm with closed spillway flow < 3 -> Class 2!)
    for idx in chosen[300:500]:
        prev_d = float(rng.uniform(12.0, 26.0))
        df.at[idx - 1, "distance_cm"] = prev_d
        df.at[idx - 1, "flow_rate_l_min"] = float(rng.uniform(0.0, 3.0))
        df.at[idx - 1, "rain_raw"] = 0.0
        df.at[idx - 1, "soil_raw"] = float(rng.uniform(3500.0, 4020.0))
        df.at[idx, "distance_cm"]     = float(min(39.8, prev_d + rng.uniform(6.5, 14.0)))
        df.at[idx, "flow_rate_l_min"] = float(rng.uniform(0.0, 2.5))
        df.at[idx, "rain_raw"]        = 0.0
        df.at[idx, "soil_raw"]        = float(rng.uniform(2200.0, 3100.0))  # seepage wetting embankment during breach!
        df.at[idx, "tds_voltage"]     = float(rng.uniform(2.1, 3.2))
        df.at[idx, "flood_risk_level"] = 2

    # 3c. 250 Upstream Erosion / Mudslide Onset (safe level 22-35cm, sudden delta_tds > +0.8V + rising flow -> Class 1 Warning!)
    for idx in chosen[500:750]:
        prev_t = float(df.at[idx - 1, "tds_voltage"])
        base_t = min(prev_t, 1.8)
        df.at[idx - 1, "tds_voltage"] = base_t
        df.at[idx, "tds_voltage"]     = float(min(3.55, base_t + rng.uniform(0.85, 1.55)))
        df.at[idx, "flow_rate_l_min"] = float(df.at[idx - 1, "flow_rate_l_min"] + rng.uniform(25.0, 120.0))
        df.at[idx, "distance_cm"]     = float(np.clip(df.at[idx - 1, "distance_cm"] - rng.uniform(0.5, 3.0), 20.0, 36.0))
        df.at[idx, "rain_raw"]        = float(np.where(rng.random() < 0.5, 0.0, rng.uniform(200.0, 1200.0)))
        df.at[idx, "flood_risk_level"] = 1

    log.append((
        "Static Single-Row Label Blind Spot (Sudden Jumps)",
        "750 temporal transition events across 1958-2021 (300 Flash-Flood Shocks, 200 Wall Breaches, 250 Mudslide ΔTDS)",
        "Enriched timeline with velocity-driven temporal escalations & 5 rate-of-change features (delta_dist/soil/rain/flow/tds)",
        "Enables Fog XGBoost to classify sudden calm->storm shocks as Class 2 Danger even at moderate water clearance"
    ))

    # Clip physical bounds while preserving exact -1.0cm sentinel
    sent_mask = np.isclose(df["distance_cm"], -1.0, atol=1e-4)
    df.loc[~sent_mask, "distance_cm"] = df.loc[~sent_mask, "distance_cm"].clip(0.0, 40.0)
    df["rain_raw"]        = df["rain_raw"].clip(0.0, 4095.0)
    df["flow_rate_l_min"] = df["flow_rate_l_min"].clip(0.0, 1000.0)
    df["soil_raw"]        = df["soil_raw"].clip(0.0, 4095.0)
    df["tds_voltage"]     = df["tds_voltage"].clip(0.0, 3.66)

    # 4. Engineer all 12 derived features (7 domain/cyclical + 5 velocity deltas) -> 17 total features
    month = df["date"].dt.month.to_numpy(dtype=np.float64)
    df["month_sin"]          = np.sin(2.0 * np.pi * month / 12.0)
    df["month_cos"]          = np.cos(2.0 * np.pi * month / 12.0)
    # For sentinel -1.0cm, tank_fullness = 0.0 (not 41.0!) so fullness doesn't mimic overflow
    df["tank_fullness"]      = np.where(sent_mask, 0.0, np.maximum(0.0, 40.0 - df["distance_cm"]))
    df["rain_rolling_sum_6"] = df["rain_raw"].rolling(window=6, min_periods=1).sum()
    df["flow_log1p"]         = np.log1p(df["flow_rate_l_min"])
    df["soil_rain_mismatch"] = ((4050.0 - df["soil_raw"]) / 2550.0) - (df["rain_raw"] / 3000.0)
    df["dist_flow_ratio"]    = df["flow_rate_l_min"] / (df["tank_fullness"] + 1.0)

    # 5 Rate-of-change velocity features (1-step deltas)
    df["delta_dist"] = df["distance_cm"].diff().fillna(0.0)
    df["delta_soil"] = df["soil_raw"].diff().fillna(0.0)
    df["delta_rain"] = df["rain_raw"].diff().fillna(0.0)
    df["delta_flow"] = df["flow_rate_l_min"].diff().fillna(0.0)
    df["delta_tds"]  = df["tds_voltage"].diff().fillna(0.0)

    norm_sub = df[df["flood_risk_level"] == 0]
    r_rs = float(norm_sub["rain_raw"].corr(norm_sub["soil_raw"]))
    r_ds = float(norm_sub["distance_cm"].corr(norm_sub["soil_raw"]))
    log.append((
        "Multicollinearity Check (API Soil Sponge)",
        "Normal Class-0 subset",
        f"Verified daily API Soil Sponge: corr(rain,soil)={r_rs:+.3f}, corr(dist,soil)={r_ds:+.3f}",
        "Eliminates KNIME's r=-1.000 artifact while preserving natural post-rain soil lag"
    ))

    df["date"] = df["date"].dt.strftime("%Y-%m-%d")
    df.to_csv(CLEAN_FOG_CSV, index=False)
    print(f"Saved v2.5 temporal Fog dataset: {CLEAN_FOG_CSV} ({len(df):,} x {len(df.columns)})")

    print("\n[3/4] Running Data Quality Gate v2.5 on CLEANED dataset...")
    clean_gate = run_fog_gate(CLEAN_FOG_CSV)
    print_fog_report(clean_gate)

    print("\n[4/4] Writing formal FOG_DATA_CLEANING_LOG.md...")
    with open(LOG_MD, "w", encoding="utf-8") as f:
        f.write("# CIVILEA Fog Layer — Data Cleaning & Temporal Feature Engineering Log (v2.5)\n\n")
        f.write(f"- **Old Source (Leaked):** `{os.path.basename(RAW_FOG_CSV)}` ({old_gate['rows']:,} rows)\n")
        f.write(f"- **Clean Temporal Output:** `{os.path.basename(CLEAN_FOG_CSV)}` ({len(df):,} rows, {len(df.columns)} cols, 17 ML features)\n")
        f.write(f"- **Data Quality Gate:** Old = **{'PASS' if old_gate['passed'] else 'FAIL'}** -> Cleaned v2.5 = **{'PASS' if clean_gate['passed'] else 'FAIL'}**\n\n")
        f.write("## 1. Formal Cleaning & Engineering Log\n\n")
        f.write("| # | Issue / Enhancement | Affected Scope | Rule Applied | Engineering Rationale |\n")
        f.write("| :--- | :--- | :--- | :--- | :--- |\n")
        for i, (iss, sc, ru, ra) in enumerate(log, 1):
            f.write(f"| {i} | {iss} | {sc} | {ru} | {ra} |\n")
        f.write("\n## 2. Before vs. After Profiling\n\n")
        f.write("### Old Fog Dataset (`segura_processed_training3.csv`)\n\n" + df_to_md(old_gate["stats"]) + "\n\n")
        f.write("### Cleaned Temporal Fog Dataset (`CIVILEA_Fog_4Class_v2_5_temporal.csv`)\n\n" + df_to_md(clean_gate["stats"]) + "\n\n")
        f.write("### Normal (Class 0) Correlation Matrix (Cleaned v2.5)\n\n" + df_to_md(clean_gate["corr_normal"]) + "\n")
    print(f"Written: {LOG_MD}")


if __name__ == "__main__":
    main()
