"""
CIVILEA Executable Data Quality Gate (Fog Layer — Segura 4-Class Gatekeeper)
Checks:
  - Schema & required columns
  - Exact duplicates (catches KNIME pre-split SMOTE clones!)
  - Explicit NaNs
  - Unsigned LoRaWAN physical bounds (catches impossible negative Fault 5 values!)
  - Class balance & pre-split SMOTE signature check
  - Multicollinearity on normal (Class 0) subset (|r| >= 0.95 -> FAIL)
  - Skewness & engineered feature presence
"""
import argparse
import sys
import numpy as np
import pandas as pd

SENSOR_COLS = ["distance_cm", "rain_raw", "flow_rate_l_min", "soil_raw", "tds_voltage"]
UNSIGNED_BOUNDS = {
    "distance_cm":     (0.0, 40.5),
    "rain_raw":        (0.0, 4095.0),
    "flow_rate_l_min": (0.0, 1000.0),
    "soil_raw":        (0.0, 4095.0),
    "tds_voltage":     (0.0, 3.66),
}


def run_fog_gate(csv_path: str) -> dict:
    df = pd.read_csv(csv_path)
    res = {"path": csv_path, "rows": len(df), "cols": len(df.columns), "checks": [], "passed": True}

    def rec(name: str, ok: bool, detail: str, sev: str = "ERROR"):
        res["checks"].append({"check": name, "status": "PASS" if ok else ("WARN" if sev == "WARN" else "FAIL"), "detail": detail})
        if not ok and sev == "ERROR":
            res["passed"] = False

    # 1. Schema
    req = SENSOR_COLS + ["flood_risk_level"]
    miss = [c for c in req if c not in df.columns]
    rec("Schema Columns", len(miss) == 0, "All required columns present" if not miss else f"Missing: {miss}")

    # 2. Date column for chronological split
    has_date = "date" in df.columns
    rec("Chronological Date Column", has_date, "date present (chronological split enabled)" if has_date else "MISSING date (risk of random-split leakage)")

    # 3. Exact duplicates
    n_dup = int(df.duplicated().sum())
    rec("Exact Duplicates", n_dup == 0, f"{n_dup} exact duplicate rows")

    # 4. Explicit NaNs
    n_nan = int(df[SENSOR_COLS].isna().sum().sum())
    rec("Explicit NaNs", n_nan == 0, f"{n_nan} missing cells")

    # 5. Unsigned LoRaWAN physical bounds (catches negative Fault 5!)
    for col, (lo, hi) in UNSIGNED_BOUNDS.items():
        n_lo = int((df[col] < lo).sum())
        n_hi = int((df[col] > hi).sum())
        rec(f"LoRa Unsigned Bounds [{col}]", (n_lo + n_hi) == 0,
            f"min={df[col].min():.2f}, max={df[col].max():.2f}, <{lo}: {n_lo}, >{hi}: {n_hi}")

    # 6. Pre-split SMOTE leakage check (Class 2 == 2070 = 690*3 in raw KNIME export)
    cls_counts = df["flood_risk_level"].value_counts().sort_index().to_dict()
    smote_leaked = (cls_counts.get(2, 0) > 1000 and not has_date)
    rec("Zero Pre-Split SMOTE Leakage", not smote_leaked,
        f"class_counts={cls_counts}" + (" (KNIME pre-split SMOTE detected!)" if smote_leaked else " (untouched pre-split distribution)"))

    # 7. Multicollinearity on Class 0 (Normal)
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

    # 8. Class 3 fault diversity (check if faults are hardcoded constants)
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
    print(f"\n=== FOG DATA QUALITY GATE: {res['path']} ({res['rows']:,} x {res['cols']}) ===")
    for c in res["checks"]:
        print(f"  [{c['status']:4s}] {c['check']:34s} | {c['detail']}")
    print(f"  OVERALL VERDICT: {'PASS' if res['passed'] else 'FAIL'}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("csv_path")
    r = run_fog_gate(p.parse_args().csv_path)
    print_fog_report(r)
    sys.exit(0 if r["passed"] else 1)
