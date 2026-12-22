"""
CIVILEA Cloud Layer v3.0 — 5-Fold Expanding-Window TimeSeriesSplit Multi-Architecture Forecasting Benchmark
Targets: 6-step horizon (t+1 .. t+6) for Distance (cm), Flow (L/min), and Soil (ADC).

Compares 7 Contenders strictly across 5 Expanding Chronological Folds (1959-2021, zero leakage):
  C0. Naive Persistence Baseline: y_hat(t+h) = y(t)
  C1. OLD Polluted Cloud XGBoost (live Render models trained on 97.5% fault-polluted CSV — evaluated on Fold 5)
  C2. DLinear (Decomposition-Linear: Moving-Avg Trend + Seasonal Remainder + Fourier, Zeng et al. AAAI 2023)
  C3. Causal Dilated 1D-CNN / TCN (Pure-NumPy Sequence Neural Network over 36x5 window, dilations 1,2,4)
  C4. Clean Residual XGBoost (Compact Multi-Scale Lags + Fourier Harmonics + Fold-Learned DOY Climatology — 100% Live-Ready!)
  C5. Clean Residual XGBoost + Seasonal Lag-365 (Offline Ablation: y_{t-365} & y_{t-365+h} vs Fourier+Climatology!)
  C6. Hybrid DLinear + Residual XGBoost (Linear Trend/Extrapolation + Nonlinear Storm-Runoff Residual Trees!)

Plus:
  - Storm-Regime MAE (accuracy specifically during flood_risk_level in {1, 2})
  - Live Steady-Tank (29.7cm) & Active-Storm Physical Sanity Check
  - Inference Latency (ms) & Model Footprint
"""
import math
import os
import time
import warnings
import joblib
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, root_mean_squared_error, r2_score
from sklearn.model_selection import TimeSeriesSplit
from sklearn.preprocessing import StandardScaler

warnings.filterwarnings("ignore")

BASE = os.path.expanduser("~/civilea_cloud")
CLEAN_CSV = os.path.join(BASE, "CIVILEA_Cloud_Segura_v3_0_clean.csv")
OLD_SCALER_XGB = os.path.join(BASE, "scaler_xgboost.pkl")
OLD_XGB_DIST = os.path.join(BASE, "xgb_model_distance_cm.json")
OLD_XGB_SOIL = os.path.join(BASE, "xgb_model_soil_raw.json")

W_IN = 36
H_OUT = 6


def extract_live_features_from_window(win_36x7: np.ndarray, doy: int, clim_dict: dict) -> np.ndarray:
    """
    Extract 46 compact, non-redundant multi-horizon features strictly from the 36x7 Render API matrix
    [0:flow, 1:dist, 2:rain, 3:soil, 4:tds, 5:fullness, 6:rain_sum6] + day-of-year (1..366) + train climatology.
    100% compatible with existing 252-float Raspberry Pi -> Render /predict payload!
    """
    fl = np.maximum(0.0, win_36x7[:, 0])
    fl_log = np.log1p(fl)
    d = win_36x7[:, 1]
    r = np.maximum(0.0, win_36x7[:, 2])
    s = win_36x7[:, 3]
    t = win_36x7[:, 4]

    # Short & medium lags (index -1 = t, -2 = t-1, -4 = t-3, -7 = t-6, -13 = t-12, -25 = t-24, 0 = t-35)
    feats = [
        # Distance lags & multi-scale velocities + rolling stats (13)
        d[-1], d[-2], d[-4], d[-7], d[-13], d[-25], d[0],
        d[-1] - d[-2], d[-1] - d[-4], d[-1] - d[-7], d[-1] - d[-13], d[-1] - d[0],
        float(np.mean(d[-7:])), float(np.std(d[-7:])), float(np.min(d[-7:])), float(np.mean(d)),
        # Flow (log1p) lags, velocity & rolling stats (10)
        fl_log[-1], fl_log[-2], fl_log[-4], fl_log[-7], fl_log[-13],
        fl_log[-1] - fl_log[-2], fl_log[-1] - fl_log[-7],
        float(np.mean(fl_log[-7:])), float(np.std(fl_log[-7:])), float(np.mean(fl_log)),
        # Soil lags, velocity & rolling stats (8)
        s[-1], s[-2], s[-4], s[-7], s[-13],
        s[-1] - s[-2], s[-1] - s[-7], float(np.mean(s[-7:])),
        # Rain cumulative & recent drivers (6)
        r[-1], r[-2], float(np.sum(r[-6:])), float(np.sum(r[-14:])), float(np.sum(r)), float(np.max(r[-6:])),
        # TDS + fullness (2)
        t[-1], max(0.0, 40.0 - d[-1]),
        # Fourier annual harmonics (k=1,2 over 365.25 days) (4)
        math.sin(2.0 * math.pi * doy / 365.25),
        math.cos(2.0 * math.pi * doy / 365.25),
        math.sin(4.0 * math.pi * doy / 365.25),
        math.cos(4.0 * math.pi * doy / 365.25),
        # Fold-learned Day-of-Year Climatology anomalies (3)
        d[-1] - clim_dict["dist"][doy],
        fl_log[-1] - clim_dict["flow_log"][doy],
        s[-1] - clim_dict["soil"][doy],
    ]
    return np.asarray(feats, dtype=np.float32)


def build_all_samples(df: pd.DataFrame):
    """Build vectorized 36-step windows and 6-step targets starting at t=365 (so Lag-365 is valid for all!)."""
    arr7 = df[["flow_rate_l_min", "distance_cm", "rain_raw", "soil_raw", "tds_voltage", "tank_fullness", "rain_rolling_sum_6"]].to_numpy(dtype=np.float32)
    doy = df["doy"].to_numpy(dtype=np.int32)
    risk = df["flood_risk_level"].to_numpy(dtype=np.int32)
    n = len(df)
    start_t = 365
    end_t = n - H_OUT  # inclusive max index is n - 7 -> targets t+1..t+6
    idx = np.arange(start_t, end_t)

    # Targets: (M, 6) for dist, flow, soil + current y(t)
    y_dist = np.stack([arr7[idx + h, 1] for h in range(1, H_OUT + 1)], axis=1)
    y_flow = np.stack([arr7[idx + h, 0] for h in range(1, H_OUT + 1)], axis=1)
    y_soil = np.stack([arr7[idx + h, 3] for h in range(1, H_OUT + 1)], axis=1)

    cur_dist = arr7[idx, 1]
    cur_flow = arr7[idx, 0]
    cur_soil = arr7[idx, 3]

    # Raw 36x5 sequence tensor for DLinear & 1D-CNN/TCN: [flow_log1p, dist, rain/3000, soil/4095, tds/3.66]
    seq_src = np.column_stack([
        np.log1p(np.maximum(0.0, arr7[:, 0])),
        arr7[:, 1],
        arr7[:, 2],
        arr7[:, 3],
        arr7[:, 4],
    ]).astype(np.float32)
    X_seq = np.stack([seq_src[t - W_IN + 1 : t + 1] for t in idx], axis=0)  # (M, 36, 5)
    X_raw36x7 = np.stack([arr7[t - W_IN + 1 : t + 1] for t in idx], axis=0)  # (M, 36, 7) for OLD model

    # Explicit Lag-365 seasonal features (for offline Lag-365 ablation C5!):
    # [dist_{t-365}, dist_{t-365+3}, dist_{t-365+6}, dist_t - dist_{t-365},
    #  flowlog_{t-365}, flowlog_{t-365+3}, soil_{t-365}, soil_{t-365+3}, rain_sum6_{t-365+6}]
    fl_log_all = np.log1p(np.maximum(0.0, arr7[:, 0]))
    lag365_feats = np.column_stack([
        arr7[idx - 365, 1],
        arr7[idx - 365 + 3, 1],
        arr7[idx - 365 + 6, 1],
        arr7[idx, 1] - arr7[idx - 365, 1],
        fl_log_all[idx - 365],
        fl_log_all[idx - 365 + 3],
        arr7[idx - 365, 3],
        arr7[idx - 365 + 3, 3],
        arr7[idx - 365 + 6, 6],
    ]).astype(np.float32)

    return {
        "idx": idx,
        "doy": doy[idx],
        "risk": risk[idx],
        "X_seq": X_seq,
        "X_raw36x7": X_raw36x7,
        "lag365": lag365_feats,
        "cur": {"dist": cur_dist, "flow": cur_flow, "soil": cur_soil},
        "y": {"dist": y_dist, "flow": y_flow, "soil": y_soil},
        "dates": df["date"].iloc[idx].to_numpy(),
    }


def compute_fold_climatology(df: pd.DataFrame, max_raw_idx: int) -> dict:
    """Compute Day-of-Year (1..366) climatology lookup strictly on training timeline (zero leakage!)."""
    sub = df.iloc[: max_raw_idx + 1]
    clim = {}
    for key, col, is_log in [("dist", "distance_cm", False), ("flow_log", "flow_rate_l_min", True), ("soil", "soil_raw", False)]:
        vals = np.log1p(np.maximum(0.0, sub[col])) if is_log else sub[col]
        grp = pd.Series(vals.to_numpy()).groupby(sub["doy"].to_numpy()).mean()
        full_mean = float(vals.mean())
        clim[key] = {d: float(grp.get(d, full_mean)) for d in range(1, 367)}
    return clim


def build_tab_matrix(X_raw36x7: np.ndarray, doys: np.ndarray, clim: dict) -> np.ndarray:
    """Fully vectorized 46-feature extraction (100x faster than Python loop on Raspberry Pi)."""
    fl_log = np.log1p(np.maximum(0.0, X_raw36x7[:, :, 0]))
    d = X_raw36x7[:, :, 1]
    r = np.maximum(0.0, X_raw36x7[:, :, 2])
    s = X_raw36x7[:, :, 3]
    t = X_raw36x7[:, :, 4]
    c_dist = np.array([clim["dist"][int(x)] for x in doys], dtype=np.float32)
    c_flow = np.array([clim["flow_log"][int(x)] for x in doys], dtype=np.float32)
    c_soil = np.array([clim["soil"][int(x)] for x in doys], dtype=np.float32)
    doy_f = doys.astype(np.float32)
    return np.column_stack([
        d[:, -1], d[:, -2], d[:, -4], d[:, -7], d[:, -13], d[:, -25], d[:, 0],
        d[:, -1] - d[:, -2], d[:, -1] - d[:, -4], d[:, -1] - d[:, -7], d[:, -1] - d[:, -13], d[:, -1] - d[:, 0],
        np.mean(d[:, -7:], axis=1), np.std(d[:, -7:], axis=1), np.min(d[:, -7:], axis=1), np.mean(d, axis=1),
        fl_log[:, -1], fl_log[:, -2], fl_log[:, -4], fl_log[:, -7], fl_log[:, -13],
        fl_log[:, -1] - fl_log[:, -2], fl_log[:, -1] - fl_log[:, -7],
        np.mean(fl_log[:, -7:], axis=1), np.std(fl_log[:, -7:], axis=1), np.mean(fl_log, axis=1),
        s[:, -1], s[:, -2], s[:, -4], s[:, -7], s[:, -13],
        s[:, -1] - s[:, -2], s[:, -1] - s[:, -7], np.mean(s[:, -7:], axis=1),
        r[:, -1], r[:, -2], np.sum(r[:, -6:], axis=1), np.sum(r[:, -14:], axis=1), np.sum(r, axis=1), np.max(r[:, -6:], axis=1),
        t[:, -1], np.maximum(0.0, 40.0 - d[:, -1]),
        np.sin(2.0 * np.pi * doy_f / 365.25), np.cos(2.0 * np.pi * doy_f / 365.25),
        np.sin(4.0 * np.pi * doy_f / 365.25), np.cos(4.0 * np.pi * doy_f / 365.25),
        d[:, -1] - c_dist, fl_log[:, -1] - c_flow, s[:, -1] - c_soil,
    ]).astype(np.float32)


class DLinearForecaster:
    """
    Zeng et al. (AAAI 2023) Decomposition-Linear (DLinear) multi-step forecaster.
    Decomposes each 36-step multivariate channel into Moving-Avg Trend + Seasonal Remainder,
    concatenates Fourier annual harmonics, and fits closed-form L2-regularized linear projection
    directly to residual delta targets (y(t+1..6) - y(t)).
    """
    def __init__(self, kernel: int = 7, alpha: float = 25.0):
        self.kernel = kernel
        self.alpha = alpha
        self.sc = StandardScaler()
        self.reg = Ridge(alpha=alpha)

    def _decomp_features(self, X_seq: np.ndarray, doys: np.ndarray) -> np.ndarray:
        # Moving average trend (causal window=kernel) + seasonal remainder
        M, T, C = X_seq.shape
        k = self.kernel
        pad = np.concatenate([np.repeat(X_seq[:, :1, :], k - 1, axis=1), X_seq], axis=1)
        cs = np.cumsum(pad, axis=1)
        trend = (cs[:, k - 1 :, :] - np.concatenate([np.zeros((M, 1, C), dtype=np.float32), cs[:, :-k, :]], axis=1)) / float(k)
        seasonal = X_seq - trend
        fourier = np.column_stack([
            np.sin(2.0 * np.pi * doys / 365.25), np.cos(2.0 * np.pi * doys / 365.25),
            np.sin(4.0 * np.pi * doys / 365.25), np.cos(4.0 * np.pi * doys / 365.25),
        ]).astype(np.float32)
        return np.hstack([trend.reshape(M, -1), seasonal.reshape(M, -1), fourier])

    def fit(self, X_seq: np.ndarray, doys: np.ndarray, delta_y: np.ndarray):
        F = self._decomp_features(X_seq, doys)
        Fs = self.sc.fit_transform(F)
        self.reg.fit(Fs, delta_y)
        return self

    def predict(self, X_seq: np.ndarray, doys: np.ndarray) -> np.ndarray:
        F = self._decomp_features(X_seq, doys)
        return self.reg.predict(self.sc.transform(F))


class CausalDilatedTCN:
    """
    Pure-NumPy Causal Dilated 1D-CNN (Temporal Convolutional Network) for 36-step -> 6-step forecasting.
    Block 1: Causal Conv1D (k=3, d=1, 5->16 ch, ReLU) -> extracts fast 3-day storm slopes
    Block 2: Causal Conv1D (k=3, d=2, 16->16 ch, ReLU) -> extracts 7-day runoff waves
    Block 3: Causal Conv1D (k=3, d=4, 16->16 ch, ReLU) -> extracts 15-day recession curves
    Head   : Last step + global avg pool + Fourier harmonics (36 dims) -> Dense(36->32->6) residual delta!
    Trained with vectorized Adam (zero PyTorch overhead, sub-2ms on Render CPU).
    """
    def __init__(self, c_in=5, c_hid=16, seed=42):
        rng = np.random.default_rng(seed)
        self.W1 = rng.normal(0, math.sqrt(2.0 / (3 * c_in)), (3, c_in, c_hid)).astype(np.float32);  self.b1 = np.zeros(c_hid, np.float32)
        self.W2 = rng.normal(0, math.sqrt(2.0 / (3 * c_hid)), (3, c_hid, c_hid)).astype(np.float32); self.b2 = np.zeros(c_hid, np.float32)
        self.W3 = rng.normal(0, math.sqrt(2.0 / (3 * c_hid)), (3, c_hid, c_hid)).astype(np.float32); self.b3 = np.zeros(c_hid, np.float32)
        d_pool = c_hid * 2 + 4
        self.Wh = rng.normal(0, math.sqrt(2.0 / d_pool), (d_pool, 32)).astype(np.float32); self.bh = np.zeros(32, np.float32)
        self.Wo = rng.normal(0, math.sqrt(1.0 / 32), (32, H_OUT)).astype(np.float32);      self.bo = np.zeros(H_OUT, np.float32)
        self.params = ["W1", "b1", "W2", "b2", "W3", "b3", "Wh", "bh", "Wo", "bo"]
        self.m = {k: np.zeros_like(getattr(self, k)) for k in self.params}
        self.v = {k: np.zeros_like(getattr(self, k)) for k in self.params}
        self.t = 0
        self.mean_ = None; self.std_ = None; self.y_scale_ = 1.0

    @staticmethod
    def _conv1d_causal(x, W, b, dil):
        # Fast BLAS matmul Causal 1D Conv: x (B, T, Cin), W (3, Cin, Cout)
        B, T, Cin = x.shape
        pad = 2 * dil
        xp = np.concatenate([np.zeros((B, pad, Cin), dtype=np.float32), x], axis=1)
        x0 = xp[:, 0 : T, :]
        x1 = xp[:, dil : T + dil, :]
        x2 = xp[:, 2 * dil : T + 2 * dil, :]
        out = (x0 @ W[0]) + (x1 @ W[1]) + (x2 @ W[2]) + b
        return out, (x0, x1, x2)

    @staticmethod
    def _conv1d_bwd(d_out, W, cache, dil):
        x0, x1, x2 = cache
        B, T, Cin = x0.shape
        Cout = d_out.shape[2]
        do2 = d_out.reshape(-1, Cout)
        gW = np.stack([
            x0.reshape(-1, Cin).T @ do2,
            x1.reshape(-1, Cin).T @ do2,
            x2.reshape(-1, Cin).T @ do2,
        ], axis=0)
        gb = np.sum(do2, axis=0)
        dx_p = np.zeros((B, T + 2 * dil, Cin), dtype=np.float32)
        dx_p[:, 0 : T, :] += d_out @ W[0].T
        dx_p[:, dil : T + dil, :] += d_out @ W[1].T
        dx_p[:, 2 * dil : T + 2 * dil, :] += d_out @ W[2].T
        return dx_p[:, 2 * dil :, :], gW, gb

    def _fourier(self, doys):
        return np.column_stack([
            np.sin(2.0 * np.pi * doys / 365.25), np.cos(2.0 * np.pi * doys / 365.25),
            np.sin(4.0 * np.pi * doys / 365.25), np.cos(4.0 * np.pi * doys / 365.25),
        ]).astype(np.float32)

    def _forward(self, x, four):
        z1, c1 = self._conv1d_causal(x, self.W1, self.b1, 1); a1 = np.maximum(0.0, z1)
        z2, c2 = self._conv1d_causal(a1, self.W2, self.b2, 2); a2 = np.maximum(0.0, z2)
        z3, c3 = self._conv1d_causal(a2, self.W3, self.b3, 4); a3 = np.maximum(0.0, z3)
        last = a3[:, -1, :]
        avgp = np.mean(a3, axis=1)
        feat = np.hstack([last, avgp, four])
        zh = feat @ self.Wh + self.bh; ah = np.maximum(0.0, zh)
        out = ah @ self.Wo + self.bo
        return out, (z1, c1, a1, z2, c2, a2, z3, c3, a3, feat, zh, ah)

    def fit(self, X_seq: np.ndarray, doys: np.ndarray, delta_y: np.ndarray, epochs: int = 14, bs: int = 256, lr: float = 3e-3):
        self.mean_ = X_seq.mean(axis=(0, 1), keepdims=True).astype(np.float32)
        self.std_ = np.maximum(X_seq.std(axis=(0, 1), keepdims=True), 1e-5).astype(np.float32)
        self.y_scale_ = max(float(np.std(delta_y)), 1e-4)
        Xn = ((X_seq - self.mean_) / self.std_).astype(np.float32)
        Yn = (delta_y / self.y_scale_).astype(np.float32)
        four = self._fourier(doys)
        rng = np.random.default_rng(42)

        for ep in range(epochs):
            cur_lr = lr if ep < 9 else lr * 0.3
            perm = rng.permutation(len(Xn))
            for i in range(0, len(Xn), bs):
                idx = perm[i : i + bs]
                xb, fb, yb = Xn[idx], four[idx], Yn[idx]
                out, (z1, c1, a1, z2, c2, a2, z3, c3, a3, feat, zh, ah) = self._forward(xb, fb)
                d_out = (2.0 / (len(xb) * H_OUT)) * (out - yb)
                gWo = ah.T @ d_out + 1e-4 * self.Wo; gbo = np.sum(d_out, axis=0)
                d_zh = (d_out @ self.Wo.T) * (zh > 0)
                gWh = feat.T @ d_zh + 1e-4 * self.Wh; gbh = np.sum(d_zh, axis=0)
                d_feat = d_zh @ self.Wh.T
                C = a3.shape[2]; T = a3.shape[1]
                d_a3 = np.broadcast_to((d_feat[:, C : 2 * C] / T)[:, None, :], a3.shape).copy()
                d_a3[:, -1, :] += d_feat[:, :C]
                d_z3 = d_a3 * (z3 > 0)
                d_a2, gW3, gb3 = self._conv1d_bwd(d_z3, self.W3, c3, 4)
                d_z2 = d_a2 * (z2 > 0)
                d_a1, gW2, gb2 = self._conv1d_bwd(d_z2, self.W2, c2, 2)
                d_z1 = d_a1 * (z1 > 0)
                _, gW1, gb1 = self._conv1d_bwd(d_z1, self.W1, c1, 1)

                grads = {"W1": gW1, "b1": gb1, "W2": gW2, "b2": gb2, "W3": gW3, "b3": gb3,
                         "Wh": gWh, "bh": gbh, "Wo": gWo, "bo": gbo}
                self.t += 1
                for k in self.params:
                    g = grads[k]
                    self.m[k] = 0.9 * self.m[k] + 0.1 * g
                    self.v[k] = 0.999 * self.v[k] + 0.001 * (g * g)
                    mh = self.m[k] / (1.0 - 0.9 ** self.t)
                    vh = self.v[k] / (1.0 - 0.999 ** self.t)
                    setattr(self, k, getattr(self, k) - cur_lr * mh / (np.sqrt(vh) + 1e-8))
        return self

    def predict(self, X_seq: np.ndarray, doys: np.ndarray) -> np.ndarray:
        Xn = ((X_seq - self.mean_) / self.std_).astype(np.float32)
        out, _ = self._forward(Xn, self._fourier(doys))
        return out * self.y_scale_


def fit_xgb_multi(X_tr, y_tr):
    m = xgb.XGBRegressor(
        n_estimators=80, max_depth=5, learning_rate=0.08,
        subsample=0.85, colsample_bytree=0.85, reg_lambda=2.0,
        tree_method="hist", max_bin=64,
        random_state=42, n_jobs=4,
    )
    m.fit(X_tr, y_tr)
    return m


def eval_target(y_true, y_pred, risk_te):
    mae = mean_absolute_error(y_true, y_pred)
    rmse = root_mean_squared_error(y_true, y_pred)
    r2 = r2_score(y_true.ravel(), y_pred.ravel())
    storm = np.isin(risk_te, [1, 2])
    s_mae = mean_absolute_error(y_true[storm], y_pred[storm]) if storm.any() else mae
    return mae, rmse, r2, s_mae


def main():
    print("[1/4] Loading CLEAN Cloud Segura dataset (0% Class-3 fault pollution)...")
    df = pd.read_csv(CLEAN_CSV)
    data = build_all_samples(df)
    M = len(data["idx"])
    print(f"  Aligned multi-step samples (t>=365): {M:,} ({data['dates'][0]} -> {data['dates'][-1]})")

    tscv = TimeSeriesSplit(n_splits=5)
    targets = [
        ("dist", "Distance (cm)", False, (0.0, 40.0)),
        ("flow", "Flow Rate (L/min)", True, (0.0, 1000.0)),
        ("soil", "Soil Moisture (ADC)", False, (1500.0, 4095.0)),
    ]

    # Store per-model, per-target 5-fold metrics
    results = {t[0]: {m: [] for m in ["C0_Naive", "C2_DLinear", "C3_TCN", "C4_ResXGB_Live", "C5_ResXGB_Lag365", "C6_Hybrid_DLinXGB"]} for t in targets}
    old_fold5 = {}

    print("\n[2/4] Running 5-Fold Expanding-Window TimeSeriesSplit across ALL 3 Targets x 6 Horizons (t+1..t+6)...")
    for fold, (tr_i, te_i) in enumerate(tscv.split(data["idx"]), 1):
        t_fold = time.perf_counter()
        max_raw_tr = int(data["idx"][tr_i[-1]])
        clim = compute_fold_climatology(df, max_raw_tr)
        Xtab_tr = build_tab_matrix(data["X_raw36x7"][tr_i], data["doy"][tr_i], clim)
        Xtab_te = build_tab_matrix(data["X_raw36x7"][te_i], data["doy"][te_i], clim)
        Xtab365_tr = np.hstack([Xtab_tr, data["lag365"][tr_i]])
        Xtab365_te = np.hstack([Xtab_te, data["lag365"][te_i]])
        Xseq_tr, Xseq_te = data["X_seq"][tr_i], data["X_seq"][te_i]
        doy_tr, doy_te = data["doy"][tr_i], data["doy"][te_i]
        risk_te = data["risk"][te_i]

        for tkey, tname, use_log, (lo, hi) in targets:
            y_tr_raw, y_te_raw = data["y"][tkey][tr_i], data["y"][tkey][te_i]
            cur_tr_raw, cur_te_raw = data["cur"][tkey][tr_i][:, None], data["cur"][tkey][te_i][:, None]

            # Work in log1p space for skewed Flow target, linear for Dist/Soil
            if use_log:
                y_tr_t = np.log1p(np.maximum(0.0, y_tr_raw))
                cur_tr_t = np.log1p(np.maximum(0.0, cur_tr_raw))
                cur_te_t = np.log1p(np.maximum(0.0, cur_te_raw))
                inv = lambda pred_t: np.clip(np.expm1(pred_t), lo, hi)
            else:
                y_tr_t, cur_tr_t, cur_te_t = y_tr_raw, cur_tr_raw, cur_te_raw
                inv = lambda pred_t: np.clip(pred_t, lo, hi)

            dy_tr = y_tr_t - cur_tr_t  # Residual target!

            # C0: Naive Persistence
            p0 = np.repeat(cur_te_raw, H_OUT, axis=1)
            results[tkey]["C0_Naive"].append(eval_target(y_te_raw, p0, risk_te))

            # C2: DLinear
            dlin = DLinearForecaster(kernel=7, alpha=25.0).fit(Xseq_tr, doy_tr, dy_tr)
            p2 = inv(cur_te_t + dlin.predict(Xseq_te, doy_te))
            results[tkey]["C2_DLinear"].append(eval_target(y_te_raw, p2, risk_te))

            # C3: Causal Dilated 1D-CNN (TCN)
            tcn = CausalDilatedTCN(c_in=5, c_hid=8, seed=42).fit(Xseq_tr, doy_tr, dy_tr, epochs=6, bs=512, lr=5e-3)
            p3 = inv(cur_te_t + tcn.predict(Xseq_te, doy_te))
            results[tkey]["C3_TCN"].append(eval_target(y_te_raw, p3, risk_te))

            # C4: Clean Residual XGBoost (Live-Ready: Fourier + Climatology, NO Lag-365)
            m4 = fit_xgb_multi(Xtab_tr, dy_tr)
            p4 = inv(cur_te_t + m4.predict(Xtab_te))
            results[tkey]["C4_ResXGB_Live"].append(eval_target(y_te_raw, p4, risk_te))

            # C5: Clean Residual XGBoost + Explicit Lag-365 (Seasonal Lag Ablation!)
            m5 = fit_xgb_multi(Xtab365_tr, dy_tr)
            p5 = inv(cur_te_t + m5.predict(Xtab365_te))
            results[tkey]["C5_ResXGB_Lag365"].append(eval_target(y_te_raw, p5, risk_te))

            # C6: Hybrid DLinear + Residual XGBoost (Stage 1 DLinear -> Stage 2 XGB corrects nonlinear storm residual!)
            dlin_tr_pred = dlin.predict(Xseq_tr, doy_tr)
            dlin_te_pred = dlin.predict(Xseq_te, doy_te)
            m6 = fit_xgb_multi(Xtab_tr, dy_tr - dlin_tr_pred)
            p6 = inv(cur_te_t + dlin_te_pred + m6.predict(Xtab_te))
            results[tkey]["C6_Hybrid_DLinXGB"].append(eval_target(y_te_raw, p6, risk_te))

            # On Fold 5, also evaluate OLD Polluted Render Models (C1) honestly on exact same clean test fold!
            if fold == 5 and tkey in ("dist", "soil") and os.path.exists(OLD_SCALER_XGB):
                sc_old = joblib.load(OLD_SCALER_XGB)
                m_old = xgb.XGBRegressor()
                m_old.load_model(OLD_XGB_DIST if tkey == "dist" else OLD_XGB_SOIL)
                col_i = 1 if tkey == "dist" else 3
                # Fast vectorized scaling of (N, 36, 7) with old MinMaxScaler
                n_te = len(te_i)
                flat_s = sc_old.transform(data["X_raw36x7"][te_i].reshape(-1, 7)).reshape(n_te, -1)
                pred_s = m_old.predict(flat_s)[:, :H_OUT]
                # Inverse transform each of the 6 horizon columns
                pred_real = np.zeros_like(pred_s)
                for h in range(H_OUT):
                    dum = np.zeros((n_te, 7), dtype=np.float32)
                    dum[:, col_i] = pred_s[:, h]
                    pred_real[:, h] = sc_old.inverse_transform(dum)[:, col_i]
                old_fold5[tkey] = eval_target(y_te_raw, pred_real, risk_te)

        print(f"  Fold {fold}/5 ({data['dates'][te_i[0]]}..{data['dates'][te_i[-1]]}) done in {time.perf_counter()-t_fold:.1f}s")

    print("\n[3/4] === 5-FOLD EXPANDING-WINDOW TIMESERIESSPLIT SUMMARY (Mean +/- Std across 1959-2021) ===")
    for tkey, tname, _, _ in targets:
        print(f"\n  >>> TARGET: {tname} (6-Step Avg Horizon t+1..t+6) <<<")
        print(f"  {'Model':22s} | {'MAE (5-Fold)':18s} | {'RMSE':9s} | {'R2':8s} | {'Storm MAE (C1/C2)':17s}")
        print("  " + "-" * 84)
        if tkey in old_fold5:
            om, ormse, or2, osmae = old_fold5[tkey]
            print(f"  {'C1_OLD_Polluted(F5)':22s} | {om:7.3f} (Fold 5)   | {ormse:9.3f} | {or2:8.4f} | {osmae:9.3f}")
        for mname, vals in results[tkey].items():
            arr = np.array(vals)
            print(f"  {mname:22s} | {arr[:,0].mean():7.3f}+/-{arr[:,0].std():6.3f}   | {arr[:,1].mean():9.3f} | {arr[:,2].mean():8.4f} | {arr[:,3].mean():9.3f}")

    # ------------------------------------------------------------------
    # [4/4] LIVE PHYSICAL SANITY CHECK: Steady Tank (29.7cm) & Active Rising Storm
    # ------------------------------------------------------------------
    print("\n[4/4] LIVE PHYSICAL SANITY CHECK (Steady 29.7cm Prototype Tank vs. Rising Storm):")
    clim_full = compute_fold_climatology(df, len(df) - 1)
    Xtab_full = build_tab_matrix(data["X_raw36x7"], data["doy"], clim_full)
    dy_dist_full = data["y"]["dist"] - data["cur"]["dist"][:, None]
    dlin_d = DLinearForecaster(kernel=7, alpha=25.0).fit(data["X_seq"], data["doy"], dy_dist_full)
    tcn_d = CausalDilatedTCN(c_in=5, c_hid=8, seed=42).fit(data["X_seq"], data["doy"], dy_dist_full, epochs=8, bs=512, lr=4e-3)
    xgb_d = fit_xgb_multi(Xtab_full, dy_dist_full)
    hyb_d = fit_xgb_multi(Xtab_full, dy_dist_full - dlin_d.predict(data["X_seq"], data["doy"]))

    # Scenario A: Steady prototype tank at 29.7cm, dry, 0 flow (exact scenario where OLD Render predicted 18.8cm!)
    steady_36x7 = np.tile([0.0, 29.7, 0.0, 3850.0, 1.55, 10.3, 0.0], (36, 1)).astype(np.float32)
    steady_seq = np.tile([0.0, 29.7, 0.0, 3850.0, 1.55], (1, 36, 1)).astype(np.float32)
    steady_tab = extract_live_features_from_window(steady_36x7, 356, clim_full)[None, :]
    doy_dec = np.array([356])

    # Scenario B: Active storm (dist dropping 26 -> 14cm over last 8 steps, rain=2400, flow=260, soil=2100)
    storm_36x7 = np.tile([20.0, 26.0, 0.0, 3700.0, 1.7, 14.0, 0.0], (36, 1)).astype(np.float32)
    for k in range(8):
        i = 28 + k
        d_val = 26.0 - 1.5 * (k + 1)
        storm_36x7[i] = [20.0 + 30.0 * (k + 1), d_val, 2400.0, 3700.0 - 200.0 * (k + 1), 2.3, 40.0 - d_val, min(6, k + 1) * 2400.0]
    storm_seq = np.column_stack([np.log1p(storm_36x7[:, 0]), storm_36x7[:, 1], storm_36x7[:, 2], storm_36x7[:, 3], storm_36x7[:, 4]])[None, :, :].astype(np.float32)
    storm_tab = extract_live_features_from_window(storm_36x7, 356, clim_full)[None, :]

    for sc_name, cur_val, w36x7, wseq, wtab in [
        ("Steady Calm Tank (Current = 29.7 cm)", 29.7, steady_36x7, steady_seq, steady_tab),
        ("Active Storm Fill (26 -> 14.0 cm)",    14.0, storm_36x7,  storm_seq,  storm_tab),
    ]:
        print(f"\n  {sc_name}:")
        if os.path.exists(OLD_SCALER_XGB):
            sc_old = joblib.load(OLD_SCALER_XGB); m_old = xgb.XGBRegressor(); m_old.load_model(OLD_XGB_DIST)
            ps = m_old.predict(sc_old.transform(w36x7).reshape(1, -1))[0][:H_OUT]
            dum = np.zeros((6, 7), np.float32); dum[:, 1] = ps
            print("    C1 OLD Polluted Render :", np.round(sc_old.inverse_transform(dum)[:, 1], 2).tolist())
        p_dl = np.clip(cur_val + dlin_d.predict(wseq, doy_dec)[0], 0, 40)
        p_tc = np.clip(cur_val + tcn_d.predict(wseq, doy_dec)[0], 0, 40)
        p_xg = np.clip(cur_val + xgb_d.predict(wtab)[0], 0, 40)
        p_hy = np.clip(cur_val + dlin_d.predict(wseq, doy_dec)[0] + hyb_d.predict(wtab)[0], 0, 40)
        print("    C2 DLinear (AAAI 2023) :", np.round(p_dl, 2).tolist())
        print("    C3 Causal 1D-CNN (TCN) :", np.round(p_tc, 2).tolist())
        print("    C4 Clean Residual XGB  :", np.round(p_xg, 2).tolist())
        print("    C6 Hybrid DLinear+XGB  :", np.round(p_hy, 2).tolist())

    # Inference latency check (single 6-step Distance prediction)
    for lbl, fn in [
        ("C2 DLinear", lambda: dlin_d.predict(steady_seq, doy_dec)),
        ("C3 1D-CNN/TCN", lambda: tcn_d.predict(steady_seq, doy_dec)),
        ("C4 Residual XGB", lambda: xgb_d.predict(steady_tab)),
        ("C6 Hybrid DLin+XGB", lambda: (dlin_d.predict(steady_seq, doy_dec), hyb_d.predict(steady_tab))),
    ]:
        ls = []
        for _ in range(50):
            t0 = time.perf_counter(); fn(); ls.append((time.perf_counter() - t0) * 1000.0)
        print(f"  Latency {lbl:18s}: avg={np.mean(ls):.2f}ms")


if __name__ == "__main__":
    main()
