import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  CLOUD_V32_BENCHMARK_DATA,
  DamStateService,
  WEATHER_TEST_PRESETS,
} from '../../core/services/dam-state.service';
import { ForecastChartComponent } from '../../shared/components/forecast-chart.component';
import { RiskBadgeDirective } from '../../shared/directives/risk-badge.directive';
import { FogClassLabelPipe } from '../../shared/pipes/fog-class-label.pipe';

@Component({
  selector: 'app-analytics-page',
  standalone: true,
  imports: [FormsModule, ForecastChartComponent, RiskBadgeDirective, FogClassLabelPipe],
  template: `
    <section class="space-y-4">
      <!-- Calm Page Header -->
      <div class="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style="border-color: var(--border-subtle);">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="text-xl font-bold tracking-tight" style="color: var(--text-primary);">
              Water Level Forecast — {{ dam.forecast().horizonLabel }}
            </h1>
            <span
              class="rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
              style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle); color: var(--text-muted);"
            >
              {{ dam.forecast().cadenceBadge }}
            </span>
          </div>
          <p class="mt-0.5 text-xs" style="color: var(--text-muted);">
            Test storm scenarios without affecting live station records. Uniform time buckets prevent anomaly bursts from skewing the horizon axis.
          </p>
        </div>
        <span class="civ-badge" [appRiskBadge]="dam.telemetry().fogClass">
          {{ dam.telemetry().fogClass | fogClassLabel }}
        </span>
      </div>

      <!-- Compact Storm Scenario Bar (Custom sliders open on demand) -->
      <div class="civ-panel p-4">
        <div class="flex flex-wrap items-center justify-between gap-2.5">
          <div class="flex flex-wrap items-center gap-1.5">
            @for (preset of weatherPresets; track preset.label) {
              <button
                type="button"
                (click)="applyPreset(preset)"
                class="cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium transition-colors"
                [style.backgroundColor]="isPresetActive(preset) ? (preset.isOverride ? 'var(--accent-grenadine)' : 'var(--accent-primary)') : 'var(--bg-surface)'"
                [style.color]="isPresetActive(preset) ? '#FFFFFF' : 'var(--text-secondary)'"
                [style.borderColor]="isPresetActive(preset) ? 'transparent' : 'var(--border-subtle)'"
              >
                {{ preset.label }}
              </button>
            }
          </div>

          <div class="flex items-center gap-3">
            <span class="text-xs tabular-nums" style="color: var(--text-secondary);">
              Rain impact:
              <strong [style.color]="dam.forecast().maxClearanceDeltaCm < 0 ? 'var(--accent-grenadine)' : 'var(--accent-olive)'">
                {{ dam.forecast().maxClearanceDeltaCm }} cm
              </strong>
            </span>
            <button
              type="button"
              (click)="showCustomSliders.update(v => !v)"
              class="civ-btn-secondary py-1 text-xs"
            >
              {{ showCustomSliders() ? 'Hide Custom' : 'Custom Storm' }}
            </button>
          </div>
        </div>

        @if (showCustomSliders()) {
          <div class="mt-4 grid grid-cols-1 gap-4 border-t pt-3.5 sm:grid-cols-2 lg:grid-cols-5" style="border-color: var(--border-subtle);">
            <div>
              <div class="flex justify-between text-xs">
                <span style="color: var(--text-muted);">6h Rainfall</span>
                <strong class="tabular-nums">{{ custom6hMm }} mm</strong>
              </div>
              <input
                type="range"
                min="0"
                max="200"
                step="5"
                [(ngModel)]="custom6hMm"
                (change)="applyCustomOverride()"
                class="mt-1.5 w-full accent-[var(--accent-grenadine)]"
              />
            </div>

            <div>
              <div class="flex justify-between text-xs">
                <span style="color: var(--text-muted);">24h Rainfall</span>
                <strong class="tabular-nums">{{ custom24hMm }} mm</strong>
              </div>
              <input
                type="range"
                min="0"
                max="350"
                step="5"
                [(ngModel)]="custom24hMm"
                (change)="applyCustomOverride()"
                class="mt-1.5 w-full accent-[var(--accent-grenadine)]"
              />
            </div>

            <div>
              <div class="flex justify-between text-xs">
                <span style="color: var(--text-muted);">Rain Probability</span>
                <strong class="tabular-nums">{{ customProbPct }}%</strong>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                [(ngModel)]="customProbPct"
                (change)="applyCustomOverride()"
                class="mt-1.5 w-full accent-[var(--accent-primary)]"
              />
            </div>

            <div>
              <div class="flex justify-between text-xs">
                <span style="color: var(--text-muted);">Temperature</span>
                <strong class="tabular-nums">{{ customTempC }}°C</strong>
              </div>
              <input
                type="range"
                min="2"
                max="45"
                step="1"
                [(ngModel)]="customTempC"
                (change)="applyCustomOverride()"
                class="mt-1.5 w-full accent-[var(--accent-primary)]"
              />
            </div>

            <div class="flex items-end">
              <button type="button" (click)="applyCustomOverride()" class="civ-btn-primary w-full py-1.5 text-xs">
                Apply Scenario
              </button>
            </div>
          </div>
        }
      </div>

      <!-- Primary Dual-Curve Clearance Chart -->
      <div class="civ-panel p-4">
        @if (dam.forecast().blockedByFault) {
          <div
            class="mb-3 rounded-md border-l-4 px-3 py-2 text-xs"
            style="background-color: var(--accent-grenadine-soft); border-color: var(--accent-grenadine); color: var(--text-primary);"
          >
            <strong style="color: var(--accent-grenadine);">Forecast Paused:</strong>
            {{ dam.faultPauseReason() }}
          </div>
        }
        <app-forecast-chart
          [title]="'Crest Water Clearance (' + dam.forecast().horizonLabel + ' · cm)'"
          [steps]="dam.forecast().steps"
          [values]="dam.forecast().distanceCm"
          [secondaryValues]="dam.forecast().fusedDistanceCm"
          primaryLegend="Original"
          secondaryLegend="With Weather"
          [pureLower]="dam.forecast().distanceLower"
          [pureUpper]="dam.forecast().distanceUpper"
          [lower]="dam.forecast().fusedDistanceLower"
          [upper]="dam.forecast().fusedDistanceUpper"
          unit="cm"
          [minVal]="0"
          [maxVal]="40"
          [threshold]="dam.config().criticalClearanceCm"
          [thresholdLabel]="'Critical ' + dam.config().criticalClearanceCm + ' cm'"
          [secondaryColor]="dam.forecast().fusedBreachStep ? 'var(--accent-grenadine)' : 'var(--chart-line-1)'"
          [bandFill]="dam.forecast().fusedBreachStep ? 'var(--chart-band-fused)' : 'var(--chart-band)'"
        />
      </div>

      <!-- Outflow & Soil Charts -->
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div class="civ-panel p-4">
          <app-forecast-chart
            title="Sluice Outflow Forecast (L/min)"
            [steps]="dam.forecast().steps"
            [values]="dam.forecast().flowRateLMin"
            [secondaryValues]="dam.forecast().fusedFlowRateLMin"
            primaryLegend="Original"
            secondaryLegend="With Weather"
            [pureLower]="dam.forecast().flowLower"
            [pureUpper]="dam.forecast().flowUpper"
            [lower]="dam.forecast().flowLower"
            [upper]="dam.forecast().flowUpper"
            unit="L/min"
            [minVal]="0"
            secondaryColor="var(--chart-line-2)"
            bandFill="var(--accent-olive-soft)"
          />
        </div>

        <div class="civ-panel p-4">
          <app-forecast-chart
            title="Embankment Soil Moisture (%)"
            [steps]="dam.forecast().steps"
            [values]="dam.forecast().soilSaturationPct"
            [secondaryValues]="dam.forecast().fusedSoilSaturationPct"
            primaryLegend="Original"
            secondaryLegend="With Weather"
            [pureLower]="dam.forecast().soilLower"
            [pureUpper]="dam.forecast().soilUpper"
            [lower]="dam.forecast().soilLower"
            [upper]="dam.forecast().soilUpper"
            unit="%"
            [minVal]="0"
            [maxVal]="100"
            [threshold]="85"
            thresholdLabel="Runoff limit (85%)"
            secondaryColor="var(--chart-line-3)"
            bandFill="var(--accent-grenadine-soft)"
          />
        </div>
      </div>

      <!-- Collapsible Forecast Accuracy Reference (shown only when requested) -->
      <div class="civ-panel overflow-hidden">
        <button
          type="button"
          (click)="showAccuracyTable.update(v => !v)"
          class="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left transition-colors hover:bg-black/[0.015]"
        >
          <div>
            <div class="text-sm font-semibold" style="color: var(--text-primary);">
              Forecast Accuracy by Lead Time
            </div>
            <div class="text-xs" style="color: var(--text-muted);">
              Expected error margins from 1 to 24 hours ahead
            </div>
          </div>
          <span class="text-xs font-semibold" style="color: var(--accent-primary);">
            {{ showAccuracyTable() ? 'Hide details ▲' : 'View details ▼' }}
          </span>
        </button>

        @if (showAccuracyTable()) {
          <div class="overflow-x-auto border-t px-4 py-3" style="border-color: var(--border-subtle);">
            <table class="w-full border-collapse text-left text-xs">
              <thead>
                <tr class="border-b text-[11px] font-semibold" style="border-color: var(--border-strong); color: var(--text-muted);">
                  <th class="py-2 pr-4">Lead Window</th>
                  <th class="py-2 pr-4">Hours Ahead</th>
                  <th class="py-2 pr-4">Calm Error</th>
                  <th class="py-2 pr-4">Storm Error</th>
                  <th class="py-2 pr-4">Fit (R²)</th>
                  <th class="py-2">Confidence</th>
                </tr>
              </thead>
              <tbody class="tabular-nums">
                @for (row of benchmarks; track row.horizonZone) {
                  <tr class="border-b" style="border-color: var(--border-subtle);">
                    <td class="py-2.5 pr-4 font-semibold" style="color: var(--text-primary);">{{ row.horizonZone }}</td>
                    <td class="py-2.5 pr-4" style="color: var(--text-secondary);">{{ row.stepRange }}</td>
                    <td class="py-2.5 pr-4 font-semibold" style="color: var(--accent-primary);">±{{ row.resXgbMaeCm.toFixed(2) }} cm</td>
                    <td class="py-2.5 pr-4" style="color: var(--text-secondary);">±{{ row.dLinearMaeCm.toFixed(2) }} cm</td>
                    <td class="py-2.5 pr-4 font-semibold" style="color: var(--text-primary);">{{ row.r2Score.toFixed(3) }}</td>
                    <td class="py-2.5">
                      <span
                        class="civ-badge"
                        [style.backgroundColor]="row.r2Score >= 0.98 ? 'var(--risk-0-bg)' : row.r2Score >= 0.95 ? 'var(--risk-1-bg)' : 'var(--risk-3-bg)'"
                        [style.color]="row.r2Score >= 0.98 ? 'var(--risk-0-fg)' : row.r2Score >= 0.95 ? 'var(--risk-1-fg)' : 'var(--risk-3-fg)'"
                      >
                        {{ row.confidenceLabel }}
                      </span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>
    </section>
  `,
})
export class AnalyticsPageComponent {
  readonly dam = inject(DamStateService);
  readonly benchmarks = CLOUD_V32_BENCHMARK_DATA;
  readonly weatherPresets = WEATHER_TEST_PRESETS;

  readonly showCustomSliders = signal(false);
  readonly showAccuracyTable = signal(false);

  custom6hMm = 60;
  custom24hMm = 95;
  customProbPct = 90;
  customTempC = 13;

  isPresetActive(preset: (typeof WEATHER_TEST_PRESETS)[number]): boolean {
    const ov = this.dam.weatherOverride();
    if (!preset.isOverride) return !ov.enabled;
    return ov.enabled && ov.presetLabel === preset.label;
  }

  applyPreset(preset: (typeof WEATHER_TEST_PRESETS)[number]): void {
    if (preset.isOverride) {
      this.custom6hMm = preset.precip6h;
      this.custom24hMm = preset.precip24h;
      this.customProbPct = preset.prob;
      this.customTempC = preset.tempC;
    }
    this.dam.applyWeatherOverride({
      enabled: preset.isOverride,
      presetLabel: preset.label,
      precipNext6hMm: preset.precip6h,
      precipNext24hMm: preset.precip24h,
      rainProbabilityPct: preset.prob,
      temperatureC: preset.tempC,
    });
  }

  applyCustomOverride(): void {
    const p24 = Math.max(this.custom6hMm, this.custom24hMm);
    this.custom24hMm = p24;
    this.dam.applyWeatherOverride({
      enabled: true,
      presetLabel: `Custom (${this.custom6hMm} mm)`,
      precipNext6hMm: this.custom6hMm,
      precipNext24hMm: p24,
      rainProbabilityPct: this.customProbPct,
      temperatureC: this.customTempC,
    });
  }
}
