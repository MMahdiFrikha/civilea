# CIVILEA Edge Layer — Data Cleaning & Feature Engineering Log (v2.3)

- **Raw Source (immutable):** `CIVILEA_ESP32_Master_Training_Data2.csv` (282,456 rows)
- **Cleaned Output:** `CIVILEA_ESP32_Master_Training_Data_v2_3_clean.csv` (282,448 rows, retained 99.997%)
- **Data Quality Gate:** Raw = **FAIL** -> Cleaned = **PASS**

## 1. Formal Cleaning Log

| # | Issue Detected | Affected Scope | Rule Applied | Engineering Rationale |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Mixed Timestamp Formats | 10,608 rows | Parsed with format='mixed' & standardized to ISO-8601 (%Y-%m-%dT%H:%M:%S); sorted chronologically | Rescued 100% of timestamps with seconds (0 rows lost) |
| 2 | Disguised Missing Values (TDS_V < 0.001V) | 8 rows (0.0028%) | Dropped rows with physically impossible <0.001V conductivity | Prevents disconnected-probe artifacts from polluting normal baseline |
| 3 | Exact Duplicates | 0 rows | Verified 0 exact duplicates | Ensures unbiased empirical density estimation |
| 4 | Extreme Flow Skewness (Lossless Transform) | Full [0, 1000] L/min (raw skew +13.51) | Preserved full [0, 1000] L/min range (zero capping) & engineered Flow_log1p = log1p(Flow_Lmin) | Reduces flow skew from +13.51 to +3.04 without losing extreme flood magnitudes; expands 0-30 L/min to 50% of [0,1] scale |
| 5 | Perfect Multicollinearity (Distance <-> Soil r=+1.000) | 282,456 rows (KNIME Math Formula #24) | Replaced linear Level_m formula with Antecedent Precipitation Index (API) exponential-decay soil model (tau=18h) + seepage + ADC noise (2250-4050) | Breaks synthetic collinearity: corr(Dist,Soil)=+0.307, corr(Rain,Soil)=-0.707 |
| 6 | Irregular Time Gaps (up to 14 days) | 40,968 gaps > 2h | Assigned contiguous segment_id (40,969 segments); 10-step AE windows strictly confined within segments | Prevents sliding windows from stitching across multi-day telemetry gaps |

## 2. Before vs. After Sensor Profiling

### Raw Dataset (`CIVILEA_ESP32_Master_Training_Data2.csv`)

| Feature | min | median | max | skew | kurt |
| --- | --- | --- | --- | --- | --- |
| TDS_V | 0.000 | 0.795 | 2.330 | 0.036 | 1.089 |
| Flow_Lmin | 0.000 | 0.027 | 1000.000 | 13.503 | 217.762 |
| Distance_cm | 5.000 | 39.167 | 40.000 | -6.443 | 56.082 |
| Rain_ADC | 0.000 | 77.922 | 2600.000 | 0.675 | 5.198 |
| Soil_ADC | 2250.000 | 4051.112 | 4095.000 | -6.443 | 56.082 |

### Cleaned Dataset (`CIVILEA_ESP32_Master_Training_Data_v2_3_clean.csv`)

| Feature | min | median | max | skew | kurt |
| --- | --- | --- | --- | --- | --- |
| TDS_V | 0.002 | 0.795 | 2.330 | 0.036 | 1.089 |
| Flow_Lmin | 0.000 | 0.027 | 1000.000 | 13.507 | 217.850 |
| Distance_cm | 5.000 | 39.167 | 40.000 | -6.446 | 56.127 |
| Rain_ADC | 0.000 | 77.912 | 2600.000 | 0.675 | 5.198 |
| Soil_ADC | 2250.000 | 3692.217 | 4095.000 | -0.847 | -0.362 |

### Normal Subset Correlation Matrix (Cleaned, `risk == 0`)

| Feature | TDS_V | Flow_Lmin | Distance_cm | Rain_ADC | Soil_ADC |
| --- | --- | --- | --- | --- | --- |
| TDS_V | 1.000 | -0.236 | 0.372 | -0.079 | 0.294 |
| Flow_Lmin | -0.236 | 1.000 | -0.882 | 0.026 | -0.205 |
| Distance_cm | 0.372 | -0.882 | 1.000 | -0.051 | 0.307 |
| Rain_ADC | -0.079 | 0.026 | -0.051 | 1.000 | -0.707 |
| Soil_ADC | 0.294 | -0.205 | 0.307 | -0.707 | 1.000 |
