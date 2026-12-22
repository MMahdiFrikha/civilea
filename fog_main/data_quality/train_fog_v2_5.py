"""
CIVILEA Fog Layer v2.5 — 5-Fold Expanding-Window TimeSeriesSplit & 1,000-Scenario Diverse Stress Test
Runs directly inside Raspberry Pi ~/civilea_fog/venv.

1. Evaluates 17-feature Temporal XGBoost across 5 Expanding-Window TimeSeriesSplit folds
   (Tr1->Te1 .. Tr5->Te5, zero SMOTE, fold-internal balanced sample weights).
2. Compares against OLD v2.2 (leaked KNIME SMOTE, 5 raw) and v2.4 (12 static features) on a
   GENUINELY DIVERSE 1,000-Scenario Temporal Stress Test (25 structurally distinct archetypes x 40
   varied multi-step trajectories each, simulating realistic 6-step histories for deltas & rolling sums).
3. Exports production model: ~/civilea_fog/fog_gatekeeper_xgboost_v2_5.json
"""
import math
import os
import time
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import accuracy_score, f1_score, confusion_matrix, classification_report
from sklearn.model_selection import TimeSeriesSplit
from sklearn.utils.class_weight import compute_sample_weight

CLEAN_CSV = os.path.expanduser("~/civilea_fog/CIVILEA_Fog_4Class_v2_5_temporal.csv")
OLD_V22_MODEL = os.path.expanduser("~/civilea_fog/fog_gatekeeper_xgboost.json")
OLD_V24_MODEL = os.path.expanduser("~/civilea_fog/fog_gatekeeper_xgboost_v2_3.json")
OUT_V25_MODEL = os.path.expanduser("~/civilea_fog/fog_gatekeeper_xgboost_v2_5.json")

RAW_5 = ["distance_cm", "rain_raw", "flow_rate_l_min", "soil_raw", "tds_voltage"]
FEAT_12 = RAW_5 + [
    "month_sin", "month_cos", "tank_fullness", "rain_rolling_sum_6",
    "flow_log1p", "soil_rain_mismatch", "dist_flow_ratio",
]
FEAT_17 = FEAT_12 + ["delta_dist", "delta_soil", "delta_rain", "delta_flow", "delta_tds"]


def seq_to_features(seq_6x5: np.ndarray, month: int) -> dict:
    """
    Convert a realistic 6-step trajectory [t-5 .. t] of (dist, rain, flow, soil, tds)
    into the exact 17 live features computed by fog_engine.py at step t.
    """
    cur = seq_6x5[-1]
    prv = seq_6x5[-2]
    d, r, fl, s, t = float(cur[0]), float(cur[1]), float(cur[2]), float(cur[3]), float(cur[4])
    pd_, pr, pfl, ps, pt = float(prv[0]), float(prv[1]), float(prv[2]), float(prv[3]), float(prv[4])
    is_sent = abs(d - (-1.0)) < 1e-4
    tf = 0.0 if is_sent else max(0.0, 40.0 - d)
    rain_sum6 = float(np.sum(np.maximum(0.0, seq_6x5[:, 1])))
    return {
        "distance_cm": d,
        "rain_raw": r,
        "flow_rate_l_min": fl,
        "soil_raw": s,
        "tds_voltage": t,
        "month_sin": math.sin(2.0 * math.pi * month / 12.0),
        "month_cos": math.cos(2.0 * math.pi * month / 12.0),
        "tank_fullness": tf,
        "rain_rolling_sum_6": rain_sum6,
        "flow_log1p": math.log1p(max(0.0, fl)),
        "soil_rain_mismatch": ((4050.0 - s) / 2550.0) - (r / 3000.0),
        "dist_flow_ratio": fl / (tf + 1.0),
        "delta_dist": d - pd_,
        "delta_soil": s - ps,
        "delta_rain": r - pr,
        "delta_flow": fl - pfl,
        "delta_tds": t - pt,
    }


def make_traj(start5, end5, rng, noise=(0.15, 5.0, 0.4, 15.0, 0.03), jump_last=None):
    """Build a smooth 6-step physical trajectory, optionally applying a sudden final-step transition."""
    s = np.array(start5, dtype=np.float64)
    e = np.array(end5, dtype=np.float64)
    seq = np.linspace(s, e, 6)
    for c, sig in enumerate(noise):
        if sig > 0:
            seq[:, c] += rng.normal(0.0, sig, 6)
    seq[:, 0] = np.clip(seq[:, 0], 0.0, 40.0)
    seq[:, 1] = np.clip(seq[:, 1], 0.0, 4095.0)
    seq[:, 2] = np.clip(seq[:, 2], 0.0, 1000.0)
    seq[:, 3] = np.clip(seq[:, 3], 0.0, 4095.0)
    seq[:, 4] = np.clip(seq[:, 4], 0.0, 3.65)
    # Keep dry rain exact zero when both endpoints are 0
    if start5[1] == 0 and end5[1] == 0:
        seq[:, 1] = 0.0
    if jump_last is not None:
        seq[-1] = np.array(jump_last, dtype=np.float64)
    return seq


def build_1000_diverse_fog_scenarios(seed: int = 20261222):
    """
    25 structurally distinct hydrological & hardware fault archetypes x 40 scenarios each = 1,000 cases.
    Covers all 4 classes (250 per class) with wide seasonal, hydrological, and sequential diversity.
    """
    rng = np.random.default_rng(seed)
    cases = []

    def add(arch, truth, seq, month):
        cases.append((arch, truth, seq_to_features(seq, month)))

    # =====================================================================
    # CLASS 0 — SAFE (6 distinct archetypes, 250 total: 42*4 + 41*2)
    # =====================================================================
    for i in range(42):  # 1. Calm Summer Drought
        d = rng.uniform(33.0, 39.8); fl = rng.uniform(0.0, 8.0); s = rng.uniform(3850, 4080); t = rng.uniform(1.4, 2.1)
        add("C0-01 Calm Summer Drought", 0, make_traj([d, 0, fl, s, t], [min(40, d+0.3), 0, fl, min(4095, s+15), t], rng), int(rng.choice([6,7,8])))
    for i in range(42):  # 2. Calm Winter Baseline
        d = rng.uniform(22.0, 34.0); fl = rng.uniform(8.0, 45.0); s = rng.uniform(3500, 3950); t = rng.uniform(1.5, 2.2)
        add("C0-02 Calm Winter Baseline", 0, make_traj([d, 0, fl, s, t], [d+rng.uniform(-0.4, 0.4), 0, fl+rng.uniform(-2,2), s, t], rng), int(rng.choice([12,1,2])))
    for i in range(42):  # 3. Post-Rain Soil Lag (Slow Drying, rain=0)
        d = rng.uniform(28.0, 38.5); s0 = rng.uniform(2900, 3600); s1 = min(4020, s0 + rng.uniform(80, 260))
        add("C0-03 Post-Rain Soil Lag (Drying)", 0, make_traj([d, 0, rng.uniform(2,25), s0, rng.uniform(1.5,2.2)], [d+0.2, 0, rng.uniform(1,20), s1, rng.uniform(1.5,2.1)], rng), int(rng.integers(1,13)))
    for i in range(42):  # 4. Post-Storm Normal Recession (level slowly rising back to safe)
        d0 = rng.uniform(22.0, 30.0); d1 = min(38.0, d0 + rng.uniform(1.0, 3.2))
        fl0 = rng.uniform(40.0, 95.0); fl1 = max(5.0, fl0 - rng.uniform(15, 40))
        add("C0-04 Post-Storm Recession", 0, make_traj([d0, 0, fl0, rng.uniform(2700,3300), rng.uniform(1.7,2.3)], [d1, 0, fl1, rng.uniform(3100,3650), rng.uniform(1.6,2.1)], rng), int(rng.integers(1,13)))
    for i in range(41):  # 5. Controlled Irrigation Release (moderate flow, calm gentle drop)
        d0 = rng.uniform(24.0, 35.0); fl = rng.uniform(25.0, 85.0)
        add("C0-05 Controlled Irrigation Release", 0, make_traj([d0, 0, fl, rng.uniform(3650,4020), rng.uniform(1.5,2.1)], [min(39.5, d0+rng.uniform(0.5,2.2)), 0, fl, rng.uniform(3700,4040), rng.uniform(1.5,2.1)], rng), int(rng.choice([4,5,6,9])))
    for i in range(41):  # 6. Light Passing Drizzle on Dry Basin
        d = rng.uniform(30.0, 39.0); r = rng.uniform(150.0, 950.0)
        add("C0-06 Brief Passing Drizzle", 0, make_traj([d, 0, rng.uniform(1,18), rng.uniform(3900,4060), rng.uniform(1.5,2.0)], [d-0.2, r, rng.uniform(2,22), rng.uniform(3550,3880), rng.uniform(1.5,2.1)], rng), int(rng.integers(1,13)))

    # =====================================================================
    # CLASS 1 — WARNING (6 distinct archetypes, 250 total: 42*4 + 41*2)
    # =====================================================================
    for i in range(42):  # 7. Steady Moderate Storm (Segura rain >= 2050, moderate dist)
        d0 = rng.uniform(16.0, 26.0); d1 = max(12.0, d0 - rng.uniform(1.0, 3.0))
        r = rng.uniform(2050.0, 2750.0); fl = rng.uniform(90.0, 210.0)
        add("C1-07 Steady Moderate Storm", 1, make_traj([d0, r*0.8, fl*0.8, rng.uniform(2500,3100), rng.uniform(1.8,2.4)], [d1, r, fl, rng.uniform(2100,2750), rng.uniform(1.9,2.5)], rng), int(rng.choice([10,11,12,1,2,3])))
    for i in range(42):  # 8. Sustained Cumulative 6-Step Rain Runoff
        d0 = rng.uniform(18.0, 25.0); d1 = max(12.5, d0 - rng.uniform(2.0, 4.0))
        r0 = rng.uniform(2020.0, 2400.0); r1 = rng.uniform(2150.0, 2650.0)
        add("C1-08 Cumulative 6-Step Runoff", 1, make_traj([d0, r0, rng.uniform(70,150), rng.uniform(2400,2900), rng.uniform(1.9,2.3)], [d1, r1, rng.uniform(120,220), rng.uniform(1950,2450), rng.uniform(2.0,2.5)], rng), int(rng.choice([11,12,1,2])))
    for i in range(42):  # 9. Upstream Erosion / Mudslide Onset (Safe Dist, sharp ΔTDS > +0.9V)
        d0 = rng.uniform(24.0, 34.0); t0 = rng.uniform(1.2, 1.75); t1 = min(3.5, t0 + rng.uniform(0.95, 1.50))
        fl0 = rng.uniform(5.0, 35.0); fl1 = fl0 + rng.uniform(40.0, 110.0)
        seq = make_traj([d0, 0, fl0, rng.uniform(3500,3950), t0], [d0-0.5, 0, fl0+5, rng.uniform(3450,3900), t0+0.05], rng)
        seq[-1] = [d0 - rng.uniform(1.0, 2.5), rng.uniform(0, 800), fl1, rng.uniform(3200, 3750), t1]
        add("C1-09 Upstream Mudslide (dTDS Spike)", 1, seq, int(rng.integers(1,13)))
    for i in range(42):  # 10. Pre-Saturated Embankment + Fresh Rain
        d0 = rng.uniform(15.0, 24.0); r1 = rng.uniform(2100.0, 2800.0)
        add("C1-10 Saturated Soil + Fresh Rain", 1, make_traj([d0, rng.uniform(1800,2200), rng.uniform(80,160), rng.uniform(2000,2400), rng.uniform(1.9,2.3)], [max(12.0, d0-2.0), r1, rng.uniform(110,210), rng.uniform(1750,2200), rng.uniform(2.0,2.5)], rng), int(rng.choice([1,2,3,11,12])))
    for i in range(41):  # 11. High-Water Warning Plateau (11-15cm + wet weather)
        d = rng.uniform(11.5, 15.0); r = rng.uniform(2050.0, 2600.0); fl = rng.uniform(100.0, 220.0)
        add("C1-11 Elevated Reservoir Warning", 1, make_traj([d+0.8, r*0.9, fl*0.9, rng.uniform(2200,2600), rng.uniform(1.9,2.4)], [d, r, fl, rng.uniform(2000,2450), rng.uniform(2.0,2.5)], rng), int(rng.integers(1,13)))
    for i in range(41):  # 12. High-Inflow Storm Approaching Warning Band
        d0 = rng.uniform(17.0, 28.0); fl0 = rng.uniform(150.0, 230.0); fl1 = rng.uniform(240.0, 320.0)
        add("C1-12 High-Inflow Storm Ramp", 1, make_traj([d0, rng.uniform(2020,2300), fl0, rng.uniform(2300,2800), rng.uniform(2.0,2.4)], [max(13.0, d0-2.5), rng.uniform(2200,2850), fl1, rng.uniform(1900,2400), rng.uniform(2.2,2.7)], rng), int(rng.choice([2,3,4,10,11])))

    # =====================================================================
    # CLASS 2 — DANGER (7 distinct archetypes, 250 total: 36*5 + 35*2)
    # =====================================================================
    for i in range(36):  # 13. USER'S EXACT SCENARIO: Flash-Flood Shock (Calm Dry -> Sudden Max Rain + Max Wet Soil + Moderate Dist!)
        d0 = rng.uniform(28.0, 38.0); d1 = rng.uniform(13.0, 21.0)
        seq = make_traj([d0, 0, rng.uniform(0,10), rng.uniform(3850,4060), rng.uniform(1.4,1.8)],
                        [d0-0.2, 0, rng.uniform(0,12), rng.uniform(3850,4050), rng.uniform(1.4,1.8)], rng)
        seq[-1] = [d1, rng.uniform(2100, 2980), rng.uniform(140, 320), rng.uniform(1520, 2180), rng.uniform(2.1, 3.0)]
        add("C2-13 Flash-Flood Shock (Calm->Storm)", 2, seq, int(rng.integers(1,13)))
    for i in range(36):  # 14. Extreme Reservoir Overtopping (dist 4-9.5cm + torrential rain + high flow)
        d0 = rng.uniform(9.5, 13.0); d1 = rng.uniform(4.0, 9.2)
        add("C2-14 Extreme Overtopping Flood", 2, make_traj([d0, rng.uniform(2200,2700), rng.uniform(260,420), rng.uniform(1800,2200), rng.uniform(2.3,2.8)],
                                                           [d1, rng.uniform(2400,2990), rng.uniform(320,580), rng.uniform(1500,1950), rng.uniform(2.5,3.2)], rng), int(rng.choice([10,11,12,1,2])))
    for i in range(36):  # 15. Rapid Reservoir Drawdown / Structural Wall Breach (delta_dist > +7cm, closed gate flow < 2)
        d0 = rng.uniform(13.0, 24.0); d1 = min(39.0, d0 + rng.uniform(7.5, 13.5))
        seq = make_traj([d0, 0, rng.uniform(0,2), rng.uniform(3600,4000), rng.uniform(1.5,1.9)],
                        [d0, 0, rng.uniform(0,2), rng.uniform(3550,3980), rng.uniform(1.5,1.9)], rng)
        seq[-1] = [d1, 0.0, rng.uniform(0.0, 2.0), rng.uniform(2250, 3000), rng.uniform(2.2, 3.1)]
        add("C2-15 Rapid Drawdown / Wall Breach", 2, seq, int(rng.integers(1,13)))
    for i in range(36):  # 16. Compound Flash-Flood + Debris Mudslide
        d0 = rng.uniform(25.0, 34.0); d1 = rng.uniform(12.0, 19.0)
        seq = make_traj([d0, 0, rng.uniform(5,20), rng.uniform(3700,4000), rng.uniform(1.4,1.8)],
                        [d0-0.5, 100, rng.uniform(10,30), rng.uniform(3600,3950), rng.uniform(1.5,1.9)], rng)
        seq[-1] = [d1, rng.uniform(2350, 2990), rng.uniform(220, 420), rng.uniform(1500, 2050), rng.uniform(2.6, 3.4)]
        add("C2-16 Compound Flash + Debris Surge", 2, seq, int(rng.choice([9,10,11,3,4])))
    for i in range(36):  # 17. Multi-Day Storm Breach (< 9.5cm after sustained heavy rain)
        d0 = rng.uniform(11.0, 14.0); d1 = rng.uniform(5.0, 9.4)
        add("C2-17 Multi-Day Storm Culmination", 2, make_traj([d0, rng.uniform(2100,2600), rng.uniform(200,340), rng.uniform(1800,2200), rng.uniform(2.2,2.6)],
                                                            [d1, rng.uniform(2300,2950), rng.uniform(280,480), rng.uniform(1550,1900), rng.uniform(2.4,3.0)], rng), int(rng.choice([11,12,1,2])))
    for i in range(35):  # 18. Spillway Full-Basin Surge (critical dist 5-9.5cm + 350-620 L/min)
        d0 = rng.uniform(10.0, 12.5); d1 = rng.uniform(5.0, 9.2)
        add("C2-18 Full-Basin Spillway Surge", 2, make_traj([d0, rng.uniform(2100,2500), rng.uniform(320,460), rng.uniform(1700,2100), rng.uniform(2.3,2.9)],
                                                          [d1, rng.uniform(2200,2900), rng.uniform(380,620), rng.uniform(1500,1900), rng.uniform(2.6,3.3)], rng), int(rng.integers(1,13)))
    for i in range(35):  # 19. Second-Wave Cloudburst on Already-Elevated Dam
        d0 = rng.uniform(18.0, 25.0); d1 = rng.uniform(11.5, 16.5)
        seq = make_traj([d0, 200, rng.uniform(40,90), rng.uniform(3200,3600), rng.uniform(1.7,2.1)],
                        [d0, 100, rng.uniform(35,80), rng.uniform(3300,3650), rng.uniform(1.7,2.0)], rng)
        seq[-1] = [d1, rng.uniform(2300, 2980), rng.uniform(200, 360), rng.uniform(1550, 2100), rng.uniform(2.3, 3.1)]
        add("C2-19 Double-Peak Cloudburst Shock", 2, seq, int(rng.choice([10,11,12,2,3])))

    # =====================================================================
    # CLASS 3 — HARDWARE FAULT (6 distinct archetypes, 250 total: 42*4 + 41*2)
    # =====================================================================
    for i in range(42):  # 20. Ultrasonic Ghost Echo / Teleport (37cm -> 1-4cm dry calm)
        d0 = rng.uniform(34.0, 39.5)
        seq = make_traj([d0, 0, 0, rng.uniform(3900,4060), rng.uniform(1.5,2.0)], [d0, 0, 0, rng.uniform(3900,4060), rng.uniform(1.5,2.0)], rng)
        seq[-1] = [rng.uniform(0.6, 4.2), 0.0, 0.0, rng.uniform(3900, 4070), rng.uniform(1.5, 2.0)]
        add("C3-20 Ultrasonic Ghost Teleport", 3, seq, int(rng.integers(1,13)))
    for i in range(42):  # 21. ESP32 Ultrasonic Timeout Sentinel (-1.0cm exact!)
        d0 = rng.uniform(25.0, 39.0)
        seq = make_traj([d0, 0, rng.uniform(0,15), rng.uniform(3400,4050), rng.uniform(1.4,2.1)], [d0, 0, rng.uniform(0,15), rng.uniform(3400,4050), rng.uniform(1.4,2.1)], rng)
        seq[-1] = [-1.0, float(rng.choice([0.0, 0.0, 400.0])), rng.uniform(0, 25), rng.uniform(3000, 4080), rng.uniform(1.2, 2.2)]
        add("C3-21 ESP32 Ultrasonic Timeout (-1cm)", 3, seq, int(rng.integers(1,13)))
    for i in range(42):  # 22. Dead Ultrasonic 0.0cm + Open Soil + Zero TDS
        d0 = rng.uniform(30.0, 39.0)
        seq = make_traj([d0, 0, 0, rng.uniform(3800,4050), rng.uniform(1.5,2.0)], [d0, 0, 0, rng.uniform(3850,4050), rng.uniform(1.5,2.0)], rng)
        seq[-1] = [0.0, 0.0, 0.0, rng.uniform(4080, 4095), 0.0]
        add("C3-22 Dead Ultrasonic (0.0cm) / Power Loss", 3, seq, int(rng.integers(1,13)))
    for i in range(42):  # 23. Flowmeter False Trigger (260-630 L/min on empty dry tank)
        d0 = rng.uniform(36.5, 39.8)
        seq = make_traj([d0, 0, 0, rng.uniform(3800,4040), rng.uniform(1.5,2.0)], [d0, 0, 0, rng.uniform(3800,4040), rng.uniform(1.5,2.0)], rng)
        seq[-1] = [d0, 0.0, rng.uniform(260, 630), rng.uniform(3780, 4040), rng.uniform(1.5, 2.1)]
        add("C3-23 Flowmeter False Trigger (Dry)", 3, seq, int(rng.integers(1,13)))
    for i in range(41):  # 24. Clogged Rain Gauge (Full storm readings, rain stuck at 0)
        d0 = rng.uniform(10.0, 14.0)
        seq = make_traj([d0, 0, rng.uniform(220,350), rng.uniform(1200,1750), rng.uniform(2.1,2.6)],
                        [rng.uniform(5.5, 11.5), 0, rng.uniform(250, 480), rng.uniform(950, 1700), rng.uniform(2.2, 2.8)], rng)
        add("C3-24 Clogged Rain Gauge (Storm rain=0)", 3, seq, int(rng.choice([10,11,12,1,2])))
    for i in range(41):  # 25. Shorted Soil Probe (0-230 ADC) OR Disconnected TDS (0.000V)
        d0 = rng.uniform(33.0, 39.5)
        seq = make_traj([d0, 0, 0, rng.uniform(3800,4040), rng.uniform(1.4,2.0)], [d0, 0, 0, rng.uniform(3800,4040), rng.uniform(1.4,2.0)], rng)
        if i % 2 == 0:
            seq[-1] = [d0, 0.0, 0.0, rng.uniform(5.0, 230.0), rng.uniform(1.4, 2.0)]
        else:
            seq[-1] = [d0, 0.0, rng.uniform(0, 10), rng.uniform(3700, 4050), 0.0]
        add("C3-25 Shorted Soil / Disconnected TDS", 3, seq, int(rng.integers(1,13)))

    return cases


def main():
    print("[1/4] Loading v2.5 Temporal Fog Dataset...")
    df = pd.read_csv(CLEAN_CSV)
    X_all = df[FEAT_17]
    y_all = df["flood_risk_level"].to_numpy()
    print(f"  Shape: {df.shape} | Classes: {df['flood_risk_level'].value_counts().sort_index().to_dict()}")

    # ------------------------------------------------------------------
    # STEP 2: 5-FOLD EXPANDING-WINDOW TIME SERIES SPLIT (USER SCREENSHOT)
    # ------------------------------------------------------------------
    print("\n[2/4] 5-Fold Expanding-Window TimeSeriesSplit (Tr1->Te1 .. Tr5->Te5, ZERO SMOTE):")
    tscv = TimeSeriesSplit(n_splits=5)
    fold_metrics = []
    for fold, (tr_idx, te_idx) in enumerate(tscv.split(X_all), 1):
        X_tr, y_tr = X_all.iloc[tr_idx], y_all[tr_idx]
        X_te, y_te = X_all.iloc[te_idx], y_all[te_idx]
        sw = compute_sample_weight("balanced", y_tr)
        m = xgb.XGBClassifier(
            objective="multi:softmax", num_class=4, max_depth=6, n_estimators=220,
            learning_rate=0.08, subsample=0.85, colsample_bytree=0.85,
            random_state=42, eval_metric="mlogloss", n_jobs=4,
        )
        m.fit(X_tr, y_tr, sample_weight=sw)
        yp = m.predict(X_te)
        acc = accuracy_score(y_te, yp)
        mf1 = f1_score(y_te, yp, average="macro")
        c2f1 = f1_score((y_te == 2).astype(int), (yp == 2).astype(int))
        c3f1 = f1_score((y_te == 3).astype(int), (yp == 3).astype(int))
        fold_metrics.append((acc, mf1, c2f1, c3f1))
        d_tr = f"{df['date'].iloc[tr_idx[0]]}..{df['date'].iloc[tr_idx[-1]]}"
        d_te = f"{df['date'].iloc[te_idx[0]]}..{df['date'].iloc[te_idx[-1]]}"
        print(f"  Fold {fold} | Tr({len(tr_idx):5d}: {d_tr}) -> Te({len(te_idx):4d}: {d_te}) | "
              f"Acc={acc:.2%} MacroF1={mf1:.2%} C2={c2f1:.2%} C3={c3f1:.2%}")

    fm = np.array(fold_metrics)
    print(f"  -------------------------------------------------------------------------------------")
    print(f"  5-Fold Mean +/- Std | Acc={fm[:,0].mean():.2%} +/- {fm[:,0].std():.2%} | "
          f"MacroF1={fm[:,1].mean():.2%} +/- {fm[:,1].std():.2%} | "
          f"C2={fm[:,2].mean():.2%} +/- {fm[:,2].std():.2%} | C3={fm[:,3].mean():.2%} +/- {fm[:,3].std():.2%}")

    # ------------------------------------------------------------------
    # STEP 3: TRAIN FINAL PRODUCTION MODEL ON FULL CLEAN TIMELINE
    # ------------------------------------------------------------------
    print("\n[3/4] Training final production Fog v2.5 model (17 features) & measuring Pi latency...")
    sw_all = compute_sample_weight("balanced", y_all)
    prod_model = xgb.XGBClassifier(
        objective="multi:softmax", num_class=4, max_depth=6, n_estimators=220,
        learning_rate=0.08, subsample=0.85, colsample_bytree=0.85,
        random_state=42, eval_metric="mlogloss", n_jobs=4,
    )
    prod_model.fit(X_all, y_all, sample_weight=sw_all)
    prod_model.save_model(OUT_V25_MODEL)

    row1 = X_all.iloc[[100]]
    lats = []
    for _ in range(100):
        t0 = time.perf_counter()
        prod_model.predict(row1)
        lats.append((time.perf_counter() - t0) * 1000.0)
    print(f"  Saved: {OUT_V25_MODEL} | Pi Latency: avg={np.mean(lats):.2f}ms, p95={np.percentile(lats, 95):.2f}ms")
    imp = sorted(zip(FEAT_17, prod_model.feature_importances_), key=lambda x: -x[1])
    print("  Top 10 Feature Importances:", [(k, round(float(v), 4)) for k, v in imp[:10]])

    # ------------------------------------------------------------------
    # STEP 4: 1,000-SCENARIO DIVERSE STRESS TEST (v2.2 vs v2.4 vs v2.5)
    # ------------------------------------------------------------------
    print("\n[4/4] Running 1,000-Scenario Diverse Temporal & Hardware Stress Test (25 Archetypes)...")
    cases = build_1000_diverse_fog_scenarios()
    df_test = pd.DataFrame([c[2] for c in cases])
    y_true = np.array([c[1] for c in cases])
    archs = [c[0] for c in cases]

    models_to_eval = []
    if os.path.exists(OLD_V22_MODEL):
        m22 = xgb.XGBClassifier(); m22.load_model(OLD_V22_MODEL)
        models_to_eval.append(("OLD v2.2 (Leaked SMOTE, 5 raw)", m22, RAW_5))
    if os.path.exists(OLD_V24_MODEL):
        m24 = xgb.XGBClassifier(); m24.load_model(OLD_V24_MODEL)
        models_to_eval.append(("v2.4 (Clean Static, 12 feat)", m24, FEAT_12))
    models_to_eval.append(("v2.5 (Temporal Delta, 17 feat)", prod_model, FEAT_17))

    preds = {}
    for name, mdl, cols in models_to_eval:
        yp = mdl.predict(df_test[cols])
        preds[name] = yp
        acc = accuracy_score(y_true, yp)
        mf1 = f1_score(y_true, yp, average="macro")
        print(f"  {name:34s} | Acc={acc:.2%} | Macro-F1={mf1:.2%}")

    print("\n  Per-Archetype Breakdown (40 cases each): OLD v2.2 -> v2.4 -> v2.5")
    unique_archs = list(dict.fromkeys(archs))
    for a in unique_archs:
        idx = [i for i, x in enumerate(archs) if x == a]
        yt = y_true[idx]
        scores = []
        for name, _, _ in models_to_eval:
            ok = int(np.sum(preds[name][idx] == yt))
            scores.append(f"{ok:2d}/{len(idx)}")
        print(f"    {a:42s} | " + " -> ".join(scores))

    print("\n  v2.5 Confusion Matrix (1,000 Diverse Scenarios):")
    print(confusion_matrix(y_true, preds["v2.5 (Temporal Delta, 17 feat)"]))


if __name__ == "__main__":
    main()
