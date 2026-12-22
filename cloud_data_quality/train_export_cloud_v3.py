"""
CIVILEA Cloud Layer v3.0 — Production Model Trainer & Pickle-Free Exporter
Trains on CIVILEA_Cloud_Segura_v3_0_clean.csv (0% Class-3 fault pollution, 23,011 daily rows)
and exports a compact, 100% pickle-free bundle (~3 MB total, zero sklearn version risk on Render):
  1. cloud_v3_xgb_dist_calm.json      : Clean Residual XGBoost (Distance, layer2_risk == 0)
  2. cloud_v3_dlinear_dist_storm.npz  : DLinear (AAAI 2023) weights+scaler (Distance, layer2_risk in {1,2})
  3. cloud_v3_dlinear_soil.npz        : DLinear (AAAI 2023) weights+scaler (Soil raw)
  4. cloud_v3_xgb_flow_l1_h{0..5}.json: 6x L1 (reg:absoluteerror) Residual XGBoost (Flow t+1..t+6)
  5. cloud_v3_climatology.json        : 366-day Day-of-Year Climatology lookup table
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
    BASE, CLEAN_CSV, H_OUT, DLinearForecaster, build_all_samples,
    build_tab_matrix, compute_fold_climatology,
)
from stress_test_cloud_1000 import fit_xgb_l1_per_horizon, predict_l1_per_horizon

OUT_DIR = os.path.join(BASE, "v3_models")
os.makedirs(OUT_DIR, exist_ok=True)


def export_dlinear_npz(path: str, dlin: DLinearForecaster):
    """Save Ridge + StandardScaler as pure NumPy arrays (zero pickle/joblib!)."""
    np.savez_compressed(
        path,
        kernel=np.array([dlin.kernel], dtype=np.int32),
        mean=dlin.sc.mean_.astype(np.float32),
        scale=np.where(dlin.sc.scale_ < 1e-8, 1.0, dlin.sc.scale_).astype(np.float32),
        coef=dlin.reg.coef_.astype(np.float32),            # (6, D)
        intercept=dlin.reg.intercept_.astype(np.float32),  # (6,)
    )


def main():
    t0 = time.perf_counter()
    print("[1/5] Loading clean Cloud Segura dataset (0% fault pollution)...")
    df = pd.read_csv(CLEAN_CSV)
    data = build_all_samples(df)
    clim_full = compute_fold_climatology(df, len(df) - 1)
    Xtab = build_tab_matrix(data["X_raw36x7"], data["doy"], clim_full)
    Xseq = data["X_seq"]
    doys = data["doy"]

    # Export DOY climatology JSON
    clim_path = os.path.join(OUT_DIR, "cloud_v3_climatology.json")
    with open(clim_path, "w", encoding="utf-8") as f:
        json.dump(clim_full, f)

    print("[2/5] Training Distance Calm Residual XGBoost + Distance Storm DLinear...")
    dy_dist = data["y"]["dist"] - data["cur"]["dist"][:, None]
    xgb_dist = xgb.XGBRegressor(
        n_estimators=120, max_depth=5, learning_rate=0.06,
        subsample=0.85, colsample_bytree=0.85, reg_lambda=2.0,
        tree_method="hist", max_bin=128, random_state=42, n_jobs=4,
    )
    xgb_dist.fit(Xtab, dy_dist)
    xgb_dist.save_model(os.path.join(OUT_DIR, "cloud_v3_xgb_dist_calm.json"))

    dlin_dist = DLinearForecaster(kernel=7, alpha=25.0).fit(Xseq, doys, dy_dist)
    export_dlinear_npz(os.path.join(OUT_DIR, "cloud_v3_dlinear_dist_storm.npz"), dlin_dist)

    print("[3/5] Training Soil DLinear (AAAI 2023)...")
    dy_soil = data["y"]["soil"] - data["cur"]["soil"][:, None]
    dlin_soil = DLinearForecaster(kernel=7, alpha=25.0).fit(Xseq, doys, dy_soil)
    export_dlinear_npz(os.path.join(OUT_DIR, "cloud_v3_dlinear_soil.npz"), dlin_soil)

    print("[4/5] Training Flow 6-Horizon L1 (reg:absoluteerror) Residual XGBoost...")
    dy_flow = data["y"]["flow"] - data["cur"]["flow"][:, None]
    flow_models = fit_xgb_l1_per_horizon(Xtab, dy_flow)
    for h, fm in enumerate(flow_models):
        fm.save_model(os.path.join(OUT_DIR, f"cloud_v3_xgb_flow_l1_h{h}.json"))

    print("[5/5] Summary of exported pickle-free Cloud v3.0 bundle:")
    total_b = 0
    for fn in sorted(os.listdir(OUT_DIR)):
        sz = os.path.getsize(os.path.join(OUT_DIR, fn))
        total_b += sz
        print(f"  {fn:36s} : {sz/1024:7.1f} KB")
    print(f"  TOTAL BUNDLE SIZE: {total_b/(1024*1024):.2f} MB (trained & exported in {time.perf_counter()-t0:.1f}s)")


if __name__ == "__main__":
    main()
