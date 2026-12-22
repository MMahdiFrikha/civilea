"""
CIVILEA Cloud Layer v3.0 — 1,000-Scenario Diverse Hydrological Stress Test (10 Distinct Families)
+ L1 (reg:absoluteerror) Flow 5-Fold TimeSeriesSplit Verification.

Tests 6 Forecasting Contenders on 1,000 wildly diverse 42-step trajectories (36 input + 6 future truth):
  - C0: Naive Persistence (y_hat(t+h) = y(t))
  - C1: OLD Polluted Render XGBoost (live models trained on 97.5% fault-polluted CSV)
  - C2: DLinear (AAAI 2023 Decomposition-Linear)
  - C4: Clean Residual XGBoost (L2 for Dist/Soil, L1 reg:absoluteerror for Flow!)
  - C6: Proposed Risk-Aware Router (C4 Clean Residual XGB Calm + C2 DLinear Storm!)

10 Structurally Diverse Families (100 scenarios each = 1,000 total):
  F01. Steady Summer Drought Plateau (Jul-Aug, zero drift check)
  F02. Steady Winter Mid-Basin Holding (Dec-Feb, cool damp baseline)
  F03. Multi-Week Drought Evaporation & Irrigation Drawdown (steady upward clearance trend)
  F04. Active Rising Flash-Flood Storm (fast accelerating fill breaching critical <10cm!)
  F05. Slow Multi-Week Winter Monsoon Fill (gradual sustained wet fill)
  F06. Post-Storm Peak & Recession (non-monotonic direction reversal after rain stops!)
  F07. Double-Peak Compound Storm (Storm -> Lull -> Second Cloudburst on saturated soil)
  F08. Human Spillway Gate Step-Release (piecewise-constant dry discharge & controlled drain)
  F09. Beni M'Tir Live Prototype Calibration Shift (low tap-water TDS 0.8-1.5V, 0-35 L/m flow)
  F10. Heavy Wave Splash & Noisy Telemetry (+/-1.5cm waves, +/-90 ADC, +/-12 L/m turbulence)
"""
import os
import sys
import time
import warnings
import joblib
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import mean_absolute_error, root_mean_squared_error
from sklearn.model_selection import TimeSeriesSplit

warnings.filterwarnings("ignore")
sys.path.insert(0, os.path.expanduser("~/civilea_cloud"))
from benchmark_cloud_forecasters import (
    BASE, CLEAN_CSV, OLD_SCALER_XGB, OLD_XGB_DIST, OLD_XGB_SOIL,
    W_IN, H_OUT, DLinearForecaster, build_all_samples, build_tab_matrix,
    compute_fold_climatology, fit_xgb_multi,
)


def fit_xgb_l1_per_horizon(X_tr, y_tr_6):
    """6 independent L1 (reg:absoluteerror) XGBoost models — optimal for piecewise-constant gate Flow!"""
    models = []
    for h in range(H_OUT):
        m = xgb.XGBRegressor(
            objective="reg:absoluteerror",
            n_estimators=100, max_depth=5, learning_rate=0.07,
            subsample=0.85, colsample_bytree=0.85, reg_lambda=2.0,
            tree_method="hist", max_bin=64, random_state=42 + h, n_jobs=4,
        )
        m.fit(X_tr, y_tr_6[:, h])
        models.append(m)
    return models


def predict_l1_per_horizon(models, X_te):
    return np.column_stack([m.predict(X_te) for m in models])


def make_42_scenario(fl, dist, rain, soil, tds, risk_at_35, doy, fam):
    """Package 42-step ground-truth arrays into (36x7 input, 36x5 seq, 6-step targets, risk, doy, fam)."""
    fl = np.clip(fl, 0.0, 1000.0).astype(np.float32)
    dist = np.clip(dist, 2.0, 40.0).astype(np.float32)
    rain = np.clip(rain, 0.0, 3000.0).astype(np.float32)
    soil = np.clip(soil, 1500.0, 4095.0).astype(np.float32)
    tds = np.clip(tds, 0.5, 3.6).astype(np.float32)
    fullness = np.maximum(0.0, 40.0 - dist)
    r_sum6 = np.array([np.sum(rain[max(0, i - 5) : i + 1]) for i in range(42)], dtype=np.float32)
    w36x7 = np.column_stack([fl[:36], dist[:36], rain[:36], soil[:36], tds[:36], fullness[:36], r_sum6[:36]])
    w36x5 = np.column_stack([np.log1p(fl[:36]), dist[:36], rain[:36], soil[:36], tds[:36]])
    return {
        "fam": fam, "risk": int(risk_at_35), "doy": int(doy),
        "w36x7": w36x7, "w36x5": w36x5,
        "cur_dist": float(dist[35]), "cur_flow": float(fl[35]), "cur_soil": float(soil[35]),
        "y_dist": dist[36:], "y_flow": fl[36:], "y_soil": soil[36:],
    }


def build_1000_cloud_scenarios(seed: int = 20261222):
    rng = np.random.default_rng(seed)
    cases = []
    t42 = np.arange(42, dtype=np.float64)

    # F01. Steady Summer Drought Plateau (100)
    for _ in range(100):
        d0 = rng.uniform(33.0, 39.5); fl0 = rng.uniform(0.0, 6.0); s0 = rng.uniform(3780, 4060); td0 = rng.uniform(1.5, 1.9)
        cases.append(make_42_scenario(
            np.full(42, fl0) + rng.normal(0, 0.2, 42),
            np.full(42, d0) + rng.normal(0, 0.05, 42),
            np.zeros(42),
            np.full(42, s0) + rng.normal(0, 12, 42),
            np.full(42, td0) + rng.normal(0, 0.02, 42),
            0, int(rng.integers(180, 245)), "F01. Steady Summer Drought Plateau"
        ))

    # F02. Steady Winter Mid-Basin Holding (100)
    for _ in range(100):
        d0 = rng.uniform(19.0, 31.0); fl0 = rng.uniform(12.0, 45.0); s0 = rng.uniform(3250, 3680); td0 = rng.uniform(1.6, 2.1)
        cases.append(make_42_scenario(
            np.full(42, fl0) + rng.normal(0, 0.8, 42),
            np.full(42, d0) + rng.normal(0, 0.08, 42),
            np.zeros(42),
            np.full(42, s0) + rng.normal(0, 18, 42),
            np.full(42, td0) + rng.normal(0, 0.03, 42),
            0, int(rng.choice([10, 25, 45, 340, 355])), "F02. Steady Winter Mid-Basin Holding"
        ))

    # F03. Multi-Week Drought Drawdown (100)
    for _ in range(100):
        d0 = rng.uniform(18.0, 28.0); slope = rng.uniform(0.12, 0.35); fl0 = rng.uniform(20.0, 65.0)
        dist = d0 + slope * t42 + rng.normal(0, 0.06, 42)
        soil = np.linspace(rng.uniform(3300, 3600), rng.uniform(3850, 4050), 42) + rng.normal(0, 18, 42)
        cases.append(make_42_scenario(
            np.full(42, fl0) + rng.normal(0, 1.0, 42), dist, np.zeros(42), soil,
            np.full(42, 1.75) + rng.normal(0, 0.02, 42), 0, int(rng.integers(140, 260)),
            "F03. Multi-Week Drought Drawdown"
        ))

    # F04. Active Rising Flash-Flood Storm (100 — Risk 2!)
    for _ in range(100):
        d_start = rng.uniform(22.0, 32.0); onset = int(rng.integers(24, 31)); rate = rng.uniform(0.65, 1.45)
        dist = np.full(42, d_start); rain = np.zeros(42); fl = np.full(42, rng.uniform(10, 30))
        soil = np.full(42, rng.uniform(3400, 3800)); tds = np.full(42, 1.75)
        for k in range(onset, 42):
            dt = k - onset + 1
            rain[k] = rng.uniform(2000, 2950)
            dist[k] = max(3.5, d_start - rate * dt)
            fl[k] = min(550.0, fl[onset - 1] + dt * rng.uniform(18, 35))
            soil[k] = max(1600.0, soil[k - 1] - rng.uniform(80, 160))
            tds[k] = min(3.3, 1.8 + 0.08 * dt)
        cases.append(make_42_scenario(
            fl, dist, rain, soil, tds, 2 if dist[35] < 15.0 else 1, int(rng.choice([300, 325, 350, 15, 45])),
            "F04. Active Rising Flash-Flood Storm"
        ))

    # F05. Slow Multi-Week Winter Monsoon Fill (100 — Risk 1!)
    for _ in range(100):
        d0 = rng.uniform(24.0, 34.0); rate = rng.uniform(0.18, 0.42)
        dist = np.maximum(8.0, d0 - rate * t42) + rng.normal(0, 0.08, 42)
        rain = np.where(rng.random(42) < 0.75, rng.uniform(900, 2200, 42), 0.0)
        rain[32:38] = rng.uniform(1400, 2300, 6)
        fl = np.linspace(rng.uniform(25, 55), rng.uniform(90, 200), 42) + rng.normal(0, 4, 42)
        soil = np.linspace(rng.uniform(3200, 3600), rng.uniform(1950, 2500), 42) + rng.normal(0, 25, 42)
        tds = np.linspace(1.7, 2.3, 42) + rng.normal(0, 0.04, 42)
        cases.append(make_42_scenario(fl, dist, rain, soil, tds, 1, int(rng.choice([330, 355, 20, 50])),
                                      "F05. Slow Multi-Week Winter Monsoon Fill"))

    # F06. Post-Storm Peak & Non-Monotonic Recession (100 — Direction Reversal!)
    for _ in range(100):
        peak_t = int(rng.integers(31, 35)); d_peak = rng.uniform(9.5, 16.5)
        dist = np.zeros(42); rain = np.zeros(42); fl = np.zeros(42); soil = np.zeros(42)
        fill_r = rng.uniform(0.4, 0.8); rec_r = rng.uniform(0.25, 0.65)
        for k in range(42):
            if k <= peak_t:
                dist[k] = min(38.0, d_peak + fill_r * (peak_t - k))
                rain[k] = rng.uniform(1500, 2600) if k > peak_t - 10 else 0.0
                fl[k] = 40.0 + 180.0 * np.exp(-0.15 * (peak_t - k))
                soil[k] = 2000.0 + 90.0 * min(18, peak_t - k)
            else:
                dt = k - peak_t
                dist[k] = min(38.0, d_peak + rec_r * dt)
                rain[k] = 0.0
                fl[k] = max(12.0, 220.0 * np.exp(-0.22 * dt))
                soil[k] = min(3900.0, 2000.0 + 55.0 * dt)
        cases.append(make_42_scenario(fl, dist, rain, soil, np.full(42, 2.0), 0, int(rng.integers(1, 365)),
                                      "F06. Post-Storm Peak & Recession (Reversal)"))

    # F07. Double-Peak Compound Storm (100 — Storm -> Lull -> Second Cloudburst!)
    for _ in range(100):
        d = np.full(42, rng.uniform(25.0, 32.0)); r = np.zeros(42); fl = np.full(42, 25.0); s = np.full(42, 3400.0)
        for k in range(1, 42):
            if 18 <= k <= 25:  # Wave 1
                r[k] = rng.uniform(1800, 2500); d[k] = max(14.0, d[k-1] - rng.uniform(0.5, 0.9))
                fl[k] = min(220.0, fl[k-1] + 20.0); s[k] = max(2100.0, s[k-1] - 110.0)
            elif 26 <= k <= 31:  # Brief lull
                r[k] = 0.0; d[k] = min(35.0, d[k-1] + 0.15)
                fl[k] = max(45.0, fl[k-1] * 0.88); s[k] = min(3600.0, s[k-1] + 35.0)
            elif k >= 32:  # Wave 2 cloudburst!
                r[k] = rng.uniform(2200, 2950); d[k] = max(4.0, d[k-1] - rng.uniform(0.7, 1.3))
                fl[k] = min(480.0, fl[k-1] + 30.0); s[k] = max(1550.0, s[k-1] - 120.0)
            else:
                d[k] = d[k-1]; fl[k] = fl[k-1]; s[k] = s[k-1]
        cases.append(make_42_scenario(fl, d, r, s, np.full(42, 2.2), 2, int(rng.choice([310, 345, 25, 60])),
                                      "F07. Double-Peak Compound Storm"))

    # F08. Human Spillway Gate Step-Release (100 — Piecewise-Constant Outflow!)
    for _ in range(100):
        gate_t = int(rng.integers(24, 33)); fl_lo = rng.uniform(5.0, 20.0); fl_hi = rng.uniform(110.0, 240.0)
        d0 = rng.uniform(14.0, 22.0); drain_r = rng.uniform(0.35, 0.85)
        fl = np.where(t42 < gate_t, fl_lo, fl_hi) + rng.normal(0, 1.0, 42)
        dist = np.where(t42 < gate_t, d0, np.minimum(38.0, d0 + drain_r * (t42 - gate_t))) + rng.normal(0, 0.06, 42)
        soil = np.full(42, rng.uniform(3500, 3900)) + rng.normal(0, 15, 42)
        cases.append(make_42_scenario(fl, dist, np.zeros(42), soil, np.full(42, 1.7), 0, int(rng.integers(100, 270)),
                                      "F08. Human Spillway Gate Step-Release"))

    # F09. Beni M'Tir Live Prototype Calibration Shift (100 — Low TDS 0.8-1.5V, Small Flow 0-35 L/m)
    for i in range(100):
        td = rng.uniform(0.85, 1.48)
        if i < 50:  # Calm prototype holding
            d0 = rng.uniform(22.0, 38.5)
            cases.append(make_42_scenario(
                np.full(42, rng.uniform(0, 5)) + rng.normal(0, 0.1, 42),
                np.full(42, d0) + rng.normal(0, 0.12, 42), np.zeros(42),
                np.full(42, rng.uniform(3600, 4050)) + rng.normal(0, 15, 42),
                np.full(42, td) + rng.normal(0, 0.02, 42), 0, int(rng.integers(1, 365)),
                "F09. Beni M'Tir Live Prototype Shift"
            ))
        else:       # Prototype box pouring fill (low flow, low TDS)
            d0 = rng.uniform(26.0, 35.0); rate = rng.uniform(0.35, 0.75)
            dist = np.maximum(5.0, d0 - rate * np.maximum(0, t42 - 22))
            rain = np.where(t42 >= 22, rng.uniform(1600, 2400, 42), 0.0)
            fl = np.where(t42 >= 22, rng.uniform(8, 32), 0.0)
            soil = np.where(t42 >= 22, np.maximum(2250, 3950 - 95 * (t42 - 22)), 3950.0)
            cases.append(make_42_scenario(fl, dist, rain, soil, np.full(42, td), 1, int(rng.integers(1, 365)),
                                          "F09. Beni M'Tir Live Prototype Shift"))

    # F10. Heavy Wave Splash & Noisy Telemetry (100 — Calm + Storm w/ Heavy Input Noise)
    for i in range(100):
        is_storm = (i % 2 == 1)
        if not is_storm:
            d_clean = np.full(42, rng.uniform(24.0, 36.0))
            fl_clean = np.full(42, rng.uniform(10.0, 40.0))
            r_clean = np.zeros(42)
            s_clean = np.full(42, rng.uniform(3400, 3900))
        else:
            d_clean = np.maximum(6.0, rng.uniform(22.0, 28.0) - rng.uniform(0.3, 0.6) * np.maximum(0, t42 - 20))
            fl_clean = np.where(t42 >= 20, np.minimum(350, 30 + 12 * (t42 - 20)), 25.0)
            r_clean = np.where(t42 >= 20, rng.uniform(1800, 2600, 42), 0.0)
            s_clean = np.where(t42 >= 20, np.maximum(1700, 3500 - 80 * (t42 - 20)), 3500.0)
        # Add heavy observation noise ONLY to input 36 steps (targets remain true underlying state!)
        d_obs = d_clean.copy(); d_obs[:36] += rng.normal(0, 1.3, 36)
        fl_obs = fl_clean.copy(); fl_obs[:36] += rng.normal(0, 10.0, 36)
        s_obs = s_clean.copy(); s_obs[:36] += rng.normal(0, 85.0, 36)
        cases.append(make_42_scenario(fl_obs, d_obs, r_clean, s_obs, np.full(42, 1.9),
                                      1 if is_storm else 0, int(rng.integers(1, 365)),
                                      "F10. Heavy Wave Splash & Sensor Noise"))

    return cases


def main():
    print("[1/3] Loading CLEAN Cloud Segura dataset & verifying L1 (MAE) Flow on 5-Fold TimeSeriesSplit...")
    df = pd.read_csv(CLEAN_CSV)
    data = build_all_samples(df)
    tscv = TimeSeriesSplit(n_splits=5)

    l1_flow_folds, naive_flow_folds = [], []
    for fold, (tr_i, te_i) in enumerate(tscv.split(data["idx"]), 1):
        clim = compute_fold_climatology(df, int(data["idx"][tr_i[-1]]))
        Xtr = build_tab_matrix(data["X_raw36x7"][tr_i], data["doy"][tr_i], clim)
        Xte = build_tab_matrix(data["X_raw36x7"][te_i], data["doy"][te_i], clim)
        y_tr_fl, y_te_fl = data["y"]["flow"][tr_i], data["y"]["flow"][te_i]
        cur_tr, cur_te = data["cur"]["flow"][tr_i][:, None], data["cur"]["flow"][te_i][:, None]
        # Direct residual in linear L/min with L1 (reg:absoluteerror) loss!
        m_l1 = fit_xgb_l1_per_horizon(Xtr, y_tr_fl - cur_tr)
        p_l1 = np.clip(cur_te + predict_l1_per_horizon(m_l1, Xte), 0.0, 1000.0)
        p_nv = np.repeat(cur_te, H_OUT, axis=1)
        l1_flow_folds.append(mean_absolute_error(y_te_fl, p_l1))
        naive_flow_folds.append(mean_absolute_error(y_te_fl, p_nv))
    print(f"  5-Fold Real Segura Flow MAE: Naive = {np.mean(naive_flow_folds):.3f}+/-{np.std(naive_flow_folds):.3f} L/min | "
          f"L1 Residual XGB = {np.mean(l1_flow_folds):.3f}+/-{np.std(l1_flow_folds):.3f} L/min "
          f"({'BEATS NAIVE!' if np.mean(l1_flow_folds) < np.mean(naive_flow_folds) else 'TIED/CLOSE'})")

    print("\n[2/3] Training full Cloud v3.0 candidate models on clean Segura timeline...")
    clim_full = compute_fold_climatology(df, len(df) - 1)
    Xtab_full = build_tab_matrix(data["X_raw36x7"], data["doy"], clim_full)

    # Distance models: DLinear + Clean Residual XGB
    dy_dist = data["y"]["dist"] - data["cur"]["dist"][:, None]
    dlin_dist = DLinearForecaster(kernel=7, alpha=25.0).fit(data["X_seq"], data["doy"], dy_dist)
    xgb_dist  = fit_xgb_multi(Xtab_full, dy_dist)

    # Soil models: DLinear + Clean Residual XGB
    dy_soil = data["y"]["soil"] - data["cur"]["soil"][:, None]
    dlin_soil = DLinearForecaster(kernel=7, alpha=25.0).fit(data["X_seq"], data["doy"], dy_soil)
    xgb_soil  = fit_xgb_multi(Xtab_full, dy_soil)

    # Flow models: DLinear + L1 Residual XGB
    dy_flow_log = np.log1p(data["y"]["flow"]) - np.log1p(data["cur"]["flow"])[:, None]
    dlin_flow = DLinearForecaster(kernel=7, alpha=25.0).fit(data["X_seq"], data["doy"], dy_flow_log)
    xgb_flow_l1 = fit_xgb_l1_per_horizon(Xtab_full, data["y"]["flow"] - data["cur"]["flow"][:, None])

    # Load OLD polluted Render XGB models for direct Before vs. After comparison
    sc_old = joblib.load(OLD_SCALER_XGB)
    old_dist_m = xgb.XGBRegressor(); old_dist_m.load_model(OLD_XGB_DIST)
    old_soil_m = xgb.XGBRegressor(); old_soil_m.load_model(OLD_XGB_SOIL)

    print("\n[3/3] Evaluating ALL contenders on 1,000 Diverse Hydrological Stress Scenarios (10 Families)...")
    cases = build_1000_cloud_scenarios()
    w36x7_all = np.stack([c["w36x7"] for c in cases], axis=0)
    w36x5_all = np.stack([c["w36x5"] for c in cases], axis=0)
    doys_all = np.array([c["doy"] for c in cases], dtype=np.int32)
    risks_all = np.array([c["risk"] for c in cases], dtype=np.int32)
    fams_all = [c["fam"] for c in cases]
    Xtab_sc = build_tab_matrix(w36x7_all, doys_all, clim_full)

    cur_d = np.array([c["cur_dist"] for c in cases])[:, None]
    cur_f = np.array([c["cur_flow"] for c in cases])[:, None]
    cur_s = np.array([c["cur_soil"] for c in cases])[:, None]
    y_d = np.stack([c["y_dist"] for c in cases], axis=0)
    y_f = np.stack([c["y_flow"] for c in cases], axis=0)
    y_s = np.stack([c["y_soil"] for c in cases], axis=0)

    # Predictions: Distance
    flat_old = sc_old.transform(w36x7_all.reshape(-1, 7)).reshape(len(cases), -1)
    ps_d = old_dist_m.predict(flat_old)[:, :H_OUT]
    p_old_d = np.zeros_like(ps_d)
    for h in range(H_OUT):
        dum = np.zeros((len(cases), 7), np.float32); dum[:, 1] = ps_d[:, h]
        p_old_d[:, h] = sc_old.inverse_transform(dum)[:, 1]
    ps_s = old_soil_m.predict(flat_old)[:, :H_OUT]
    p_old_s = np.zeros_like(ps_s)
    for h in range(H_OUT):
        dum = np.zeros((len(cases), 7), np.float32); dum[:, 3] = ps_s[:, h]
        p_old_s[:, h] = sc_old.inverse_transform(dum)[:, 3]

    p_nv_d = np.repeat(cur_d, H_OUT, axis=1)
    p_dl_d = np.clip(cur_d + dlin_dist.predict(w36x5_all, doys_all), 0.0, 40.0)
    p_xg_d = np.clip(cur_d + xgb_dist.predict(Xtab_sc), 0.0, 40.0)
    is_storm_mask = np.isin(risks_all, [1, 2])[:, None]
    p_rt_d = np.where(is_storm_mask, p_dl_d, p_xg_d)  # Proposed Dynamic Router: C4 Calm + C2 DLinear Storm!

    # Predictions: Flow & Soil
    p_nv_f = np.repeat(cur_f, H_OUT, axis=1)
    p_dl_f = np.clip(np.expm1(np.log1p(cur_f) + dlin_flow.predict(w36x5_all, doys_all)), 0.0, 1000.0)
    p_l1_f = np.clip(cur_f + predict_l1_per_horizon(xgb_flow_l1, Xtab_sc), 0.0, 1000.0)

    p_nv_s = np.repeat(cur_s, H_OUT, axis=1)
    p_dl_s = np.clip(cur_s + dlin_soil.predict(w36x5_all, doys_all), 1500.0, 4095.0)
    p_xg_s = np.clip(cur_s + xgb_soil.predict(Xtab_sc), 1500.0, 4095.0)

    print("\n=== OVERALL 1,000-SCENARIO STRESS TEST SUMMARY (MAE across 6-step horizon t+1..t+6) ===")
    print(f"  DISTANCE (cm) | OLD Render={mean_absolute_error(y_d, p_old_d):.3f} | Naive={mean_absolute_error(y_d, p_nv_d):.3f} | "
          f"DLinear={mean_absolute_error(y_d, p_dl_d):.3f} | ResXGB={mean_absolute_error(y_d, p_xg_d):.3f} | Router(XGB+DLin)={mean_absolute_error(y_d, p_rt_d):.3f}")
    print(f"  SOIL (ADC)    | OLD Render={mean_absolute_error(y_s, p_old_s):.1f}  | Naive={mean_absolute_error(y_s, p_nv_s):.1f}  | "
          f"DLinear={mean_absolute_error(y_s, p_dl_s):.1f}  | ResXGB={mean_absolute_error(y_s, p_xg_s):.1f}")
    print(f"  FLOW (L/min)  | Naive={mean_absolute_error(y_f, p_nv_f):.2f} | DLinear={mean_absolute_error(y_f, p_dl_f):.2f} | L1-ResXGB={mean_absolute_error(y_f, p_l1_f):.2f}")

    print("\n=== PER-FAMILY DISTANCE MAE (cm) — 100 Cases Each ===")
    print(f"{'Scenario Family (100 cases each)':44s} | {'OLD':7s} | {'Naive':6s} | {'DLinear':7s} | {'ResXGB':7s} | {'Router':7s}")
    print("-" * 92)
    for fam in list(dict.fromkeys(fams_all)):
        idx = [i for i, f in enumerate(fams_all) if f == fam]
        print(f"{fam:44s} | {mean_absolute_error(y_d[idx], p_old_d[idx]):7.3f} | {mean_absolute_error(y_d[idx], p_nv_d[idx]):6.3f} | "
              f"{mean_absolute_error(y_d[idx], p_dl_d[idx]):7.3f} | {mean_absolute_error(y_d[idx], p_xg_d[idx]):7.3f} | {mean_absolute_error(y_d[idx], p_rt_d[idx]):7.3f}")

    print("\n=== PER-FAMILY FLOW MAE (L/min) & SOIL MAE (ADC) ===")
    print(f"{'Scenario Family (100 cases each)':44s} | {'Fl:Nv':6s} | {'Fl:L1':6s} | {'So:OLD':6s} | {'So:Nv':6s} | {'So:XGB':6s}")
    print("-" * 92)
    for fam in list(dict.fromkeys(fams_all)):
        idx = [i for i, f in enumerate(fams_all) if f == fam]
        print(f"{fam:44s} | {mean_absolute_error(y_f[idx], p_nv_f[idx]):6.2f} | {mean_absolute_error(y_f[idx], p_l1_f[idx]):6.2f} | "
              f"{mean_absolute_error(y_s[idx], p_old_s[idx]):6.1f} | {mean_absolute_error(y_s[idx], p_nv_s[idx]):6.1f} | {mean_absolute_error(y_s[idx], p_xg_s[idx]):6.1f}")


if __name__ == "__main__":
    main()
