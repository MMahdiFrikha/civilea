"""
CIVILEA Executable Data Quality Gate (Cloud Layer — 6-Step Multi-Target Forecasting)
Exposes:
  - Class-3 synthetic hardware fault contamination inside Cloud forecasting CSV
  - Exact % of 42-step windows (36 input + 6 target) polluted by >=1 fault row
  - Impossible negative sensor bounds (-10 cm, -500 rain, -100 flow, -1.0 V TDS)
  - Daily timestamp continuity & gaps (must be strictly contiguous 1-day steps!)
  - Multicollinearity (r=-1.000 rain<->soil) & Flow skewness
"""
import argparse
import sys
import numpy as np
import pandas as pd

SENSOR_COLS = ["flow_rate_l_min", "distance_cm", "rain_raw", "soil_raw", "tds_voltage"]
VALID_BOUNDS = {
    "flow_rate_l_min": (0.0, 1000.0),
    "distance_cm":     (0.0, 40.5),
    "rain_raw":        (0.0, 4095.0),
    "soil_raw":        (850.0, 4095.0),
    "tds_voltage":     (0.001, 3.66),
}


def run_cloud_gate(csv_path: str) -> dict:
    df = pd.read_csv(csv_path)
    res = {"path": csv_path, "rows": len(df), "cols": len(df.columns), "checks": [], "passed": True}

    def rec(name: str, ok: bool, detail: str, sev: str = "ERROR"):
        res["checks"].append({
            "check": name,
            "status": "PASS" if ok else ("WARN" if sev == "WARN" else "FAIL"),
            "detail": detail,
        })
        if not ok and sev == "ERROR":
            res["passed"] = False

    # 1. Schema & date
    miss = [c for c in ["date"] + SENSOR_COLS if c not in df.columns]
    rec("Schema & Date Column", len(miss) == 0, "All required columns present" if not miss else f"Missing: {miss}")

    # 2. Strict daily continuity
    dt = pd.to_datetime(df["date"], errors="coerce")
    diffs = dt.diff().dropna()
    non_1d = int((diffs != pd.Timedelta(days=1)).sum())
    rec("Daily Continuity (dt == 1 day)", dt.isna().sum() == 0 and non_1d == 0,
        f"{dt.min().date()} -> {dt.max().date()} | NaT={int(dt.isna().sum())}, non-1d gaps={non_1d}")

    # 3. Exact NaNs & duplicates
    n_nan = int(df[SENSOR_COLS].isna().sum().sum())
    n_dup = int(df.duplicated(subset=["date"]).sum())
    rec("Zero NaNs & Duplicate Dates", n_nan == 0 and n_dup == 0, f"NaNs={n_nan}, dup_dates={n_dup}")

    # 4. Class-3 Fault Contamination (42-step window impact!)
    if "flood_risk_level" in df.columns:
        is_c3 = (df["flood_risk_level"] == 3).to_numpy()
        n_c3 = int(is_c3.sum())
        cs = np.concatenate([[0], np.cumsum(is_c3)])
        polluted_w42 = int(((cs[42:] - cs[:-42]) > 0).sum()) if len(df) >= 42 else 0
        pct_w42 = (polluted_w42 / max(1, len(df) - 41)) * 100.0
        rec("Zero Class-3 Fault Pollution", n_c3 == 0,
            f"Class-3 rows={n_c3} ({n_c3/len(df)*100:.2f}%) | 42-step windows polluted={polluted_w42:,} ({pct_w42:.1f}%)")

    # 5. Clean physical sensor bounds (no negative fault spikes!)
    for col, (lo, hi) in VALID_BOUNDS.items():
        n_lo = int((df[col] < lo).sum())
        n_hi = int((df[col] > hi).sum())
        rec(f"Physical Bounds [{col}]", (n_lo + n_hi) == 0,
            f"min={df[col].min():.2f}, max={df[col].max():.2f}, <{lo}: {n_lo}, >{hi}: {n_hi}")

    # 6. Multicollinearity (|r| < 0.95)
    corr = df[SENSOR_COLS].corr()
    bad = []
    for i in range(len(SENSOR_COLS)):
        for j in range(i + 1, len(SENSOR_COLS)):
            r = float(corr.iloc[i, j])
            if abs(r) >= 0.95:
                bad.append(f"{SENSOR_COLS[i]}<->{SENSOR_COLS[j]} (r={r:+.3f})")
    rec("Multicollinearity (|r| < 0.95)", len(bad) == 0,
        "No redundant pairs (max |r| < 0.95)" if not bad else f"COLLINEAR: {', '.join(bad)}")

    res["corr"] = corr.round(3)
    res["stats"] = pd.DataFrame({
        "min": df[SENSOR_COLS].min(),
        "median": df[SENSOR_COLS].median(),
        "max": df[SENSOR_COLS].max(),
        "skew": df[SENSOR_COLS].skew(),
    }).round(3)
    return res


def print_cloud_report(res: dict):
    print(f"\n=== CLOUD DATA QUALITY GATE: {res['path']} ({res['rows']:,} x {res['cols']}) ===")
    for c in res["checks"]:
        print(f"  [{c['status']:4s}] {c['check']:34s} | {c['detail']}")
    print(f"  OVERALL VERDICT: {'PASS' if res['passed'] else 'FAIL'}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("csv_path")
    r = run_cloud_gate(p.parse_args().csv_path)
    print_cloud_report(r)
    sys.exit(0 if r["passed"] else 1)
