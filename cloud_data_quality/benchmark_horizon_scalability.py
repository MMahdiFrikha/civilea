"""
CIVILEA Cloud Layer — Multi-Horizon Scalability Benchmark (H = 6 vs 12 vs 18 vs 24 steps ahead)
Evaluates C0 Naive Persistence, C2 DLinear (AAAI 2023), and C4 Clean Residual XGBoost
across 5 Expanding Chronological Folds (1959-2021) on CIVILEA_Cloud_Segura_v3_0_clean.csv.
"""
import os
import sys
import time
import warnings
import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.metrics import mean_absolute_error, root_mean_squared_error, r2_score
from sklearn.model_selection import TimeSeriesSplit

warnings.filterwarnings("ignore")
sys.path.insert(0, os.path.expanduser("~/civilea_cloud"))
from benchmark_cloud_forecasters import (
    CLEAN_CSV,
    W_IN,
    DLinearForecaster,
    build_tab_matrix,
    compute_fold_climatology,
)

H_MAX = 24


def build_samples_h24(df: pd.DataFrame):
    arr7 = df[
        ["flow_rate_l_min", "distance_cm", "rain_raw", "soil_raw", "tds_voltage", "tank_fullness", "rain_rolling_sum_6"]
    ].to_numpy(dtype=np.float32)
    doy = df["doy"].to_numpy(dtype=np.int32)
    risk = df["flood_risk_level"].to_numpy(dtype=np.int32)
    n = len(df)
    idx = np.arange(365, n - H_MAX)

    y_dist = np.stack([arr7[idx + h, 1] for h in range(1, H_MAX + 1)], axis=1)
    y_soil = np.stack([arr7[idx + h, 3] for h in range(1, H_MAX + 1)], axis=1)
    y_flow = np.stack([arr7[idx + h, 0] for h in range(1, H_MAX + 1)], axis=1)

    seq_src = np.column_stack(
        [np.log1p(np.maximum(0.0, arr7[:, 0])), arr7[:, 1], arr7[:, 2], arr7[:, 3], arr7[:, 4]]
    ).astype(np.float32)
    X_seq = np.stack([seq_src[t - W_IN + 1 : t + 1] for t in idx], axis=0)
    X_raw36x7 = np.stack([arr7[t - W_IN + 1 : t + 1] for t in idx], axis=0)

    return {
        "idx": idx,
        "doy": doy[idx],
        "risk": risk[idx],
        "X_seq": X_seq,
        "X_raw36x7": X_raw36x7,
        "cur": {"dist": arr7[idx, 1], "soil": arr7[idx, 3], "flow": arr7[idx, 0]},
        "y": {"dist": y_dist, "soil": y_soil, "flow": y_flow},
    }


def main():
    t0 = time.perf_counter()
    df = pd.read_csv(CLEAN_CSV)
    data = build_samples_h24(df)
    M = len(data["idx"])
    tscv = TimeSeriesSplit(n_splits=5)

    zones = [("t+1..t+6", 0, 6), ("t+7..t+12", 6, 12), ("t+13..t+18", 12, 18), ("t+19..t+24", 18, 24)]
    key_steps = [0, 2, 5, 8, 11, 17, 23]  # t+1, t+3, t+6, t+9, t+12, t+18, t+24

    # Accumulate per-fold metrics
    res = {
        tgt: {
            m: {z[0]: {"mae": [], "rmse": [], "r2": [], "storm": []} for z in zones}
            for m in ("Naive", "DLinear", "ResXGB")
        }
        for tgt in ("dist", "soil")
    }
    step_mae = {m: [] for m in ("Naive", "DLinear", "ResXGB")}

    for fold, (tr_i, te_i) in enumerate(tscv.split(np.arange(M)), 1):
        max_raw_tr = int(data["idx"][tr_i[-1]])
        clim = compute_fold_climatology(df, max_raw_tr)
        Xtab_tr = build_tab_matrix(data["X_raw36x7"][tr_i], data["doy"][tr_i], clim)
        Xtab_te = build_tab_matrix(data["X_raw36x7"][te_i], data["doy"][te_i], clim)
        Xseq_tr, Xseq_te = data["X_seq"][tr_i], data["X_seq"][te_i]
        doy_tr, doy_te = data["doy"][tr_i], data["doy"][te_i]
        storm_mask = np.isin(data["risk"][te_i], [1, 2])

        for tgt in ("dist", "soil"):
            y_tr, y_te = data["y"][tgt][tr_i], data["y"][tgt][te_i]
            c_tr, c_te = data["cur"][tgt][tr_i], data["cur"][tgt][te_i]
            dy_tr = y_tr - c_tr[:, None]

            p_naive = np.repeat(c_te[:, None], H_MAX, axis=1)
            dlin = DLinearForecaster(kernel=7, alpha=25.0).fit(Xseq_tr, doy_tr, dy_tr)
            p_dlin = c_te[:, None] + dlin.predict(Xseq_te, doy_te)

            # Fast multi-output XGB (24 outputs at once via hist)
            m_xgb = xgb.XGBRegressor(
                n_estimators=100,
                max_depth=5,
                learning_rate=0.06,
                subsample=0.85,
                colsample_bytree=0.85,
                reg_lambda=2.0,
                tree_method="hist",
                max_bin=128,
                random_state=42,
                n_jobs=4,
            )
            m_xgb.fit(Xtab_tr, dy_tr)
            p_xgb = c_te[:, None] + m_xgb.predict(Xtab_te)

            preds = {"Naive": p_naive, "DLinear": p_dlin, "ResXGB": p_xgb}
            for name, p in preds.items():
                if tgt == "dist":
                    p = np.clip(p, 0.0, 40.0)
                    step_mae[name].append([mean_absolute_error(y_te[:, k], p[:, k]) for k in key_steps])
                else:
                    p = np.clip(p, 850.0, 4095.0)
                for zname, a, b in zones:
                    yt, yp = y_te[:, a:b], p[:, a:b]
                    res[tgt][name][zname]["mae"].append(mean_absolute_error(yt, yp))
                    res[tgt][name][zname]["rmse"].append(root_mean_squared_error(yt.ravel(), yp.ravel()))
                    res[tgt][name][zname]["r2"].append(r2_score(yt.ravel(), yp.ravel()))
                    if storm_mask.any():
                        res[tgt][name][zname]["storm"].append(mean_absolute_error(yt[storm_mask], yp[storm_mask]))
        print(f"  Fold {fold}/5 complete ({time.perf_counter()-t0:.1f}s)")

    print("\n=== DISTANCE (cm) — 5-FOLD HORIZON DEGRADATION (t+1 .. t+24) ===")
    print(f"{'Zone':12s} | {'Model':8s} | {'MAE (cm)':15s} | {'RMSE':6s} | {'R2':7s} | {'Storm MAE':9s} | {'Gain vs Naive':13s}")
    print("-" * 86)
    for zname, _, _ in zones:
        naive_mae = float(np.mean(res["dist"]["Naive"][zname]["mae"]))
        for name in ("Naive", "DLinear", "ResXGB"):
            r = res["dist"][name][zname]
            m_mae, s_mae = float(np.mean(r["mae"])), float(np.std(r["mae"]))
            gain = (1.0 - m_mae / naive_mae) * 100.0
            print(
                f"{zname:12s} | {name:8s} | {m_mae:6.3f} +/- {s_mae:5.3f} | {np.mean(r['rmse']):6.3f} | "
                f"{np.mean(r['r2']):7.4f} | {np.mean(r['storm']):9.3f} | {gain:+6.1f}%"
            )
        print("-" * 86)

    print("\n=== DISTANCE PER-STEP 5-FOLD MAE (cm) ===")
    hdr = " | ".join([f"t+{k+1:<2d}" for k in key_steps])
    print(f"{'Model':8s} | {hdr}")
    for name in ("Naive", "DLinear", "ResXGB"):
        avg = np.mean(step_mae[name], axis=0)
        vals = " | ".join([f"{v:5.3f}" for v in avg])
        print(f"{name:8s} | {vals}")

    print("\n=== SOIL (ADC) — 5-FOLD HORIZON DEGRADATION (t+1 .. t+24) ===")
    for zname, _, _ in zones:
        naive_mae = float(np.mean(res["soil"]["Naive"][zname]["mae"]))
        for name in ("Naive", "DLinear", "ResXGB"):
            r = res["soil"][name][zname]
            m_mae = float(np.mean(r["mae"]))
            gain = (1.0 - m_mae / naive_mae) * 100.0
            print(f"{zname:12s} | {name:8s} | MAE={m_mae:6.1f} | R2={np.mean(r['r2']):.4f} | vs Naive {gain:+5.1f}%")
    print(f"Done in {time.perf_counter()-t0:.1f}s")


if __name__ == "__main__":
    main()
