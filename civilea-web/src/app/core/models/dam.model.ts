export type FogClass = 0 | 1 | 2 | 3;

export type MqttQos = 0 | 1 | 2;

export type CloudModelName =
  | 'Residual-XGBoost (Calm)'
  | 'DLinear-Ridge (Storm)'
  | 'XGBoost-L1 (Flow)'
  | 'Residual-XGBoost (Soil)';

export type ComponentStatus = 'operational' | 'degraded' | 'fault' | 'offline';

export interface TelemetrySnapshot {
  id: string;
  timestamp: string;
  stationId: string;
  stationName: string;
  /** Hydrodynamic clearance from ultrasonic sensor to water surface (0..40 cm scaled; -1 = timeout fault) */
  distanceCm: number;
  /** Outflow / discharge rate measured by YF-S201 turbine (L/min) */
  flowRateLMin: number;
  /** Inverted 12-bit ADC raindrop plate reading (4095 = dry, <1800 = heavy rain) */
  rainRaw: number;
  /** Capacitive soil moisture raw ADC (2700 = dry baseline, <1100 = saturated) */
  soilRaw: number;
  /** TDS water conductivity voltage (0..3.3 V) */
  tdsVoltage: number;
  /** Edge ESP32 v2.3 Hybrid Autoencoder MSE / Isolation Forest anomaly score */
  edgeAiScore: number;
  /** Physical XKC-Y25 non-contact overflow failsafe switch */
  overflowAlert: boolean;
  /** Edge Hybrid AI anomaly flag */
  aiAnomalyAlert: boolean;
  /** Layer 2 Raspberry Pi v2.6 M6 Open-Set Ensemble Gatekeeper output */
  fogClass: FogClass;
  /** Simulated / commanded sluice valve opening percentage (0..100%) */
  valveOpeningPct: number;
  /** Whether data came from live Render/Supabase API or local 24h replay */
  isLiveBackend: boolean;
}

export interface ConfidenceZone {
  zone: string;
  steps: string;
  startIndex: number;
  endIndex: number;
  label: string;
  r2: string;
  typicalMaeCm: string;
}

export interface ForecastHorizon {
  horizonSteps: number;
  steps: string[];
  /** Pure untouched Cloud v3.2 ML predictions */
  distanceCm: number[];
  distanceLower: number[];
  distanceUpper: number[];
  flowRateLMin: number[];
  flowLower: number[];
  flowUpper: number[];
  soilSaturationPct: number[];
  soilLower: number[];
  soilUpper: number[];
  /** Weather-Fused (SCS Soil-Saturation Runoff Coupling) operational predictions */
  fusedDistanceCm: number[];
  fusedDistanceLower: number[];
  fusedDistanceUpper: number[];
  fusedFlowRateLMin: number[];
  fusedSoilSaturationPct: number[];
  weatherFusionEnabled: boolean;
  weatherFusionSource: string;
  isWeatherOverride: boolean;
  runoffCoefficient: number;
  effectivePrecip6hMm: number;
  effectivePrecip24hMm: number;
  maxClearanceDeltaCm: number;
  pureMinClearanceCm: number;
  pureBreachStep: string | null;
  fusedMinClearanceCm: number;
  fusedBreachStep: string | null;
  confidenceZones: ConfidenceZone[];
  distanceModelUsed: CloudModelName;
  flowModelUsed: CloudModelName;
  soilModelUsed: CloudModelName;
  blockedByFault: boolean;
  generatedAt: string;
}

export interface WeatherContext {
  source: string;
  fetchedAt: string;
  available: boolean;
  stale: boolean;
  isOverride: boolean;
  rainProbabilityPct: number;
  rainProbability24hPct: number;
  precipNext6hMm: number;
  precipNext24hMm: number;
  temperatureC: number;
  humidityPct: number;
  windSpeedKmh: number;
  hourlyPrecipMm: number[];
  hourlyProbPct: number[];
}

export interface WeatherOverrideConfig {
  enabled: boolean;
  presetLabel: string;
  precipNext6hMm: number;
  precipNext24hMm: number;
  rainProbabilityPct: number;
  temperatureC: number;
}

export interface OperatorAction {
  id: string;
  priority: 'critical' | 'warning' | 'routine' | 'maintenance';
  title: string;
  rationale: string;
  horizonTag: string;
  recommendedValvePct?: number;
  completed: boolean;
}

export interface PersistedOperatorAction {
  actionId: number;
  createdAt: string;
  stationId: string;
  triggerSource: 'telemetry' | 'forecast' | 'sensor_fault' | 'weather' | 'manual';
  actionType: string;
  commandedValvePct: number | null;
  status: 'pending' | 'dispatched' | 'completed' | 'dismissed';
  operatorNote: string | null;
}

export type ReplaySource = 'archive' | 'drill';

export interface MqttAlertEvent {
  id: string;
  eventId?: number;
  timestamp: string;
  topic: 'civilea/cloud/telemetry' | 'civilea/cloud/alerts' | 'civilea/cloud/maintenance';
  category?: 'telemetry' | 'alert' | 'maintenance' | 'action' | 'config';
  qos: MqttQos;
  fogClass: FogClass;
  message: string;
  stationId: string;
  payloadSummary: string;
  isRead?: boolean;
}

export interface SensorCalibrationPatch {
  calScaleM: number;
  calOffsetB: number;
  accuracyTolerance: number;
  driftOffset: number;
}

export interface SensorHealthItem {
  id: string;
  code: string;
  name: string;
  hardware: string;
  gpio: string;
  locationLabel: string;
  lngLat: [number, number];
  reading: string;
  status: 'healthy' | 'warning' | 'fault';
  note: string;
  rangeMin: number;
  rangeMax: number;
  unit: string;
  sensitivity: string;
  resolution: string;
  linearityErrPct: number;
  calScaleM: number;
  calOffsetB: number;
  accuracyTolerance: number;
  precisionStddev: number;
  repeatabilityErr: number;
  driftRatePerMonth: number;
  driftOffset: number;
}

export interface ComponentHealthItem {
  id: string;
  layer: 'Sensors' | 'Edge & Radio' | 'Fog & Network' | 'Cloud & AI';
  name: string;
  endpointOrPin: string;
  version: string;
  status: ComponentStatus;
  latencyMs: number | null;
  metric: string;
  detail: string;
  lastChecked: string;
  sensorId?: string;
}

export interface BackendHealthSnapshot {
  reachable: boolean;
  version: string;
  horizonSteps: number;
  modelsLoaded: boolean;
  dbConfigured: boolean;
  mcpVersion: string;
  mcpToolCount: number;
  mcpResourceCount: number;
  mcpPromptCount: number;
  apiRttMs: number | null;
  mcpRttMs: number | null;
  lastCheckedAt: string | null;
  lastTelemetryTimestamp: string | null;
  errorMessage: string | null;
}

export interface StationConfig {
  stationName: string;
  devEui: string;
  criticalClearanceCm: number;
  warningClearanceCm: number;
  edgeAnomalyThreshold: number;
  heartbeatSeconds: number;
  autoValveTriggerClass2: boolean;
}

export interface CloudHorizonBenchmarkRow {
  horizonZone: string;
  stepRange: string;
  resXgbMaeCm: number;
  dLinearMaeCm: number;
  r2Score: number;
  vsNaiveGainPct: string;
  band90WidthCm: string;
  confidenceLabel: string;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptDef {
  name: string;
  description: string;
  arguments?: { name: string; description: string; required?: boolean }[];
}

export interface McpChatEntry {
  id: string;
  role: 'user' | 'assistant';
  timestamp: string;
  text: string;
  toolUsed?: string;
  methodUsed?: string;
  latencyMs?: number;
  summaryRows?: { label: string; value: string; tone?: 'ok' | 'warn' | 'crit' | 'neutral' }[];
  highlights?: string[];
  rawJson?: string;
  isError?: boolean;
}
