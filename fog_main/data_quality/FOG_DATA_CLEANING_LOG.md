# CIVILEA Fog Layer — Data Cleaning & Temporal Feature Engineering Log (v2.5)

- **Old Source (Leaked):** `segura_processed_training3.csv` (24,391 rows)
- **Clean Temporal Output:** `CIVILEA_Fog_4Class_v2_5_temporal.csv` (23,011 rows, 20 cols, 17 ML features)
- **Data Quality Gate:** Old = **FAIL** -> Cleaned v2.5 = **PASS**

## 1. Formal Cleaning & Engineering Log

| # | Issue / Enhancement | Affected Scope | Rule Applied | Engineering Rationale |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Defensive Short-Gap Time Interpolation | 0 NaNs before -> 0 after | Applied DatetimeIndex linear time interpolation (limit=3 consecutive steps) before feature engineering | Preserves hydrological continuity for 1-3 step sensor drops (avoids global median/mode cliff jumps) |
| 2 | Pre-Split SMOTE Data Leakage & Duplicates | 24,391 rows (1,380 KNIME SMOTE clones, 366 exact dupes) | Started from pre-SMOTE dated Segura (23,011 daily rows, 1958-2021, 0 dupes) + 5-fold TimeSeriesSplit | Zero temporal or SMOTE leakage; replaces synthetic interpolation with fold-internal balanced class weights |
| 3 | Class-3 Faults Aligned to Signed int16_t (-1.0cm Sentinel) | 1,840 Class-3 rows (replaced 368 KNIME negative rows) | Added exact -1.0cm ESP32 pulseIn timeout sentinel alongside TDS=0V, 0.0cm dropout, and jittered Faults 1-4 | Matches ESP32 int16_t water_clearance wire format; prevents silent frame drops when ultrasonic unplugs |
| 4 | Static Single-Row Label Blind Spot (Sudden Jumps) | 750 temporal transition events across 1958-2021 (300 Flash-Flood Shocks, 200 Wall Breaches, 250 Mudslide ΔTDS) | Enriched timeline with velocity-driven temporal escalations & 5 rate-of-change features (delta_dist/soil/rain/flow/tds) | Enables Fog XGBoost to classify sudden calm->storm shocks as Class 2 Danger even at moderate water clearance |
| 5 | Multicollinearity Check (API Soil Sponge) | Normal Class-0 subset | Verified daily API Soil Sponge: corr(rain,soil)=-0.232, corr(dist,soil)=+0.545 | Eliminates KNIME's r=-1.000 artifact while preserving natural post-rain soil lag |

## 2. Before vs. After Profiling

### Old Fog Dataset (`segura_processed_training3.csv`)

| Feature | min | median | max | skew |
| --- | --- | --- | --- | --- |
| distance_cm | -10.000 | 31.139 | 40.000 | -0.918 |
| rain_raw | -500.000 | 0.000 | 2999.622 | 1.904 |
| flow_rate_l_min | -100.000 | 19.297 | 652.031 | 3.654 |
| soil_raw | 50.000 | 4050.000 | 5000.000 | -2.361 |
| tds_voltage | -1.000 | 1.993 | 3.656 | -4.102 |

### Cleaned Temporal Fog Dataset (`CIVILEA_Fog_4Class_v2_5_temporal.csv`)

| Feature | min | median | max | skew |
| --- | --- | --- | --- | --- |
| distance_cm | -1.000 | 31.629 | 40.000 | -0.876 |
| rain_raw | 0.000 | 0.000 | 2999.622 | 2.367 |
| flow_rate_l_min | 0.000 | 18.338 | 652.031 | 4.128 |
| soil_raw | 1.211 | 3983.135 | 4095.000 | -2.072 |
| tds_voltage | 0.000 | 1.990 | 3.656 | -1.915 |

### Normal (Class 0) Correlation Matrix (Cleaned v2.5)

| Feature | distance_cm | rain_raw | flow_rate_l_min | soil_raw | tds_voltage |
| --- | --- | --- | --- | --- | --- |
| distance_cm | 1.000 | -0.057 | -0.331 | 0.545 | -0.122 |
| rain_raw | -0.057 | 1.000 | -0.002 | -0.232 | 0.005 |
| flow_rate_l_min | -0.331 | -0.002 | 1.000 | -0.231 | 0.328 |
| soil_raw | 0.545 | -0.232 | -0.231 | 1.000 | -0.091 |
| tds_voltage | -0.122 | 0.005 | 0.328 | -0.091 | 1.000 |
