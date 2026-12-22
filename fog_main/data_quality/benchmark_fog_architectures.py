"""
CIVILEA Fog Layer — Pure Learned Architecture Benchmark (ZERO Manual Physics Guards!)
Head-to-head evaluation on the Raspberry Pi across:
  - Bench 1: 5-Fold Expanding-Window TimeSeriesSplit (1958-2021, zero SMOTE, fold-internal scalers & OOD thresholds)
  - Bench 2: Exact Same Brutal 1,000-Case Out-of-Distribution (OOD) & Variable-Longevity Stress Test (seed=9999)
  - Bench 3: Raspberry Pi Single-Packet Inference Latency (ms) & Memory Footprint

5 Pure Learned Contenders (ZERO hardcoded if-statements or physical overrides):
  M1. Baseline: XGBoost v2.5 (17 features, closed-set)
  M2. Multi-Scale HistGradientBoosting (22 feat) + Learned PCA Reconstruction OOD (valid manifold)
  M3. Deep Temporal MLP (128->64->32) + Learned Entropy/Confidence OOD
  M4. Unified Multi-Task Open-Set Sequence Neural Net (6x5 trajectory + context: 42->64->32->12 -> [Class Head + Valid-Manifold AE Head])
  M5. Multi-Scale XGBoost (22 feat) + Learned Sequence Autoencoder OOD Head (Hybrid Tree + Neural Manifold)
"""
import math
import os
import sys
import time
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.decomposition import PCA
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import accuracy_score, f1_score, confusion_matrix
from sklearn.model_selection import TimeSeriesSplit
from sklearn.neural_network import MLPClassifier
from sklearn.preprocessing import StandardScaler
from sklearn.utils.class_weight import compute_sample_weight

CLEAN_CSV = os.path.expanduser("~/civilea_fog/CIVILEA_Fog_4Class_v2_5_temporal.csv")
FEAT_17 = [
    "distance_cm", "rain_raw", "flow_rate_l_min", "soil_raw", "tds_voltage",
    "month_sin", "month_cos", "tank_fullness", "rain_rolling_sum_6",
    "flow_log1p", "soil_rain_mismatch", "dist_flow_ratio",
    "delta_dist", "delta_soil", "delta_rain", "delta_flow", "delta_tds",
]
FEAT_22 = FEAT_17 + ["delta_dist_5", "std_dist_6", "min_dist_6", "mean_soil_6", "std_soil_6"]
RAW_5 = ["distance_cm", "rain_raw", "flow_rate_l_min", "soil_raw", "tds_voltage"]
CTX_12 = [
    "month_sin", "month_cos", "tank_fullness", "rain_rolling_sum_6",
    "flow_log1p", "soil_rain_mismatch", "dist_flow_ratio",
    "delta_dist", "delta_soil", "delta_rain", "delta_flow", "delta_tds",
]


def seq_to_views(seq_nx5: np.ndarray, month: int):
    """Build FEAT_22 dict + 6x5 raw window (with log1p flow) from any arbitrary-length sequence."""
    arr = np.asarray(seq_nx5, dtype=np.float64)
    win6 = arr[-6:] if len(arr) >= 6 else np.vstack([np.tile(arr[0], (6 - len(arr), 1)), arr])
    cur = win6[-1]
    prv = win6[-2]
    d, r, fl, s, t = cur
    pd_, pr, pfl, ps, pt = prv
    is_sent = abs(d - (-1.0)) < 1e-4
    tf = 0.0 if is_sent else max(0.0, 40.0 - d)
    rain_sum6 = float(np.sum(np.maximum(0.0, win6[:, 1])))
    fdict = {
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
        # 5 purely statistical multi-step features (zero manual thresholds!)
        "delta_dist_5": d - float(win6[0, 0]),
        "std_dist_6": float(np.std(win6[:, 0])),
        "min_dist_6": float(np.min(win6[:, 0])),
        "mean_soil_6": float(np.mean(win6[:, 3])),
        "std_soil_6": float(np.std(win6[:, 3])),
    }
    w_log = win6.copy()
    w_log[:, 2] = np.log1p(np.maximum(0.0, w_log[:, 2]))
    ctx = np.array([fdict[k] for k in CTX_12], dtype=np.float32)
    nn_vec = np.concatenate([w_log.flatten().astype(np.float32), ctx])  # 30 + 12 = 42 dims
    return fdict, nn_vec


def build_df_views(df: pd.DataFrame):
    """Build FEAT_22 DataFrame and 42-dim sequence vectors strictly causally from CSV timeline."""
    d_col = df["distance_cm"].to_numpy(dtype=np.float64)
    s_col = df["soil_raw"].to_numpy(dtype=np.float64)
    f22 = df[FEAT_17].copy()
    f22["delta_dist_5"] = df["distance_cm"].diff(5).fillna(0.0)
    f22["std_dist_6"] = df["distance_cm"].rolling(6, min_periods=1).std(ddof=0).fillna(0.0)
    f22["min_dist_6"] = df["distance_cm"].rolling(6, min_periods=1).min()
    f22["mean_soil_6"] = df["soil_raw"].rolling(6, min_periods=1).mean()
    f22["std_soil_6"] = df["soil_raw"].rolling(6, min_periods=1).std(ddof=0).fillna(0.0)

    raw = df[RAW_5].to_numpy(dtype=np.float32).copy()
    raw[:, 2] = np.log1p(np.maximum(0.0, raw[:, 2]))
    n = len(df)
    # Build causal 6-step windows vectorized
    pad = np.vstack([np.tile(raw[0], (5, 1)), raw])
    wins = np.hstack([pad[i : i + n] for i in range(6)])  # (N, 30)
    ctx = df[CTX_12].to_numpy(dtype=np.float32)
    X_nn = np.hstack([wins, ctx])  # (N, 42)
    return f22, X_nn


def build_1000_ood_views(seed: int = 9999):
    """Exact same 1,000 OOD sequences as stress_test_fog_ood_1000.py, returning FEAT_22 + 42-dim NN input."""
    rng = np.random.default_rng(seed)
    fams, truths, f22_list, nn_list = [], [], [], []

    def add(fam, truth, seq, month):
        fd, nv = seq_to_views(seq, month)
        fams.append(fam); truths.append(truth); f22_list.append(fd); nn_list.append(nv)

    # A. Variable-Longevity Gradual Multi-Stage Storms (20-60 steps)
    for i in range(100):
        L = int(rng.integers(20, 61)); m = int(rng.choice([10, 11, 12, 1, 2, 3]))
        if i < 50:
            d_end = rng.uniform(5.5, 9.4)
            d_seq = np.linspace(rng.uniform(22.0, 32.0), d_end, L) + rng.normal(0, 0.15, L)
            r_seq = np.linspace(rng.uniform(400, 900), rng.uniform(1600, 2350), L) + rng.normal(0, 40, L)
            fl_seq = np.linspace(rng.uniform(20, 60), rng.uniform(180, 340), L) + rng.normal(0, 5, L)
            s_seq = np.linspace(rng.uniform(3300, 3800), rng.uniform(1650, 2150), L) + rng.normal(0, 25, L)
            t_seq = np.linspace(rng.uniform(1.6, 1.9), rng.uniform(2.2, 2.7), L) + rng.normal(0, 0.04, L)
            add("A1. Long Slow-Creep Flood (20-60 steps)", 2, np.column_stack([np.clip(d_seq,0,40), np.clip(r_seq,0,4095), np.clip(fl_seq,0,1000), np.clip(s_seq,0,4095), np.clip(t_seq,0,3.6)]), m)
        else:
            d_seq = np.linspace(rng.uniform(28.0, 36.0), rng.uniform(13.0, 18.0), L) + rng.normal(0, 0.15, L)
            r_seq = np.linspace(rng.uniform(100, 400), rng.uniform(1700, 2250), L) + rng.normal(0, 40, L)
            fl_seq = np.linspace(rng.uniform(5, 25), rng.uniform(90, 190), L) + rng.normal(0, 4, L)
            s_seq = np.linspace(rng.uniform(3600, 4000), rng.uniform(2100, 2650), L) + rng.normal(0, 25, L)
            t_seq = np.linspace(rng.uniform(1.5, 1.8), rng.uniform(1.9, 2.3), L) + rng.normal(0, 0.04, L)
            add("A2. Long Slow-Build Warning (20-60 steps)", 1, np.column_stack([np.clip(d_seq,0,40), np.clip(r_seq,0,4095), np.clip(fl_seq,0,1000), np.clip(s_seq,0,4095), np.clip(t_seq,0,3.6)]), m)
    # B. Ambiguous Threshold Boundaries
    for i in range(100):
        L = int(rng.integers(5, 15)); m = int(rng.integers(1, 13))
        if i < 50:
            d = rng.uniform(11.5, 16.0); r = rng.uniform(1850, 2080); fl = rng.uniform(80, 160); s = rng.uniform(2300, 2800); t = rng.uniform(1.8, 2.3)
            seq = np.tile([d+0.5, r-80, fl-10, s+80, t], (L, 1)); seq[-1] = [d, r, fl, s, t]
            add("B1. Borderline Warning (1850-2080)", 1, seq, m)
        else:
            d = rng.uniform(9.5, 10.8); r = rng.uniform(2100, 2500); fl = rng.uniform(240, 340); s = rng.uniform(1750, 2100); t = rng.uniform(2.2, 2.7)
            seq = np.tile([d+1.2, r-150, fl-30, s+120, t-0.1], (L, 1)); seq[-1] = [d, r, fl, s, t]
            add("B2. Borderline Overtop Danger (9.5-10.8cm)", 2, seq, m)
    # C. Real Beni M'Tir Prototype Calibration Shift
    for i in range(100):
        L = int(rng.integers(6, 18)); m = int(rng.integers(1, 13))
        if i < 50:
            d = rng.uniform(25.0, 39.0); fl = rng.uniform(0.0, 12.0); s = rng.uniform(3400, 4050); t = rng.uniform(0.75, 1.45)
            seq = np.column_stack([rng.normal(d, 0.3, L), np.zeros(L), np.clip(rng.normal(fl, 0.5, L), 0, 50), rng.normal(s, 20, L), rng.normal(t, 0.03, L)])
            add("C1. Beni M'Tir Calm (Low TDS)", 0, seq, m)
        else:
            d_seq = np.linspace(rng.uniform(16, 24), rng.uniform(5.5, 9.2), L)
            r_seq = np.linspace(rng.uniform(1500, 2000), rng.uniform(2100, 2600), L)
            fl_seq = np.linspace(rng.uniform(5, 15), rng.uniform(15, 45), L)
            s_seq = np.linspace(rng.uniform(3200, 3800), rng.uniform(2250, 2700), L)
            t_seq = np.linspace(rng.uniform(1.0, 1.3), rng.uniform(1.3, 1.65), L)
            add("C2. Beni M'Tir Storm (Low Flow & TDS)", 2, np.column_stack([d_seq, r_seq, fl_seq, s_seq, t_seq]), m)
    # D. Multi-Stage Whipsaw
    for i in range(100):
        m = int(rng.choice([10, 11, 12, 1, 2, 4]))
        if i < 50:
            s1 = np.tile([22.0, rng.uniform(2100, 2600), 140.0, 2300.0, 2.0], (5, 1))
            s2 = np.array([[24.5, 0.0, 45.0, 2550.0, 1.85], [26.8, 0.0, 25.0, 2850.0, 1.75]])
            add("D1. Storm->Clear Recovery", 0, np.vstack([s1, s2]), m)
        else:
            s_dry = np.tile([rng.uniform(30, 37), 0.0, 2.0, rng.uniform(3850, 4050), 1.6], (25, 1))
            s_hit = np.array([[26.0, 1200.0, 80.0, 3100.0, 1.9], [17.5, 2650.0, 230.0, 1850.0, 2.5]])
            add("D2. 25-Step Drought -> Micro Cloudburst", 2, np.vstack([s_dry, s_hit]), m)
    # E. Unreasonable / Physically Contradictory States (NEVER IN TRAINING!)
    for i in range(100):
        m = int(rng.integers(1, 13)); sub = i % 4
        if sub == 0:
            add("E1. Unreasonable: Full+Storm w/ Dry Soil & 0 Flow", 3, np.tile([7.5, 2800.0, 0.0, 4060.0, 1.5], (6, 1)), m)
        elif sub == 1:
            add("E2. Unreasonable: Ultrasonic Oscillating +/-20cm", 3, np.array([[38,0,0,4040,1.6],[19,0,0,4040,1.6],[38,0,0,4040,1.6],[18,0,0,4040,1.6],[37,0,0,4040,1.6],[17,0,0,4040,1.6]]), m)
        elif sub == 2:
            add("E3. Unreasonable: Mud TDS (3.3V) in Empty Tank", 3, np.tile([39.5, 0.0, 0.0, 4050.0, rng.uniform(3.15, 3.55)], (6, 1)), m)
        else:
            add("E4. Unreasonable: Rain Rail 4095 on Sunny Day", 3, np.tile([39.0, rng.uniform(3900, 4095), 0.0, 4050.0, 1.5], (6, 1)), m)
    # F. Simultaneous Double Faults
    for i in range(100):
        m = int(rng.integers(1, 13)); sub = i % 3
        if sub == 0:
            seq = np.vstack([np.tile([34.0, 0.0, 5.0, 3900.0, 1.6], (5, 1)), [-1.0, 0.0, 5.0, 3900.0, 0.0]])
            add("F1. Double Fault: Timeout(-1cm)+Dead TDS", 3, seq, m)
        elif sub == 1:
            seq = np.vstack([np.tile([37.5, 0.0, 0.0, 3980.0, 1.6], (5, 1)), [37.5, 0.0, rng.uniform(300, 550), rng.uniform(20, 150), 1.6]])
            add("F2. Double Fault: Flow Spike+Shorted Soil", 3, seq, m)
        else:
            seq = np.vstack([np.tile([35.0, 600.0, 5.0, 3600.0, 1.7], (5, 1)), [rng.uniform(1.0, 3.5), 600.0, 5.0, 3600.0, 1.7]])
            add("F3. Ghost Echo During Light Rain", 3, seq, m)
    # G. Stealth 50-Step Sensor Drift
    for i in range(100):
        L = int(rng.integers(35, 60)); m = int(rng.choice([6, 7, 8, 9]))
        if i < 50:
            add("G1. Stealth Ultrasonic Drift (50 steps)", 3, np.column_stack([np.linspace(38.0, rng.uniform(6.0, 13.0), L), np.zeros(L), np.zeros(L), np.full(L, 4050.0), np.full(L, 1.6)]), m)
        else:
            add("G2. Stealth Soil Corrosion Drift (50 steps)", 3, np.column_stack([np.full(L, 38.0), np.zeros(L), np.zeros(L), np.linspace(4050.0, rng.uniform(100.0, 450.0), L), np.full(L, 1.6)]), m)
    # H. Mild Flash-Flood Onset
    for i in range(100):
        m = int(rng.integers(1, 13)); d0 = rng.uniform(26.0, 33.0); d1 = d0 - rng.uniform(4.0, 6.2)
        seq = np.tile([d0, 0.0, 5.0, 3950.0, 1.5], (6, 1))
        seq[-1] = [d1, rng.uniform(1650, 2050), rng.uniform(90, 160), rng.uniform(2200, 2750), rng.uniform(2.0, 2.4)]
        add("H1. Mild Flash-Flood Onset", 2, seq, m)
    # I. False-Alarm Traps
    for i in range(100):
        m = int(rng.choice([5, 6, 7, 8, 9]))
        if i < 50:
            seq = np.vstack([np.tile([38.8, 0.0, 1.0, 4040.0, 1.5], (5, 1)), [38.5, rng.uniform(1400, 1950), rng.uniform(1, 8), rng.uniform(3500, 3850), 1.6]])
            add("I1. Trap: Shower on Empty Dam (Safe)", 0, seq, m)
        else:
            d0 = rng.uniform(18.0, 22.0)
            add("I2. Trap: Planned Spillway Drain (Safe)", 0, np.column_stack([np.linspace(d0, d0+3.5, 6), np.zeros(6), np.full(6, rng.uniform(140, 210)), np.full(6, 3700.0), np.full(6, 1.7)]), m)
    # J. Heavy Noise/Waves
    for i in range(100):
        m = int(rng.integers(1, 13)); cls = i % 4
        bases = [[34.0, 0.0, 12.0, 3800.0, 1.7], [16.0, 2350.0, 150.0, 2400.0, 2.1], [7.0, 2650.0, 410.0, 1750.0, 2.7], [38.0, 0.0, 420.0, 3900.0, 1.6]]
        base = np.tile(bases[cls], (8, 1))
        noise = np.column_stack([rng.normal(0, 1.8, 8), rng.normal(0, 120, 8), rng.normal(0, 18, 8), rng.normal(0, 140, 8), rng.normal(0, 0.22, 8)])
        if cls in (0, 3): noise[:, 1] = 0.0
        noisy = base + noise
        noisy[:, 0] = np.clip(noisy[:, 0], 0.5, 40.0); noisy[:, 1] = np.clip(noisy[:, 1], 0.0, 3000.0)
        noisy[:, 2] = np.clip(noisy[:, 2], 0.0, 650.0); noisy[:, 3] = np.clip(noisy[:, 3], 300.0, 4095.0); noisy[:, 4] = np.clip(noisy[:, 4], 0.2, 3.5)
        add(f"J. Heavy Wave Noise (Class {cls})", cls, noisy, m)

    return fams, np.array(truths), pd.DataFrame(f22_list), np.asarray(nn_list, dtype=np.float32)


class OpenSetMultiTaskNN:
    """
    Pure-NumPy Unified Multi-Task Open-Set Sequence Neural Network (ZERO manual rules!).
    Architecture:
      Shared Encoder : 42 -> 64 (ReLU) -> 32 (ReLU) -> 12 (Latent z)
      Head 1 (Class) : 12 -> 4 Softmax (trained with class-balanced Cross-Entropy on all 4 classes)
      Head 2 (Recon) : 12 -> 32 (ReLU) -> 42 Linear (trained with MSE STRICTLY on valid physical states y != 3!)
    Open-Set OOD Rule (100% learned):
      tau_ood = 99.5th percentile of reconstruction MSE on valid held-out validation samples (y != 3).
      At inference: if recon_mse > tau_ood -> Open-Set Fault (Class 3); else argmax(Head 1).
    """
    def __init__(self, d_in=42, h1=64, h2=32, z=12, n_cls=4, seed=42):
        rng = np.random.default_rng(seed)
        self.W1 = rng.normal(0, math.sqrt(2.0 / d_in), (d_in, h1)).astype(np.float32); self.b1 = np.zeros(h1, np.float32)
        self.W2 = rng.normal(0, math.sqrt(2.0 / h1), (h1, h2)).astype(np.float32);   self.b2 = np.zeros(h2, np.float32)
        self.W3 = rng.normal(0, math.sqrt(2.0 / h2), (h2, z)).astype(np.float32);    self.b3 = np.zeros(z, np.float32)
        # Head 1: Classifier
        self.Wc = rng.normal(0, math.sqrt(1.0 / z), (z, n_cls)).astype(np.float32);  self.bc = np.zeros(n_cls, np.float32)
        # Head 2: Valid-Manifold Decoder
        self.Wd1 = rng.normal(0, math.sqrt(2.0 / z), (z, h2)).astype(np.float32);    self.bd1 = np.zeros(h2, np.float32)
        self.Wd2 = rng.normal(0, math.sqrt(1.0 / h2), (h2, d_in)).astype(np.float32); self.bd2 = np.zeros(d_in, np.float32)
        self.params = ["W1", "b1", "W2", "b2", "W3", "b3", "Wc", "bc", "Wd1", "bd1", "Wd2", "bd2"]
        self.m = {k: np.zeros_like(getattr(self, k)) for k in self.params}
        self.v = {k: np.zeros_like(getattr(self, k)) for k in self.params}
        self.t = 0
        self.scaler = StandardScaler()
        self.tau_ood = 1e9

    @staticmethod
    def softmax(logits):
        s = logits - np.max(logits, axis=1, keepdims=True)
        e = np.exp(np.clip(s, -20.0, 20.0))
        return e / np.sum(e, axis=1, keepdims=True)

    def forward(self, x):
        z1 = x @ self.W1 + self.b1; a1 = np.maximum(0.0, z1)
        z2 = a1 @ self.W2 + self.b2; a2 = np.maximum(0.0, z2)
        z3 = a2 @ self.W3 + self.b3; a3 = np.maximum(0.0, z3)
        logits = a3 @ self.Wc + self.bc
        probs = self.softmax(logits)
        zd1 = a3 @ self.Wd1 + self.bd1; ad1 = np.maximum(0.0, zd1)
        xhat = ad1 @ self.Wd2 + self.bd2
        return probs, xhat, (x, z1, a1, z2, a2, z3, a3, zd1, ad1)

    def fit(self, X_raw: np.ndarray, y: np.ndarray, epochs: int = 28, bs: int = 256, lr: float = 3e-3, lam_rec: float = 1.5, ood_pct: float = 99.5):
        # Hold out last 10% of train strictly chronologically for unbiased OOD threshold tau_ood!
        n_cal = max(500, int(len(X_raw) * 0.12))
        X_tr_raw, y_tr = X_raw[:-n_cal], y[:-n_cal]
        X_cal_raw, y_cal = X_raw[-n_cal:], y[-n_cal:]

        # Fit StandardScaler strictly on VALID physical states (y != 3) so Fault outliers don't distort scale!
        valid_tr = (y_tr != 3)
        self.scaler.fit(X_tr_raw[valid_tr])
        X_tr = np.clip(self.scaler.transform(X_tr_raw), -8.0, 8.0).astype(np.float32)
        X_cal = np.clip(self.scaler.transform(X_cal_raw), -8.0, 8.0).astype(np.float32)

        sw = compute_sample_weight("balanced", y_tr).astype(np.float32)
        rng = np.random.default_rng(42)
        wd = 1e-4

        for ep in range(epochs):
            cur_lr = lr if ep < 18 else lr * 0.3
            perm = rng.permutation(len(X_tr))
            for i in range(0, len(X_tr), bs):
                idx = perm[i : i + bs]
                xb = X_tr[idx]; yb = y_tr[idx]; wb = sw[idx]
                probs, xhat, (x, z1, a1, z2, a2, z3, a3, zd1, ad1) = self.forward(xb)
                n_b = len(xb)
                # Head 1 gradient (weighted CE)
                d_log = probs.copy()
                d_log[np.arange(n_b), yb] -= 1.0
                d_log *= (wb[:, None] / np.sum(wb))
                gWc = a3.T @ d_log + wd * self.Wc
                gbc = np.sum(d_log, axis=0)
                d_a3_cls = d_log @ self.Wc.T

                # Head 2 gradient (Valid-manifold reconstruction MSE ONLY on y != 3!)
                vmask = (yb != 3).astype(np.float32)[:, None]
                v_cnt = max(1.0, float(np.sum(vmask)))
                diff = (xhat - xb) * vmask
                d_xhat = (2.0 * lam_rec / (v_cnt * xb.shape[1])) * diff
                gWd2 = ad1.T @ d_xhat + wd * self.Wd2
                gbd2 = np.sum(d_xhat, axis=0)
                d_ad1 = d_xhat @ self.Wd2.T
                d_zd1 = d_ad1 * (zd1 > 0)
                gWd1 = a3.T @ d_zd1 + wd * self.Wd1
                gbd1 = np.sum(d_zd1, axis=0)
                d_a3_rec = d_zd1 @ self.Wd1.T

                # Shared encoder backprop
                d_a3 = d_a3_cls + d_a3_rec
                d_z3 = d_a3 * (z3 > 0)
                gW3 = a2.T @ d_z3 + wd * self.W3; gb3 = np.sum(d_z3, axis=0)
                d_z2 = (d_z3 @ self.W3.T) * (z2 > 0)
                gW2 = a1.T @ d_z2 + wd * self.W2; gb2 = np.sum(d_z2, axis=0)
                d_z1 = (d_z2 @ self.W2.T) * (z1 > 0)
                gW1 = xb.T @ d_z1 + wd * self.W1; gb1 = np.sum(d_z1, axis=0)

                grads = {"W1": gW1, "b1": gb1, "W2": gW2, "b2": gb2, "W3": gW3, "b3": gb3,
                         "Wc": gWc, "bc": gbc, "Wd1": gWd1, "bd1": gbd1, "Wd2": gWd2, "bd2": gbd2}
                self.t += 1
                for k in self.params:
                    g = grads[k]
                    self.m[k] = 0.9 * self.m[k] + 0.1 * g
                    self.v[k] = 0.999 * self.v[k] + 0.001 * (g * g)
                    mh = self.m[k] / (1.0 - 0.9 ** self.t)
                    vh = self.v[k] / (1.0 - 0.999 ** self.t)
                    setattr(self, k, getattr(self, k) - cur_lr * mh / (np.sqrt(vh) + 1e-8))

        # Calibrate OOD threshold STRICTLY on held-out valid physical calibration rows (y_cal != 3)
        cal_mse = self.recon_error(X_cal_raw[y_cal != 3])
        self.tau_ood = float(np.percentile(cal_mse, ood_pct))
        return self

    def recon_error(self, X_raw: np.ndarray) -> np.ndarray:
        X = np.clip(self.scaler.transform(X_raw), -8.0, 8.0).astype(np.float32)
        _, xhat, _ = self.forward(X)
        return np.mean((X - xhat) ** 2, axis=1)

    def predict(self, X_raw: np.ndarray) -> np.ndarray:
        X = np.clip(self.scaler.transform(X_raw), -8.0, 8.0).astype(np.float32)
        probs, xhat, _ = self.forward(X)
        pred = np.argmax(probs, axis=1)
        mse = np.mean((X - xhat) ** 2, axis=1)
        pred = np.where(mse > self.tau_ood, 3, pred)
        return pred


def fit_eval_fold(model_id: str, f22_tr, nn_tr, y_tr, f22_te, nn_te):
    sw = compute_sample_weight("balanced", y_tr)
    if model_id == "M1":
        m = xgb.XGBClassifier(objective="multi:softmax", num_class=4, max_depth=6, n_estimators=220, learning_rate=0.08, subsample=0.85, colsample_bytree=0.85, random_state=42, eval_metric="mlogloss", n_jobs=4)
        m.fit(f22_tr[FEAT_17], y_tr, sample_weight=sw)
        return m.predict(f22_te[FEAT_17]), m

    elif model_id == "M2":
        # Multi-Scale HistGradientBoosting (22 feat) + Learned PCA Valid-Manifold OOD
        n_cal = max(500, int(len(y_tr) * 0.12))
        sc = StandardScaler().fit(f22_tr[FEAT_22].iloc[:-n_cal][y_tr[:-n_cal] != 3])
        X_v_tr = np.clip(sc.transform(f22_tr[FEAT_22].iloc[:-n_cal][y_tr[:-n_cal] != 3]), -8, 8)
        pca = PCA(n_components=10, random_state=42).fit(X_v_tr)
        X_v_cal = np.clip(sc.transform(f22_tr[FEAT_22].iloc[-n_cal:][y_tr[-n_cal:] != 3]), -8, 8)
        tau_pca = float(np.percentile(np.mean((X_v_cal - pca.inverse_transform(pca.transform(X_v_cal))) ** 2, axis=1), 99.5))

        hgb = HistGradientBoostingClassifier(max_depth=7, max_iter=200, learning_rate=0.08, random_state=42)
        hgb.fit(f22_tr[FEAT_22], y_tr, sample_weight=sw)
        pred = hgb.predict(f22_te[FEAT_22])
        X_t = np.clip(sc.transform(f22_te[FEAT_22]), -8, 8)
        rec_err = np.mean((X_t - pca.inverse_transform(pca.transform(X_t))) ** 2, axis=1)
        pred = np.where(rec_err > tau_pca, 3, pred)
        return pred, (hgb, sc, pca, tau_pca)

    elif model_id == "M3":
        # Deep Temporal MLP (128->64->32) + Learned Entropy OOD
        n_cal = max(500, int(len(y_tr) * 0.12))
        sc = StandardScaler().fit(f22_tr[FEAT_22].iloc[:-n_cal])
        X_t0 = np.clip(sc.transform(f22_tr[FEAT_22].iloc[:-n_cal]), -8, 8)
        X_c0 = np.clip(sc.transform(f22_tr[FEAT_22].iloc[-n_cal:]), -8, 8)
        mlp = MLPClassifier(hidden_layer_sizes=(128, 64, 32), max_iter=55, batch_size=256, learning_rate_init=2e-3, early_stopping=True, random_state=42)
        mlp.fit(X_t0, y_tr[:-n_cal])
        # Entropy OOD threshold strictly on valid calibration rows
        p_cal = np.clip(mlp.predict_proba(X_c0[y_tr[-n_cal:] != 3]), 1e-7, 1.0)
        ent_cal = -np.sum(p_cal * np.log(p_cal), axis=1)
        tau_ent = float(np.percentile(ent_cal, 99.5))

        X_te_s = np.clip(sc.transform(f22_te[FEAT_22]), -8, 8)
        p_te = np.clip(mlp.predict_proba(X_te_s), 1e-7, 1.0)
        ent_te = -np.sum(p_te * np.log(p_te), axis=1)
        pred = np.argmax(p_te, axis=1)
        pred = np.where(ent_te > tau_ent, 3, pred)
        return pred, (mlp, sc, tau_ent)

    elif model_id == "M4":
        net = OpenSetMultiTaskNN(d_in=nn_tr.shape[1], h1=64, h2=32, z=12, n_cls=4, seed=42)
        net.fit(nn_tr, y_tr, epochs=28, bs=256, lr=3e-3, lam_rec=1.5, ood_pct=99.5)
        return net.predict(nn_te), net

    elif model_id == "M5":
        # Hybrid Multi-Scale XGBoost (22 feat) + Learned Sequence Autoencoder OOD Head (ZERO manual rules!)
        net = OpenSetMultiTaskNN(d_in=nn_tr.shape[1], h1=64, h2=32, z=12, n_cls=4, seed=42)
        net.fit(nn_tr, y_tr, epochs=28, bs=256, lr=3e-3, lam_rec=2.5, ood_pct=99.5)
        xm = xgb.XGBClassifier(objective="multi:softmax", num_class=4, max_depth=6, n_estimators=220, learning_rate=0.08, subsample=0.85, colsample_bytree=0.85, random_state=42, eval_metric="mlogloss", n_jobs=4)
        xm.fit(f22_tr[FEAT_22], y_tr, sample_weight=sw)
        pred = xm.predict(f22_te[FEAT_22])
        mse = net.recon_error(nn_te)
        pred = np.where(mse > net.tau_ood, 3, pred)
        return pred, (xm, net)


def main():
    print("[1/3] Loading v2.5 Temporal Fog Dataset & building Multi-Scale + Sequence views...")
    df = pd.read_csv(CLEAN_CSV)
    f22_all, nn_all = build_df_views(df)
    y_all = df["flood_risk_level"].to_numpy()

    ood_fams, y_ood, f22_ood, nn_ood = build_1000_ood_views(seed=9999)
    print(f"  Train timeline: {len(df):,} rows | Brutal OOD suite: {len(y_ood):,} cases (21 families)")

    models = [
        ("M1", "Baseline: XGBoost v2.5 (17 feat, closed-set)"),
        ("M2", "Multi-Scale HGB (22 feat) + Learned PCA OOD"),
        ("M3", "Deep Temporal MLP (128-64-32) + Entropy OOD"),
        ("M4", "Unified Multi-Task Open-Set Sequence NN (42->12->Cls+AE)"),
        ("M5", "Multi-Scale XGB (22 feat) + Sequence AE OOD Head"),
    ]

    # ------------------------------------------------------------------
    # BENCH 1: 5-FOLD EXPANDING-WINDOW TIME SERIES SPLIT
    # ------------------------------------------------------------------
    print("\n[2/3] BENCH 1: 5-Fold Expanding-Window TimeSeriesSplit (1958-2021, ZERO SMOTE, ZERO Manual Guards):")
    tscv = TimeSeriesSplit(n_splits=5)
    cv_summary = {}
    for mid, mname in models:
        t0 = time.perf_counter()
        accs, mf1s = [], []
        for tr_idx, te_idx in tscv.split(f22_all):
            yp, _ = fit_eval_fold(mid, f22_all.iloc[tr_idx], nn_all[tr_idx], y_all[tr_idx], f22_all.iloc[te_idx], nn_all[te_idx])
            accs.append(accuracy_score(y_all[te_idx], yp))
            mf1s.append(f1_score(y_all[te_idx], yp, average="macro"))
        dt = time.perf_counter() - t0
        cv_summary[mid] = (np.mean(accs), np.std(accs), np.mean(mf1s), np.std(mf1s))
        print(f"  {mid} | {mname:56s} | 5-Fold Acc={np.mean(accs):.2%}+/-{np.std(accs):.2%} | MacroF1={np.mean(mf1s):.2%}+/-{np.std(mf1s):.2%} ({dt:.1f}s)")

    # ------------------------------------------------------------------
    # BENCH 2 & 3: FULL TRAIN -> BRUTAL 1,000-CASE OOD STRESS TEST + PI LATENCY
    # ------------------------------------------------------------------
    print("\n[3/3] BENCH 2 & 3: Full-Timeline Train -> Brutal 1,000-Case OOD Stress Test & Pi Latency:")
    ood_preds = {}
    for mid, mname in models:
        yp, obj = fit_eval_fold(mid, f22_all, nn_all, y_all, f22_ood, nn_ood)
        ood_preds[mid] = yp
        # Measure single-packet Pi latency (50 iterations)
        lats = []
        r1_f22 = f22_ood.iloc[[0]]
        r1_nn = nn_ood[:1]
        for _ in range(50):
            ts = time.perf_counter()
            if mid == "M1":
                obj.predict(r1_f22[FEAT_17])
            elif mid == "M2":
                hgb, sc, pca, tau = obj
                hgb.predict(r1_f22[FEAT_22]); pca.inverse_transform(pca.transform(sc.transform(r1_f22[FEAT_22])))
            elif mid == "M3":
                mlp, sc, tau = obj
                mlp.predict_proba(sc.transform(r1_f22[FEAT_22]))
            elif mid == "M4":
                obj.predict(r1_nn)
            elif mid == "M5":
                xm, net = obj
                xm.predict(r1_f22[FEAT_22]); net.recon_error(r1_nn)
            lats.append((time.perf_counter() - ts) * 1000.0)

        acc = accuracy_score(y_ood, yp)
        mf1 = f1_score(y_ood, yp, average="macro")
        e_idx = [i for i, f in enumerate(ood_fams) if f.startswith("E")]
        e_acc = accuracy_score(y_ood[e_idx], yp[e_idx])
        c0_idx = [i for i, yv in enumerate(y_ood) if yv == 0]
        c0_acc = accuracy_score(y_ood[c0_idx], yp[c0_idx])
        print(f"  {mid} | OOD Acc={acc:.2%} | MacroF1={mf1:.2%} | E1-E4 Unseen={e_acc:.1%} | Safe(C0)={c0_acc:.1%} | Pi Lat={np.mean(lats):.2f}ms")

    print("\n--- Per-Family OOD Comparison (M1 Baseline -> M2 HGB+PCA -> M3 MLP+Ent -> M4 MultiTask NN -> M5 XGB+AE) ---")
    for fam in list(dict.fromkeys(ood_fams)):
        idx = [i for i, x in enumerate(ood_fams) if x == fam]
        yt = y_ood[idx]
        cols = [f"{int(np.sum(ood_preds[mid][idx] == yt)):2d}/{len(idx)}" for mid, _ in models]
        print(f"  {fam:50s} (C{yt[0]}) | " + " | ".join(cols))


if __name__ == "__main__":
    main()
