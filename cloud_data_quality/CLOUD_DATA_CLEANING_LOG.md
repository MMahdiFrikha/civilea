# CIVILEA Cloud Layer — Data Cleaning & Seasonal Feature Engineering Log (v3.0)

- **Raw Source (97.5% window-polluted):** `segura_processed_training_Cloud.csv` (23,011 rows)
- **Clean Continuous Output:** `CIVILEA_Cloud_Segura_v3_0_clean.csv` (23,011 rows, 18 cols)
- **Data Quality Gate:** Raw = **FAIL** -> Cleaned = **PASS**

## 1. Formal Cleaning Log

| # | Issue Detected | Affected Scope | Rule Applied | Engineering Rationale |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Class-3 Synthetic Fault Contamination (97.5% windows polluted!) | 1,840 rows (8.00%), incl. 368 negative rows (-10cm/-500/-100/-1V) | Masked all Class-3 fault rows as NaN and reconstructed continuous daily timeline via DatetimeIndex linear time interpolation | Eliminates 97.5% -> 0.0% fault-window pollution while preserving strict 1-day continuity (23,011 days, 1958-2021) |
| 2 | Synthetic Linear Soil Collinearity (r = -1.000) | All 23,011 rows (KNIME Math Formula #15) | Replaced linear rain formula with 10-day API Soil Sponge (tau=10d) + seasonal evaporation + seepage + ADC noise | Breaks r=-1.000 artifact -> corr(rain, soil) = -0.907; realistic antecedent soil memory |
| 3 | Missing Seasonal Harmonics & Lossless Flow Transform | All 23,011 rows | Engineered Fourier annual harmonics (k=1,2 over 365.25d), multi-scale cumulative rain (6/14/30d), and flow_log1p | Encodes annual Mediterranean seasonality smoothly (Rob Hyndman daily hydrology standard) and tames Flow skew (+3.79 -> +0.18) |

## 2. Before vs. After Sensor Profiling

### Raw Cloud Dataset (`segura_processed_training_Cloud.csv`)

| Feature | min | median | max | skew |
| --- | --- | --- | --- | --- |
| flow_rate_l_min | -100.000 | 18.281 | 652.031 | 3.787 |
| distance_cm | -10.000 | 32.174 | 40.000 | -1.147 |
| rain_raw | -500.000 | 0.000 | 2999.622 | 2.558 |
| soil_raw | 50.000 | 4050.000 | 5000.000 | -2.926 |
| tds_voltage | -1.000 | 1.985 | 3.656 | -4.163 |

### Cleaned Cloud Dataset (`CIVILEA_Cloud_Segura_v3_0_clean.csv`)

| Feature | min | median | max | skew |
| --- | --- | --- | --- | --- |
| flow_rate_l_min | 0.000 | 18.338 | 652.031 | 4.267 |
| distance_cm | 2.000 | 32.529 | 40.000 | -0.885 |
| rain_raw | 0.000 | 0.000 | 2999.622 | 2.446 |
| soil_raw | 1500.000 | 3710.719 | 4095.000 | -1.931 |
| tds_voltage | 1.501 | 1.991 | 3.656 | 0.394 |

### Cleaned Correlation Matrix

| Feature | flow_rate_l_min | distance_cm | rain_raw | soil_raw | tds_voltage |
| --- | --- | --- | --- | --- | --- |
| flow_rate_l_min | 1.000 | -0.412 | 0.396 | -0.421 | 0.463 |
| distance_cm | -0.412 | 1.000 | -0.706 | 0.807 | -0.194 |
| rain_raw | 0.396 | -0.706 | 1.000 | -0.907 | 0.186 |
| soil_raw | -0.421 | 0.807 | -0.907 | 1.000 | -0.195 |
| tds_voltage | 0.463 | -0.194 | 0.186 | -0.195 | 1.000 |
