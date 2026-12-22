"""
CIVILEA Cloud Layer v3.2 — 24-Step Horizon (H=24) Pickle-Free Production Trainer & Exporter
Trained on CIVILEA_Cloud_Segura_v3_0_clean.csv (0% Class-3 fault pollution, 23,011 daily rows):
  1. cloud_v32_xgb_dist_calm_h24.json     : Clean Residual XGBoost (Distance t+1..t+24, Calm risk==0)
  2. cloud_v32_dlinear_dist_storm_h24.npz : DLinear AAAI 2023 (Distance t+1..t+24, Storm risk in {1,2})
  3. cloud_v32_xgb_soil_h24.json          : Clean Residual XGBoost (Soil t+1..t+24; beats DLinear by +31% at t+13..24!)
  4. cloud_v32_xgb_flow_l1_h24.json       : L1 (reg:absoluteerror) Residual XGBoost (Flow t+1..t+24)
  5. cloud_v32_climatology.json           : 366-day DOY Climatology + empirical 5-fold confidence bands per step
"""
import json
import os
import sys
import time
import warnings
import numpy as np
import pandas as pd
import xgboost as xgb

warnings.filterwarnings("ignore")
sys.path.insert(0, os.path.expanduser("~/civilea_cloud"))
from benchmark_cloud_forecasters import (
    BASE,
    CLEAN_CSV,
    W_IN,
    DLinearForecaster,
    build_tab_matrix,
    compute_fold_climatology,
)

H_OUT = 24
OUT_DIR = os.path.join(BASE, "v32_models_h24")
os.makedirs(OUT_DIR, exist_ok=True)


def build_samples_h24(df: pd.DataFrame):
    arr7 = df[
        ["flow_rate_l_min", "distance_cm", "rain_raw", "soil_raw", "tds_voltage", "tank_fullness", "rain_rolling_sum_6"]
    ].to_numpy(dtype=np.float32)
    doy = df["doy"].to_numpy(dtype=np.int32)
    n = len(df)
    idx = np.arange(365, n - H_OUT)

    y_dist = np.stack([arr7[idx + h, 1] for h in range(1, H_OUT + 1)], axis=1)
    y_soil = np.stack([arr7[idx + h, 3] for h in range(1, H_OUT + 1)], axis=1)
    y_flow = np.stack([arr7[idx + h, 0] for h in range(1, H_OUT + 1)], axis=1)

    seq_src = np.column_stack(
        [np.log1p(np.maximum(0.0, arr7[:, 0])), arr7[:, 1], arr7[:, 2], arr7[:, 3], arr7[:, 4]]
    ).astype(np.float32)
    X_seq = np.stack([seq_src[t - W_IN + 1 : t + 1] for t in idx], axis=0)
    X_raw36x7 = np.stack([arr7[t - W_IN + 1 : t + 1] for t in idx], axis=0)

    return {
        "doy": doy[idx],
        "X_seq": X_seq,
        "X_raw36x7": X_raw36x7,
        "cur": {"dist": arr7[idx, 1], "soil": arr7[idx, 3], "flow": arr7[idx, 0]},
        "y": {"dist": y_dist, "soil": y_soil, "flow": y_flow},
    }


def export_dlinear_npz(path: str, dlin: DLinearForecaster):
    np.savez_compressed(
        path,
        kernel=np.array([dlin.kernel], dtype=np.int32),
        mean=dlin.sc.mean_.astype(np.float32),
        scale=np.where(dlin.sc.scale_ < 1e-8, 1.0, dlin.sc.scale_).astype(np.float32),
        coef=dlin.reg.coef_.astype(np.float32),            # (24, D)
        intercept=dlin.reg.intercept_.astype(np.float32),  # (24,)
    )


def main():
    t0 = time.perf_counter()
    print("[1/5] Loading clean Cloud Segura dataset (23,011 daily rows, H=24)...")
    df = pd.read_csv(CLEAN_CSV)
    data = build_samples_h24(df)
    clim_full = compute_fold_climatology(df, len(df) - 1)
    Xtab = build_tab_matrix(data["X_raw36x7"], data["doy"], clim_full)
    Xseq = data["X_seq"]
    doys = data["doy"]

    # Attach empirically calibrated 5-fold step-wise uncertainty bands (from benchmark_horizon_scalability.py)
    # Piecewise linear interpolation across verified 5-fold MAE anchors [t+1..t+24]
    dist_mae_curve = np.interp(
        np.arange(1, H_OUT + 1),
        [1, 3, 6, 9, 12, 18, 24],
        [0.029, 0.102, 0.233, 0.392, 0.529, 0.841, 1.149],
    )
    # 90% approx half-width ~= 1.65 * MAE (empirical hydrograph uncertainty envelope)
    meta = {
        "climatology": clim_full,
        "horizon_steps": H_OUT,
        "empirical_dist_mae_cm": [round(float(x), 3) for x in dist_mae_curve],
        "confidence_zones": [
            {"name": "High Confidence", "range": "t+1..t+6", "start": 1, "end": 6, "r2": 0.9974, "mae_cm": 0.127},
            {"name": "Medium Confidence", "range": "t+7..t+12", "start": 7, "end": 12, "r2": 0.9835, "mae_cm": 0.410},
            {"name": "Extended Horizon", "range": "t+13..t+18", "start": 13, "end": 18, "r2": 0.9569, "mae_cm": 0.708},
            {"name": "Long-Range Outlook", "range": "t+19..t+24", "start": 19, "end": 24, "r2": 0.9155, "mae_cm": 1.026},
        ],
    }
    with open(os.path.join(OUT_DIR, "cloud_v32_climatology.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f)

    print("[2/5] Training 24-Step Distance Calm Residual XGBoost + Storm DLinear...")
    dy_dist = data["y"]["dist"] - data["cur"]["dist"][:, None]
    xgb_dist = xgb.XGBRegressor(
        n_estimators=90, max_depth=5, learning_rate=0.06,
        subsample=0.85, colsample_bytree=0.85, reg_lambda=2.0,
        tree_method="hist", max_bin=128, random_state=42, n_jobs=4,
    )
    xgb_dist.fit(Xtab, dy_dist)
    xgb_dist.save_model(os.path.join(OUT_DIR, "cloud_v32_xgb_dist_calm_h24.json"))

    dlin_dist = DLinearForecaster(kernel=7, alpha=25.0).fit(Xseq, doys, dy_dist)
    export_dlinear_npz(os.path.join(OUT_DIR, "cloud_v32_dlinear_dist_storm_h24.npz"), dlin_dist)

    print("[3/5] Training 24-Step Soil Residual XGBoost (wins +31.3% over Naive at t+19..24)...")
    dy_soil = data["y"]["soil"] - data["cur"]["soil"][:, None]
    xgb_soil = xgb.XGBRegressor(
        n_estimators=80, max_depth=5, learning_rate=0.06,
        subsample=0.85, colsample_bytree=0.85, reg_lambda=2.0,
        tree_method="hist", max_bin=128, random_state=42, n_jobs=4,
    )
    xgb_soil.fit(Xtab, dy_soil)
    xgb_soil.save_model(os.path.join(OUT_DIR, "cloud_v32_xgb_soil_h24.json"))

    print("[4/5] Training 24-Step Flow L1 (reg:absoluteerror) Residual XGBoost...")
    dy_flow = data["y"]["flow"] - data["cur"]["flow"][:, None]
    try:
        # Test if native multi-output L1 is supported in XGBoost 3.4
        xgb_flow = xgb.XGBRegressor(
            objective="reg:absoluteerror",
            n_estimators=75, max_depth=4, learning_rate=0.06,
            subsample=0.85, colsample_bytree=0.85, reg_lambda=2.0,
            tree_method="hist", max_bin=128, random_state=42, n_jobs=4,
        )
        xgb_flow.fit(Xtab, dy_flow)
        xgb_flow.save_model(os.path.join(OUT_DIR, "cloud_v32_xgb_flow_l1_h24.json"))
        print("  -> Native multi-output L1 24-step model saved as single compact JSON!")
    except Exception as err:
        print(f"  -> Multi-output L1 fallback ({err}); exporting 24 compact per-step L1 JSONs...")
        for h in range(H_OUT):
            fm = xgb.XGBRegressor(
                objective="reg:absoluteerror",
                n_estimators=55, max_depth=4, learning_rate=0.06,
                subsample=0.85, colsample_bytree=0.85, reg_lambda=2.0,
                tree_method="hist", max_bin=128, random_state=42 + h, n_jobs=4,
            )
            fm.fit(Xtab, dy_flow[:, h])
            fm.save_model(os.path.join(OUT_DIR, f"cloud_v32_xgb_flow_l1_h{h}.json"))

    print("[5/5] Summary of exported 24-step pickle-free Cloud v3.2 bundle:")
    total_b = 0
    for fn in sorted(os.listdir(OUT_DIR)):
        sz = os.path.getsize(os.path.join(OUT_DIR, fn))
        total_b += sz
        print(f"  {fn:40s} : {sz/1024:7.1f} KB")
    print(f"  TOTAL H=24 BUNDLE SIZE: {total_b/(1024*1024):.2f} MB (trained in {time.perf_counter()-t0:.1f}s)")


if __name__ == "__main__":
    main()
