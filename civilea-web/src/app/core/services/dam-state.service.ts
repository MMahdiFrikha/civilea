import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import {
  BackendHealthSnapshot,
  CloudHorizonBenchmarkRow,
  CloudModelName,
  ComponentHealthItem,
  ConfidenceZone,
  FogClass,
  ForecastHorizon,
  HistoricalAnalyticsResponse,
  MqttAlertEvent,
  OperatorAction,
  PersistedOperatorAction,
  ReplaySource,
  SensorCalibrationPatch,
  SensorHealthItem,
  StationConfig,
  TelemetrySnapshot,
  WeatherContext,
  WeatherOverrideConfig,
} from '../models/dam.model';
import { McpService } from './mcp.service';
import { ToastService } from './toast.service';

export interface ReplayStep {
  hourLabel: string;
  phase: string;
  distanceCm: number;
  flowRateLMin: number;
  rainRaw: number;
  soilRaw: number;
  tdsVoltage: number;
  edgeAiScore: number;
  fogClass: FogClass;
  overflowAlert: boolean;
}

export const RENDER_API_BASE = 'https://dam-monitor-fg5p.onrender.com';

// Exact 24-step empirical MAE (cm) measured on 5-fold Expanding-Window TimeSeriesSplit (Cloud v3.2)
const EMPIRICAL_DIST_MAE_24 = [
  0.03, 0.06, 0.10, 0.14, 0.19, 0.24,
  0.29, 0.34, 0.39, 0.44, 0.49, 0.54,
  0.59, 0.64, 0.69, 0.74, 0.79, 0.84,
  0.89, 0.94, 0.99, 1.04, 1.09, 1.15,
];

const STORM_WEIGHTS_6H = [0.12, 0.22, 0.24, 0.18, 0.14, 0.10];

export const DEFAULT_CONFIDENCE_ZONES: ConfidenceZone[] = [
  { zone: 'Z1', steps: '1–6h ahead', startIndex: 0, endIndex: 5, label: 'High Confidence', r2: '99.7%', typicalMaeCm: '±0.13 cm' },
  { zone: 'Z2', steps: '7–12h ahead', startIndex: 6, endIndex: 11, label: 'Reliable', r2: '98.4%', typicalMaeCm: '±0.41 cm' },
  { zone: 'Z3', steps: '13–18h ahead', startIndex: 12, endIndex: 17, label: 'Moderate', r2: '95.7%', typicalMaeCm: '±0.71 cm' },
  { zone: 'Z4', steps: '19–24h ahead', startIndex: 18, endIndex: 23, label: 'Advisory', r2: '91.6%', typicalMaeCm: '±1.03 cm' },
];

export const CLOUD_V32_BENCHMARK_DATA: CloudHorizonBenchmarkRow[] = [
  { horizonZone: 'Immediate Outlook', stepRange: '+1h to +6h', resXgbMaeCm: 0.127, dLinearMaeCm: 0.148, r2Score: 0.9974, vsNaiveGainPct: '+43.5%', band90WidthCm: '0.10–0.79 cm', confidenceLabel: 'High Confidence' },
  { horizonZone: 'Short-Term Outlook', stepRange: '+7h to +12h', resXgbMaeCm: 0.410, dLinearMaeCm: 0.479, r2Score: 0.9835, vsNaiveGainPct: '+30.1%', band90WidthCm: '0.96–1.78 cm', confidenceLabel: 'Reliable' },
  { horizonZone: 'Mid-Range Outlook', stepRange: '+13h to +18h', resXgbMaeCm: 0.708, dLinearMaeCm: 0.831, r2Score: 0.9569, vsNaiveGainPct: '+23.4%', band90WidthCm: '1.95–2.77 cm', confidenceLabel: 'Moderate' },
  { horizonZone: 'Extended 24h Outlook', stepRange: '+19h to +24h', resXgbMaeCm: 1.026, dLinearMaeCm: 1.209, r2Score: 0.9155, vsNaiveGainPct: '+17.4%', band90WidthCm: '2.94–3.80 cm', confidenceLabel: 'Directional Advisory' },
];

export const WEATHER_TEST_PRESETS: { label: string; precip6h: number; precip24h: number; prob: number; tempC: number; isOverride: boolean }[] = [
  { label: 'Live Weather', precip6h: 0, precip24h: 0, prob: 0, tempC: 16, isOverride: false },
  { label: 'Dry Clear (0 mm)', precip6h: 0, precip24h: 0, prob: 0, tempC: 24, isOverride: true },
  { label: 'Moderate (25 mm)', precip6h: 25, precip24h: 42, prob: 85, tempC: 14, isOverride: true },
  { label: 'Heavy Storm (60 mm)', precip6h: 60, precip24h: 95, prob: 95, tempC: 12, isOverride: true },
  { label: 'Extreme Surge (120 mm)', precip6h: 120, precip24h: 190, prob: 100, tempC: 11, isOverride: true },
];

const FLASH_FLOOD_CURVE: ReplayStep[] = [
  { hourLabel: '00:00', phase: 'Nominal Baseline', distanceCm: 34.2, flowRateLMin: 12.4, rainRaw: 4040, soilRaw: 2560, tdsVoltage: 1.05, edgeAiScore: 0.08, fogClass: 0, overflowAlert: false },
  { hourLabel: '03:00', phase: 'Dry Morning', distanceCm: 33.8, flowRateLMin: 13.1, rainRaw: 4015, soilRaw: 2520, tdsVoltage: 1.08, edgeAiScore: 0.11, fogClass: 0, overflowAlert: false },
  { hourLabel: '06:00', phase: 'Light Drizzle', distanceCm: 31.5, flowRateLMin: 18.6, rainRaw: 3250, soilRaw: 2310, tdsVoltage: 1.18, edgeAiScore: 0.24, fogClass: 0, overflowAlert: false },
  { hourLabel: '09:00', phase: 'Storm Front Arrives', distanceCm: 25.4, flowRateLMin: 31.2, rainRaw: 2150, soilRaw: 1940, tdsVoltage: 1.46, edgeAiScore: 0.42, fogClass: 1, overflowAlert: false },
  { hourLabel: '12:00', phase: 'Sustained Rain & Runoff', distanceCm: 17.8, flowRateLMin: 46.8, rainRaw: 1420, soilRaw: 1480, tdsVoltage: 1.84, edgeAiScore: 0.61, fogClass: 1, overflowAlert: false },
  { hourLabel: '14:00', phase: 'Rapid Surge Building', distanceCm: 13.4, flowRateLMin: 68.5, rainRaw: 980, soilRaw: 1180, tdsVoltage: 2.18, edgeAiScore: 0.79, fogClass: 1, overflowAlert: false },
  { hourLabel: '16:00', phase: 'Critical Flash Flood', distanceCm: 8.6, flowRateLMin: 112.4, rainRaw: 620, soilRaw: 960, tdsVoltage: 2.64, edgeAiScore: 1.18, fogClass: 2, overflowAlert: true },
  { hourLabel: '18:00', phase: 'Peak Controlled Release', distanceCm: 7.4, flowRateLMin: 128.0, rainRaw: 590, soilRaw: 920, tdsVoltage: 2.75, edgeAiScore: 1.24, fogClass: 2, overflowAlert: true },
  { hourLabel: '20:00', phase: 'Receding Surge', distanceCm: 15.2, flowRateLMin: 58.3, rainRaw: 1850, soilRaw: 1320, tdsVoltage: 1.92, edgeAiScore: 0.56, fogClass: 1, overflowAlert: false },
  { hourLabel: '22:00', phase: 'Stabilizing Reservoir', distanceCm: 24.6, flowRateLMin: 26.5, rainRaw: 3420, soilRaw: 1840, tdsVoltage: 1.38, edgeAiScore: 0.22, fogClass: 0, overflowAlert: false },
  { hourLabel: '24:00', phase: 'Safe Recovery', distanceCm: 31.8, flowRateLMin: 15.0, rainRaw: 3980, soilRaw: 2210, tdsVoltage: 1.12, edgeAiScore: 0.12, fogClass: 0, overflowAlert: false },
];

function parseNumericArray(val: unknown): number[] {
  if (Array.isArray(val)) return val.map((x) => Number(x)).filter((n) => !Number.isNaN(n));
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map((x) => Number(x)).filter((n) => !Number.isNaN(n));
    } catch {
      return [];
    }
  }
  return [];
}

function soilRawToPct(raw: number): number {
  // Matches calibrated ESP32 capacitive soil range: 4050 = dry air (0%), 2250 or below = saturated water (100%)
  const pct = ((4050 - raw) / (4050 - 2250)) * 100;
  return Math.round(Math.max(0, Math.min(100, pct)));
}

function formatHorizonStepTick(anchor: Date, stepIndex1Based: number, stepIntervalSec: number): string {
  const dt = new Date(anchor.getTime() + stepIndex1Based * stepIntervalSec * 1000);
  const hh = String(dt.getHours()).padStart(2, '0');
  if (stepIntervalSec >= 3600) {
    return `${hh}:00`;
  }
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function describeHorizonCadence(horizonSteps: number, stepIntervalSec: number): { horizonLabel: string; cadenceBadge: string } {
  if (stepIntervalSec >= 3600) {
    const hrs = Math.round((horizonSteps * stepIntervalSec) / 3600);
    return {
      horizonLabel: `Next ${hrs} Hours`,
      cadenceBadge: '1h Uniform Buckets',
    };
  }
  const mins = Math.max(1, Math.round((horizonSteps * stepIntervalSec) / 60));
  const stepMin = Math.max(1, Math.round(stepIntervalSec / 60));
  return {
    horizonLabel: `Next ${mins} Min (${horizonSteps} Time Buckets)`,
    cadenceBadge: `${stepMin}-min Time Buckets`,
  };
}

@Injectable({ providedIn: 'root' })
export class DamStateService {
  private readonly http = inject(HttpClient);
  private readonly toast = inject(ToastService);
  private readonly mcp = inject(McpService);

  private replayTimer: ReturnType<typeof setInterval> | null = null;
  private livePollTimer: ReturnType<typeof setInterval> | null = null;

  /** Default to LIVE Render v3.3 API with seamless toggle to Archive / Crisis Replay */
  readonly dataMode = signal<'live' | 'mock'>('live');
  readonly replaySource = signal<ReplaySource>('archive');
  readonly replaySteps = FLASH_FLOOD_CURVE;
  readonly archiveReplaySteps = signal<ReplayStep[]>([]);
  readonly activeReplaySteps = computed<ReplayStep[]>(() => {
    if (this.replaySource() === 'archive' && this.archiveReplaySteps().length >= 2) {
      return this.archiveReplaySteps();
    }
    return FLASH_FLOOD_CURVE;
  });
  readonly replayIndex = signal(0);
  readonly isReplaying = signal(false);
  readonly faultInjected = signal(false);
  readonly valveOpeningPct = signal(25);
  readonly selectedSensorId = signal<string | null>(null);
  readonly actionHistory = signal<PersistedOperatorAction[]>([]);
  readonly isDispatchingAction = signal(false);
  readonly isSavingConfig = signal(false);

  /** Controllable Storm Scenario Override (test only — zero archive writes) */
  readonly weatherOverride = signal<WeatherOverrideConfig>({
    enabled: false,
    presetLabel: 'Live Weather',
    precipNext6hMm: 0,
    precipNext24hMm: 0,
    rainProbabilityPct: 0,
    temperatureC: 16,
  });

  /** Raw live payload from GET https://dam-monitor-fg5p.onrender.com/dashboard/latest */
  readonly liveBackendState = signal<any | null>(null);
  readonly isSyncingLive = signal(false);

  /** Full archived telemetry & expert analytics hydrated from GET /analytics/history */
  readonly historicalAnalytics = signal<HistoricalAnalyticsResponse | null>(null);
  readonly isLoadingHistory = signal(false);
  readonly historyRange = signal<'all' | '24h' | '7d' | '30d'>('all');

  /** Live Render / Supabase / MCP diagnostics */
  readonly backendHealth = signal<BackendHealthSnapshot>({
    reachable: false,
    version: '3.2.0',
    horizonSteps: 24,
    modelsLoaded: true,
    dbConfigured: true,
    mcpVersion: '2.0.0',
    mcpToolCount: 9,
    mcpResourceCount: 3,
    mcpPromptCount: 3,
    apiRttMs: null,
    mcpRttMs: null,
    lastCheckedAt: null,
    lastTelemetryTimestamp: null,
    errorMessage: null,
  });

  readonly weather = signal<WeatherContext>({
    source: 'open-meteo',
    fetchedAt: new Date().toISOString(),
    available: true,
    stale: false,
    isOverride: false,
    rainProbabilityPct: 18,
    rainProbability24hPct: 32,
    precipNext6hMm: 0.4,
    precipNext24hMm: 2.1,
    temperatureC: 15.2,
    humidityPct: 74,
    windSpeedKmh: 12.4,
    hourlyPrecipMm: Array(24).fill(0),
    hourlyProbPct: Array(24).fill(15),
  });

  readonly sensorCalibrations = signal<Record<string, SensorCalibrationPatch>>({
    's-ultra-0': { calScaleM: 2.0, calOffsetB: 0.0, accuracyTolerance: 0.5, driftOffset: 0.0 },
    's-flow-0': { calScaleM: 1.0, calOffsetB: 0.0, accuracyTolerance: 1.5, driftOffset: 0.0 },
    's-puck-0': { calScaleM: 1.0, calOffsetB: 0.0, accuracyTolerance: 0.2, driftOffset: 0.0 },
    's-rain-0': { calScaleM: 1.0, calOffsetB: 0.0, accuracyTolerance: 25.0, driftOffset: 0.0 },
    's-soil-0': { calScaleM: 1.0, calOffsetB: 0.0, accuracyTolerance: 20.0, driftOffset: 0.0 },
    's-tds-0': { calScaleM: 1.0, calOffsetB: 0.0, accuracyTolerance: 0.05, driftOffset: 0.0 },
  });

  readonly config = signal<StationConfig>({
    stationName: "Barrage Beni M'Tir · Station 0",
    devEui: '4422222222222244',
    criticalClearanceCm: 12,
    warningClearanceCm: 22,
    edgeAnomalyThreshold: 0.65,
    heartbeatSeconds: 30,
    autoValveTriggerClass2: true,
  });

  readonly completedActionIds = signal<Set<string>>(new Set());
  readonly readAlertIds = signal<Set<string>>(new Set());

  /** Live station events & notifications hydrated from Supabase fact_notifications */
  readonly alerts = signal<MqttAlertEvent[]>([]);

  readonly unreadAlertCount = computed(() => {
    const read = this.readAlertIds();
    return this.alerts().filter((a) => !a.isRead && !read.has(a.id)).length;
  });

  isAlertRead(id: string): boolean {
    const item = this.alerts().find((a) => a.id === id);
    return Boolean(item?.isRead) || this.readAlertIds().has(id);
  }

  markAlertRead(id: string): void {
    const target = this.alerts().find((a) => a.id === id);
    this.readAlertIds.update((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    this.alerts.update((list) => list.map((a) => (a.id === id ? { ...a, isRead: true } : a)));

    if (target?.eventId !== undefined && !target.isRead) {
      this.http.patch(`${RENDER_API_BASE}/events/${target.eventId}/read`, { is_read: true }).subscribe({
        error: () => {
          // Optimistic state retained; next poll reconciles
        },
      });
    }
  }

  markAllAlertsRead(): void {
    const allIds = this.alerts().map((a) => a.id);
    this.readAlertIds.set(new Set(allIds));
    this.alerts.update((list) => list.map((a) => ({ ...a, isRead: true })));

    this.http.post(`${RENDER_API_BASE}/events/read-all?station_id=0`, {}).subscribe({
      error: () => {
        // Optimistic state retained
      },
    });
  }

  constructor() {
    // Hydrate live Render v3.3 state, Supabase events, actions, station config & history on boot
    this.runFullDiagnostics(true);
    this.fetchLiveDashboard(true);
    this.fetchStationConfig();
    this.fetchEvents();
    this.fetchActionHistory();
    this.fetchTelemetryHistory();
    this.livePollTimer = setInterval(() => {
      if (this.dataMode() === 'live') {
        this.fetchLiveDashboard(true);
        this.fetchEvents();
      }
    }, 30_000);
  }

  readonly telemetry = computed<TelemetrySnapshot>(() => {
    const mode = this.dataMode();
    const live = this.liveBackendState();
    const fault = this.faultInjected();
    const valve = this.valveOpeningPct();
    const cfg = this.config();

    if (mode === 'live' && live && !fault) {
      const dist = Number(live.distance_cm ?? 28.5);
      const rawFog = Number(live.fog_class_id ?? 0);
      const fogClass: FogClass = rawFog === 3 || dist < 0 ? 3 : rawFog === 2 ? 2 : rawFog === 1 ? 1 : 0;
      const edgeScore = Number(live.edge_ai_score ?? 0.14);
      return {
        id: `live-${live.telemetry_id ?? '0'}`,
        timestamp: live.recorded_at ?? live.created_at ?? new Date().toISOString(),
        stationId: String(live.station_id ?? '0'),
        stationName: String(live.station_name ?? cfg.stationName),
        distanceCm: Number(dist.toFixed(2)),
        flowRateLMin: Number(Number(live.flow_rate_l_min ?? 0).toFixed(1)),
        rainRaw: Math.round(Number(live.rain_raw ?? 4020)),
        soilRaw: Math.round(Number(live.soil_raw ?? 2450)),
        tdsVoltage: Number(Number(live.tds_voltage ?? 1.1).toFixed(2)),
        edgeAiScore: Number(edgeScore.toFixed(2)),
        overflowAlert: Boolean(live.overflow_alert),
        aiAnomalyAlert: Boolean(live.ai_anomaly_alert ?? edgeScore >= cfg.edgeAnomalyThreshold),
        fogClass,
        valveOpeningPct: Number(live.valve_opening_pct ?? valve),
        isLiveBackend: true,
      };
    }

    const steps = this.activeReplaySteps();
    const safeIdx = Math.max(0, Math.min(steps.length - 1, this.replayIndex()));
    const step = steps[safeIdx] ?? FLASH_FLOOD_CURVE[0];
    const ultraCal = this.sensorCalibrations()['s-ultra-0'];
    const flowCal = this.sensorCalibrations()['s-flow-0'];
    const valveDelta = valve - 25;
    const rawDist = fault ? -1.0 : step.distanceCm + valveDelta * 0.08;
    const calDist = fault
      ? -1.0
      : Number(
          Math.max(
            3.0,
            Math.min(39.5, (rawDist * ultraCal.calScaleM) / 2.0 + ultraCal.calOffsetB - ultraCal.driftOffset),
          ).toFixed(1),
        );

    const calFlow = fault
      ? step.flowRateLMin
      : Number(
          Math.max(
            0,
            (step.flowRateLMin + valveDelta * 0.55) * flowCal.calScaleM + flowCal.calOffsetB - flowCal.driftOffset,
          ).toFixed(1),
        );

    const fogClass: FogClass = fault
      ? 3
      : calDist <= cfg.criticalClearanceCm || step.overflowAlert
        ? 2
        : calDist <= cfg.warningClearanceCm || step.fogClass === 1
          ? 1
          : 0;

    return {
      id: `replay-${this.replayIndex()}-${fault ? 'f' : 'n'}`,
      timestamp: new Date().toISOString(),
      stationId: '0',
      stationName: cfg.stationName,
      distanceCm: calDist,
      flowRateLMin: calFlow,
      rainRaw: step.rainRaw,
      soilRaw: step.soilRaw,
      tdsVoltage: step.tdsVoltage,
      edgeAiScore: fault ? 1.54 : step.edgeAiScore,
      overflowAlert: !fault && (step.overflowAlert || calDist <= 8.0),
      aiAnomalyAlert: fault || step.edgeAiScore >= cfg.edgeAnomalyThreshold,
      fogClass,
      valveOpeningPct: valve,
      isLiveBackend: false,
    };
  });

  readonly soilSaturationPct = computed(() => soilRawToPct(this.telemetry().soilRaw));

  readonly rainStatusLabel = computed(() => {
    const raw = this.telemetry().rainRaw;
    // Matches red resistive rain strip & master Segura scale: 0 = dry, rising when wet
    if (raw < 200) return 'Dry';
    if (raw < 1100) return 'Light Rain';
    if (raw < 2200) return 'Heavy Rain';
    return 'Torrential';
  });

  readonly rainIntensityPct = computed(() => {
    const raw = this.telemetry().rainRaw;
    return Math.round(Math.max(0, Math.min(100, (raw / 2600) * 100)));
  });

  readonly fillPercentage = computed(() => {
    const dist = this.telemetry().distanceCm;
    if (dist < 0 || this.faultInjected()) return 55;
    const fill = ((40 - dist) / 40) * 100;
    return Math.round(Math.max(0, Math.min(100, fill)));
  });

  /** Equivalent Barrage Beni M'Tir storage volume (73.0 million m³ capacity) */
  readonly beniMtirVolumeMm3 = computed(() =>
    Number(((this.fillPercentage() / 100) * 73.0).toFixed(1)),
  );

  /** Dynamic operator-friendly reason when Fog M6 isolates a Class 3 fault and pauses forecasting */
  readonly faultPauseReason = computed<string>(() => {
    const snap = this.telemetry();
    if (this.faultInjected() || snap.distanceCm < 0) {
      return 'Crest ultrasonic echo signal lost (-1.0 cm). Inspect level sensor; physical overflow switch remains active.';
    }
    if (snap.tdsVoltage <= 0.08) {
      return 'Water quality (TDS) electrode disconnected (0.00 V). Inspect probe wiring; physical overflow switch remains active.';
    }
    return 'Cross-sensor physics mismatch isolated (Open-Set OOD — e.g. heavy rain on bone-dry soil). Verify conflicting instruments before resuming forecasts.';
  });

  /** Full 24-step Dual-Curve Forecast (Pure AI + SCS Weather-Fused + 4 Confidence Zones) */
  readonly forecast = computed<ForecastHorizon>(() => {
    const snap = this.telemetry();
    const live = this.liveBackendState();
    const cfg = this.config();
    const blocked = snap.fogClass === 3;

    const anchorNow = new Date();
    const n = 24;
    const stepIntervalSec =
      this.dataMode() === 'live' && live && !this.faultInjected()
        ? Math.max(10, Number(live.forecast_step_interval_sec ?? 3600))
        : 3600;
    const { horizonLabel, cadenceBadge } = describeHorizonCadence(n, stepIntervalSec);
    const steps = Array.from({ length: n }, (_, i) => formatHorizonStepTick(anchorNow, i + 1, stepIntervalSec));

    // 1. LIVE RENDER v3.2 PATH (always extended cleanly to a complete 24-hour outlook)
    if (this.dataMode() === 'live' && live && !this.faultInjected()) {
      const rawDistAi = parseNumericArray(live.prediction_distance);
      const rawFlowAi = parseNumericArray(live.prediction_flow_rate);
      const rawSoilAi = parseNumericArray(live.prediction_soil_raw);

      if (rawDistAi.length >= 6) {
        const fused = live.weather_fused_forecast ?? {};
        const rawFDist = parseNumericArray(fused.prediction_distance);
        const rawFFlow = parseNumericArray(fused.prediction_flow_rate);
        const rawFSoil = parseNumericArray(fused.prediction_soil_raw);
        const rawDLo = parseNumericArray(live.distance_lower);
        const rawDHi = parseNumericArray(live.distance_upper);
        const rawFLo = parseNumericArray(fused.distance_lower);
        const rawFHi = parseNumericArray(fused.distance_upper);

        const extendSeries = (arr: number[], minClamp: number, maxClamp: number, fallbackVal: number, decimals: number): number[] => {
          const base = arr.length ? [...arr] : [fallbackVal];
          if (base.length >= n) return base.slice(0, n);
          const slope = base.length >= 2 ? (base[base.length - 1] - base[0]) / (base.length - 1) : 0;
          let cur = base[base.length - 1];
          for (let i = base.length; i < n; i++) {
            const damp = Math.pow(0.86, i - base.length + 1);
            cur = Math.max(minClamp, Math.min(maxClamp, cur + slope * damp));
            base.push(Number(cur.toFixed(decimals)));
          }
          return base;
        };

        const distAi = extendSeries(rawDistAi, 2.0, 39.8, snap.distanceCm, 2);
        const flowAi = extendSeries(rawFlowAi, 0, 1000, snap.flowRateLMin, 1);
        const soilRawAi = extendSeries(rawSoilAi, 850, 2700, snap.soilRaw, 0);

        // Extend rainfall-adjusted curve cleanly across hours 7..24 using live or override 24h rainfall
        const w = this.weather();
        const ov = this.weatherOverride();
        const p6 = ov.enabled ? ov.precipNext6hMm : w.precipNext6hMm;
        const p24 = ov.enabled ? ov.precipNext24hMm : w.precipNext24hMm;
        const prob = ov.enabled ? ov.rainProbabilityPct : w.rainProbability24hPct;
        const runoffC = Number(fused.runoff_coefficient ?? 0.45);
        const rem24 = Math.max(0, p24 - p6);

        let finalFusedDist: number[];
        if (rawFDist.length >= n) {
          finalFusedDist = rawFDist.slice(0, n);
        } else if (rawFDist.length >= 6) {
          finalFusedDist = [...rawFDist];
          let carryShift = rawFDist[rawFDist.length - 1] - distAi[rawFDist.length - 1];
          const tailWeights = Array.from({ length: n - rawFDist.length }, (_, k) => Math.pow(0.85, k));
          const tailSum = tailWeights.reduce((a, b) => a + b, 0) || 1;
          for (let i = rawFDist.length; i < n; i++) {
            const k = i - rawFDist.length;
            const hrRain = rem24 * (tailWeights[k] / tailSum) * (prob / 100);
            carryShift = carryShift * 0.965 - 0.22 * runoffC * hrRain;
            finalFusedDist.push(Number(Math.max(0, Math.min(40, distAi[i] + carryShift)).toFixed(2)));
          }
        } else {
          finalFusedDist = [...distAi];
        }

        const finalFusedFlow = rawFFlow.length >= 6 ? extendSeries(rawFFlow, 0, 1000, snap.flowRateLMin, 1) : flowAi;
        const pureSoilPct = soilRawAi.map(soilRawToPct);
        const fusedSoilPct = (rawFSoil.length >= 6 ? extendSeries(rawFSoil, 850, 2700, snap.soilRaw, 0) : soilRawAi).map(soilRawToPct);

        const pureMin = Number(Math.min(...distAi).toFixed(2));
        const pureBreachIdx = distAi.findIndex((d) => d <= cfg.criticalClearanceCm);
        const fusedMin = Number(Math.min(...finalFusedDist).toFixed(2));
        const fusedBreachIdx = finalFusedDist.findIndex((d) => d <= cfg.criticalClearanceCm);
        const deltas24 = finalFusedDist.map((v, i) => Number((v - distAi[i]).toFixed(2)));
        const computedMaxDelta = Math.min(...deltas24) < 0 ? Math.min(...deltas24) : Math.max(...deltas24);

        const modelId = String(live.distance_model_id ?? '');
        const distModel: CloudModelName =
          modelId.includes('dlinear') || modelId.includes('lgb') || snap.fogClass >= 1
            ? 'DLinear-Ridge (Storm)'
            : 'Residual-XGBoost (Calm)';

        return {
          horizonSteps: n,
          stepIntervalSec,
          horizonLabel,
          cadenceBadge,
          steps,
          distanceCm: distAi,
          distanceLower:
            rawDLo.length >= n
              ? rawDLo.slice(0, n)
              : distAi.map((v, i) => Number(Math.max(0, v - 1.65 * (EMPIRICAL_DIST_MAE_24[i] ?? 1.15)).toFixed(2))),
          distanceUpper:
            rawDHi.length >= n
              ? rawDHi.slice(0, n)
              : distAi.map((v, i) => Number(Math.min(40, v + 1.65 * (EMPIRICAL_DIST_MAE_24[i] ?? 1.15)).toFixed(2))),
          flowRateLMin: flowAi,
          flowLower: flowAi.map((v, i) => Number(Math.max(0, v - 0.8 * (i + 1)).toFixed(1))),
          flowUpper: flowAi.map((v, i) => Number((v + 0.8 * (i + 1)).toFixed(1))),
          soilSaturationPct: pureSoilPct,
          soilLower: pureSoilPct.map((v, i) => Math.max(0, Math.round(v - 0.6 * (i + 1)))),
          soilUpper: pureSoilPct.map((v, i) => Math.min(100, Math.round(v + 0.6 * (i + 1)))),
          fusedDistanceCm: finalFusedDist,
          fusedDistanceLower:
            rawFLo.length >= n
              ? rawFLo.slice(0, n)
              : finalFusedDist.map((v, i) => Number(Math.max(0, v - 1.65 * (EMPIRICAL_DIST_MAE_24[i] ?? 1.15)).toFixed(2))),
          fusedDistanceUpper:
            rawFHi.length >= n
              ? rawFHi.slice(0, n)
              : finalFusedDist.map((v, i) => Number(Math.min(40, v + 1.65 * (EMPIRICAL_DIST_MAE_24[i] ?? 1.15)).toFixed(2))),
          fusedFlowRateLMin: finalFusedFlow,
          fusedSoilSaturationPct: fusedSoilPct,
          weatherFusionEnabled: Boolean(fused.enabled ?? true),
          weatherFusionSource: String(fused.source ?? w.source),
          isWeatherOverride: Boolean(fused.is_override ?? ov.enabled),
          runoffCoefficient: runoffC,
          effectivePrecip6hMm: Number(fused.effective_precip_6h_mm ?? 0),
          effectivePrecip24hMm: Number(fused.effective_precip_24h_mm ?? 0),
          maxClearanceDeltaCm: Number(fused.max_clearance_delta_cm ?? computedMaxDelta),
          pureMinClearanceCm: pureMin,
          pureBreachStep: pureBreachIdx >= 0 ? steps[pureBreachIdx] : null,
          fusedMinClearanceCm: fusedMin,
          fusedBreachStep: fusedBreachIdx >= 0 ? steps[fusedBreachIdx] : null,
          confidenceZones: DEFAULT_CONFIDENCE_ZONES,
          distanceModelUsed: distModel,
          flowModelUsed: 'XGBoost-L1 (Flow)',
          soilModelUsed: 'Residual-XGBoost (Soil)',
          blockedByFault: blocked,
          generatedAt: anchorNow.toISOString(),
        };
      }
    }

    // 2. REPLAY / CLIENT-SIDE SCS WEATHER-FUSION 24-STEP SYNTHESIS (exact Render math parity)
    const baseDist = blocked ? 18.2 : snap.distanceCm;
    const baseSoil = this.soilSaturationPct();
    const valveRelief = (snap.valveOpeningPct - 25) * 0.06;
    const rainPressure = snap.rainRaw < 2000 ? -0.42 : snap.rainRaw < 3200 ? -0.16 : 0.08;
    const trendPerStep = rainPressure + valveRelief;

    const distAi: number[] = [];
    const distLo: number[] = [];
    const distHi: number[] = [];
    const flowAi: number[] = [];
    const flowLo: number[] = [];
    const flowHi: number[] = [];
    const soilAi: number[] = [];
    const soilLo: number[] = [];
    const soilHi: number[] = [];

    for (let i = 0; i < n; i++) {
      const k = i + 1;
      const damp = Math.pow(0.96, i);
      const d = Number(Math.max(2.5, Math.min(39.2, baseDist + trendPerStep * k * damp)).toFixed(2));
      const hw = 1.65 * EMPIRICAL_DIST_MAE_24[i];
      distAi.push(d);
      distLo.push(Number(Math.max(0, d - hw).toFixed(2)));
      distHi.push(Number(Math.min(40, d + hw).toFixed(2)));

      const fTrend = rainPressure < 0 ? 1.85 : -0.55;
      const f = Number(Math.max(4, snap.flowRateLMin + fTrend * k * damp).toFixed(1));
      flowAi.push(f);
      flowLo.push(Number(Math.max(0, f - 0.7 * k).toFixed(1)));
      flowHi.push(Number((f + 0.7 * k).toFixed(1)));

      const sTrend = snap.rainRaw < 2400 ? 0.9 : -0.3;
      const s = Math.round(Math.max(8, Math.min(100, baseSoil + sTrend * k * damp)));
      soilAi.push(s);
      soilLo.push(Math.max(5, Math.round(s - 0.55 * k)));
      soilHi.push(Math.min(100, Math.round(s + 0.55 * k)));
    }

    // Apply exact Cloud v3.2 SCS Weather Fusion equations
    const w = this.weather();
    const ov = this.weatherOverride();
    const p6 = ov.enabled ? ov.precipNext6hMm : w.precipNext6hMm;
    const p24 = ov.enabled ? ov.precipNext24hMm : w.precipNext24hMm;
    const probScalar = ov.enabled ? ov.rainProbabilityPct : w.rainProbabilityPct;
    const tempC = ov.enabled ? ov.temperatureC : w.temperatureC;

    const soilSatRatio = Math.max(0, Math.min(1, (4050 - snap.soilRaw) / (4050 - 2250)));
    const runoffCoeff = Number((0.25 + 0.65 * soilSatRatio).toFixed(3));

    const hourlyPrecip: number[] = STORM_WEIGHTS_6H.map((wt) => p6 * wt);
    const rem24 = Math.max(0, p24 - p6);
    const tailWeights = Array.from({ length: 18 }, (_, k) => Math.pow(0.85, k));
    const tailSum = tailWeights.reduce((a, b) => a + b, 0) || 1;
    for (let k = 0; k < 18; k++) hourlyPrecip.push(rem24 * (tailWeights[k] / tailSum));

    const fusedDist: number[] = [];
    const fusedLo: number[] = [];
    const fusedHi: number[] = [];
    const fusedFlow: number[] = [];
    const fusedSoil: number[] = [];
    let activeStorageRain = 0;
    let eff6 = 0;
    let eff24 = 0;
    let cumEvap = 0;

    for (let i = 0; i < n; i++) {
      const stepProb = i < 6 ? probScalar : probScalar * Math.pow(0.88, i - 5);
      const effRain = hourlyPrecip[i] * (stepProb / 100);
      if (i < 6) eff6 += effRain;
      eff24 += effRain;
      activeStorageRain = activeStorageRain * 0.975 + effRain;
      if (tempC >= 30 && effRain <= 1e-6) cumEvap += 0.02 * (tempC - 28);

      const dAdj = Number(Math.max(0, Math.min(40, distAi[i] + -0.22 * runoffCoeff * activeStorageRain + cumEvap)).toFixed(2));
      const fAdj = Number(Math.max(0, Math.min(1000, flowAi[i] + 1.45 * runoffCoeff * effRain + 0.45 * runoffCoeff * activeStorageRain)).toFixed(1));
      const sAdj = Math.round(Math.max(5, Math.min(100, soilAi[i] + 0.95 * (1 - 0.55 * soilSatRatio) * activeStorageRain)));

      const hw = 1.65 * EMPIRICAL_DIST_MAE_24[i];
      fusedDist.push(dAdj);
      fusedLo.push(Number(Math.max(0, dAdj - hw).toFixed(2)));
      fusedHi.push(Number(Math.min(40, dAdj + hw).toFixed(2)));
      fusedFlow.push(fAdj);
      fusedSoil.push(sAdj);
    }

    const deltas = fusedDist.map((v, i) => Number((v - distAi[i]).toFixed(2)));
    const maxDelta = Math.min(...deltas) < 0 ? Math.min(...deltas) : Math.max(...deltas);
    const pureMin = Number(Math.min(...distAi).toFixed(2));
    const fusedMin = Number(Math.min(...fusedDist).toFixed(2));
    const pureBreachIdx = distAi.findIndex((d) => d <= cfg.criticalClearanceCm);
    const fusedBreachIdx = fusedDist.findIndex((d) => d <= cfg.criticalClearanceCm);

    return {
      horizonSteps: n,
      stepIntervalSec,
      horizonLabel,
      cadenceBadge,
      steps,
      distanceCm: distAi,
      distanceLower: distLo,
      distanceUpper: distHi,
      flowRateLMin: flowAi,
      flowLower: flowLo,
      flowUpper: flowHi,
      soilSaturationPct: soilAi,
      soilLower: soilLo,
      soilUpper: soilHi,
      fusedDistanceCm: fusedDist,
      fusedDistanceLower: fusedLo,
      fusedDistanceUpper: fusedHi,
      fusedFlowRateLMin: fusedFlow,
      fusedSoilSaturationPct: fusedSoil,
      weatherFusionEnabled: true,
      weatherFusionSource: ov.enabled ? 'test-override' : w.source,
      isWeatherOverride: ov.enabled,
      runoffCoefficient: runoffCoeff,
      effectivePrecip6hMm: Number(eff6.toFixed(1)),
      effectivePrecip24hMm: Number(eff24.toFixed(1)),
      maxClearanceDeltaCm: Number(maxDelta.toFixed(2)),
      pureMinClearanceCm: pureMin,
      pureBreachStep: pureBreachIdx >= 0 ? steps[pureBreachIdx] : null,
      fusedMinClearanceCm: fusedMin,
      fusedBreachStep: fusedBreachIdx >= 0 ? steps[fusedBreachIdx] : null,
      confidenceZones: DEFAULT_CONFIDENCE_ZONES,
      distanceModelUsed: snap.fogClass >= 1 ? 'DLinear-Ridge (Storm)' : 'Residual-XGBoost (Calm)',
      flowModelUsed: 'XGBoost-L1 (Flow)',
      soilModelUsed: 'Residual-XGBoost (Soil)',
      blockedByFault: blocked,
      generatedAt: new Date().toISOString(),
    };
  });

  readonly operatorActions = computed<OperatorAction[]>(() => {
    const snap = this.telemetry();
    const fc = this.forecast();
    const cfg = this.config();
    const w = this.weather();
    const done = this.completedActionIds();

    if (snap.fogClass === 3) {
      return [
        {
          id: 'act-fault-1',
          priority: 'maintenance',
          title: 'Inspect Crest Ultrasonic Level Sensor — Echo Signal Lost',
          rationale:
            'Automatic flood forecasting is paused while the crest water-level reading is invalid. The independent overflow safety switch on the spillway lip remains active.',
          horizonTag: 'MAINTENANCE · SENSOR FAULT',
          completed: done.has('act-fault-1'),
        },
        {
          id: 'act-fault-2',
          priority: 'warning',
          title: 'Verify Instrument Calibration & Wiring Connection',
          rationale: 'Open the Operations tab to inspect live sensor status or adjust the calibration offset remotely.',
          horizonTag: 'REMOTE CALIBRATION',
          completed: done.has('act-fault-2'),
        },
      ];
    }

    if (snap.fogClass === 2 || fc.fusedMinClearanceCm <= cfg.criticalClearanceCm) {
      return [
        {
          id: 'act-crit-1',
          priority: 'critical',
          title: 'Execute Stepwise Sluice Pre-Release to 65–75% (Max 20%/hr Ramp)',
          rationale:
            fc.fusedBreachStep
              ? `Rainfall-adjusted 24-hour outlook projects minimum clearance of ${fc.fusedMinClearanceCm} cm at ${fc.fusedBreachStep} (rain shift ${fc.maxClearanceDeltaCm} cm). Confirm safe drawdown ramp speed before opening.`
              : `Critical crest clearance (${snap.distanceCm} cm). Controlled bottom-outlet release is needed to prevent overtopping.`,
          horizonTag: fc.fusedBreachStep ? `EMERGENCY L2 · ${fc.fusedBreachStep}` : 'IMMEDIATE · EMERGENCY L2',
          recommendedValvePct: 70,
          completed: done.has('act-crit-1'),
        },
        {
          id: 'act-crit-2',
          priority: 'critical',
          title: 'Notify DGBGTH & Protection Civile Jendouba · Hold Medjerda Transfer',
          rationale: 'Issue Level 2 flood advisory under ICOLD/DGBGTH protocol and confirm downstream Oued Ellil and Fernana valley clearance.',
          horizonTag: 'DGBGTH · FLOOD ALERT',
          completed: done.has('act-crit-2'),
        },
      ];
    }

    if (snap.fogClass === 1 || fc.maxClearanceDeltaCm <= -2.5) {
      const targetValve = fc.maxClearanceDeltaCm <= -4 ? 55 : 40;
      return [
        {
          id: 'act-warn-1',
          priority: 'warning',
          title: `Pre-Open Sluice Gate to ${targetValve}% Ahead of Incoming Rainfall`,
          rationale: `Rainfall-adjusted minimum clearance drops to ${fc.fusedMinClearanceCm} cm (${fc.maxClearanceDeltaCm} cm change from ${w.precipNext6hMm} mm/6h forecast rainfall).`,
          horizonTag: 'WATCH L1 · RAINFALL',
          recommendedValvePct: targetValve,
          completed: done.has('act-warn-1'),
        },
        {
          id: 'act-warn-2',
          priority: 'routine',
          title: 'Monitor Embankment Toe Seepage & Spillway Outflow',
          rationale: 'Soil saturation and drainage toe turbidity should be watched closely as watershed runoff rises during active rainfall.',
          horizonTag: 'EMBANKMENT WATCH',
          completed: done.has('act-warn-2'),
        },
      ];
    }

    return [
      {
        id: 'act-safe-1',
        priority: 'routine',
        title: 'Maintain Nominal 20% Outflow & Routine Monitoring',
        rationale: `Crest clearance (${snap.distanceCm} cm, ${this.beniMtirVolumeMm3()}M / 73M m³ stored) stays within safe limits across the full 24-hour outlook (min ${fc.fusedMinClearanceCm} cm).`,
        horizonTag: 'NORMAL · SAFE',
        recommendedValvePct: 20,
        completed: done.has('act-safe-1'),
      },
    ];
  });

  /** 6 Physical Sensors with exact Barrage Beni M'Tir 3D GPS checkpoints */
  readonly sensorHealth = computed<SensorHealthItem[]>(() => {
    const snap = this.telemetry();
    const fault = this.faultInjected() || snap.distanceCm < 0;
    const cals = this.sensorCalibrations();

    return [
      {
        id: 's-ultra-0',
        code: 'HC-SR04',
        name: 'Ultrasonic Clearance',
        hardware: 'HC-SR04 / HY-SRF05',
        gpio: 'GPIO 22 (Trig) / GPIO 25 (Echo)',
        locationLabel: 'Main Buttress Dam Crest (Center)',
        lngLat: [8.74199, 36.74708],
        reading: fault ? '-1.0 cm (Timeout Fault)' : `${snap.distanceCm.toFixed(1)} cm`,
        status: fault ? 'fault' : snap.distanceCm <= 12 ? 'warning' : 'healthy',
        note: fault ? 'Invalid echo isolated — inspection required' : 'Operating within calibrated 40 cm clearance range',
        rangeMin: 2,
        rangeMax: 40,
        unit: 'cm',
        sensitivity: '58 µs/cm round-trip echo',
        resolution: '0.3 cm acoustic',
        linearityErrPct: 1.0,
        precisionStddev: 0.2,
        repeatabilityErr: 0.3,
        driftRatePerMonth: 0.05,
        ...cals['s-ultra-0'],
      },
      {
        id: 's-flow-0',
        code: 'YF-S201',
        name: 'Outflow Flow Turbine',
        hardware: 'YF-S201 Hall-Effect',
        gpio: 'GPIO 14 (ISR INPUT_PULLUP)',
        locationLabel: 'Bottom Sluice Spillway Outlet',
        lngLat: [8.74268, 36.74688],
        reading: `${snap.flowRateLMin.toFixed(1)} L/min`,
        status: snap.flowRateLMin > 90 ? 'warning' : 'healthy',
        note: 'Measures bottom-outlet sluice discharge volume',
        rangeMin: 1,
        rangeMax: 150,
        unit: 'L/min',
        sensitivity: '7.5 Hz per L/min (~450 pulses/L)',
        resolution: '0.1 L/min (2000µs debounce)',
        linearityErrPct: 2.0,
        precisionStddev: 0.4,
        repeatabilityErr: 0.5,
        driftRatePerMonth: 0.1,
        ...cals['s-flow-0'],
      },
      {
        id: 's-puck-0',
        code: 'XKC-Y25',
        name: 'Overflow Failsafe Switch',
        hardware: 'XKC-Y25-PNP Non-Contact',
        gpio: 'GPIO 27 (220Ω divider)',
        locationLabel: 'Spillway Crest Overflow Lip',
        lngLat: [8.74232, 36.74728],
        reading: snap.overflowAlert ? 'HIGH (OVERFLOW)' : 'LOW (Dry)',
        status: snap.overflowAlert ? 'fault' : 'healthy',
        note: 'Direct spillway crest overflow safety switch (independent backup)',
        rangeMin: 0,
        rangeMax: 1,
        unit: 'bool',
        sensitivity: 'Capacitive non-contact wall sensing',
        resolution: '1-bit binary',
        linearityErrPct: 0.0,
        precisionStddev: 0.0,
        repeatabilityErr: 0.1,
        driftRatePerMonth: 0.0,
        ...cals['s-puck-0'],
      },
      {
        id: 's-rain-0',
        code: 'FR-04',
        name: 'Raindrop Matrix',
        hardware: 'FR-04 Resistive Plate',
        gpio: 'GPIO 32 (12-bit ADC)',
        locationLabel: 'Right Abutment Met Mast',
        lngLat: [8.74305, 36.74672],
        reading: `${this.rainStatusLabel()} (${snap.rainRaw})`,
        status: snap.rainRaw >= 1100 ? 'warning' : 'healthy',
        note: 'Detects active rainfall intensity on the dam crest',
        rangeMin: 0,
        rangeMax: 4095,
        unit: 'ADC',
        sensitivity: '0.806 mV/LSB inverted',
        resolution: '12-bit ADC @ 3.3V',
        linearityErrPct: 3.5,
        precisionStddev: 10,
        repeatabilityErr: 15,
        driftRatePerMonth: 1.5,
        ...cals['s-rain-0'],
      },
      {
        id: 's-soil-0',
        code: 'CAP-SOIL',
        name: 'Embankment Soil Probe',
        hardware: 'Capacitive Moisture Probe',
        gpio: 'GPIO 33 (12-bit ADC)',
        locationLabel: 'Downstream Embankment Toe (Piping Guard)',
        lngLat: [8.74168, 36.74662],
        reading: `${this.soilSaturationPct()}% (${snap.soilRaw})`,
        status: this.soilSaturationPct() > 82 ? 'warning' : 'healthy',
        note: 'Monitors embankment seepage risk and watershed runoff saturation',
        rangeMin: 850,
        rangeMax: 2700,
        unit: 'ADC',
        sensitivity: '2700 dry → 850 saturated',
        resolution: '12-bit ADC @ 3.3V',
        linearityErrPct: 2.5,
        precisionStddev: 8,
        repeatabilityErr: 12,
        driftRatePerMonth: 1.0,
        ...cals['s-soil-0'],
      },
      {
        id: 's-tds-0',
        code: 'TDS-V1',
        name: 'Water Quality (TDS)',
        hardware: 'Analog TDS Conductivity',
        gpio: 'GPIO 34 (12-bit ADC)',
        locationLabel: 'Upstream Reservoir Intake Tower',
        lngLat: [8.74175, 36.74752],
        reading: `${snap.tdsVoltage.toFixed(2)} V`,
        status: snap.tdsVoltage > 2.3 ? 'warning' : 'healthy',
        note: 'Tracks water turbidity and suspended sediment for seepage & drinking-water safety',
        rangeMin: 0,
        rangeMax: 3.3,
        unit: 'V',
        sensitivity: 'Conductivity voltage ~ ppm',
        resolution: '0.806 mV (12-bit ADC)',
        linearityErrPct: 2.0,
        precisionStddev: 0.02,
        repeatabilityErr: 0.03,
        driftRatePerMonth: 0.02,
        ...cals['s-tds-0'],
      },
    ];
  });

  /** Full 15-component System Operating Matrix for the Operations Tab */
  readonly componentHealth = computed<ComponentHealthItem[]>(() => {
    const bh = this.backendHealth();
    const snap = this.telemetry();
    const w = this.weather();
    const checked = bh.lastCheckedAt ?? new Date().toISOString();

    const sensorItems: ComponentHealthItem[] = this.sensorHealth().map((s) => ({
      id: `comp-${s.id}`,
      layer: 'Sensors',
      name: s.name,
      endpointOrPin: s.locationLabel,
      version: `${s.code} · ${s.hardware}`,
      status: s.status === 'fault' ? 'fault' : s.status === 'warning' ? 'degraded' : 'operational',
      latencyMs: 1,
      metric: s.reading.replace(/\s*\(\d+\)/, ''),
      detail: s.note,
      lastChecked: checked,
      sensorId: s.id,
    }));

    const edgeAndRadio: ComponentHealthItem[] = [
      {
        id: 'comp-esp32',
        layer: 'Edge & Radio',
        name: 'Dam Field Controller Unit',
        endpointOrPin: 'Dam Crest Cabinet',
        version: 'ESP32 Field Unit',
        status: snap.fogClass === 3 ? 'degraded' : 'operational',
        latencyMs: 1,
        metric: `Index ${snap.edgeAiScore.toFixed(2)} · 1 Hz`,
        detail: 'Reads all 6 dam instruments, screens anomalies locally, and triggers the on-site overflow siren.',
        lastChecked: checked,
      },
      {
        id: 'comp-lora',
        layer: 'Edge & Radio',
        name: 'Long-Range Radio Transmitter (LoRa)',
        endpointOrPin: '868 MHz Wireless Link',
        version: 'LoRa32u4 Radio',
        status: 'operational',
        latencyMs: 62,
        metric: '30s Check-In Active',
        detail: 'Sends immediate alerts during anomalies and regular 30-second status updates over long-range radio.',
        lastChecked: checked,
      },
    ];

    const fogAndNet: ComponentHealthItem[] = [
      {
        id: 'comp-thingpark',
        layer: 'Fog & Network',
        name: 'Radio Network Relay',
        endpointOrPin: 'Regional LoRa Gateway',
        version: 'Wireless Uplink',
        status: 'operational',
        latencyMs: 38,
        metric: 'Signal Active',
        detail: 'Receives long-range wireless transmissions from the dam station and forwards them to the site gateway.',
        lastChecked: checked,
      },
      {
        id: 'comp-wifi-pi',
        layer: 'Fog & Network',
        name: 'Local Station Gateway & Wi-Fi',
        endpointOrPin: 'Station Control Room',
        version: 'Site Gateway · Local Backup',
        status: bh.reachable ? 'operational' : 'degraded',
        latencyMs: 14,
        metric: 'History Window Ready',
        detail: 'Keeps a local station backup archive during internet outages and delivers priority safety alerts.',
        lastChecked: checked,
      },
      {
        id: 'comp-fog-ai',
        layer: 'Fog & Network',
        name: 'Site Safety & Fault Filter',
        endpointOrPin: 'On-Site Control Unit',
        version: '4-State Classifier',
        status: snap.fogClass === 3 ? 'degraded' : 'operational',
        latencyMs: 12,
        metric: snap.fogClass === 0 ? 'Normal' : snap.fogClass === 1 ? 'Watch' : snap.fogClass === 2 ? 'Critical' : 'Sensor Fault',
        detail: 'Separates true flood surges from faulty sensor readings so bad measurements never distort forecasts.',
        lastChecked: checked,
      },
    ];

    const cloudAndAi: ComponentHealthItem[] = [
      {
        id: 'comp-render',
        layer: 'Cloud & AI',
        name: '24-Hour Flood Forecast Server',
        endpointOrPin: 'Cloud Forecast Service',
        version: '24-Hour Outlook Engine',
        status: bh.reachable ? (bh.modelsLoaded ? 'operational' : 'degraded') : 'offline',
        latencyMs: bh.apiRttMs,
        metric: bh.reachable ? (bh.modelsLoaded ? 'Forecasts Ready' : 'Warming Up') : 'Unreachable',
        detail: 'Predicts crest clearance, sluice discharge, and embankment soil moisture up to 24 hours ahead.',
        lastChecked: checked,
      },
      {
        id: 'comp-supabase',
        layer: 'Cloud & AI',
        name: 'Historical Dam Archive',
        endpointOrPin: 'Cloud Database',
        version: 'Telemetry & Calibration Store',
        status: bh.reachable && bh.dbConfigured ? 'operational' : bh.reachable ? 'degraded' : 'offline',
        latencyMs: bh.apiRttMs,
        metric: bh.dbConfigured ? 'Archive Connected' : 'Local Fallback',
        detail: 'Stores historical reservoir readings, 24-hour forecasts, rainfall history, and sensor calibrations.',
        lastChecked: checked,
      },
      {
        id: 'comp-weather',
        layer: 'Cloud & AI',
        name: 'Regional Rainfall & Weather Feed',
        endpointOrPin: "Barrage Beni M'Tir · Jendouba",
        version: '24-Hour Hourly Forecast',
        status: w.isOverride ? 'degraded' : w.available && !w.stale ? 'operational' : 'degraded',
        latencyMs: 140,
        metric: w.isOverride ? `TEST STORM (${w.precipNext6hMm} mm)` : `${w.temperatureC}°C · ${w.precipNext24hMm} mm/24h`,
        detail: w.isOverride
          ? 'Simulated storm scenario active (test mode — live dam records are not modified).'
          : 'Live hourly rainfall and probability feeding watershed runoff projections.',
        lastChecked: checked,
      },
      {
        id: 'comp-mcp',
        layer: 'Cloud & AI',
        name: 'Dam Safety Decision Assistant',
        endpointOrPin: 'Operations Advisory Service',
        version: 'ICOLD · USACE · DGBGTH',
        status: this.mcp.connected() || bh.reachable ? 'operational' : 'offline',
        latencyMs: bh.mcpRttMs ?? this.mcp.lastLatencyMs(),
        metric: 'Advisory Ready',
        detail: 'Provides sluice gate recommendations, piping audits, drawdown checks, and drought allocation guidance.',
        lastChecked: checked,
      },
    ];

    return [...sensorItems, ...edgeAndRadio, ...fogAndNet, ...cloudAndAi];
  });

  readonly operationalSummary = computed(() => {
    const items = this.componentHealth();
    return {
      total: items.length,
      operational: items.filter((i) => i.status === 'operational').length,
      degraded: items.filter((i) => i.status === 'degraded').length,
      fault: items.filter((i) => i.status === 'fault').length,
      offline: items.filter((i) => i.status === 'offline').length,
    };
  });

  /** Fetch live state from Render GET /dashboard/latest (honoring optional test weather overrides) */
  fetchLiveDashboard(silent = false): void {
    this.isSyncingLive.set(true);
    let params = new HttpParams().set('station_id', '0');
    const ov = this.weatherOverride();
    if (ov.enabled) {
      params = params
        .set('override_precip_6h_mm', String(ov.precipNext6hMm))
        .set('override_precip_24h_mm', String(ov.precipNext24hMm))
        .set('override_rain_prob_pct', String(ov.rainProbabilityPct))
        .set('override_temp_c', String(ov.temperatureC));
    }

    const started = performance.now();
    this.http.get<any>(`${RENDER_API_BASE}/dashboard/latest`, { params }).subscribe({
      next: (data) => {
        const rtt = Math.round(performance.now() - started);
        this.liveBackendState.set(data);
        if (data?.valve_opening_pct != null) {
          this.valveOpeningPct.set(Number(data.valve_opening_pct));
        }
        // Hydrate station alert limits from live Supabase dim_station fields
        if (data?.station_name || data?.critical_clearance_cm != null) {
          this.config.update((cur) => ({
            stationName: String(data.station_name ?? cur.stationName),
            devEui: String(data.dev_eui ?? cur.devEui),
            criticalClearanceCm: Number(data.critical_clearance_cm ?? cur.criticalClearanceCm),
            warningClearanceCm: Number(data.warning_clearance_cm ?? cur.warningClearanceCm),
            edgeAnomalyThreshold: Number(data.edge_anomaly_threshold ?? cur.edgeAnomalyThreshold),
            heartbeatSeconds: Number(data.heartbeat_sec ?? cur.heartbeatSeconds),
            autoValveTriggerClass2:
              data.auto_valve_on_class2 !== undefined && data.auto_valve_on_class2 !== null
                ? Boolean(data.auto_valve_on_class2)
                : cur.autoValveTriggerClass2,
          }));
        }
        if (data?.weather) {
          const w = data.weather;
          this.weather.set({
            source: String(w.source ?? 'open-meteo'),
            fetchedAt: String(w.fetched_at ?? new Date().toISOString()),
            available: Boolean(w.available ?? true),
            stale: Boolean(w.stale ?? false),
            isOverride: Boolean(w.is_override ?? ov.enabled),
            rainProbabilityPct: Number(w.rain_probability_pct ?? 0),
            rainProbability24hPct: Number(w.rain_probability_24h_pct ?? w.rain_probability_pct ?? 0),
            precipNext6hMm: Number(w.precip_next_6h_mm ?? 0),
            precipNext24hMm: Number(w.precip_next_24h_mm ?? w.precip_next_6h_mm ?? 0),
            temperatureC: Number(w.temperature_c ?? 16),
            humidityPct: Number(w.humidity_pct ?? 70),
            windSpeedKmh: Number(w.wind_speed_kmh ?? 10),
            hourlyPrecipMm: parseNumericArray(w.hourly_precip_mm),
            hourlyProbPct: parseNumericArray(w.hourly_prob_pct),
          });
        }
        this.backendHealth.update((cur) => ({
          ...cur,
          reachable: true,
          apiRttMs: rtt,
          lastCheckedAt: new Date().toISOString(),
          lastTelemetryTimestamp: data?.recorded_at ?? data?.created_at ?? cur.lastTelemetryTimestamp,
          errorMessage: null,
        }));
        this.isSyncingLive.set(false);
        if (!silent) {
          this.fetchEvents();
          this.fetchActionHistory();
          this.fetchTelemetryHistory();
          this.fetchStationConfig();
          this.toast.show(
            ov.enabled
              ? `Storm scenario applied (${ov.precipNext6hMm} mm/6h — test only, live data unchanged).`
              : 'Live reservoir telemetry and 24-step forecast updated.',
            'success',
          );
        }
      },
      error: (err) => {
        this.isSyncingLive.set(false);
        this.backendHealth.update((cur) => ({
          ...cur,
          reachable: false,
          errorMessage: err?.message ?? 'Render backend unreachable',
          lastCheckedAt: new Date().toISOString(),
        }));
        if (!silent) {
          this.toast.show('Render API warming up or unreachable — using local synthesis.', 'warning');
        }
      },
    });
  }

  /** Probe Render `/`, `/sensors`, and `/mcp` (`initialize` + `tools/list`) */
  runFullDiagnostics(silent = false): void {
    const t0 = performance.now();
    this.http.get<any>(`${RENDER_API_BASE}/`).subscribe({
      next: (root) => {
        const apiRtt = Math.round(performance.now() - t0);
        this.backendHealth.update((cur) => ({
          ...cur,
          reachable: true,
          version: String(root?.version ?? '3.2.0'),
          horizonSteps: Number(root?.horizon_steps ?? 24),
          modelsLoaded: Boolean(root?.models_loaded ?? true),
          dbConfigured: Boolean(root?.db_configured ?? true),
          mcpVersion: String(root?.mcp_version ?? '2.0.0'),
          mcpToolCount: Number(root?.mcp_capabilities?.tools ?? 9),
          mcpResourceCount: Number(root?.mcp_capabilities?.resources ?? 3),
          mcpPromptCount: Number(root?.mcp_capabilities?.prompts ?? 3),
          apiRttMs: apiRtt,
          lastCheckedAt: new Date().toISOString(),
          errorMessage: null,
        }));
        if (!silent) {
          this.toast.show('System check completed — monitoring services online.', 'success');
        }
      },
      error: (err) => {
        this.backendHealth.update((cur) => ({
          ...cur,
          reachable: false,
          errorMessage: err?.message ?? 'Render health ping failed',
          lastCheckedAt: new Date().toISOString(),
        }));
        if (!silent) {
          this.toast.show('Render health check failed — backend may be waking up.', 'warning');
        }
      },
    });

    // Probe live MCP v2.0 server capabilities
    this.mcp.discoverCapabilities().then((ok) => {
      if (ok) {
        this.backendHealth.update((cur) => ({
          ...cur,
          mcpRttMs: this.mcp.lastLatencyMs(),
          mcpToolCount: this.mcp.tools().length || cur.mcpToolCount,
          mcpResourceCount: this.mcp.resources().length || cur.mcpResourceCount,
          mcpPromptCount: this.mcp.prompts().length || cur.mcpPromptCount,
        }));
      }
    });

    // Hydrate remote calibrations from Supabase dim_sensor
    this.http.get<any>(`${RENDER_API_BASE}/sensors?station_id=0`).subscribe({
      next: (res) => {
        const rows: any[] = res?.sensors ?? [];
        if (!rows.length) return;
        this.sensorCalibrations.update((map) => {
          const next = { ...map };
          for (const r of rows) {
            const sid = String(r.sensor_id);
            if (next[sid]) {
              next[sid] = {
                calScaleM: Number(r.cal_scale_m ?? next[sid].calScaleM),
                calOffsetB: Number(r.cal_offset_b ?? next[sid].calOffsetB),
                accuracyTolerance: Number(r.accuracy_tolerance ?? next[sid].accuracyTolerance),
                driftOffset: Number(r.drift_offset ?? next[sid].driftOffset),
              };
            }
          }
          return next;
        });
      },
      error: () => {
        // Keep local defaults silently
      },
    });
  }

  setDataMode(mode: 'live' | 'mock'): void {
    this.dataMode.set(mode);
    if (mode === 'live') {
      this.stopReplay();
      this.faultInjected.set(false);
      this.fetchLiveDashboard(false);
    } else {
      this.toast.show('Switched to 24-Hour Storm Replay Mode (interactive simulator).', 'info');
    }
  }

  toggleDataMode(): void {
    this.setDataMode(this.dataMode() === 'live' ? 'mock' : 'live');
  }

  applyWeatherOverride(cfg: WeatherOverrideConfig, silent = false): void {
    this.weatherOverride.set({ ...cfg });
    if (cfg.enabled) {
      this.weather.update((cur) => ({
        ...cur,
        source: 'test-override',
        isOverride: true,
        available: true,
        stale: false,
        precipNext6hMm: cfg.precipNext6hMm,
        precipNext24hMm: cfg.precipNext24hMm,
        rainProbabilityPct: cfg.rainProbabilityPct,
        rainProbability24hPct: cfg.rainProbabilityPct,
        temperatureC: cfg.temperatureC,
        fetchedAt: new Date().toISOString(),
      }));
    }
    if (this.dataMode() === 'live') {
      this.fetchLiveDashboard(silent);
    } else if (!silent) {
      this.toast.show(
        cfg.enabled
          ? `Storm scenario active: ${cfg.presetLabel} (${cfg.precipNext6hMm} mm/6h).`
          : 'Restored live regional rainfall forecast.',
        'info',
      );
    }
  }

  refreshWeather(): void {
    if (this.weatherOverride().enabled) {
      this.applyWeatherOverride({
        enabled: false,
        presetLabel: 'Live Weather',
        precipNext6hMm: 0,
        precipNext24hMm: 0,
        rainProbabilityPct: 0,
        temperatureC: 16,
      });
      return;
    }
    this.fetchLiveDashboard(false);
  }

  updateSensorCalibration(sensorId: string, patch: SensorCalibrationPatch): void {
    this.sensorCalibrations.update((map) => ({ ...map, [sensorId]: { ...patch } }));
    this.http
      .patch(`${RENDER_API_BASE}/sensors/${sensorId}`, {
        cal_scale_m: patch.calScaleM,
        cal_offset_b: patch.calOffsetB,
        accuracy_tolerance: patch.accuracyTolerance,
        drift_offset: patch.driftOffset,
      })
      .subscribe({
        next: () => {
          this.toast.show(`Sensor calibration saved for ${sensorId}.`, 'success');
          this.fetchEvents();
        },
        error: () => this.toast.show(`Calibration applied locally (${sensorId}).`, 'info'),
      });
  }

  /** Hydrate full dim_station alert thresholds from Supabase */
  fetchStationConfig(): void {
    this.http.get<any>(`${RENDER_API_BASE}/station/0`).subscribe({
      next: (row) => {
        if (!row) return;
        this.config.update((cur) => ({
          stationName: String(row.station_name ?? cur.stationName),
          devEui: String(row.dev_eui ?? cur.devEui),
          criticalClearanceCm: Number(row.critical_clearance_cm ?? cur.criticalClearanceCm),
          warningClearanceCm: Number(row.warning_clearance_cm ?? cur.warningClearanceCm),
          edgeAnomalyThreshold: Number(row.edge_anomaly_threshold ?? cur.edgeAnomalyThreshold),
          heartbeatSeconds: Number(row.heartbeat_sec ?? cur.heartbeatSeconds),
          autoValveTriggerClass2:
            row.auto_valve_on_class2 !== undefined && row.auto_valve_on_class2 !== null
              ? Boolean(row.auto_valve_on_class2)
              : cur.autoValveTriggerClass2,
        }));
      },
      error: () => {
        // Fallback config already hydrated from /dashboard/latest
      },
    });
  }

  /** Hydrate persisted notifications & event log from Supabase fact_notifications */
  fetchEvents(): void {
    this.http.get<any>(`${RENDER_API_BASE}/events?station_id=0&limit=40`).subscribe({
      next: (res) => {
        const rows: any[] = res?.events ?? [];
        const mapped: MqttAlertEvent[] = rows.map((r) => {
          const cat = (r.category ?? 'telemetry') as NonNullable<MqttAlertEvent['category']>;
          const topic: MqttAlertEvent['topic'] =
            cat === 'alert'
              ? 'civilea/cloud/alerts'
              : cat === 'maintenance'
                ? 'civilea/cloud/maintenance'
                : 'civilea/cloud/telemetry';
          const fog = Number(r.fog_class_id ?? 0);
          const fogClass: FogClass = fog === 3 ? 3 : fog === 2 ? 2 : fog === 1 ? 1 : 0;
          const sev = Number(r.severity ?? 0);
          const qos = sev === 2 ? 2 : sev === 1 ? 1 : 0;
          return {
            id: `db-evt-${r.event_id}`,
            eventId: Number(r.event_id),
            timestamp: String(r.created_at ?? new Date().toISOString()),
            topic,
            category: cat,
            qos,
            fogClass,
            stationId: String(r.station_id ?? '0'),
            message: String(r.message ?? ''),
            payloadSummary: String(r.detail ?? ''),
            isRead: Boolean(r.is_read),
          };
        });
        this.alerts.set(mapped);
        this.readAlertIds.set(new Set(mapped.filter((m) => m.isRead).map((m) => m.id)));
      },
      error: () => {
        // Keep current list on transient network blip
      },
    });
  }

  /** Hydrate persisted operator commands from Supabase fact_operator_actions */
  fetchActionHistory(): void {
    this.http.get<any>(`${RENDER_API_BASE}/actions?station_id=0&limit=25`).subscribe({
      next: (res) => {
        const rows: any[] = res?.actions ?? [];
        this.actionHistory.set(
          rows.map((r) => ({
            actionId: Number(r.action_id),
            createdAt: String(r.created_at ?? new Date().toISOString()),
            stationId: String(r.station_id ?? '0'),
            triggerSource: (r.trigger_source ?? 'manual') as PersistedOperatorAction['triggerSource'],
            actionType: String(r.action_type ?? 'VALVE_ADJUST'),
            commandedValvePct: r.commanded_valve_pct != null ? Number(r.commanded_valve_pct) : null,
            status: (r.status ?? 'dispatched') as PersistedOperatorAction['status'],
            operatorNote: r.operator_note != null ? String(r.operator_note) : null,
          })),
        );
      },
      error: () => {
        // Silent fallback
      },
    });
  }

  /** Dispatch and persist a sluice gate or operator action directly to Supabase fact_operator_actions */
  dispatchOperatorAction(params: {
    actionType: string;
    commandedValvePct?: number;
    triggerSource?: PersistedOperatorAction['triggerSource'];
    operatorNote?: string;
  }): void {
    this.isDispatchingAction.set(true);
    const live = this.liveBackendState();
    if (params.commandedValvePct !== undefined) {
      this.setValveOpening(params.commandedValvePct);
    }

    const body = {
      station_id: '0',
      telemetry_id: live?.telemetry_id ?? null,
      forecast_id: live?.forecast_id ?? null,
      weather_id: live?.weather_id ?? null,
      trigger_source: params.triggerSource ?? 'manual',
      action_type: params.actionType,
      commanded_valve_pct: params.commandedValvePct ?? null,
      operator_note: params.operatorNote ?? null,
    };

    this.http.post<any>(`${RENDER_API_BASE}/actions`, body).subscribe({
      next: (res) => {
        this.isDispatchingAction.set(false);
        const persisted = Boolean(res?.persisted);
        const pctLabel = params.commandedValvePct !== undefined ? ` (${params.commandedValvePct}% opening)` : '';
        this.toast.show(
          persisted
            ? `Sluice gate command saved to station archive${pctLabel}.`
            : `Command queued locally${pctLabel}.`,
          'success',
        );
        this.fetchActionHistory();
        this.fetchEvents();
      },
      error: () => {
        this.isDispatchingAction.set(false);
        this.toast.show('Could not reach cloud archive — command applied locally.', 'warning');
      },
    });
  }

  /** Mark a persisted operator action as completed or dismissed in Supabase */
  updateActionStatus(actionId: number, status: PersistedOperatorAction['status']): void {
    this.actionHistory.update((list) =>
      list.map((item) => (item.actionId === actionId ? { ...item, status } : item)),
    );
    this.http.patch(`${RENDER_API_BASE}/actions/${actionId}`, { status }).subscribe({
      next: () => this.toast.show(`Action #${actionId} marked ${status}.`, 'success'),
      error: () => this.toast.show('Failed to update action status in archive.', 'warning'),
    });
  }

  /** Fetch real chronological telemetry history from Supabase fact_telemetry for Archive Replay */
  fetchTelemetryHistory(): void {
    this.http.get<any>(`${RENDER_API_BASE}/telemetry/history?station_id=0&limit=48`).subscribe({
      next: (res) => {
        const rows: any[] = res?.records ?? [];
        if (!rows.length) {
          this.archiveReplaySteps.set([]);
          return;
        }
        const steps: ReplayStep[] = rows.map((r) => {
          const dt = new Date(r.recorded_at ?? new Date().toISOString());
          const hh = String(dt.getHours()).padStart(2, '0');
          const mm = String(dt.getMinutes()).padStart(2, '0');
          const fogNum = Number(r.fog_class_id ?? 0);
          const fogClass: FogClass = fogNum === 3 ? 3 : fogNum === 2 ? 2 : fogNum === 1 ? 1 : 0;
          const phase =
            fogClass === 3
              ? 'Recorded Sensor Fault'
              : fogClass === 2
                ? 'Recorded Critical Surge'
                : fogClass === 1
                  ? 'Recorded Watch Condition'
                  : 'Recorded Normal Reading';
          return {
            hourLabel: `${hh}:${mm}`,
            phase: `${phase} · #${r.telemetry_id}`,
            distanceCm: Number(Number(r.distance_cm ?? 28.0).toFixed(1)),
            flowRateLMin: Number(Number(r.flow_rate_l_min ?? 0).toFixed(1)),
            rainRaw: Math.round(Number(r.rain_raw ?? 4000)),
            soilRaw: Math.round(Number(r.soil_raw ?? 2400)),
            tdsVoltage: Number(Number(r.tds_voltage ?? 1.1).toFixed(2)),
            edgeAiScore: Number(Number(r.edge_ai_score ?? 0.1).toFixed(2)),
            fogClass,
            overflowAlert: Boolean(r.overflow_alert),
          };
        });
        this.archiveReplaySteps.set(steps);
        if (this.replaySource() === 'archive' && this.replayIndex() >= steps.length) {
          this.replayIndex.set(steps.length - 1);
        }
      },
      error: () => {
        // Keep crisis drill available
      },
    });
  }

  setReplaySource(source: ReplaySource): void {
    this.stopReplay();
    this.replaySource.set(source);
    const list = this.activeReplaySteps();
    this.replayIndex.set(source === 'archive' ? Math.max(0, list.length - 1) : 4);
    this.dataMode.set('mock');
    this.faultInjected.set(false);
  }

  setReplayIndex(index: number): void {
    if (this.dataMode() !== 'mock') this.dataMode.set('mock');
    const steps = this.activeReplaySteps();
    const clamped = Math.max(0, Math.min(steps.length - 1, index));
    this.replayIndex.set(clamped);
    this.faultInjected.set(false);
  }

  toggleReplay(): void {
    if (this.isReplaying()) {
      this.stopReplay();
      return;
    }
    this.dataMode.set('mock');
    this.isReplaying.set(true);
    this.faultInjected.set(false);
    const label = this.replaySource() === 'archive' && this.archiveReplaySteps().length >= 2
      ? 'Recorded station archive replay started.'
      : '24-Hour Flash-Flood Crisis Drill started.';
    this.toast.show(label, 'info');
    this.replayTimer = setInterval(() => {
      const steps = this.activeReplaySteps();
      const next = (this.replayIndex() + 1) % Math.max(1, steps.length);
      this.replayIndex.set(next);
    }, 2000);
  }

  stopReplay(): void {
    if (this.replayTimer) {
      clearInterval(this.replayTimer);
      this.replayTimer = null;
    }
    this.isReplaying.set(false);
  }

  toggleFaultInjection(): void {
    const next = !this.faultInjected();
    this.faultInjected.set(next);
    if (next) {
      this.stopReplay();
      this.toast.show('Test sensor fault active — automatic forecast paused for safety.', 'warning');
    } else {
      this.toast.show('Sensor fault cleared — live readings restored.', 'success');
    }
  }

  setValveOpening(pct: number): void {
    this.valveOpeningPct.set(Math.max(0, Math.min(100, Math.round(pct))));
  }

  toggleActionCompleted(id: string): void {
    this.completedActionIds.update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  fetchHistoricalAnalytics(range: 'all' | '24h' | '7d' | '30d' = this.historyRange(), silent = true): void {
    this.historyRange.set(range);
    this.isLoadingHistory.set(true);
    const params = new HttpParams()
      .set('station_id', '0')
      .set('range', range)
      .set('limit', '2000');

    this.http.get<HistoricalAnalyticsResponse>(`${RENDER_API_BASE}/analytics/history`, { params }).subscribe({
      next: (res) => {
        this.historicalAnalytics.set(res);
        this.isLoadingHistory.set(false);
        if (!silent) {
          this.toast.show(`Loaded ${res.total_records} archived telemetry observations.`, 'success');
        }
      },
      error: () => {
        this.isLoadingHistory.set(false);
        if (!silent) {
          this.toast.show('Historical analytics service is updating — please retry shortly.', 'warning');
        }
      },
    });
  }

  saveConfig(nextConfig: StationConfig): void {
    this.config.set(nextConfig);
    this.isSavingConfig.set(true);
    this.http
      .patch<any>(`${RENDER_API_BASE}/station/0`, {
        station_name: nextConfig.stationName,
        critical_clearance_cm: nextConfig.criticalClearanceCm,
        warning_clearance_cm: nextConfig.warningClearanceCm,
        edge_anomaly_threshold: nextConfig.edgeAnomalyThreshold,
        heartbeat_sec: nextConfig.heartbeatSeconds,
        auto_valve_on_class2: nextConfig.autoValveTriggerClass2,
      })
      .subscribe({
        next: (res) => {
          this.isSavingConfig.set(false);
          this.toast.show(
            res?.persisted
              ? 'Station alert limits saved to archive.'
              : 'Station alert limits applied locally.',
            'success',
          );
          this.fetchLiveDashboard(true);
          this.fetchEvents();
        },
        error: () => {
          this.isSavingConfig.set(false);
          this.toast.show('Could not persist limits to cloud — applied locally.', 'warning');
        },
      });
  }
}
