import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DamStateService, WEATHER_TEST_PRESETS } from '../../core/services/dam-state.service';
import { DamScrollWorldComponent } from '../../shared/components/dam-scroll-world.component';
import { ForecastChartComponent } from '../../shared/components/forecast-chart.component';
import { RiskBadgeDirective } from '../../shared/directives/risk-badge.directive';
import { FogClassLabelPipe } from '../../shared/pipes/fog-class-label.pipe';

@Component({
  selector: 'app-overview-page',
  standalone: true,
  imports: [
    RouterLink,
    DamScrollWorldComponent,
    ForecastChartComponent,
    RiskBadgeDirective,
    FogClassLabelPipe,
  ],
  template: `
    <section class="space-y-4">
      <!-- Clean 6-Metric Key Indicators Strip -->
      <div
        class="civ-panel grid grid-cols-2 overflow-hidden sm:grid-cols-3 lg:grid-cols-6"
        aria-label="Primary dam indicators"
      >
        <div class="border-r border-b px-4 py-3 lg:border-b-0" style="border-color: var(--border-subtle);">
          <div class="text-[11px] font-medium" style="color: var(--text-muted);">Crest Clearance</div>
          <div class="mt-1 text-lg font-bold tabular-nums" style="color: var(--text-primary);">
            {{ dam.telemetry().distanceCm >= 0 ? dam.telemetry().distanceCm.toFixed(1) : 'Fault' }}
            @if (dam.telemetry().distanceCm >= 0) {
              <span class="text-xs font-normal" style="color: var(--text-muted);">cm</span>
            }
          </div>
          <div class="mt-0.5 text-[11px]" style="color: var(--text-muted);">
            Limit {{ dam.config().criticalClearanceCm }} cm
          </div>
        </div>

        <div class="border-b px-4 py-3 sm:border-r lg:border-b-0" style="border-color: var(--border-subtle);">
          <div class="text-[11px] font-medium" style="color: var(--text-muted);">Reservoir Volume</div>
          <div class="mt-1 text-lg font-bold tabular-nums" style="color: var(--accent-primary);">
            {{ dam.beniMtirVolumeMm3() }}
            <span class="text-xs font-normal" style="color: var(--text-muted);">M m³</span>
          </div>
          <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
            {{ dam.fillPercentage() }}% full
          </div>
        </div>

        <div class="border-r border-b px-4 py-3 lg:border-b-0" style="border-color: var(--border-subtle);">
          <div class="text-[11px] font-medium" style="color: var(--text-muted);">Sluice Outflow</div>
          <div class="mt-1 text-lg font-bold tabular-nums" style="color: var(--text-primary);">
            {{ dam.telemetry().flowRateLMin.toFixed(1) }}
            <span class="text-xs font-normal" style="color: var(--text-muted);">L/m</span>
          </div>
          <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
            Gate {{ dam.telemetry().valveOpeningPct }}%
          </div>
        </div>

        <div class="border-b px-4 py-3 sm:border-r lg:border-b-0" style="border-color: var(--border-subtle);">
          <div class="text-[11px] font-medium" style="color: var(--text-muted);">Soil Moisture</div>
          <div class="mt-1 text-lg font-bold tabular-nums" style="color: var(--text-primary);">
            {{ dam.soilSaturationPct() }}<span class="text-xs font-normal" style="color: var(--text-muted);">%</span>
          </div>
          <div class="mt-0.5 text-[11px]" style="color: var(--text-muted);">
            {{ dam.soilSaturationPct() >= 75 ? 'High runoff risk' : 'Normal absorption' }}
          </div>
        </div>

        <div class="border-r px-4 py-3" style="border-color: var(--border-subtle);">
          <div class="text-[11px] font-medium" style="color: var(--text-muted);">On-Site Rainfall</div>
          <div
            class="mt-1 text-lg font-bold tabular-nums"
            [style.color]="dam.telemetry().rainRaw >= 1100 ? 'var(--accent-grenadine)' : dam.telemetry().rainRaw >= 200 ? 'var(--accent-amber)' : 'var(--text-primary)'"
          >
            {{ dam.rainStatusLabel() }}
          </div>
          <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
            {{ dam.rainIntensityPct() }}% wet · {{ dam.telemetry().rainRaw }} ADC
          </div>
        </div>

        <div class="px-4 py-3">
          <div class="text-[11px] font-medium" style="color: var(--text-muted);">Station Status</div>
          <div class="mt-1 text-lg font-bold tabular-nums" style="color: var(--accent-olive);">
            {{ dam.telemetry().fogClass | fogClassLabel: true }}
          </div>
          <div class="mt-0.5 text-[11px] tabular-nums" style="color: var(--text-muted);">
            Index {{ dam.telemetry().edgeAiScore.toFixed(2) }}
          </div>
        </div>
      </div>

      <!-- Primary Centerpiece: Interactive Site View with Meaningful Checkpoints -->
      <app-dam-scroll-world />

      <!-- Bottom Split: Forecast Chart (8 cols) + Concise Status & Gate Controls (4 cols) -->
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <!-- Crest Clearance Forecast Card -->
        <div class="civ-panel p-4 lg:col-span-8">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3" style="border-color: var(--border-subtle);">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
                Crest Clearance Forecast — {{ dam.forecast().horizonLabel }}
              </h2>
              <span
                class="rounded-full border px-2 py-0.5 text-[10.5px] font-medium tabular-nums"
                style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle); color: var(--text-muted);"
                title="Uniform time-bucketed forecast cadence — decouples rapid anomaly bursts from fixed-interval predictions"
              >
                {{ dam.forecast().cadenceBadge }}
              </span>
            </div>
            <div class="flex items-center gap-3">
              <button
                type="button"
                (click)="showStormTests.update(v => !v)"
                class="cursor-pointer rounded border px-2.5 py-1 text-xs font-medium transition-colors"
                [style.backgroundColor]="showStormTests() || dam.weatherOverride().enabled ? 'var(--bg-surface-alt)' : 'var(--bg-surface)'"
                [style.borderColor]="dam.weatherOverride().enabled ? 'var(--accent-grenadine)' : 'var(--border-subtle)'"
                [style.color]="dam.weatherOverride().enabled ? 'var(--accent-grenadine)' : 'var(--text-secondary)'"
              >
                {{ showStormTests() ? 'Hide Storm Tests' : 'Test Storm' }}
              </button>
              <a routerLink="/analytics" class="text-xs font-semibold no-underline hover:underline" style="color: var(--accent-primary);">
                Full Forecast →
              </a>
            </div>
          </div>

          <!-- Storm Scenario Presets (shown on demand when Test Storm is clicked) -->
          @if (showStormTests() || dam.weatherOverride().enabled) {
            <div
              class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2"
              style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle);"
            >
              <span class="text-xs font-medium" style="color: var(--text-muted);">Storm Scenario</span>
              <div class="flex flex-wrap items-center gap-1.5">
                @for (preset of weatherPresets; track preset.label) {
                  <button
                    type="button"
                    (click)="applyPreset(preset)"
                    class="cursor-pointer rounded border px-2.5 py-1 text-xs font-medium transition-colors"
                    [style.backgroundColor]="isPresetActive(preset) ? (preset.isOverride ? 'var(--accent-grenadine)' : 'var(--accent-primary)') : 'var(--bg-surface)'"
                    [style.color]="isPresetActive(preset) ? '#FFFFFF' : 'var(--text-secondary)'"
                    [style.borderColor]="isPresetActive(preset) ? 'transparent' : 'var(--border-subtle)'"
                  >
                    {{ preset.label }}
                  </button>
                }
              </div>
            </div>
          }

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

        <!-- Right 4 Cols: Concise Operational Summary & Gate Control -->
        <div class="civ-panel flex flex-col justify-between p-4 lg:col-span-4">
          <div class="space-y-3.5">
            <div class="flex items-center justify-between border-b pb-3" style="border-color: var(--border-subtle);">
              <h2 class="text-sm font-semibold" style="color: var(--text-primary);">Safety Summary</h2>
              <span class="civ-badge" [appRiskBadge]="dam.telemetry().fogClass">
                {{ dam.telemetry().fogClass | fogClassLabel: true }}
              </span>
            </div>

            <!-- Projected Minimum Clearance -->
            <div class="grid grid-cols-2 gap-2.5 text-xs tabular-nums">
              <div class="civ-card-alt p-3">
                <div class="text-[11px]" style="color: var(--text-muted);">Trend Min</div>
                <div class="mt-1 text-base font-bold" style="color: var(--text-primary);">
                  {{ dam.forecast().pureMinClearanceCm }} cm
                </div>
                <div class="mt-0.5 text-[11px]" style="color: var(--text-muted);">
                  {{ dam.forecast().pureBreachStep ? 'Alert ' + dam.forecast().pureBreachStep : 'Safe' }}
                </div>
              </div>
              <div class="civ-card-alt p-3">
                <div class="text-[11px]" style="color: var(--text-muted);">With Rain Min</div>
                <div
                  class="mt-1 text-base font-bold"
                  [style.color]="dam.forecast().fusedBreachStep ? 'var(--accent-grenadine)' : 'var(--accent-primary)'"
                >
                  {{ dam.forecast().fusedMinClearanceCm }} cm
                </div>
                <div class="mt-0.5 text-[11px]" style="color: var(--text-muted);">
                  {{ dam.forecast().fusedBreachStep ? 'Alert ' + dam.forecast().fusedBreachStep : 'Safe' }}
                </div>
              </div>
            </div>

            <!-- Primary Recommended Action (progressive details on click) -->
            @if (dam.operatorActions()[0]; as act) {
              <div
                class="rounded-md border-l-3 p-3"
                style="background-color: var(--bg-surface-alt); border-left-width: 3px;"
                [style.borderLeftColor]="act.priority === 'critical' || act.priority === 'maintenance' ? 'var(--accent-grenadine)' : act.priority === 'warning' ? 'var(--accent-amber)' : 'var(--accent-olive)'"
              >
                <div class="text-xs font-semibold leading-snug" style="color: var(--text-primary);">
                  {{ act.title }}
                </div>
                @if (showActionDetails()) {
                  <p class="mt-1.5 text-xs leading-relaxed" style="color: var(--text-secondary);">
                    {{ act.rationale }}
                  </p>
                }
                <button
                  type="button"
                  (click)="showActionDetails.update(v => !v)"
                  class="mt-1.5 cursor-pointer text-[11px] font-semibold hover:underline"
                  style="color: var(--accent-primary);"
                >
                  {{ showActionDetails() ? 'Hide details' : 'Show details' }}
                </button>
              </div>
            }

            <!-- Quick Sluice Gate Control -->
            <div class="space-y-2 border-t pt-3" style="border-color: var(--border-subtle);">
              <div class="flex items-center justify-between text-xs">
                <label for="ovValve" class="font-medium" style="color: var(--text-secondary);">Sluice Gate Opening</label>
                <strong class="tabular-nums" style="color: var(--accent-primary);">{{ dam.valveOpeningPct() }}%</strong>
              </div>
              <input
                id="ovValve"
                type="range"
                min="0"
                max="100"
                step="5"
                [value]="dam.valveOpeningPct()"
                (input)="dam.setValveOpening(+$any($event.target).value)"
                class="w-full accent-[var(--accent-primary)]"
              />
            </div>
          </div>

          <!-- Footer Quick Controls -->
          <div class="mt-4 flex gap-2 border-t pt-3" style="border-color: var(--border-subtle);">
            <button type="button" (click)="dam.toggleReplay()" class="civ-btn-secondary flex-1 text-xs">
              {{ dam.isReplaying() ? 'Pause Replay' : '24h Replay' }}
            </button>
            <a routerLink="/actions" class="civ-btn-primary flex-1 text-center text-xs no-underline">
              Gate Controls →
            </a>
          </div>
        </div>
      </div>
    </section>
  `,
})
export class OverviewPageComponent {
  readonly dam = inject(DamStateService);
  readonly weatherPresets = WEATHER_TEST_PRESETS;
  readonly showStormTests = signal(false);
  readonly showActionDetails = signal(false);

  isPresetActive(preset: (typeof WEATHER_TEST_PRESETS)[number]): boolean {
    const ov = this.dam.weatherOverride();
    if (!preset.isOverride) return !ov.enabled;
    return ov.enabled && ov.presetLabel === preset.label;
  }

  applyPreset(preset: (typeof WEATHER_TEST_PRESETS)[number]): void {
    this.dam.applyWeatherOverride({
      enabled: preset.isOverride,
      presetLabel: preset.label,
      precipNext6hMm: preset.precip6h,
      precipNext24hMm: preset.precip24h,
      rainProbabilityPct: preset.prob,
      temperatureC: preset.tempC,
    });
  }
}
