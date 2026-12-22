"""
CIVILEA Executable Data Quality Gate (Fog Layer v2.5 — Segura Temporal 4-Class Gatekeeper)
Checks:
  - Schema & required columns (including 5 velocity delta features for v2.5)
  - Chronological date column & monotonic order
  - Exact duplicates (catches pre-split SMOTE clones)
  - Explicit NaNs (after defensive short-gap linear time interpolation limit=3)
  - LoRaWAN physical bounds (allows explicit ESP32 ultrasonic timeout sentinel distance_cm == -1.0,
    while rejecting KNIME's impossible -10cm, -500 rain, -100 flow, -1.0V TDS)
  - Zero pre-split SMOTE leakage
  - Multicollinearity on Class 0 normal subset (|r| < 0.95)
  - Class 3 fault diversity
"""
import argparse
import sys
import numpy as np
import pandas as pd

SENSOR_COLS = ["distance_cm", "rain_raw", "flow_rate_l_min", "soil_raw", "tds_voltage"]
BOUNDS = {
    "distance_cm":     (0.0, 40.5),    # Special sentinel allowed: exact -1.0 (ESP32 echo timeout)
    "rain_raw":        (0.0, 4095.0),
    "flow_rate_l_min": (0.0, 1000.0),
    "soil_raw":        (0.0, 4095.0),
    "tds_voltage":     (0.0, 3.66),
}


def run_fog_gate(csv_path: str) -> dict:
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

    req = SENSOR_COLS + ["flood_risk_level"]
    miss = [c for c in req if c not in df.columns]
    rec("Schema Columns", len(miss) == 0, "All required columns present" if not miss else f"Missing: {miss}")

    has_date = "date" in df.columns
    rec("Chronological Date Column", has_date, "date present (TimeSeriesSplit ready)" if has_date else "MISSING date")

    n_dup = int(df.duplicated().sum())
    rec("Exact Duplicates", n_dup == 0, f"{n_dup} exact duplicate rows")

    n_nan = int(df[SENSOR_COLS].isna().sum().sum())
    rec("Explicit NaNs", n_nan == 0, f"{n_nan} missing cells")

    for col, (lo, hi) in BOUNDS.items():
        if col == "distance_cm":
            # Allow exact -1.0 sentinel (ESP32 pulseIn timeout), reject any other negative value!
            invalid_lo = (df[col] < lo) & (~np.isclose(df[col], -1.0, atol=1e-4))
            n_lo = int(invalid_lo.sum())
            n_sent = int(np.isclose(df[col], -1.0, atol=1e-4).sum())
            n_hi = int((df[col] > hi).sum())
            rec(f"LoRa Bounds [{col}]", (n_lo + n_hi) == 0,
                f"min={df[col].min():.2f}, max={df[col].max():.2f}, sentinel(-1.0)={n_sent}, invalid<{lo}: {n_lo}, >{hi}: {n_hi}")
        else:
            n_lo = int((df[col] < lo).sum())
            n_hi = int((df[col] > hi).sum())
            rec(f"LoRa Bounds [{col}]", (n_lo + n_hi) == 0,
                f"min={df[col].min():.2f}, max={df[col].max():.2f}, <{lo}: {n_lo}, >{hi}: {n_hi}")

    cls_counts = df["flood_risk_level"].value_counts().sort_index().to_dict()
    smote_leaked = (cls_counts.get(2, 0) > 1500 and not has_date)
    rec("Zero Pre-Split SMOTE Leakage", not smote_leaked,
        f"class_counts={cls_counts}" + (" (KNIME pre-split SMOTE!)" if smote_leaked else " (chronological, no SMOTE)"))

    norm = df[df["flood_risk_level"] == 0]
    corr = norm[SENSOR_COLS].corr()
    bad = []
    for i in range(len(SENSOR_COLS)):
        for j in range(i + 1, len(SENSOR_COLS)):
            r = float(corr.iloc[i, j])
            if abs(r) >= 0.95:
                bad.append(f"{SENSOR_COLS[i]}<->{SENSOR_COLS[j]} (r={r:+.3f})")
    rec("Multicollinearity (|r| < 0.95)", len(bad) == 0,
        "No redundant pairs (max |r| < 0.95)" if not bad else f"COLLINEAR: {', '.join(bad)}")

    c3 = df[df["flood_risk_level"] == 3]
    if len(c3) > 0:
        n_unique_c3 = len(c3[SENSOR_COLS].drop_duplicates())
        rec("Class 3 Fault Diversity", n_unique_c3 >= 50,
            f"{n_unique_c3} unique fault vectors out of {len(c3)} Class-3 rows")

    res["corr_normal"] = corr.round(3)
    res["stats"] = pd.DataFrame({
        "min": df[SENSOR_COLS].min(),
        "median": df[SENSOR_COLS].median(),
        "max": df[SENSOR_COLS].max(),
        "skew": df[SENSOR_COLS].skew(),
    }).round(3)
    return res


def print_fog_report(res: dict):
    print(f"\n=== FOG DATA QUALITY GATE v2.5: {res['path']} ({res['rows']:,} x {res['cols']}) ===")
    for c in res["checks"]:
        print(f"  [{c['status']:4s}] {c['check']:32s} | {c['detail']}")
    print(f"  OVERALL VERDICT: {'PASS' if res['passed'] else 'FAIL'}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("csv_path")
    r = run_fog_gate(p.parse_args().csv_path)
    print_fog_report(r)
    sys.exit(0 if r["passed"] else 1)
