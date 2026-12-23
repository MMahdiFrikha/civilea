-- ============================================================================
-- CIVILEA — Production Star Schema Migration (Supabase / PostgreSQL)
-- Combines OLTP IoT Operations + OLAP Star Schema Analytics
-- Safe to run alongside your existing legacy `forecasts` table.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. DIMENSION TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS dim_station (
    station_id              TEXT PRIMARY KEY,
    station_name            TEXT NOT NULL,
    dev_eui                 TEXT UNIQUE NOT NULL,
    latitude                DOUBLE PRECISION NOT NULL,
    longitude               DOUBLE PRECISION NOT NULL,
    max_depth_cm            DOUBLE PRECISION NOT NULL DEFAULT 40.0,
    failsafe_height_cm      DOUBLE PRECISION NOT NULL DEFAULT 16.0,
    critical_clearance_cm   DOUBLE PRECISION NOT NULL DEFAULT 12.0,
    warning_clearance_cm    DOUBLE PRECISION NOT NULL DEFAULT 22.0,
    edge_anomaly_threshold  DOUBLE PRECISION NOT NULL DEFAULT 3.5,
    heartbeat_sec           INTEGER NOT NULL DEFAULT 30,
    auto_valve_on_class2    BOOLEAN NOT NULL DEFAULT TRUE,
    status                  TEXT NOT NULL DEFAULT 'online',
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_clearance_order CHECK (critical_clearance_cm < warning_clearance_cm)
);

CREATE TABLE IF NOT EXISTS dim_risk_class (
    fog_class_id            SMALLINT PRIMARY KEY,
    code                    TEXT UNIQUE NOT NULL, -- SAFE, WARNING, DANGER, FAULT
    label                   TEXT NOT NULL,
    mqtt_topic              TEXT NOT NULL,
    default_qos             SMALLINT NOT NULL CHECK (default_qos IN (0, 1, 2)),
    recommended_valve_pct   INTEGER NOT NULL CHECK (recommended_valve_pct BETWEEN 0 AND 100),
    blocks_cloud_forecast   BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS dim_model_version (
    model_id                TEXT PRIMARY KEY,
    tier                    TEXT NOT NULL CHECK (tier IN ('edge', 'fog', 'cloud')),
    algorithm               TEXT NOT NULL,
    target_feature          TEXT NOT NULL,
    version                 TEXT NOT NULL,
    test_metric_summary     TEXT,
    deployed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Full Metrological Sensor Dimension (8 IoT Sensor Characteristics + Remote Calibration)
CREATE TABLE IF NOT EXISTS dim_sensor (
    sensor_id               TEXT PRIMARY KEY,
    station_id              TEXT NOT NULL REFERENCES dim_station(station_id) ON DELETE CASCADE,
    sensor_type             TEXT NOT NULL CHECK (sensor_type IN ('ultrasonic', 'flow', 'rain', 'soil', 'tds', 'failsafe')),
    hardware_model          TEXT NOT NULL,
    gpio_pin                TEXT NOT NULL,
    supply_voltage_v        DOUBLE PRECISION NOT NULL,
    uses_voltage_divider    BOOLEAN NOT NULL DEFAULT FALSE,

    -- 1. Operating Range & Span
    range_min               DOUBLE PRECISION NOT NULL,
    range_max               DOUBLE PRECISION NOT NULL,
    unit                    TEXT NOT NULL,

    -- 2. Sensitivity
    sensitivity_desc        TEXT NOT NULL,

    -- 3. Resolution
    resolution_value        DOUBLE PRECISION NOT NULL,
    resolution_desc         TEXT NOT NULL,

    -- 4. Linearity & Remote Software Calibration (y_cal = cal_scale_m * x_raw + cal_offset_b - drift_offset)
    linearity_err_pct       DOUBLE PRECISION,
    cal_scale_m             DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    cal_offset_b            DOUBLE PRECISION NOT NULL DEFAULT 0.0,

    -- 5. Accuracy (Systematic Error Tolerance)
    accuracy_tolerance      DOUBLE PRECISION NOT NULL,

    -- 6. Precision (Random Variance / Std Dev)
    precision_stddev        DOUBLE PRECISION,

    -- 7. Repeatability
    repeatability_err       DOUBLE PRECISION,

    -- 8. Calibration Drift
    drift_rate_per_month    DOUBLE PRECISION DEFAULT 0.0,
    drift_offset            DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    last_calibrated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Live Operational Health
    health_status           TEXT NOT NULL DEFAULT 'healthy' CHECK (health_status IN ('healthy', 'warning', 'fault')),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. FACT TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS fact_telemetry (
    telemetry_id            BIGSERIAL PRIMARY KEY,
    recorded_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    station_id              TEXT NOT NULL REFERENCES dim_station(station_id),
    fog_class_id            SMALLINT NOT NULL REFERENCES dim_risk_class(fog_class_id),
    distance_cm             DOUBLE PRECISION NOT NULL,
    flow_rate_l_min         DOUBLE PRECISION NOT NULL,
    rain_raw                INTEGER NOT NULL,
    soil_raw                INTEGER NOT NULL,
    tds_voltage             DOUBLE PRECISION NOT NULL,
    edge_ai_score           DOUBLE PRECISION NOT NULL,
    overflow_alert          BOOLEAN NOT NULL DEFAULT FALSE,
    ai_anomaly_alert        BOOLEAN NOT NULL DEFAULT FALSE,
    valve_opening_pct       INTEGER NOT NULL DEFAULT 0 CHECK (valve_opening_pct BETWEEN 0 AND 100),
    synced_to_cloud         BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX IF NOT EXISTS idx_fact_telemetry_station_time
    ON fact_telemetry (station_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS fact_forecasts (
    forecast_id                 BIGSERIAL PRIMARY KEY,
    generated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    telemetry_id                BIGINT REFERENCES fact_telemetry(telemetry_id) ON DELETE SET NULL,
    station_id                  TEXT NOT NULL REFERENCES dim_station(station_id),
    distance_model_id           TEXT NOT NULL REFERENCES dim_model_version(model_id),
    flow_model_id               TEXT NOT NULL REFERENCES dim_model_version(model_id),
    soil_model_id               TEXT NOT NULL REFERENCES dim_model_version(model_id),
    horizon_steps               INTEGER NOT NULL DEFAULT 24,
    step_interval_sec           INTEGER NOT NULL DEFAULT 3600,
    prediction_distance         JSONB NOT NULL,
    prediction_flow_rate        JSONB NOT NULL,
    prediction_soil_raw         JSONB NOT NULL,
    min_projected_clearance_cm  DOUBLE PRECISION NOT NULL,
    breach_step                 TEXT -- e.g. 't+4' if critical threshold projected to breach
);

CREATE INDEX IF NOT EXISTS idx_fact_forecasts_station_time
    ON fact_forecasts (station_id, generated_at DESC);

CREATE TABLE IF NOT EXISTS fact_weather_context (
    weather_id                  BIGSERIAL PRIMARY KEY,
    fetched_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    station_id                  TEXT NOT NULL REFERENCES dim_station(station_id),
    source                      TEXT NOT NULL DEFAULT 'open-meteo',
    rain_probability_pct        INTEGER CHECK (rain_probability_pct BETWEEN 0 AND 100),
    precip_next_6h_mm           DOUBLE PRECISION,
    temperature_c               DOUBLE PRECISION,
    humidity_pct                INTEGER,
    wind_speed_kmh              DOUBLE PRECISION,
    weather_code                INTEGER
);

CREATE INDEX IF NOT EXISTS idx_fact_weather_station_time
    ON fact_weather_context (station_id, fetched_at DESC);

-- Connected directly to Station, Telemetry, Forecast, Sensor, and Weather!
CREATE TABLE IF NOT EXISTS fact_operator_actions (
    action_id                   BIGSERIAL PRIMARY KEY,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    station_id                  TEXT NOT NULL REFERENCES dim_station(station_id),
    telemetry_id                BIGINT REFERENCES fact_telemetry(telemetry_id) ON DELETE SET NULL,
    forecast_id                 BIGINT REFERENCES fact_forecasts(forecast_id) ON DELETE SET NULL,
    sensor_id                   TEXT REFERENCES dim_sensor(sensor_id) ON DELETE SET NULL,
    weather_id                  BIGINT REFERENCES fact_weather_context(weather_id) ON DELETE SET NULL,
    trigger_source              TEXT NOT NULL CHECK (trigger_source IN ('telemetry', 'forecast', 'sensor_fault', 'weather', 'manual')),
    action_type                 TEXT NOT NULL, -- e.g. 'VALVE_ADJUST', 'QOS2_ALERT', 'SENSOR_CALIBRATE', 'MAINTENANCE'
    commanded_valve_pct         INTEGER CHECK (commanded_valve_pct BETWEEN 0 AND 100),
    status                      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'completed', 'dismissed')),
    operator_note               TEXT
);

CREATE INDEX IF NOT EXISTS idx_fact_actions_station_time
    ON fact_operator_actions (station_id, created_at DESC);

-- Persisted Station Event & Notification Bell Log
CREATE TABLE IF NOT EXISTS fact_notifications (
    event_id                    BIGSERIAL PRIMARY KEY,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    station_id                  TEXT NOT NULL REFERENCES dim_station(station_id) ON DELETE CASCADE,
    telemetry_id                BIGINT REFERENCES fact_telemetry(telemetry_id) ON DELETE SET NULL,
    action_id                   BIGINT REFERENCES fact_operator_actions(action_id) ON DELETE SET NULL,
    fog_class_id                SMALLINT NOT NULL DEFAULT 0 REFERENCES dim_risk_class(fog_class_id),
    category                    TEXT NOT NULL DEFAULT 'telemetry'
                                CHECK (category IN ('telemetry', 'alert', 'maintenance', 'action', 'config')),
    severity                    SMALLINT NOT NULL DEFAULT 0 CHECK (severity IN (0, 1, 2)),
    message                     TEXT NOT NULL,
    detail                      TEXT NOT NULL DEFAULT '',
    is_read                     BOOLEAN NOT NULL DEFAULT FALSE,
    read_at                     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_fact_notifications_station_time
    ON fact_notifications (station_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. SEED DATA FOR CIVILEA STATION 0 & 6 SENSORS
-- ----------------------------------------------------------------------------

INSERT INTO dim_station (
    station_id, station_name, dev_eui, latitude, longitude,
    max_depth_cm, failsafe_height_cm, critical_clearance_cm, warning_clearance_cm
) VALUES (
    '0', 'Barrage Beni M''Tir · Prototype Twin', '4422222222222244', 36.7469, 8.7419,
    40.0, 16.0, 12.0, 22.0
) ON CONFLICT (station_id) DO NOTHING;

INSERT INTO dim_risk_class (fog_class_id, code, label, mqtt_topic, default_qos, recommended_valve_pct, blocks_cloud_forecast)
VALUES
    (0, 'SAFE',    'Class 0 · Safe',           'civilea/cloud/telemetry',   0, 20, FALSE),
    (1, 'WARNING', 'Class 1 · Warning',        'civilea/cloud/telemetry',   1, 45, FALSE),
    (2, 'DANGER',  'Class 2 · Critical Surge', 'civilea/cloud/alerts',      2, 75, FALSE),
    (3, 'FAULT',   'Class 3 · Hardware Fault', 'civilea/cloud/maintenance', 1, 20, TRUE)
ON CONFLICT (fog_class_id) DO NOTHING;

INSERT INTO dim_model_version (model_id, tier, algorithm, target_feature, version, test_metric_summary)
VALUES
    ('edge-if-v1',      'edge',  'IsolationForest', '5D_anomaly',      '1.0', '100 trees · Recall 1.00 · Precision 0.98'),
    ('fog-xgb-4c-v1',   'fog',   'XGBoost',         'fog_class_4',     '1.0', '99.96% accuracy · 100% Class 3 F1'),
    ('cloud-xgb-dist',  'cloud', 'XGBoost',         'distance_cm',     '1.0', 'Risk 0 MAE 0.146–0.509 cm'),
    ('cloud-lgb-dist',  'cloud', 'LightGBM',        'distance_cm',     '1.0', 'Risk 2 Err 6.08% (beats XGB 7.20%)'),
    ('cloud-lgb-flow',  'cloud', 'LightGBM',        'flow_rate_l_min', '1.0', 'Winner across Risk 2 surges'),
    ('cloud-xgb-soil',  'cloud', 'XGBoost',         'soil_raw',        '1.0', 'Winner across all horizons (0.65–1.47%)')
ON CONFLICT (model_id) DO NOTHING;

INSERT INTO dim_sensor (
    sensor_id, station_id, sensor_type, hardware_model, gpio_pin, supply_voltage_v, uses_voltage_divider,
    range_min, range_max, unit, sensitivity_desc, resolution_value, resolution_desc,
    linearity_err_pct, cal_scale_m, cal_offset_b, accuracy_tolerance, precision_stddev, repeatability_err, drift_rate_per_month
) VALUES
    ('s-ultra-0', '0', 'ultrasonic', 'HC-SR04 / HY-SRF05', 'GPIO 22 (Trig) / GPIO 25 (Echo)', 5.0, TRUE,
     2.0, 40.0, 'cm', '58 µs/cm round-trip echo', 0.3, '0.3 cm acoustic resolution',
     1.0, 2.0, 0.0, 0.5, 0.2, 0.3, 0.05),
    ('s-flow-0', '0', 'flow', 'YF-S201 Hall-Effect', 'GPIO 14 (ISR INPUT_PULLUP)', 5.0, FALSE,
     1.0, 30.0, 'L/min', '7.5 Hz per L/min (~450 pulses/L)', 0.1, '0.1 L/min (2000µs debounce)',
     2.0, 1.0, 0.0, 1.5, 0.4, 0.5, 0.10),
    ('s-puck-0', '0', 'failsafe', 'XKC-Y25-PNP Non-Contact', 'GPIO 27 (INPUT_PULLDOWN)', 5.0, TRUE,
     0.0, 1.0, 'bool', 'Binary capacitive threshold through plastic', 1.0, '1-bit binary (HIGH/LOW)',
     0.0, 1.0, 0.0, 0.2, 0.0, 0.1, 0.0),
    ('s-rain-0', '0', 'rain', 'FR-04 Resistive Plate', 'GPIO 32 (12-bit ADC)', 3.3, FALSE,
     0.0, 4095.0, 'ADC', 'Inverted conductivity (~0.806 mV/LSB)', 0.806, '12-bit ADC @ 3.3V (0.806 mV/LSB)',
     3.5, 1.0, 0.0, 25.0, 10.0, 15.0, 1.5),
    ('s-soil-0', '0', 'soil', 'Capacitive Soil Probe', 'GPIO 33 (12-bit ADC)', 3.3, FALSE,
     850.0, 2700.0, 'ADC', '2700 ADC dry air -> 850 ADC saturated', 0.806, '12-bit ADC @ 3.3V (0.806 mV/LSB)',
     2.5, 1.0, 0.0, 20.0, 8.0, 12.0, 1.0),
    ('s-tds-0', '0', 'tds', 'Analog TDS Conductivity', 'GPIO 34 (12-bit ADC)', 3.3, FALSE,
     0.0, 3.3, 'V', 'Conductivity voltage proportional to ppm', 0.0008, '12-bit ADC @ 3.3V (0.8 mV)',
     2.0, 1.0, 0.0, 0.05, 0.02, 0.03, 0.02)
ON CONFLICT (sensor_id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 4. ANALYTICS & DASHBOARD VIEWS
-- ----------------------------------------------------------------------------

-- Applies live remote calibration (y = m*x + b - drift) from dim_sensor without reflashing ESP32!
CREATE OR REPLACE VIEW v_calibrated_telemetry AS
SELECT
    t.telemetry_id,
    t.recorded_at,
    t.station_id,
    t.fog_class_id,
    r.code AS fog_class_code,
    ROUND((t.distance_cm * COALESCE(su.cal_scale_m, 1.0) / 2.0 + COALESCE(su.cal_offset_b, 0.0) - COALESCE(su.drift_offset, 0.0))::numeric, 2) AS calibrated_distance_cm,
    ROUND((t.flow_rate_l_min * COALESCE(sf.cal_scale_m, 1.0) + COALESCE(sf.cal_offset_b, 0.0) - COALESCE(sf.drift_offset, 0.0))::numeric, 2) AS calibrated_flow_l_min,
    t.rain_raw,
    t.soil_raw,
    ROUND((t.tds_voltage * COALESCE(st.cal_scale_m, 1.0) + COALESCE(st.cal_offset_b, 0.0) - COALESCE(st.drift_offset, 0.0))::numeric, 3) AS calibrated_tds_v,
    t.edge_ai_score,
    t.overflow_alert,
    t.ai_anomaly_alert,
    t.valve_opening_pct
FROM fact_telemetry t
JOIN dim_risk_class r ON r.fog_class_id = t.fog_class_id
LEFT JOIN dim_sensor su ON su.station_id = t.station_id AND su.sensor_type = 'ultrasonic'
LEFT JOIN dim_sensor sf ON sf.station_id = t.station_id AND sf.sensor_type = 'flow'
LEFT JOIN dim_sensor st ON st.station_id = t.station_id AND st.sensor_type = 'tds';

-- Single fast query for Angular /overview page
CREATE OR REPLACE VIEW v_dashboard_latest AS
SELECT
    s.station_id,
    s.station_name,
    s.dev_eui,
    s.critical_clearance_cm,
    s.warning_clearance_cm,
    t.telemetry_id,
    t.recorded_at,
    t.fog_class_id,
    t.distance_cm,
    t.flow_rate_l_min,
    t.rain_raw,
    t.soil_raw,
    t.tds_voltage,
    t.edge_ai_score,
    t.overflow_alert,
    t.valve_opening_pct,
    f.forecast_id,
    f.distance_model_id,
    f.prediction_distance,
    f.prediction_flow_rate,
    f.prediction_soil_raw,
    f.min_projected_clearance_cm,
    f.breach_step,
    w.weather_id,
    w.rain_probability_pct,
    w.precip_next_6h_mm,
    w.temperature_c,
    w.humidity_pct,
    s.edge_anomaly_threshold,
    s.heartbeat_sec,
    s.auto_valve_on_class2,
    t.ai_anomaly_alert
FROM dim_station s
LEFT JOIN LATERAL (
    SELECT * FROM fact_telemetry ft
    WHERE ft.station_id = s.station_id
    ORDER BY ft.recorded_at DESC
    LIMIT 1
) t ON TRUE
LEFT JOIN LATERAL (
    SELECT * FROM fact_forecasts ff
    WHERE ff.station_id = s.station_id
    ORDER BY ff.generated_at DESC
    LIMIT 1
) f ON TRUE
LEFT JOIN LATERAL (
    SELECT * FROM fact_weather_context fw
    WHERE fw.station_id = s.station_id
    ORDER BY fw.fetched_at DESC
    LIMIT 1
) w ON TRUE;
