# CIVILEA Fog Layer — Data Cleaning & Feature Engineering Log (v2.3)

- **Old Source (Leaked):** `segura_processed_training3.csv` (24,391 rows)
- **Clean Source (Pre-SMOTE):** `segura_processed_training_Cloud.csv` -> `CIVILEA_Fog_4Class_v2_3_clean.csv` (23,011 rows, 15 cols)
- **Data Quality Gate:** Old = **FAIL** -> Cleaned = **PASS**

## 1. Formal Cleaning Log

| # | Issue Detected | Affected Scope | Rule Applied | Engineering Rationale |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Pre-Split SMOTE Data Leakage & Duplicates | 24,391 rows (1,380 KNIME SMOTE clones, 366 exact dupes) | Switched source to pre-SMOTE dated Segura dataset (23,011 daily rows, 1958-2021, 0 dupes) | Eliminates train->test leakage; enables strict chronological 80/20 split (1958-2008 / 2009-2021) |
| 2 | Perfect Multicollinearity (rain_raw <-> soil_raw r=-1.000) | 18,690 Class-0 rows (KNIME Math Formula #15) | Replaced linear formula with daily API Soil Sponge (tau=3d decay) + seepage + N(0,35) ADC noise | Breaks r=-1.000 collinearity -> corr(rain,soil)=-0.240, corr(dist,soil)=+0.532 |
| 3 | Impossible Negative Class-3 Faults & Hardcoded Constants | 1,840 Class-3 rows (368 negative, only 5 unique fault vectors) | Replaced Fault 5 with unsigned LoRaWAN dead-sensor faults (TDS=0V / Dist=0cm) + jittered all 5 fault regions | Matches uint16_t LoRa payload spec; prevents tree memorization of 5 magic points |
| 4 | Missing Cyclical & Hydrological Domain Features | All 23,011 rows | Engineered month_sin, month_cos, tank_fullness, rain_rolling_sum_6, flow_log1p, soil_rain_mismatch, dist_flow_ratio | Captures Mediterranean seasonality & physics interactions (e.g., high flow on empty tank, wet soil with zero rain) |

## 2. Before vs. After Profiling

### Old Fog Dataset (`segura_processed_training3.csv`)

| Feature | min | median | max | skew |
| --- | --- | --- | --- | --- |
| distance_cm | -10.000 | 31.139 | 40.000 | -0.918 |
| rain_raw | -500.000 | 0.000 | 2999.622 | 1.904 |
| flow_rate_l_min | -100.000 | 19.297 | 652.031 | 3.654 |
| soil_raw | 50.000 | 4050.000 | 5000.000 | -2.361 |
| tds_voltage | -1.000 | 1.993 | 3.656 | -4.102 |

### Cleaned Fog Dataset (`CIVILEA_Fog_4Class_v2_3_clean.csv`)

| Feature | min | median | max | skew |
| --- | --- | --- | --- | --- |
| distance_cm | 0.000 | 32.335 | 40.000 | -0.946 |
| rain_raw | 0.000 | 0.000 | 2999.622 | 2.594 |
| flow_rate_l_min | 0.000 | 18.281 | 652.031 | 4.556 |
| soil_raw | 1.211 | 3988.332 | 4095.000 | -2.285 |
| tds_voltage | 0.000 | 1.980 | 3.656 | -2.572 |

### Normal (Class 0) Correlation Matrix (Cleaned)

| Feature | distance_cm | rain_raw | flow_rate_l_min | soil_raw | tds_voltage |
| --- | --- | --- | --- | --- | --- |
| distance_cm | 1.000 | -0.059 | -0.355 | 0.532 | -0.119 |
| rain_raw | -0.059 | 1.000 | -0.003 | -0.240 | 0.002 |
| flow_rate_l_min | -0.355 | -0.003 | 1.000 | -0.255 | 0.332 |
| soil_raw | 0.532 | -0.240 | -0.255 | 1.000 | -0.091 |
| tds_voltage | -0.119 | 0.002 | 0.332 | -0.091 | 1.000 |
