"""
CIVILEA Executable Data Quality Gate (Edge Layer)
Implements ISIMS Data Cleaning (Ch. 1-4) & Feature Engineering (Ch. 1-7) assertions:
  - Schema & dtype validation
  - Timestamp parsing & cadence/gap audit
  - Explicit NaN & disguised missing value detection (e.g., TDS_V == 0.0)
  - Physical sensor range bounds
  - Skewness & kurtosis profiling
  - Pairwise multicollinearity check (|r| >= 0.95 triggers FAIL)
"""
import argparse
import sys
import numpy as np
import pandas as pd

REQUIRED_COLS = [
    "Timestamp", "TDS_V", "Flow_Lmin", "Distance_cm",
    "Rain_ADC", "Soil_ADC", "Overflow_Switch", "current_risk"
]
SENSOR_COLS = ["TDS_V", "Flow_Lmin", "Distance_cm", "Rain_ADC", "Soil_ADC"]

PHYSICAL_BOUNDS = {
    "TDS_V":       (0.001, 3.35),    # 0.000V = disguised missing / disconnected probe
    "Flow_Lmin":   (0.0,   1000.0),  # full dam spillway / scaled prototype envelope (tamed via log1p, no capping!)
    "Distance_cm": (0.0,   40.5),
    "Rain_ADC":    (0.0,   4095.0),
    "Soil_ADC":    (850.0, 4095.0),
}


def run_gate(csv_path: str, strict_flow_cap: bool = True) -> dict:
    df = pd.read_csv(csv_path)
    results = {"path": csv_path, "rows": len(df), "cols": len(df.columns), "checks": [], "passed": True}

    def record(name: str, passed: bool, detail: str, severity: str = "ERROR"):
        results["checks"].append({
            "check": name, "status": "PASS" if passed else ("WARN" if severity == "WARN" else "FAIL"),
            "detail": detail,
        })
        if not passed and severity == "ERROR":
            results["passed"] = False

    # 1. Schema check
    missing_cols = [c for c in REQUIRED_COLS if c not in df.columns]
    record("Schema Columns", len(missing_cols) == 0,
           "All required columns present" if not missing_cols else f"Missing: {missing_cols}")

    # 2. Exact duplicates
    n_dup = int(df.duplicated().sum())
    record("Exact Duplicates", n_dup == 0, f"{n_dup} duplicate rows")

    # 3. Explicit NaNs
    n_nan = int(df[SENSOR_COLS].isna().sum().sum())
    record("Explicit NaNs (Sensors)", n_nan == 0, f"{n_nan} missing cells")

    # 4. Timestamp parsing (strict ISO vs mixed)
    ts_strict = pd.to_datetime(df["Timestamp"], errors="coerce")
    ts_mixed = pd.to_datetime(df["Timestamp"], format="mixed", errors="coerce")
    n_nat_strict = int(ts_strict.isna().sum())
    n_nat_mixed = int(ts_mixed.isna().sum())
    record("Timestamp Consistency", n_nat_strict == 0,
           f"strict NaT={n_nat_strict}, mixed NaT={n_nat_mixed}",
           severity="ERROR" if n_nat_mixed > 0 else ("WARN" if n_nat_strict > 0 else "ERROR"))

    # 5. Monotonic time & gap count
    if n_nat_mixed == 0:
        dt = ts_mixed.diff().dropna()
        n_neg_dt = int((dt < pd.Timedelta(0)).sum())
        n_gaps = int((dt > pd.Timedelta(hours=2)).sum())
        has_seg = "segment_id" in df.columns
        record("Chronological Order", n_neg_dt == 0, f"{n_neg_dt} out-of-order jumps")
        record("Gap-Aware Segmentation", has_seg or n_gaps == 0,
               f"{n_gaps} gaps > 2h; segment_id={'present' if has_seg else 'MISSING'}")

    # 6. Disguised missing values & physical bounds
    for col, (lo, hi) in PHYSICAL_BOUNDS.items():
        if col == "Flow_Lmin" and not strict_flow_cap:
            hi = 1000.0
        n_low = int((df[col] < lo).sum())
        n_high = int((df[col] > hi).sum())
        record(f"Bounds [{col}]", (n_low + n_high) == 0,
               f"min={df[col].min():.3f}, max={df[col].max():.3f}, <{lo}: {n_low}, >{hi}: {n_high}")

    # 7. Skewness audit
    skews = {c: float(df[c].skew()) for c in SENSOR_COLS}
    high_skew = {c: round(v, 2) for c, v in skews.items() if abs(v) > 5.0}
    if "Flow_log1p" in df.columns:
        skews["Flow_log1p"] = float(df["Flow_log1p"].skew())
    record("Extreme Skewness (|skew| <= 5)", len(high_skew) == 0 or "Flow_log1p" in df.columns,
           f"skews={ {k: round(v, 2) for k, v in skews.items()} }", severity="WARN")

    # 8. Multicollinearity on normal subset (risk==0)
    norm = df[(df["current_risk"] == 0) & (df["Overflow_Switch"] == 0)]
    corr = norm[SENSOR_COLS].corr()
    bad_pairs = []
    for i in range(len(SENSOR_COLS)):
        for j in range(i + 1, len(SENSOR_COLS)):
            r = float(corr.iloc[i, j])
            if abs(r) >= 0.95:
                bad_pairs.append(f"{SENSOR_COLS[i]}<->{SENSOR_COLS[j]} (r={r:+.3f})")
    record("Multicollinearity (|r| < 0.95)", len(bad_pairs) == 0,
           "No redundant pairs (max |r| < 0.95)" if not bad_pairs else f"COLLINEAR: {', '.join(bad_pairs)}")

    results["corr_normal"] = corr.round(3)
    results["stats"] = pd.DataFrame({
        "min": df[SENSOR_COLS].min(),
        "median": df[SENSOR_COLS].median(),
        "max": df[SENSOR_COLS].max(),
        "skew": df[SENSOR_COLS].skew(),
        "kurt": df[SENSOR_COLS].kurtosis(),
    }).round(3)
    return results


def print_report(res: dict):
    print(f"\n=== DATA QUALITY GATE: {res['path']} ({res['rows']:,} x {res['cols']}) ===")
    for c in res["checks"]:
        print(f"  [{c['status']:4s}] {c['check']:30s} | {c['detail']}")
    print(f"  OVERALL VERDICT: {'PASS' if res['passed'] else 'FAIL'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("csv_path")
    args = parser.parse_args()
    r = run_gate(args.csv_path)
    print_report(r)
    sys.exit(0 if r["passed"] else 1)
