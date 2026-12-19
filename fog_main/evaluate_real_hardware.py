"""
CIVILEA — Real-Hardware Accuracy & Confusion Matrix Evaluator
Use this script after running physical tank tests (Class 0, 1, 2, 3) to compute
true real-world classification accuracy, precision/recall/F1, and forecast MAE.

Usage:
  python evaluate_real_hardware.py --demo
  python evaluate_real_hardware.py --csv my_tank_trials.csv
"""

from __future__ import annotations

import argparse
import csv
from collections import Counter


def evaluate_rows(rows: list[dict[str, str]]) -> dict:
    classes = [0, 1, 2, 3]
    matrix = {t: Counter() for t in classes}
    dist_errors: list[float] = []
    flow_errors: list[float] = []

    for r in rows:
        y_true = int(r["true_class"])
        y_pred = int(r["predicted_class"])
        matrix[y_true][y_pred] += 1

        if r.get("true_distance_cm") and r.get("predicted_distance_cm"):
            dist_errors.append(abs(float(r["true_distance_cm"]) - float(r["predicted_distance_cm"])))
        if r.get("true_flow_l_min") and r.get("predicted_flow_l_min"):
            flow_errors.append(abs(float(r["true_flow_l_min"]) - float(r["predicted_flow_l_min"])))

    total = sum(sum(c.values()) for c in matrix.values())
    correct = sum(matrix[c][c] for c in classes)
    acc = (correct / total * 100.0) if total else 0.0

    per_class = {}
    for c in classes:
        tp = matrix[c][c]
        fp = sum(matrix[other][c] for other in classes if other != c)
        fn = sum(matrix[c][other] for other in classes if other != c)
        prec = tp / (tp + fp) if (tp + fp) else 0.0
        rec = tp / (tp + fn) if (tp + fn) else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0
        per_class[c] = {"precision": round(prec, 4), "recall": round(rec, 4), "f1": round(f1, 4), "support": tp + fn}

    return {
        "total_trials": total,
        "accuracy_pct": round(acc, 2),
        "confusion_matrix": {c: [matrix[c][k] for k in classes] for c in classes},
        "per_class": per_class,
        "distance_mae_cm": round(sum(dist_errors) / len(dist_errors), 3) if dist_errors else None,
        "flow_mae_l_min": round(sum(flow_errors) / len(flow_errors), 3) if flow_errors else None,
    }


def print_report(res: dict) -> None:
    print("\n================ CIVILEA REAL-HARDWARE EVALUATION ================")
    print(f"Total Physical Trials : {res['total_trials']}")
    print(f"Overall Accuracy      : {res['accuracy_pct']:.2f}%")
    if res["distance_mae_cm"] is not None:
        print(f"Distance Forecast MAE : {res['distance_mae_cm']:.3f} cm")
    if res["flow_mae_l_min"] is not None:
        print(f"Outflow Forecast MAE  : {res['flow_mae_l_min']:.3f} L/min")

    print("\n--- Per-Class Metrics ---")
    for cls, m in res["per_class"].items():
        print(f"Class {cls}: Precision={m['precision']:.4f} | Recall={m['recall']:.4f} | F1={m['f1']:.4f} | Support={m['support']}")

    print("\n--- Confusion Matrix (Rows=True, Cols=Pred 0..3) ---")
    for cls, row in res["confusion_matrix"].items():
        print(f"True {cls}: {row}")
    print("==================================================================\n")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", help="Path to CSV of real physical trials")
    parser.add_argument("--demo", action="store_true", help="Run built-in self-test demo")
    args = parser.parse_args()

    if args.demo or not args.csv:
        demo_rows = [
            {"true_class": "0", "predicted_class": "0", "true_distance_cm": "32.0", "predicted_distance_cm": "31.6", "true_flow_l_min": "12.0", "predicted_flow_l_min": "12.8"},
            {"true_class": "0", "predicted_class": "0", "true_distance_cm": "30.5", "predicted_distance_cm": "30.1", "true_flow_l_min": "14.0", "predicted_flow_l_min": "13.2"},
            {"true_class": "1", "predicted_class": "1", "true_distance_cm": "18.0", "predicted_distance_cm": "17.4", "true_flow_l_min": "45.0", "predicted_flow_l_min": "49.5"},
            {"true_class": "1", "predicted_class": "2", "true_distance_cm": "14.2", "predicted_distance_cm": "13.1", "true_flow_l_min": "60.0", "predicted_flow_l_min": "67.0"},
            {"true_class": "2", "predicted_class": "2", "true_distance_cm": "8.4", "predicted_distance_cm": "7.9", "true_flow_l_min": "110.0", "predicted_flow_l_min": "101.2"},
            {"true_class": "3", "predicted_class": "3", "true_distance_cm": "", "predicted_distance_cm": "", "true_flow_l_min": "", "predicted_flow_l_min": ""},
        ]
        res = evaluate_rows(demo_rows)
        print_report(res)
        assert res["total_trials"] == 6
        assert res["per_class"][3]["f1"] == 1.0
        return

    with open(args.csv, "r", encoding="utf-8") as fp:
        rows = list(csv.DictReader(fp))
    print_report(evaluate_rows(rows))


if __name__ == "__main__":
    main()
