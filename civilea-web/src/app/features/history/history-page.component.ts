import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  DistributionSlice,
  FogClass,
  HistoricalTelemetryRecord,
} from '../../core/models/dam.model';
import { DamStateService } from '../../core/services/dam-state.service';
import { ToastService } from '../../core/services/toast.service';
import { RiskBadgeDirective } from '../../shared/directives/risk-badge.directive';
import { FogClassLabelPipe } from '../../shared/pipes/fog-class-label.pipe';

type HistoryRange = 'all' | '24h' | '7d' | '30d';
type MetricKey = 'distance' | 'fill' | 'flow' | 'soil' | 'rain' | 'tds' | 'ai';
type SortKey = 'newest' | 'oldest' | 'risk_clearance' | 'outflow_desc' | 'tds_desc' | 'ai_desc';

interface DonutSegment extends DistributionSlice {
  dashArray: string;
  dashOffset: number;
}

interface MetricConfig {
  key: MetricKey;
  label: string;
  unit: string;
  color: string;
  minVal: number;
  maxVal: number | null;
  refLine1?: { value: number; label: string; color: string };
  refLine2?: { value: number; label: string; color: string };
  extract: (r: HistoricalTelemetryRecord) => number | null;
}

const METRIC_CONFIGS: MetricConfig[] = [
  {
    key: 'distance',
    label: 'Crest Clearance',
    unit: 'cm',
    color: '#006B8F',
    minVal: 0,
    maxVal: 40,
    refLine1: { value: 12, label: 'Critical 12 cm', color: '#B84A1B' },
    refLine2: { value: 22, label: 'Watch 22 cm', color: '#9B6A2B' },
    extract: (r) => (r.distance_cm >= 0 ? r.distance_cm : null),
  },
  {
    key: 'fill',
    label: 'Reservoir Fill',
    unit: '%',
    color: '#0E7EA3',
    minVal: 0,
    maxVal: 100,
    refLine1: { value: 80, label: 'Flood Buffer 80%', color: '#B84A1B' },
    refLine2: { value: 40, label: 'Drought Floor 40%', color: '#9B6A2B' },
    extract: (r) => r.fill_pct,
  },
  {
    key: 'flow',
    label: 'Sluice Outflow',
    unit: 'L/min',
    color: '#5B6E63',
    minVal: 0,
    maxVal: null,
    extract: (r) => r.flow_rate_l_min,
  },
  {
    key: 'soil',
    label: 'Embankment Soil',
    unit: '%',
    color: '#9B6A2B',
    minVal: 0,
    maxVal: 100,
    refLine1: { value: 75, label: 'High Saturation 75%', color: '#B84A1B' },
    extract: (r) => r.soil_saturation_pct,
  },
  {
    key: 'rain',
    label: 'On-Site Rain',
    unit: 'ADC',
    color: '#2F6F8F',
    minVal: 0,
    maxVal: 2600,
    refLine1: { value: 1100, label: 'Heavy Rain', color: '#B84A1B' },
    extract: (r) => r.rain_raw,
  },
  {
    key: 'tds',
    label: 'Water Quality (TDS)',
    unit: 'V',
    color: '#7A5C58',
    minVal: 0,
    maxVal: 3.3,
    refLine1: { value: 1.8, label: 'Potable Limit 1.8V', color: '#9B6A2B' },
    refLine2: { value: 2.3, label: 'High Turbidity 2.3V', color: '#B84A1B' },
    extract: (r) => (r.tds_voltage > 0.02 ? r.tds_voltage : null),
  },
  {
    key: 'ai',
    label: 'Edge AI Index',
    unit: '',
    color: '#B84A1B',
    minVal: 0,
    maxVal: null,
    extract: (r) => r.edge_ai_score,
  },
];

const DONUT_RADIUS = 52;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

function buildDonutSegments(slices: DistributionSlice[]): DonutSegment[] {
  const total = slices.reduce((acc, s) => acc + s.count, 0);
  if (total <= 0) return [];
  let cumulative = 0;
  return slices
    .filter((s) => s.count > 0)
    .map((s) => {
      const frac = s.count / total;
      const len = frac * DONUT_CIRCUMFERENCE;
      const seg: DonutSegment = {
        ...s,
        dashArray: `${len.toFixed(2)} ${(DONUT_CIRCUMFERENCE - len).toFixed(2)}`,
        dashOffset: Number((-cumulative * DONUT_CIRCUMFERENCE).toFixed(2)),
      };
      cumulative += frac;
      return seg;
    });
}

@Component({
  selector: 'app-history-page',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, RiskBadgeDirective, FogClassLabelPipe],
  template: `
    <section class="space-y-4">
      <!-- Page Header -->
      <div class="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style="border-color: var(--border-subtle);">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="text-xl font-bold tracking-tight" style="color: var(--text-primary);">
              Historical Dam Analytics
            </h1>
            <span
              class="rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
              style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle); color: var(--text-secondary);"
            >
              {{ filteredRecords().length }} / {{ allLoadedRecords().length }} records
            </span>
          </div>
          <p class="mt-0.5 text-xs" style="color: var(--text-muted);">
            Expert retrospective view of Barrage Beni M'Tir telemetry, hydraulic regimes, sensor reliability, and safety events.
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            (click)="refreshArchive()"
            [disabled]="dam.isLoadingHistory()"
            class="civ-btn-secondary py-1.5 text-xs"
          >
            {{ dam.isLoadingHistory() ? 'Loading Archive...' : 'Refresh Archive' }}
          </button>
          <button
            type="button"
            (click)="exportCsv()"
            [disabled]="!filteredRecords().length"
            class="civ-btn-primary py-1.5 text-xs disabled:opacity-45"
          >
            Export CSV ({{ filteredRecords().length }})
          </button>
        </div>
      </div>

      <!-- Filter, Range & Ordering Control Strip -->
      <div class="civ-panel space-y-3 p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <!-- Archive Range Selector -->
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[11px] font-semibold tracking-wider uppercase" style="color: var(--text-muted);">Window</span>
            <div
              class="inline-flex rounded-md border p-0.5 text-xs"
              style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle);"
            >
              @for (opt of rangeOptions; track opt.key) {
                <button
                  type="button"
                  (click)="selectRange(opt.key)"
                  class="cursor-pointer rounded px-2.5 py-1 font-medium transition-colors"
                  [style.backgroundColor]="dam.historyRange() === opt.key ? 'var(--accent-primary)' : 'transparent'"
                  [style.color]="dam.historyRange() === opt.key ? '#FFFFFF' : 'var(--text-secondary)'"
                >
                  {{ opt.label }}
                </button>
              }
            </div>
          </div>

          <!-- Safety Class Filter Chips -->
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="mr-1 text-[11px] font-semibold tracking-wider uppercase" style="color: var(--text-muted);">State</span>
            @for (cf of classOptions; track cf.label) {
              <button
                type="button"
                (click)="setClassFilter(cf.value)"
                class="cursor-pointer rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                [style.backgroundColor]="classFilter() === cf.value ? cf.activeBg : 'var(--bg-surface)'"
                [style.borderColor]="classFilter() === cf.value ? 'transparent' : 'var(--border-subtle)'"
                [style.color]="classFilter() === cf.value ? '#FFFFFF' : 'var(--text-secondary)'"
              >
                {{ cf.label }}
              </button>
            }
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-3" style="border-color: var(--border-subtle);">
          <!-- Expert Engineering Condition Filters -->
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[11px] font-semibold tracking-wider uppercase" style="color: var(--text-muted);">Conditions</span>
            <button
              type="button"
              (click)="toggleCondition('rain')"
              class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              [style.backgroundColor]="activeRainOnly() ? 'var(--accent-primary-soft)' : 'var(--bg-surface)'"
              [style.borderColor]="activeRainOnly() ? 'var(--accent-primary)' : 'var(--border-subtle)'"
              [style.color]="activeRainOnly() ? 'var(--accent-primary)' : 'var(--text-secondary)'"
            >
              Active Rain Only
            </button>
            <button
              type="button"
              (click)="toggleCondition('critical')"
              class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              [style.backgroundColor]="nearCriticalOnly() ? 'var(--accent-grenadine-soft)' : 'var(--bg-surface)'"
              [style.borderColor]="nearCriticalOnly() ? 'var(--accent-grenadine)' : 'var(--border-subtle)'"
              [style.color]="nearCriticalOnly() ? 'var(--accent-grenadine)' : 'var(--text-secondary)'"
            >
              Watch / Critical (&le; 22 cm)
            </button>
            <button
              type="button"
              (click)="toggleCondition('tds')"
              class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              [style.backgroundColor]="elevatedTdsOnly() ? 'rgba(155, 106, 43, 0.14)' : 'var(--bg-surface)'"
              [style.borderColor]="elevatedTdsOnly() ? 'var(--accent-amber)' : 'var(--border-subtle)'"
              [style.color]="elevatedTdsOnly() ? 'var(--accent-amber)' : 'var(--text-secondary)'"
            >
              Elevated TDS (&ge; 1.8 V)
            </button>
            <button
              type="button"
              (click)="toggleCondition('anomaly')"
              class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              [style.backgroundColor]="anomaliesOnly() ? 'var(--accent-grenadine-soft)' : 'var(--bg-surface)'"
              [style.borderColor]="anomaliesOnly() ? 'var(--accent-grenadine)' : 'var(--border-subtle)'"
              [style.color]="anomaliesOnly() ? 'var(--accent-grenadine)' : 'var(--text-secondary)'"
            >
              Non-Nominal Events
            </button>

            @if (hasActiveFilters()) {
              <button
                type="button"
                (click)="resetFilters()"
                class="cursor-pointer px-2 py-1 text-xs font-semibold hover:underline"
                style="color: var(--accent-primary);"
              >
                Reset filters
              </button>
            }
          </div>

          <!-- Sort Order Selector -->
          <div class="flex items-center gap-2 text-xs">
            <label for="histSort" class="text-[11px] font-semibold tracking-wider uppercase" style="color: var(--text-muted);">
              Order By
            </label>
            <select
              id="histSort"
              [ngModel]="sortKey()"
              (ngModelChange)="onSortChange($event)"
              class="civ-input py-1 pr-7 pl-2.5 text-xs"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="risk_clearance">Lowest Clearance (Highest Flood Risk)</option>
              <option value="outflow_desc">Highest Discharge Outflow</option>
              <option value="tds_desc">Highest TDS / Turbidity</option>
              <option value="ai_desc">Highest Edge AI Anomaly Index</option>
            </select>
          </div>
        </div>
      </div>

      <!-- Expert Engineering Verdict Banner -->
      @if (filteredSummary(); as sum) {
        <div
          class="civ-panel border-l-4 p-4"
          [style.borderLeftColor]="
            sum.verdictStatus === 'CRITICAL'
              ? 'var(--accent-grenadine)'
              : sum.verdictStatus === 'WATCH'
                ? 'var(--accent-amber)'
                : 'var(--accent-olive)'
          "
        >
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="rounded-full px-2 py-0.5 text-[10.5px] font-bold tracking-wide text-white uppercase"
                  [style.backgroundColor]="
                    sum.verdictStatus === 'CRITICAL'
                      ? 'var(--accent-grenadine)'
                      : sum.verdictStatus === 'WATCH'
                        ? 'var(--accent-amber)'
                        : 'var(--accent-olive)'
                  "
                >
                  Expert Dam Verdict · {{ sum.verdictStatus }}
                </span>
                @if (sum.firstAt && sum.lastAt) {
                  <span class="text-[11px] tabular-nums" style="color: var(--text-muted);">
                    {{ sum.firstAt | date: 'MMM d, HH:mm' }} → {{ sum.lastAt | date: 'MMM d, HH:mm' }}
                    ({{ sum.spanHours | number: '1.1-1' }}h span)
                  </span>
                }
              </div>
              <p class="mt-1.5 text-sm font-semibold" style="color: var(--text-primary);">
                {{ sum.headline }}
              </p>
            </div>

            <button
              type="button"
              (click)="showExpertNotes.update(v => !v)"
              class="civ-btn-secondary shrink-0 py-1 text-xs"
            >
              {{ showExpertNotes() ? 'Hide Engineering Notes' : 'Engineering Notes' }}
            </button>
          </div>

          @if (showExpertNotes()) {
            <div class="mt-3 grid grid-cols-1 gap-3 border-t pt-3 text-xs md:grid-cols-2" style="border-color: var(--border-subtle);">
              <div>
                <div class="font-semibold" style="color: var(--text-primary);">Diagnostic Findings</div>
                <ul class="mt-1.5 list-disc space-y-1 pl-4" style="color: var(--text-secondary);">
                  @for (f of sum.findings; track f) {
                    <li>{{ f }}</li>
                  }
                </ul>
              </div>
              <div>
                <div class="font-semibold" style="color: var(--text-primary);">Recommended Actions</div>
                <ul class="mt-1.5 list-disc space-y-1 pl-4" style="color: var(--text-secondary);">
                  @for (r of sum.recommendations; track r) {
                    <li>{{ r }}</li>
                  }
                </ul>
              </div>
            </div>
          }
        </div>

        <!-- 5 Expert Summary KPI Cards -->
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div class="civ-card p-3.5">
            <div class="text-[11px] font-medium" style="color: var(--text-muted);">Observations</div>
            <div class="mt-1 text-xl font-bold tabular-nums" style="color: var(--text-primary);">
              {{ sum.total }}
            </div>
            <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
              {{ sum.actionsCount }} gate actions · {{ sum.alertsCount }} alerts
            </div>
          </div>

          <div class="civ-card p-3.5">
            <div class="text-[11px] font-medium" style="color: var(--text-muted);">Instrument Integrity</div>
            <div
              class="mt-1 text-xl font-bold tabular-nums"
              [style.color]="sum.cleanRatePct >= 90 ? 'var(--accent-olive)' : sum.cleanRatePct >= 75 ? 'var(--accent-amber)' : 'var(--accent-grenadine)'"
            >
              {{ sum.cleanRatePct | number: '1.1-1' }}%
            </div>
            <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
              {{ sum.faultCount }} Class-3 faults isolated
            </div>
          </div>

          <div class="civ-card p-3.5">
            <div class="text-[11px] font-medium" style="color: var(--text-muted);">Crest Clearance</div>
            <div class="mt-1 text-xl font-bold tabular-nums" style="color: var(--accent-primary);">
              {{ sum.avgDist | number: '1.1-1' }} <span class="text-xs font-medium">cm avg</span>
            </div>
            <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
              Min {{ sum.minDist | number: '1.1-1' }} · Max {{ sum.maxDist | number: '1.1-1' }} cm
            </div>
          </div>

          <div class="civ-card p-3.5">
            <div class="text-[11px] font-medium" style="color: var(--text-muted);">Mean Reservoir Volume</div>
            <div class="mt-1 text-xl font-bold tabular-nums" style="color: var(--text-primary);">
              {{ sum.avgVolMm3 | number: '1.1-1' }} <span class="text-xs font-medium">M m³</span>
            </div>
            <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
              {{ sum.avgFillPct | number: '1.0-0' }}% of 73M m³ · {{ sum.criticalBreaches }} critical
            </div>
          </div>

          <div class="civ-card col-span-2 p-3.5 sm:col-span-1">
            <div class="text-[11px] font-medium" style="color: var(--text-muted);">Quality &amp; Outflow</div>
            <div class="mt-1 text-xl font-bold tabular-nums" style="color: var(--text-primary);">
              {{ sum.potablePct | number: '1.0-0' }}% <span class="text-xs font-medium">potable</span>
            </div>
            <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
              TDS {{ sum.avgTds | number: '1.2-2' }} V · Peak {{ sum.peakFlow | number: '1.1-1' }} L/m
            </div>
          </div>
        </div>
      }

      <!-- Interactive Multi-Metric Historical Trend Chart -->
      <div class="civ-panel p-4">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3" style="border-color: var(--border-subtle);">
          <div>
            <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
              Historical Time Series — {{ activeMetric().label }}
              @if (activeMetric().unit) {
                <span class="font-normal" style="color: var(--text-muted);">({{ activeMetric().unit }})</span>
              }
            </h2>
            <p class="mt-0.5 text-[11px]" style="color: var(--text-muted);">
              Chronological telemetry trace across {{ validMetricCount() }} valid readings · color-coded by operational safety class.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            @for (m of metrics; track m.key) {
              <button
                type="button"
                (click)="selectedMetric.set(m.key)"
                class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
                [style.backgroundColor]="selectedMetric() === m.key ? 'var(--accent-primary)' : 'var(--bg-surface)'"
                [style.borderColor]="selectedMetric() === m.key ? 'transparent' : 'var(--border-subtle)'"
                [style.color]="selectedMetric() === m.key ? '#FFFFFF' : 'var(--text-secondary)'"
              >
                {{ m.label }}
              </button>
            }
          </div>
        </div>

        @if (chartPoints().length >= 2) {
          <div class="relative w-full">
            <svg
              viewBox="0 0 820 228"
              class="block h-auto w-full select-none"
              role="img"
              [attr.aria-label]="'Historical ' + activeMetric().label + ' chart'"
              (mousemove)="onChartMove($event)"
              (mouseleave)="hoveredChartIdx.set(null)"
            >
              <!-- Horizontal Grid & Y Labels -->
              @for (g of chartYGrid(); track g.y) {
                <line x1="52" [attr.y1]="g.y" x2="804" [attr.y2]="g.y" stroke="var(--chart-grid)" stroke-width="1" />
                <text x="44" [attr.y]="g.y + 3.5" text-anchor="end" font-size="10.5" fill="var(--text-muted)" class="tabular-nums">
                  {{ g.label }}
                </text>
              }

              <!-- Engineering Reference Limit Lines -->
              @for (rl of chartRefLines(); track rl.label) {
                <line
                  x1="52"
                  [attr.y1]="rl.y"
                  x2="804"
                  [attr.y2]="rl.y"
                  [attr.stroke]="rl.color"
                  stroke-width="1.2"
                  stroke-dasharray="4 3"
                  opacity="0.85"
                />
                <text
                  x="800"
                  [attr.y]="rl.y - 4"
                  text-anchor="end"
                  font-size="9.5"
                  font-weight="600"
                  [attr.fill]="rl.color"
                >
                  {{ rl.label }}
                </text>
              }

              <!-- Subtle Area Fill -->
              <polygon [attr.points]="chartAreaPoints()" [attr.fill]="activeMetric().color" opacity="0.09" pointer-events="none" />

              <!-- Main Historical Polyline -->
              <polyline
                fill="none"
                [attr.stroke]="activeMetric().color"
                stroke-width="2.1"
                stroke-linecap="round"
                stroke-linejoin="round"
                [attr.points]="chartLinePoints()"
                pointer-events="none"
              />

              <!-- Hover Vertical Crosshair -->
              @if (hoveredChartPoint(); as hp) {
                <line
                  [attr.x1]="hp.x"
                  y1="14"
                  [attr.x2]="hp.x"
                  y2="192"
                  stroke="var(--border-strong)"
                  stroke-width="1.2"
                  stroke-dasharray="2 3"
                  pointer-events="none"
                />
              }

              <!-- Colored State Markers (danger/warning/fault always highlighted, hover node enlarged) -->
              @for (pt of chartPoints(); track pt.record.telemetry_id; let idx = $index) {
                @if (hoveredChartIdx() === idx || pt.record.fog_class_id >= 1 || chartPoints().length <= 80) {
                  <circle
                    [attr.cx]="pt.x"
                    [attr.cy]="pt.y"
                    [attr.r]="hoveredChartIdx() === idx ? 5 : pt.record.fog_class_id >= 2 ? 3.2 : 2.3"
                    [attr.fill]="classColor(pt.record.fog_class_id)"
                    stroke="var(--bg-surface)"
                    stroke-width="1.2"
                    pointer-events="none"
                  />
                }
              }

              <!-- X-Axis Time Ticks -->
              @for (tk of chartXTicks(); track tk.x) {
                <line [attr.x1]="tk.x" y1="192" [attr.x2]="tk.x" y2="197" stroke="var(--border-strong)" stroke-width="1" />
                <text [attr.x]="tk.x" y="213" text-anchor="middle" font-size="10" fill="var(--text-muted)" class="tabular-nums">
                  {{ tk.label }}
                </text>
              }

              <!-- Single Hit Plane -->
              <rect x="48" y="10" width="760" height="200" fill="transparent" class="cursor-crosshair" />
            </svg>

            <!-- Fixed-Height Hover Readout Bar -->
            <div
              class="mt-1.5 flex h-9 items-center justify-between gap-3 rounded-md border px-3 text-xs tabular-nums"
              style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle); color: var(--text-primary);"
            >
              @if (hoveredChartPoint(); as hp) {
                <div class="flex items-center gap-2.5">
                  <span class="font-semibold" style="color: var(--accent-primary);">
                    {{ hp.record.recorded_at | date: 'MMM d, HH:mm:ss' }}
                  </span>
                  <span class="civ-badge" [appRiskBadge]="hp.record.fog_class_id">
                    {{ hp.record.fog_class_id | fogClassLabel: true }}
                  </span>
                  <strong>{{ hp.value | number: '1.1-2' }} {{ activeMetric().unit }}</strong>
                </div>
                <div class="hidden items-center gap-3 text-[11px] md:flex" style="color: var(--text-secondary);">
                  <span>Clr: {{ hp.record.distance_cm >= 0 ? (hp.record.distance_cm + ' cm') : 'Fault' }}</span>
                  <span>Out: {{ hp.record.flow_rate_l_min }} L/m</span>
                  <span>Soil: {{ hp.record.soil_saturation_pct }}%</span>
                  <span>Rain: {{ hp.record.rain_raw }}</span>
                  <span>TDS: {{ hp.record.tds_voltage | number: '1.2-2' }} V</span>
                </div>
              } @else {
                <span style="color: var(--text-muted);">
                  Hover anywhere along the historical curve to inspect exact archived sensor readings.
                </span>
                <span class="hidden text-[11px] sm:inline" style="color: var(--text-muted);">
                  Dots colored by Fog M6 safety state (Safe · Warning · Danger · Fault)
                </span>
              }
            </div>
          </div>
        } @else {
          <div class="flex h-44 items-center justify-center rounded-md border text-xs" style="border-color: var(--border-subtle); color: var(--text-muted);">
            {{ dam.isLoadingHistory() ? 'Loading archived telemetry from Supabase...' : 'Not enough matching observations to plot this metric. Try clearing one or more filters.' }}
          </div>
        }
      </div>

      <!-- 3 Interactive Donut / Pie Breakdown Cards -->
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <!-- Pie 1: Operational Safety State (Click slice or row to filter!) -->
        <div class="civ-panel p-4">
          <div class="mb-3 flex items-center justify-between border-b pb-2.5" style="border-color: var(--border-subtle);">
            <div>
              <h3 class="text-sm font-semibold" style="color: var(--text-primary);">Safety State Mix</h3>
              <p class="text-[11px]" style="color: var(--text-muted);">Click a state to filter archive</p>
            </div>
            <span class="text-[11px] tabular-nums" style="color: var(--text-muted);">Fog M6 Classes</span>
          </div>

          <div class="flex items-center gap-3.5">
            <svg viewBox="0 0 140 140" class="h-28 w-28 shrink-0" role="img" aria-label="Safety state distribution pie chart">
              <circle cx="70" cy="70" r="52" fill="none" stroke="var(--bg-surface-alt)" stroke-width="18" />
              <g transform="rotate(-90 70 70)">
                @for (seg of safetyDonut(); track seg.key) {
                  <circle
                    cx="70"
                    cy="70"
                    r="52"
                    fill="none"
                    [attr.stroke]="seg.color"
                    [attr.stroke-width]="hoveredSafetyKey() === seg.key ? 21 : 18"
                    [attr.stroke-dasharray]="seg.dashArray"
                    [attr.stroke-dashoffset]="seg.dashOffset"
                    class="cursor-pointer transition-all duration-150"
                    (mouseenter)="hoveredSafetyKey.set(seg.key)"
                    (mouseleave)="hoveredSafetyKey.set(null)"
                    (click)="toggleSafetySlice(seg.key)"
                  />
                }
              </g>
              <text x="70" y="66" text-anchor="middle" font-size="16" font-weight="700" fill="var(--text-primary)" class="tabular-nums">
                {{ filteredRecords().length }}
              </text>
              <text x="70" y="81" text-anchor="middle" font-size="9.5" fill="var(--text-muted)">
                records
              </text>
            </svg>

            <div class="min-w-0 flex-1 space-y-1.5 text-xs">
              @for (s of safetySlices(); track s.key) {
                <button
                  type="button"
                  (click)="toggleSafetySlice(s.key)"
                  (mouseenter)="hoveredSafetyKey.set(s.key)"
                  (mouseleave)="hoveredSafetyKey.set(null)"
                  class="flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-left transition-colors hover:bg-black/[0.03]"
                  [style.backgroundColor]="hoveredSafetyKey() === s.key ? 'var(--bg-surface-alt)' : 'transparent'"
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <span class="h-2.5 w-2.5 shrink-0 rounded-full" [style.backgroundColor]="s.color"></span>
                    <span class="truncate font-medium" style="color: var(--text-primary);">{{ s.label }}</span>
                  </span>
                  <span class="shrink-0 tabular-nums" style="color: var(--text-secondary);">
                    <strong>{{ s.pct | number: '1.0-1' }}%</strong> ({{ s.count }})
                  </span>
                </button>
              }
            </div>
          </div>
        </div>

        <!-- Pie 2: Reservoir Storage Regime -->
        <div class="civ-panel p-4">
          <div class="mb-3 flex items-center justify-between border-b pb-2.5" style="border-color: var(--border-subtle);">
            <div>
              <h3 class="text-sm font-semibold" style="color: var(--text-primary);">Storage Regime Mix</h3>
              <p class="text-[11px]" style="color: var(--text-muted);">Beni M'Tir 73M m³ fill zones</p>
            </div>
            <span class="text-[11px] tabular-nums" style="color: var(--text-muted);">Rule Curve</span>
          </div>

          <div class="flex items-center gap-3.5">
            <svg viewBox="0 0 140 140" class="h-28 w-28 shrink-0" role="img" aria-label="Storage regime distribution pie chart">
              <circle cx="70" cy="70" r="52" fill="none" stroke="var(--bg-surface-alt)" stroke-width="18" />
              <g transform="rotate(-90 70 70)">
                @for (seg of storageDonut(); track seg.key) {
                  <circle
                    cx="70"
                    cy="70"
                    r="52"
                    fill="none"
                    [attr.stroke]="seg.color"
                    [attr.stroke-width]="hoveredStorageKey() === seg.key ? 21 : 18"
                    [attr.stroke-dasharray]="seg.dashArray"
                    [attr.stroke-dashoffset]="seg.dashOffset"
                    class="transition-all duration-150"
                    (mouseenter)="hoveredStorageKey.set(seg.key)"
                    (mouseleave)="hoveredStorageKey.set(null)"
                  />
                }
              </g>
              <text x="70" y="66" text-anchor="middle" font-size="16" font-weight="700" fill="var(--text-primary)" class="tabular-nums">
                {{ filteredSummary()?.avgFillPct ?? 0 | number: '1.0-0' }}%
              </text>
              <text x="70" y="81" text-anchor="middle" font-size="9.5" fill="var(--text-muted)">
                avg fill
              </text>
            </svg>

            <div class="min-w-0 flex-1 space-y-1.5 text-xs">
              @for (s of storageSlices(); track s.key) {
                <div
                  (mouseenter)="hoveredStorageKey.set(s.key)"
                  (mouseleave)="hoveredStorageKey.set(null)"
                  class="flex items-center justify-between gap-2 rounded px-2 py-1"
                  [style.backgroundColor]="hoveredStorageKey() === s.key ? 'var(--bg-surface-alt)' : 'transparent'"
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <span class="h-2.5 w-2.5 shrink-0 rounded-full" [style.backgroundColor]="s.color"></span>
                    <span class="truncate font-medium" style="color: var(--text-primary);">{{ s.label }}</span>
                  </span>
                  <span class="shrink-0 tabular-nums" style="color: var(--text-secondary);">
                    <strong>{{ s.pct | number: '1.0-1' }}%</strong> ({{ s.count }})
                  </span>
                </div>
              }
            </div>
          </div>
        </div>

        <!-- Pie 3: On-Site Rainfall Exposure -->
        <div class="civ-panel p-4">
          <div class="mb-3 flex items-center justify-between border-b pb-2.5" style="border-color: var(--border-subtle);">
            <div>
              <h3 class="text-sm font-semibold" style="color: var(--text-primary);">On-Site Rainfall Exposure</h3>
              <p class="text-[11px]" style="color: var(--text-muted);">Physical FR-04 plate readings</p>
            </div>
            <span class="text-[11px] tabular-nums" style="color: var(--text-muted);">Basin Wetness</span>
          </div>

          <div class="flex items-center gap-3.5">
            <svg viewBox="0 0 140 140" class="h-28 w-28 shrink-0" role="img" aria-label="Rainfall exposure pie chart">
              <circle cx="70" cy="70" r="52" fill="none" stroke="var(--bg-surface-alt)" stroke-width="18" />
              <g transform="rotate(-90 70 70)">
                @for (seg of rainDonut(); track seg.key) {
                  <circle
                    cx="70"
                    cy="70"
                    r="52"
                    fill="none"
                    [attr.stroke]="seg.color"
                    [attr.stroke-width]="hoveredRainKey() === seg.key ? 21 : 18"
                    [attr.stroke-dasharray]="seg.dashArray"
                    [attr.stroke-dashoffset]="seg.dashOffset"
                    class="transition-all duration-150"
                    (mouseenter)="hoveredRainKey.set(seg.key)"
                    (mouseleave)="hoveredRainKey.set(null)"
                  />
                }
              </g>
              <text x="70" y="66" text-anchor="middle" font-size="16" font-weight="700" fill="var(--text-primary)" class="tabular-nums">
                {{ wetRainPct() | number: '1.0-0' }}%
              </text>
              <text x="70" y="81" text-anchor="middle" font-size="9.5" fill="var(--text-muted)">
                active rain
              </text>
            </svg>

            <div class="min-w-0 flex-1 space-y-1.5 text-xs">
              @for (s of rainSlices(); track s.key) {
                <div
                  (mouseenter)="hoveredRainKey.set(s.key)"
                  (mouseleave)="hoveredRainKey.set(null)"
                  class="flex items-center justify-between gap-2 rounded px-2 py-1"
                  [style.backgroundColor]="hoveredRainKey() === s.key ? 'var(--bg-surface-alt)' : 'transparent'"
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <span class="h-2.5 w-2.5 shrink-0 rounded-full" [style.backgroundColor]="s.color"></span>
                    <span class="truncate font-medium" style="color: var(--text-primary);">{{ s.label }}</span>
                  </span>
                  <span class="shrink-0 tabular-nums" style="color: var(--text-secondary);">
                    <strong>{{ s.pct | number: '1.0-1' }}%</strong> ({{ s.count }})
                  </span>
                </div>
              }
            </div>
          </div>
        </div>
      </div>

      <!-- Full Orderable & Paginated Historical Telemetry Ledger -->
      <div class="civ-panel overflow-hidden">
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style="border-color: var(--border-subtle); background-color: var(--bg-surface-alt);"
        >
          <div>
            <h2 class="text-sm font-semibold" style="color: var(--text-primary);">Archived Telemetry Ledger</h2>
            <p class="text-[11px]" style="color: var(--text-muted);">
              Showing {{ pageStartIdx() + 1 }}–{{ pageEndIdx() }} of {{ sortedRecords().length }} filtered observations
            </p>
          </div>

          <div class="flex items-center gap-2 text-xs">
            <label for="pageSizeSel" style="color: var(--text-muted);">Rows:</label>
            <select
              id="pageSizeSel"
              [ngModel]="pageSize()"
              (ngModelChange)="onPageSizeChange(+$event)"
              class="civ-input py-1 pr-6 pl-2 text-xs"
            >
              <option [value]="25">25</option>
              <option [value]="50">50</option>
              <option [value]="100">100</option>
            </select>
            <button
              type="button"
              (click)="prevPage()"
              [disabled]="currentPage() <= 1"
              class="civ-btn-secondary px-2.5 py-1 text-xs disabled:opacity-40"
            >
              ← Prev
            </button>
            <span class="tabular-nums" style="color: var(--text-secondary);">
              {{ currentPage() }} / {{ totalPages() }}
            </span>
            <button
              type="button"
              (click)="nextPage()"
              [disabled]="currentPage() >= totalPages()"
              class="civ-btn-secondary px-2.5 py-1 text-xs disabled:opacity-40"
            >
              Next →
            </button>
          </div>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left text-xs">
            <thead>
              <tr class="border-b text-[11px] font-semibold uppercase" style="border-color: var(--border-subtle); color: var(--text-muted);">
                <th class="px-4 py-2.5">Timestamp</th>
                <th class="px-3 py-2.5">State</th>
                <th class="px-3 py-2.5 text-right">Clearance</th>
                <th class="px-3 py-2.5 text-right">Storage</th>
                <th class="px-3 py-2.5 text-right">Outflow</th>
                <th class="px-3 py-2.5 text-right">On-Site Rain</th>
                <th class="px-3 py-2.5 text-right">Soil</th>
                <th class="px-3 py-2.5 text-right">TDS</th>
                <th class="px-3 py-2.5 text-right">AI Index</th>
                <th class="px-4 py-2.5 text-right">Gate</th>
              </tr>
            </thead>
            <tbody class="divide-y tabular-nums" style="border-color: var(--border-subtle);">
              @for (row of pagedRecords(); track row.telemetry_id) {
                <tr class="transition-colors hover:bg-black/[0.015]">
                  <td class="px-4 py-2.5 whitespace-nowrap" style="color: var(--text-primary);">
                    <div class="font-medium">{{ row.recorded_at | date: 'MMM d, HH:mm:ss' }}</div>
                    <div class="text-[10.5px]" style="color: var(--text-muted);">#{{ row.telemetry_id }}</div>
                  </td>
                  <td class="px-3 py-2.5 whitespace-nowrap">
                    <span class="civ-badge" [appRiskBadge]="row.fog_class_id">
                      {{ row.fog_class_id | fogClassLabel: true }}
                    </span>
                  </td>
                  <td
                    class="px-3 py-2.5 text-right font-semibold whitespace-nowrap"
                    [style.color]="row.distance_cm < 0 || row.distance_cm <= 12 ? 'var(--accent-grenadine)' : row.distance_cm <= 22 ? 'var(--accent-amber)' : 'var(--text-primary)'"
                  >
                    {{ row.distance_cm < 0 ? 'Fault (-1)' : (row.distance_cm | number: '1.1-1') + ' cm' }}
                  </td>
                  <td class="px-3 py-2.5 text-right whitespace-nowrap" style="color: var(--text-secondary);">
                    @if (row.fill_pct !== null) {
                      {{ row.fill_pct | number: '1.0-0' }}% · {{ row.volume_mm3 | number: '1.1-1' }}M
                    } @else {
                      --
                    }
                  </td>
                  <td class="px-3 py-2.5 text-right whitespace-nowrap" style="color: var(--text-secondary);">
                    {{ row.flow_rate_l_min | number: '1.1-1' }} L/m
                  </td>
                  <td class="px-3 py-2.5 text-right whitespace-nowrap" style="color: var(--text-secondary);">
                    {{ rainLabel(row.rain_raw) }} ({{ row.rain_raw }})
                  </td>
                  <td class="px-3 py-2.5 text-right whitespace-nowrap" style="color: var(--text-secondary);">
                    {{ row.soil_saturation_pct | number: '1.0-0' }}%
                  </td>
                  <td
                    class="px-3 py-2.5 text-right whitespace-nowrap"
                    [style.color]="row.tds_voltage >= 2.05 ? 'var(--accent-grenadine)' : row.tds_voltage >= 1.8 ? 'var(--accent-amber)' : 'var(--text-secondary)'"
                  >
                    {{ row.tds_voltage | number: '1.2-2' }} V
                  </td>
                  <td class="px-3 py-2.5 text-right whitespace-nowrap" style="color: var(--text-secondary);">
                    {{ row.edge_ai_score | number: '1.2-2' }}
                  </td>
                  <td class="px-4 py-2.5 text-right whitespace-nowrap" style="color: var(--text-primary);">
                    {{ row.valve_opening_pct }}%
                  </td>
                </tr>
              } @empty {
                <tr>
                  <td colspan="10" class="px-4 py-10 text-center text-xs" style="color: var(--text-muted);">
                    No historical observations match the current filters.
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `,
})
export class HistoryPageComponent implements OnInit {
  readonly dam = inject(DamStateService);
  private readonly toast = inject(ToastService);

  readonly metrics = METRIC_CONFIGS;

  readonly rangeOptions: { key: HistoryRange; label: string }[] = [
    { key: 'all', label: 'All Available' },
    { key: '24h', label: 'Last 24h' },
    { key: '7d', label: 'Last 7d' },
    { key: '30d', label: 'Last 30d' },
  ];

  readonly classOptions: { value: 'all' | FogClass; label: string; activeBg: string }[] = [
    { value: 'all', label: 'All States', activeBg: 'var(--rail-bg)' },
    { value: 0, label: 'Safe', activeBg: '#5B6E63' },
    { value: 1, label: 'Warning', activeBg: '#9B6A2B' },
    { value: 2, label: 'Danger', activeBg: '#B84A1B' },
    { value: 3, label: 'Fault', activeBg: '#7A5C58' },
  ];

  readonly classFilter = signal<'all' | FogClass>('all');
  readonly activeRainOnly = signal(false);
  readonly nearCriticalOnly = signal(false);
  readonly elevatedTdsOnly = signal(false);
  readonly anomaliesOnly = signal(false);
  readonly sortKey = signal<SortKey>('newest');
  readonly selectedMetric = signal<MetricKey>('distance');
  readonly showExpertNotes = signal(false);

  readonly pageSize = signal(25);
  readonly currentPage = signal(1);
  readonly hoveredChartIdx = signal<number | null>(null);
  readonly hoveredSafetyKey = signal<string | null>(null);
  readonly hoveredStorageKey = signal<string | null>(null);
  readonly hoveredRainKey = signal<string | null>(null);

  ngOnInit(): void {
    this.dam.fetchHistoricalAnalytics(this.dam.historyRange(), true);
  }

  readonly allLoadedRecords = computed<HistoricalTelemetryRecord[]>(() => {
    return this.dam.historicalAnalytics()?.records ?? [];
  });

  readonly hasActiveFilters = computed(
    () =>
      this.classFilter() !== 'all' ||
      this.activeRainOnly() ||
      this.nearCriticalOnly() ||
      this.elevatedTdsOnly() ||
      this.anomaliesOnly(),
  );

  readonly filteredRecords = computed<HistoricalTelemetryRecord[]>(() => {
    const cf = this.classFilter();
    const rainOnly = this.activeRainOnly();
    const critOnly = this.nearCriticalOnly();
    const tdsOnly = this.elevatedTdsOnly();
    const anomOnly = this.anomaliesOnly();

    return this.allLoadedRecords().filter((r) => {
      if (cf !== 'all' && r.fog_class_id !== cf) return false;
      if (rainOnly && r.rain_raw < 200) return false;
      if (critOnly && (r.distance_cm < 0 || r.distance_cm > 22)) return false;
      if (tdsOnly && r.tds_voltage < 1.8) return false;
      if (anomOnly && r.fog_class_id === 0 && !r.ai_anomaly_alert) return false;
      return true;
    });
  });

  readonly sortedRecords = computed<HistoricalTelemetryRecord[]>(() => {
    const list = [...this.filteredRecords()];
    switch (this.sortKey()) {
      case 'oldest':
        return list.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
      case 'risk_clearance':
        return list.sort((a, b) => {
          const da = a.distance_cm < 0 ? 999 : a.distance_cm;
          const db = b.distance_cm < 0 ? 999 : b.distance_cm;
          return da - db;
        });
      case 'outflow_desc':
        return list.sort((a, b) => b.flow_rate_l_min - a.flow_rate_l_min);
      case 'tds_desc':
        return list.sort((a, b) => b.tds_voltage - a.tds_voltage);
      case 'ai_desc':
        return list.sort((a, b) => b.edge_ai_score - a.edge_ai_score);
      case 'newest':
      default:
        return list.sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
    }
  });

  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.sortedRecords().length / this.pageSize())));

  readonly pageStartIdx = computed(() => {
    if (!this.sortedRecords().length) return -1;
    const clampedPage = Math.min(this.currentPage(), this.totalPages());
    return (clampedPage - 1) * this.pageSize();
  });

  readonly pageEndIdx = computed(() => {
    if (!this.sortedRecords().length) return 0;
    return Math.min(this.sortedRecords().length, this.pageStartIdx() + this.pageSize());
  });

  readonly pagedRecords = computed(() => {
    const start = Math.max(0, this.pageStartIdx());
    return this.sortedRecords().slice(start, start + this.pageSize());
  });

  readonly activeMetric = computed(() => this.metrics.find((m) => m.key === this.selectedMetric()) ?? this.metrics[0]);

  /** Live-recomputed summary metrics & verdict over the CURRENT filtered slice */
  readonly filteredSummary = computed(() => {
    const rows = this.filteredRecords();
    const raw = this.dam.historicalAnalytics();
    if (!rows.length && !raw) return null;

    const total = rows.length;
    const faultCount = rows.filter((r) => r.fog_class_id === 3).length;
    const dangerCount = rows.filter((r) => r.fog_class_id === 2).length;
    const warnCount = rows.filter((r) => r.fog_class_id === 1).length;
    const cleanRatePct = total > 0 ? ((total - faultCount) / total) * 100 : 100;

    const validDists = rows.filter((r) => r.distance_cm >= 0).map((r) => r.distance_cm);
    const validFills = rows.filter((r) => r.fill_pct !== null).map((r) => r.fill_pct!);
    const validTds = rows.filter((r) => r.tds_voltage > 0.05).map((r) => r.tds_voltage);

    const avgDist = validDists.length ? validDists.reduce((a, b) => a + b, 0) / validDists.length : 0;
    const minDist = validDists.length ? Math.min(...validDists) : 0;
    const maxDist = validDists.length ? Math.max(...validDists) : 0;
    const avgFillPct = validFills.length ? validFills.reduce((a, b) => a + b, 0) / validFills.length : 0;
    const avgVolMm3 = (avgFillPct / 100) * 73.0;
    const criticalBreaches = validDists.filter((d) => d <= 12).length;
    const peakFlow = rows.length ? Math.max(...rows.map((r) => r.flow_rate_l_min)) : 0;
    const avgTds = validTds.length ? validTds.reduce((a, b) => a + b, 0) / validTds.length : 0;
    const potablePct = validTds.length ? (validTds.filter((v) => v < 1.8).length / validTds.length) * 100 : 100;

    const firstAt = rows.length ? rows[0].recorded_at : raw?.first_recorded_at ?? null;
    const lastAt = rows.length ? rows[rows.length - 1].recorded_at : raw?.last_recorded_at ?? null;
    const spanHours =
      firstAt && lastAt
        ? Math.max(0, (new Date(lastAt).getTime() - new Date(firstAt).getTime()) / 3_600_000)
        : raw?.span_hours ?? 0;

    const dangerPct = total > 0 ? (dangerCount / total) * 100 : 0;
    const faultPct = total > 0 ? (faultCount / total) * 100 : 0;

    let verdictStatus: 'OPTIMAL' | 'WATCH' | 'CRITICAL' = 'OPTIMAL';
    let headline = `Stable Reservoir Regime — ${avgFillPct.toFixed(0)}% mean fill (${avgVolMm3.toFixed(1)} / 73M m³) and ${cleanRatePct.toFixed(1)}% clean telemetry integrity.`;
    if (criticalBreaches > 0 || dangerPct >= 15) {
      verdictStatus = 'CRITICAL';
      headline = `Elevated Flood Exposure — ${criticalBreaches} critical crest breach readings (<= 12 cm) across ${total} analyzed observations.`;
    } else if (faultPct >= 15 || avgFillPct < 42 || warnCount > 0) {
      verdictStatus = 'WATCH';
      headline = `Active Vigilance Required — mean storage at ${avgFillPct.toFixed(1)}% (${avgVolMm3.toFixed(1)}M m³) with ${cleanRatePct.toFixed(1)}% clean instrument integrity.`;
    }

    const findings =
      !this.hasActiveFilters() && raw?.expert_verdict?.findings?.length
        ? raw.expert_verdict.findings
        : [
            `Crest clearance ranged ${minDist.toFixed(1)}–${maxDist.toFixed(1)} cm (mean ${avgDist.toFixed(1)} cm, ${criticalBreaches} critical <= 12 cm).`,
            `Fog M6 Gatekeeper isolated ${faultCount} Class-3 hardware/OOD fault readings (${cleanRatePct.toFixed(1)}% clean integrity).`,
            `Water quality (TDS): ${potablePct.toFixed(0)}% potable grade (< 1.8 V, mean ${avgTds.toFixed(2)} V) with peak discharge ${peakFlow.toFixed(1)} L/min.`,
          ];

    const recommendations =
      !this.hasActiveFilters() && raw?.expert_verdict?.recommendations?.length
        ? raw.expert_verdict.recommendations
        : [
            criticalBreaches > 0
              ? 'Review pre-release sluice thresholds ahead of winter storms to preserve flood-attenuation headroom.'
              : 'Current filtered clearance profile remains within nominal operational freeboard.',
            avgFillPct < 45
              ? 'Apply ONAGRI Water Stress Watch conservation — protect SONEDE potable supply and curb non-essential irrigation.'
              : 'Continue scheduled conservation releases and daily DGBGTH observatory reporting.',
          ];

    return {
      total,
      faultCount,
      cleanRatePct,
      avgDist,
      minDist,
      maxDist,
      avgFillPct,
      avgVolMm3,
      criticalBreaches,
      peakFlow,
      avgTds,
      potablePct,
      firstAt,
      lastAt,
      spanHours,
      actionsCount: raw?.actions_count ?? 0,
      alertsCount: raw?.alerts_count ?? 0,
      verdictStatus,
      headline,
      findings,
      recommendations,
    };
  });

  // --- Pie / Donut Distributions ---
  readonly safetySlices = computed<DistributionSlice[]>(() => {
    const rows = this.filteredRecords();
    const total = rows.length || 1;
    const counts = [0, 0, 0, 0];
    for (const r of rows) counts[r.fog_class_id] = (counts[r.fog_class_id] ?? 0) + 1;
    return [
      { key: '0', label: 'Safe', count: counts[0], pct: (counts[0] / total) * 100, color: '#5B6E63' },
      { key: '1', label: 'Warning', count: counts[1], pct: (counts[1] / total) * 100, color: '#9B6A2B' },
      { key: '2', label: 'Danger', count: counts[2], pct: (counts[2] / total) * 100, color: '#B84A1B' },
      { key: '3', label: 'Sensor Fault', count: counts[3], pct: (counts[3] / total) * 100, color: '#7A5C58' },
    ];
  });
  readonly safetyDonut = computed(() => buildDonutSegments(this.safetySlices()));

  readonly storageSlices = computed<DistributionSlice[]>(() => {
    const valid = this.filteredRecords().filter((r) => r.fill_pct !== null);
    const total = valid.length || 1;
    let drought = 0,
      conservation = 0,
      optimal = 0,
      flood = 0;
    for (const r of valid) {
      const f = r.fill_pct!;
      if (f < 40) drought++;
      else if (f < 65) conservation++;
      else if (f < 80) optimal++;
      else flood++;
    }
    return [
      { key: 'drought', label: 'Drought <40%', count: drought, pct: (drought / total) * 100, color: '#9B6A2B' },
      { key: 'conservation', label: 'Normal 40–65%', count: conservation, pct: (conservation / total) * 100, color: '#006B8F' },
      { key: 'optimal', label: 'High 65–80%', count: optimal, pct: (optimal / total) * 100, color: '#5B6E63' },
      { key: 'flood', label: 'Flood >=80%', count: flood, pct: (flood / total) * 100, color: '#B84A1B' },
    ];
  });
  readonly storageDonut = computed(() => buildDonutSegments(this.storageSlices()));

  readonly rainSlices = computed<DistributionSlice[]>(() => {
    const rows = this.filteredRecords();
    const total = rows.length || 1;
    let dry = 0,
      light = 0,
      heavy = 0,
      torrential = 0;
    for (const r of rows) {
      if (r.rain_raw < 200) dry++;
      else if (r.rain_raw < 1100) light++;
      else if (r.rain_raw < 2200) heavy++;
      else torrential++;
    }
    return [
      { key: 'dry', label: 'Dry Sky', count: dry, pct: (dry / total) * 100, color: '#A3ABA7' },
      { key: 'light', label: 'Light Rain', count: light, pct: (light / total) * 100, color: '#4F94AE' },
      { key: 'heavy', label: 'Heavy Rain', count: heavy, pct: (heavy / total) * 100, color: '#006B8F' },
      { key: 'torrential', label: 'Torrential', count: torrential, pct: (torrential / total) * 100, color: '#B84A1B' },
    ];
  });
  readonly rainDonut = computed(() => buildDonutSegments(this.rainSlices()));

  readonly wetRainPct = computed(() => {
    const rows = this.filteredRecords();
    if (!rows.length) return 0;
    const wet = rows.filter((r) => r.rain_raw >= 200).length;
    return (wet / rows.length) * 100;
  });

  // --- Historical SVG Time-Series Geometry ---
  private readonly allValidChartPoints = computed(() => {
    const cfg = this.activeMetric();
    const valid: { record: HistoricalTelemetryRecord; value: number }[] = [];
    for (const r of this.filteredRecords()) {
      const v = cfg.extract(r);
      if (v !== null && Number.isFinite(v)) valid.push({ record: r, value: v });
    }
    return valid;
  });

  readonly validMetricCount = computed(() => this.allValidChartPoints().length);

  private readonly chartRaw = computed(() => {
    const valid = this.allValidChartPoints();
    // Downsample gently only if > 240 points so SVG stays 60 fps while preserving endpoints & peaks
    if (valid.length <= 240) return valid;
    const stride = Math.ceil(valid.length / 220);
    const sampled: typeof valid = [];
    for (let i = 0; i < valid.length; i += stride) sampled.push(valid[i]);
    if (sampled[sampled.length - 1] !== valid[valid.length - 1]) sampled.push(valid[valid.length - 1]);
    return sampled;
  });

  private readonly chartBounds = computed(() => {
    const cfg = this.activeMetric();
    const vals = this.chartRaw().map((p) => p.value);
    if (!vals.length) return { min: 0, max: 40 };
    const min = cfg.minVal;
    const rawMax = Math.max(...vals, cfg.refLine1?.value ?? 0, cfg.refLine2?.value ?? 0);
    const max = cfg.maxVal ?? Math.max(min + 1, Math.ceil(rawMax * 1.15));
    return { min, max };
  });

  private mapChartY(val: number): number {
    const { min, max } = this.chartBounds();
    const ratio = (val - min) / Math.max(1e-6, max - min);
    return Number((186 - Math.max(0, Math.min(1, ratio)) * 166).toFixed(1));
  }

  readonly chartPoints = computed(() => {
    const raw = this.chartRaw();
    const n = raw.length;
    const denom = Math.max(1, n - 1);
    return raw.map((item, i) => ({
      record: item.record,
      value: item.value,
      x: Number((60 + (i / denom) * 736).toFixed(1)),
      y: this.mapChartY(item.value),
    }));
  });

  readonly chartLinePoints = computed(() => this.chartPoints().map((p) => `${p.x},${p.y}`).join(' '));

  readonly chartAreaPoints = computed(() => {
    const pts = this.chartPoints();
    if (pts.length < 2) return '';
    const line = pts.map((p) => `${p.x},${p.y}`).join(' ');
    return `${pts[0].x},190 ${line} ${pts[pts.length - 1].x},190`;
  });

  readonly chartYGrid = computed(() => {
    const { min, max } = this.chartBounds();
    return [0, 0.33, 0.66, 1].map((t) => {
      const v = min + (max - min) * t;
      return {
        y: this.mapChartY(v),
        label: max <= 5 ? v.toFixed(1) : Math.round(v).toString(),
      };
    });
  });

  readonly chartRefLines = computed(() => {
    const cfg = this.activeMetric();
    const { min, max } = this.chartBounds();
    const out: { y: number; label: string; color: string }[] = [];
    for (const rl of [cfg.refLine1, cfg.refLine2]) {
      if (rl && rl.value >= min && rl.value <= max) {
        out.push({ y: this.mapChartY(rl.value), label: rl.label, color: rl.color });
      }
    }
    return out;
  });

  readonly chartXTicks = computed(() => {
    const pts = this.chartPoints();
    if (pts.length < 2) return [];
    const tickCount = Math.min(6, pts.length);
    const out: { x: number; label: string }[] = [];
    for (let k = 0; k < tickCount; k++) {
      const idx = Math.round((k / (tickCount - 1)) * (pts.length - 1));
      const dt = new Date(pts[idx].record.recorded_at);
      const label = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      out.push({ x: pts[idx].x, label });
    }
    return out;
  });

  readonly hoveredChartPoint = computed(() => {
    const idx = this.hoveredChartIdx();
    if (idx === null) return null;
    return this.chartPoints()[idx] ?? null;
  });

  onChartMove(ev: MouseEvent): void {
    const svg = ev.currentTarget as SVGSVGElement | null;
    const pts = this.chartPoints();
    if (!svg || !pts.length) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((ev.clientX - rect.left) / rect.width) * 820;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.abs(pts[i].x - svgX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (this.hoveredChartIdx() !== bestIdx) {
      this.hoveredChartIdx.set(bestIdx);
    }
  }

  classColor(fc: FogClass): string {
    if (fc === 0) return '#5B6E63';
    if (fc === 1) return '#9B6A2B';
    if (fc === 2) return '#B84A1B';
    return '#7A5C58';
  }

  rainLabel(raw: number): string {
    if (raw < 200) return 'Dry';
    if (raw < 1100) return 'Light';
    if (raw < 2200) return 'Heavy';
    return 'Torrential';
  }

  selectRange(range: HistoryRange): void {
    this.currentPage.set(1);
    this.dam.fetchHistoricalAnalytics(range, false);
  }

  refreshArchive(): void {
    this.dam.fetchHistoricalAnalytics(this.dam.historyRange(), false);
  }

  setClassFilter(val: 'all' | FogClass): void {
    this.classFilter.set(val);
    this.currentPage.set(1);
  }

  toggleSafetySlice(key: string): void {
    const num = Number(key) as FogClass;
    this.classFilter.set(this.classFilter() === num ? 'all' : num);
    this.currentPage.set(1);
  }

  toggleCondition(kind: 'rain' | 'critical' | 'tds' | 'anomaly'): void {
    if (kind === 'rain') this.activeRainOnly.update((v) => !v);
    if (kind === 'critical') this.nearCriticalOnly.update((v) => !v);
    if (kind === 'tds') this.elevatedTdsOnly.update((v) => !v);
    if (kind === 'anomaly') this.anomaliesOnly.update((v) => !v);
    this.currentPage.set(1);
  }

  resetFilters(): void {
    this.classFilter.set('all');
    this.activeRainOnly.set(false);
    this.nearCriticalOnly.set(false);
    this.elevatedTdsOnly.set(false);
    this.anomaliesOnly.set(false);
    this.currentPage.set(1);
  }

  onSortChange(key: SortKey): void {
    this.sortKey.set(key);
    this.currentPage.set(1);
  }

  onPageSizeChange(size: number): void {
    this.pageSize.set(size);
    this.currentPage.set(1);
  }

  prevPage(): void {
    this.currentPage.update((p) => Math.max(1, p - 1));
  }

  nextPage(): void {
    this.currentPage.update((p) => Math.min(this.totalPages(), p + 1));
  }

  exportCsv(): void {
    const rows = this.sortedRecords();
    if (!rows.length) return;
    const header = [
      'telemetry_id',
      'recorded_at',
      'fog_class_id',
      'distance_cm',
      'fill_pct',
      'volume_mm3',
      'flow_rate_l_min',
      'rain_raw',
      'soil_raw',
      'soil_saturation_pct',
      'tds_voltage',
      'edge_ai_score',
      'valve_opening_pct',
    ];
    const lines = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.telemetry_id,
          r.recorded_at,
          r.fog_class_id,
          r.distance_cm,
          r.fill_pct ?? '',
          r.volume_mm3 ?? '',
          r.flow_rate_l_min,
          r.rain_raw,
          r.soil_raw,
          r.soil_saturation_pct,
          r.tds_voltage,
          r.edge_ai_score,
          r.valve_opening_pct,
        ].join(','),
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `civilea_beni_mtir_history_${this.dam.historyRange()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    this.toast.show(`Exported ${rows.length} historical rows to CSV.`, 'success');
  }
}
