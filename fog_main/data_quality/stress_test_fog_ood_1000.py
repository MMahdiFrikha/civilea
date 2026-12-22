"""
CIVILEA Fog Layer v2.5 — Brutally Honest 1,000-Case Out-of-Distribution (OOD) & Adversarial Stress Test
Tests 10 genuinely unseen, variable-longevity (3 to 60 steps), multi-stage, contradictory, and
real-hardware-shifted scenario families designed to EXPOSE real blind spots in Fog v2.5!
"""
import math
import os
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import accuracy_score, f1_score, confusion_matrix

MODEL_PATH = os.path.expanduser("~/civilea_fog/fog_gatekeeper_xgboost_v2_5.json")
FEAT_17 = [
    "distance_cm", "rain_raw", "flow_rate_l_min", "soil_raw", "tds_voltage",
    "month_sin", "month_cos", "tank_fullness", "rain_rolling_sum_6",
    "flow_log1p", "soil_rain_mismatch", "dist_flow_ratio",
    "delta_dist", "delta_soil", "delta_rain", "delta_flow", "delta_tds",
]


def eval_last_step(seq_nx5: np.ndarray, month: int) -> dict:
    """Compute exact live 17 features at the final step of an arbitrary-length sequence (3..60 steps)."""
    cur = seq_nx5[-1]
    prv = seq_nx5[-2]
    d, r, fl, s, t = float(cur[0]), float(cur[1]), float(cur[2]), float(cur[3]), float(cur[4])
    pd_, pr, pfl, ps, pt = float(prv[0]), float(prv[1]), float(prv[2]), float(prv[3]), float(prv[4])
    is_sent = abs(d - (-1.0)) < 1e-4
    tf = 0.0 if is_sent else max(0.0, 40.0 - d)
    win6 = seq_nx5[-6:] if len(seq_nx5) >= 6 else seq_nx5
    rain_sum6 = float(np.sum(np.maximum(0.0, win6[:, 1])))
    return {
        "distance_cm": d, "rain_raw": r, "flow_rate_l_min": fl, "soil_raw": s, "tds_voltage": t,
        "month_sin": math.sin(2.0 * math.pi * month / 12.0),
        "month_cos": math.cos(2.0 * math.pi * month / 12.0),
        "tank_fullness": tf,
        "rain_rolling_sum_6": rain_sum6,
        "flow_log1p": math.log1p(max(0.0, fl)),
        "soil_rain_mismatch": ((4050.0 - s) / 2550.0) - (r / 3000.0),
        "dist_flow_ratio": fl / (tf + 1.0),
        "delta_dist": d - pd_, "delta_soil": s - ps, "delta_rain": r - pr,
        "delta_flow": fl - pfl, "delta_tds": t - pt,
    }


def build_1000_ood_stress_cases(seed: int = 9999):
    rng = np.random.default_rng(seed)
    cases = []

    def add(fam, truth, seq, month):
        cases.append((fam, truth, eval_last_step(np.asarray(seq, dtype=np.float64), month)))

    # ------------------------------------------------------------------
    # A. Variable-Longevity Gradual Multi-Stage Storms (20-60 steps, tiny 1-step delta!) -> Class 2 (50) & Class 1 (50)
    # ------------------------------------------------------------------
    for i in range(100):
        L = int(rng.integers(20, 61))
        m = int(rng.choice([10, 11, 12, 1, 2, 3]))
        if i < 50:  # Slow 40-step creep down to critical 6-9.5cm (tiny delta_dist ~ -0.35cm/step!)
            d_end = rng.uniform(5.5, 9.4)
            d_seq = np.linspace(rng.uniform(22.0, 32.0), d_end, L) + rng.normal(0, 0.15, L)
            r_seq = np.linspace(rng.uniform(400, 900), rng.uniform(1600, 2350), L) + rng.normal(0, 40, L)
            fl_seq = np.linspace(rng.uniform(20, 60), rng.uniform(180, 340), L) + rng.normal(0, 5, L)
            s_seq = np.linspace(rng.uniform(3300, 3800), rng.uniform(1650, 2150), L) + rng.normal(0, 25, L)
            t_seq = np.linspace(rng.uniform(1.6, 1.9), rng.uniform(2.2, 2.7), L) + rng.normal(0, 0.04, L)
            add("A1. Long Slow-Creep Flood (20-60 steps, tiny dDist)", 2, np.column_stack([np.clip(d_seq,0,40), np.clip(r_seq,0,4095), np.clip(fl_seq,0,1000), np.clip(s_seq,0,4095), np.clip(t_seq,0,3.6)]), m)
        else:       # Slow 30-step moderate build to 13-18cm warning (rain 1650-2100)
            d_seq = np.linspace(rng.uniform(28.0, 36.0), rng.uniform(13.0, 18.0), L) + rng.normal(0, 0.15, L)
            r_seq = np.linspace(rng.uniform(100, 400), rng.uniform(1700, 2250), L) + rng.normal(0, 40, L)
            fl_seq = np.linspace(rng.uniform(5, 25), rng.uniform(90, 190), L) + rng.normal(0, 4, L)
            s_seq = np.linspace(rng.uniform(3600, 4000), rng.uniform(2100, 2650), L) + rng.normal(0, 25, L)
            t_seq = np.linspace(rng.uniform(1.5, 1.8), rng.uniform(1.9, 2.3), L) + rng.normal(0, 0.04, L)
            add("A2. Long Slow-Build Warning (20-60 steps)", 1, np.column_stack([np.clip(d_seq,0,40), np.clip(r_seq,0,4095), np.clip(fl_seq,0,1000), np.clip(s_seq,0,4095), np.clip(t_seq,0,3.6)]), m)

    # ------------------------------------------------------------------
    # B. Ambiguous Threshold Boundary Cases (right around decision seams)
    # ------------------------------------------------------------------
    for i in range(100):
        L = int(rng.integers(5, 15))
        m = int(rng.integers(1, 13))
        if i < 50:  # Borderline Class 1 (rain 1850-2050, dist 11.5-16cm)
            d = rng.uniform(11.5, 16.0); r = rng.uniform(1850, 2080); fl = rng.uniform(80, 160); s = rng.uniform(2300, 2800); t = rng.uniform(1.8, 2.3)
            seq = np.tile([d+0.5, r-80, fl-10, s+80, t], (L, 1))
            seq[-1] = [d, r, fl, s, t]
            add("B1. Borderline Rain/Dist Warning (1850-2080)", 1, seq, m)
        else:       # Borderline Class 2 (dist 9.5-10.8cm + heavy rain 2100-2500 + flow 240-340)
            d = rng.uniform(9.5, 10.8); r = rng.uniform(2100, 2500); fl = rng.uniform(240, 340); s = rng.uniform(1750, 2100); t = rng.uniform(2.2, 2.7)
            seq = np.tile([d+1.2, r-150, fl-30, s+120, t-0.1], (L, 1))
            seq[-1] = [d, r, fl, s, t]
            add("B2. Borderline Overtop Danger (9.5-10.8cm)", 2, seq, m)

    # ------------------------------------------------------------------
    # C. Real Beni M'Tir Prototype Calibration Shift (Low Tap-Water TDS 0.7-1.45V, small flow 0-25 L/m)
    # ------------------------------------------------------------------
    for i in range(100):
        L = int(rng.integers(6, 18))
        m = int(rng.integers(1, 13))
        if i < 50:  # Real dry/calm prototype readings (TDS 0.75-1.45V, Dist 25-39cm, Flow 0-12 L/m)
            d = rng.uniform(25.0, 39.0); fl = rng.uniform(0.0, 12.0); s = rng.uniform(3400, 4050); t = rng.uniform(0.75, 1.45)
            seq = np.column_stack([rng.normal(d, 0.3, L), np.zeros(L), np.clip(rng.normal(fl, 0.5, L), 0, 50), rng.normal(s, 20, L), rng.normal(t, 0.03, L)])
            add("C1. Beni M'Tir Live Calm (Low TDS 0.75-1.45V)", 0, seq, m)
        else:       # Real prototype storm fill (TDS 1.1-1.6V, Dist 15->8cm, Rain 1900-2600, Flow 15-45 L/m)
            d_seq = np.linspace(rng.uniform(16, 24), rng.uniform(5.5, 9.2), L)
            r_seq = np.linspace(rng.uniform(1500, 2000), rng.uniform(2100, 2600), L)
            fl_seq = np.linspace(rng.uniform(5, 15), rng.uniform(15, 45), L)
            s_seq = np.linspace(rng.uniform(3200, 3800), rng.uniform(2250, 2700), L)
            t_seq = np.linspace(rng.uniform(1.0, 1.3), rng.uniform(1.3, 1.65), L)
            add("C2. Beni M'Tir Live Storm (Low Flow & Low TDS)", 2, np.column_stack([d_seq, r_seq, fl_seq, s_seq, t_seq]), m)

    # ------------------------------------------------------------------
    # D. Multi-Stage Whipsaw Sequences (Storm -> Lull -> Resurgence OR Storm -> Sudden Clear)
    # ------------------------------------------------------------------
    for i in range(100):
        m = int(rng.choice([10, 11, 12, 1, 2, 4]))
        if i < 50:  # Storm -> Sudden Clear (rain drops to 0, water receding safely at 22-30cm, rain_sum6 STILL HUGE!) -> Class 0
            s1 = np.tile([22.0, rng.uniform(2100, 2600), 140.0, 2300.0, 2.0], (5, 1))
            s2 = np.array([[24.5, 0.0, 45.0, 2550.0, 1.85], [26.8, 0.0, 25.0, 2850.0, 1.75]])
            add("D1. Storm->Clear Recovery (High rain_sum6, Safe now)", 0, np.vstack([s1, s2]), m)
        else:       # 25-step Drought -> 3-step Micro-Burst (short duration! rain_sum6 still moderate) -> Class 2
            s_dry = np.tile([rng.uniform(30, 37), 0.0, 2.0, rng.uniform(3850, 4050), 1.6], (25, 1))
            s_hit = np.array([
                [26.0, 1200.0, 80.0, 3100.0, 1.9],
                [17.5, 2650.0, 230.0, 1850.0, 2.5],
            ])
            add("D2. 25-Step Drought -> 2-Step Micro Cloudburst", 2, np.vstack([s_dry, s_hit]), m)

    # ------------------------------------------------------------------
    # E. UNREASONABLE / PHYSICALLY CONTRADICTORY STATES (NEVER SEEN IN TRAINING! -> Class 3 Fault)
    # ------------------------------------------------------------------
    for i in range(100):
        m = int(rng.integers(1, 13))
        sub = i % 4
        if sub == 0:  # Torrential rain (2800) + full dam (7cm) + ZERO flow + BONE-DRY soil (4060)!
            seq = np.tile([7.5, 2800.0, 0.0, 4060.0, 1.5], (6, 1))
            add("E1. Unreasonable: Full+Storm w/ Bone-Dry Soil & 0 Flow", 3, seq, m)
        elif sub == 1:  # Wild ultrasonic bounce (+18cm / -18cm oscillation) in calm dry weather!
            seq = np.array([[38,0,0,4040,1.6],[19,0,0,4040,1.6],[38,0,0,4040,1.6],[18,0,0,4040,1.6],[37,0,0,4040,1.6],[17,0,0,4040,1.6]])
            add("E2. Unreasonable: Ultrasonic Oscillating +/-20cm Dry", 3, seq, m)
        elif sub == 2:  # Muddy TDS rail (3.25V) in empty bone-dry calm reservoir (39.5cm, 0 flow, 0 rain)
            seq = np.tile([39.5, 0.0, 0.0, 4050.0, rng.uniform(3.15, 3.55)], (6, 1))
            add("E3. Unreasonable: Saturated Mud TDS (3.3V) in Empty Tank", 3, seq, m)
        else:           # Rain sensor shorted to 4095 rail on dry sunny summer day (dist=39, soil=4050, flow=0)
            seq = np.tile([39.0, rng.uniform(3900, 4095), 0.0, 4050.0, 1.5], (6, 1))
            add("E4. Unreasonable: Rain Rail Stuck 4095 on Sunny Dry Day", 3, seq, m)

    # ------------------------------------------------------------------
    # F. Simultaneous DOUBLE-SENSOR FAILURES (Unseen combinations -> Class 3 Fault)
    # ------------------------------------------------------------------
    for i in range(100):
        m = int(rng.integers(1, 13))
        sub = i % 3
        if sub == 0:  # Dead TDS (0V) + Ultrasonic Timeout (-1cm) simultaneously
            seq = np.tile([34.0, 0.0, 5.0, 3900.0, 1.6], (5, 1))
            seq = np.vstack([seq, [-1.0, 0.0, 5.0, 3900.0, 0.0]])
            add("F1. Double Fault: Ultrasonic(-1cm) + Dead TDS(0V)", 3, seq, m)
        elif sub == 1:  # Flowmeter false spike (380) + Shorted Soil (90) simultaneously
            seq = np.tile([37.5, 0.0, 0.0, 3980.0, 1.6], (5, 1))
            seq = np.vstack([seq, [37.5, 0.0, rng.uniform(300, 550), rng.uniform(20, 150), 1.6]])
            add("F2. Double Fault: Flow Spike + Shorted Soil", 3, seq, m)
        else:           # Ultrasonic Ghost (2.5cm) DURING light rain (600) -> tricky!
            seq = np.tile([35.0, 600.0, 5.0, 3600.0, 1.7], (5, 1))
            seq = np.vstack([seq, [rng.uniform(1.0, 3.5), 600.0, 5.0, 3600.0, 1.7]])
            add("F3. Tricky Fault: Ultrasonic Ghost During Light Rain", 3, seq, m)

    # ------------------------------------------------------------------
    # G. STEALTH SLOW SENSOR DRIFT (40-60 steps, zero big jumps! -> Class 3 Fault)
    # ------------------------------------------------------------------
    for i in range(100):
        L = int(rng.integers(35, 60))
        m = int(rng.choice([6, 7, 8, 9]))
        if i < 50:  # Ultrasonic slowly drifting 38cm -> 10cm over 50 bone-dry summer steps (rain=0, flow=0, soil=4050!)
            d_seq = np.linspace(38.0, rng.uniform(6.0, 13.0), L)
            seq = np.column_stack([d_seq, np.zeros(L), np.zeros(L), np.full(L, 4050.0), np.full(L, 1.6)])
            add("G1. Stealth Ultrasonic Drift (38->10cm Dry, 50 steps)", 3, seq, m)
        else:       # Soil probe slowly corroding 4050 -> 350 over 50 bone-dry summer steps!
            s_seq = np.linspace(4050.0, rng.uniform(100.0, 450.0), L)
            seq = np.column_stack([np.full(L, 38.0), np.zeros(L), np.zeros(L), s_seq, np.full(L, 1.6)])
            add("G2. Stealth Soil Corrosion Drift (4050->300 Dry, 50 steps)", 3, seq, m)

    # ------------------------------------------------------------------
    # H. Mild / Sub-Threshold Flash-Flood Shocks (Smaller jumps than training!) -> Class 2
    # ------------------------------------------------------------------
    for i in range(100):
        m = int(rng.integers(1, 13))
        d0 = rng.uniform(26.0, 33.0)
        d1 = d0 - rng.uniform(4.0, 6.2)  # milder drop than training's [6..18]
        seq = np.tile([d0, 0.0, 5.0, 3950.0, 1.5], (6, 1))
        seq[-1] = [d1, rng.uniform(1650, 2050), rng.uniform(90, 160), rng.uniform(2200, 2750), rng.uniform(2.0, 2.4)]
        add("H1. Mild Flash-Flood Onset (Smaller Jumps)", 2, seq, m)

    # ------------------------------------------------------------------
    # I. FALSE-ALARM TRAPS (Scary-Looking Safe Operations -> Class 0 or 1)
    # ------------------------------------------------------------------
    for i in range(100):
        m = int(rng.choice([5, 6, 7, 8, 9]))
        if i < 50:  # Brief summer shower (rain=1700) on completely EMPTY reservoir (dist=38.5cm, flow=2) -> Class 0!
            seq = np.tile([38.8, 0.0, 1.0, 4040.0, 1.5], (5, 1))
            seq = np.vstack([seq, [38.5, rng.uniform(1400, 1950), rng.uniform(1, 8), rng.uniform(3500, 3850), 1.6]])
            add("I1. False-Alarm Trap: Heavy Shower on Empty Dam (Safe)", 0, seq, m)
        else:       # Planned Controlled Spillway Release (flow 140-210 L/m, dist 19->23cm safely draining, sunny) -> Class 0!
            d0 = rng.uniform(18.0, 22.0)
            seq = np.column_stack([np.linspace(d0, d0+3.5, 6), np.zeros(6), np.full(6, rng.uniform(140, 210)), np.full(6, 3700.0), np.full(6, 1.7)])
            add("I2. False-Alarm Trap: Planned Spillway Drain (Safe)", 0, seq, m)

    # ------------------------------------------------------------------
    # J. Heavy Storm Splash & ADC Sensor Noise across all 4 classes
    # ------------------------------------------------------------------
    for i in range(100):
        m = int(rng.integers(1, 13))
        cls = i % 4
        if cls == 0:
            base = np.tile([34.0, 0.0, 12.0, 3800.0, 1.7], (8, 1))
        elif cls == 1:
            base = np.tile([16.0, 2350.0, 150.0, 2400.0, 2.1], (8, 1))
        elif cls == 2:
            base = np.tile([7.0, 2650.0, 410.0, 1750.0, 2.7], (8, 1))
        else:
            base = np.tile([38.0, 0.0, 420.0, 3900.0, 1.6], (8, 1))
        noise = np.column_stack([rng.normal(0, 1.8, 8), rng.normal(0, 120, 8), rng.normal(0, 18, 8), rng.normal(0, 140, 8), rng.normal(0, 0.22, 8)])
        if cls in (0, 3):
            noise[:, 1] = 0.0
        noisy = base + noise
        noisy[:, 0] = np.clip(noisy[:, 0], 0.5, 40.0)
        noisy[:, 1] = np.clip(noisy[:, 1], 0.0, 3000.0)
        noisy[:, 2] = np.clip(noisy[:, 2], 0.0, 650.0)
        noisy[:, 3] = np.clip(noisy[:, 3], 300.0, 4095.0)
        noisy[:, 4] = np.clip(noisy[:, 4], 0.2, 3.5)
        add(f"J. Heavy Noise/Waves Stress (Class {cls})", cls, noisy, m)

    return cases


def main():
    model = xgb.XGBClassifier()
    model.load_model(MODEL_PATH)
    cases = build_1000_ood_stress_cases()
    df_test = pd.DataFrame([c[2] for c in cases])
    y_true = np.array([c[1] for c in cases])
    fams = [c[0] for c in cases]

    y_pred = model.predict(df_test[FEAT_17])
    acc = accuracy_score(y_true, y_pred)
    mf1 = f1_score(y_true, y_pred, average="macro")
    print(f"=== BRUTAL 1,000-CASE OOD & ADVERSARIAL FOG v2.5 STRESS TEST ===")
    print(f"Overall OOD Accuracy = {acc:.2%} | Macro-F1 = {mf1:.2%}\n")
    print(f"{'Scenario Family (Unseen / OOD / Variable Longevity)':56s} | Exp | Score  | Pred Dist")
    print("-" * 92)
    for fam in list(dict.fromkeys(fams)):
        idx = [i for i, x in enumerate(fams) if x == fam]
        yt = y_true[idx]
        yp = y_pred[idx]
        ok = int(np.sum(yp == yt))
        dist_p = {int(k): int(v) for k, v in zip(*np.unique(yp, return_counts=True))}
        print(f"{fam:56s} |  {yt[0]}  | {ok:2d}/{len(idx):2d} ({ok/len(idx):5.1%}) | {dist_p}")

    print("\nOOD Confusion Matrix (Rows=True, Cols=Pred):")
    print(confusion_matrix(y_true, y_pred))


if __name__ == "__main__":
    main()
