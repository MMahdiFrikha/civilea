import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ComponentHealthItem, ComponentStatus, SensorHealthItem } from '../../core/models/dam.model';
import { DamStateService } from '../../core/services/dam-state.service';

type LayerFilter = 'ALL' | ComponentHealthItem['layer'];

@Component({
  selector: 'app-operations-page',
  standalone: true,
  imports: [DatePipe, ReactiveFormsModule],
  template: `
    <section class="space-y-4">
      <!-- Calm Page Header -->
      <div class="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style="border-color: var(--border-subtle);">
        <div>
          <h1 class="text-xl font-bold tracking-tight" style="color: var(--text-primary);">
            System Health &amp; Calibration
          </h1>
          <p class="mt-0.5 text-xs" style="color: var(--text-muted);">
            Click any item for technical details or sensor calibration.
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button type="button" (click)="dam.toggleFaultInjection()" class="civ-btn-secondary text-xs">
            {{ dam.faultInjected() ? 'Clear Test Fault' : 'Test Sensor Fault' }}
          </button>
          <button type="button" (click)="runDiagnostics()" class="civ-btn-primary text-xs">
            Run System Check
          </button>
        </div>
      </div>

      <!-- 4-Cell Readiness Summary Strip -->
      <div class="civ-panel grid grid-cols-2 overflow-hidden sm:grid-cols-4">
        <div class="border-r border-b px-4 py-3 sm:border-b-0" style="border-color: var(--border-subtle);">
          <div class="text-xs font-medium" style="color: var(--text-muted);">Working Normally</div>
          <div class="mt-1 text-2xl font-bold tabular-nums" style="color: var(--accent-olive);">
            {{ dam.operationalSummary().operational }}
            <span class="text-xs font-normal" style="color: var(--text-muted);">/ {{ dam.operationalSummary().total }}</span>
          </div>
        </div>
        <div class="border-b px-4 py-3 sm:border-r sm:border-b-0" style="border-color: var(--border-subtle);">
          <div class="text-xs font-medium" style="color: var(--text-muted);">Watch</div>
          <div class="mt-1 text-2xl font-bold tabular-nums" style="color: var(--accent-amber);">
            {{ dam.operationalSummary().degraded }}
          </div>
        </div>
        <div class="border-r px-4 py-3" style="border-color: var(--border-subtle);">
          <div class="text-xs font-medium" style="color: var(--text-muted);">Sensor Faults</div>
          <div class="mt-1 text-2xl font-bold tabular-nums" style="color: var(--accent-grenadine);">
            {{ dam.operationalSummary().fault }}
          </div>
        </div>
        <div class="px-4 py-3">
          <div class="text-xs font-medium" style="color: var(--text-muted);">Offline</div>
          <div class="mt-1 text-2xl font-bold tabular-nums" style="color: var(--text-primary);">
            {{ dam.operationalSummary().offline }}
          </div>
        </div>
      </div>

      <!-- Clean Equipment & Link Table (Details revealed on row click) -->
      <div class="civ-panel overflow-hidden">
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style="border-color: var(--border-subtle); background-color: var(--bg-surface-alt);"
        >
          <div class="flex flex-wrap items-center gap-1.5">
            @for (tab of layerTabs; track tab.value) {
              <button
                type="button"
                (click)="activeLayer.set(tab.value)"
                class="cursor-pointer rounded-md border px-3 py-1 text-xs font-medium transition-colors"
                [style.backgroundColor]="activeLayer() === tab.value ? 'var(--accent-primary)' : 'var(--bg-surface)'"
                [style.color]="activeLayer() === tab.value ? '#FFFFFF' : 'var(--text-secondary)'"
                [style.borderColor]="activeLayer() === tab.value ? 'var(--accent-primary)' : 'var(--border-subtle)'"
              >
                {{ tab.label }}
              </button>
            }
          </div>

          <span class="text-xs tabular-nums" style="color: var(--text-muted);">
            Checked {{ dam.backendHealth().lastCheckedAt ? (dam.backendHealth().lastCheckedAt | date: 'HH:mm:ss') : 'just now' }}
          </span>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left text-xs">
            <thead>
              <tr class="border-b text-[11px] font-semibold" style="border-color: var(--border-strong); color: var(--text-muted);">
                <th class="px-4 py-2.5">Status</th>
                <th class="px-3 py-2.5">Equipment</th>
                <th class="px-3 py-2.5">Location / Link</th>
                <th class="px-3 py-2.5">Reading</th>
                <th class="px-4 py-2.5 text-right">Details</th>
              </tr>
            </thead>
            <tbody>
              @for (item of filteredComponents(); track item.id) {
                <tr
                  class="cursor-pointer border-b transition-colors hover:bg-black/[0.02]"
                  style="border-color: var(--border-subtle);"
                  (click)="toggleRow(item)"
                >
                  <td class="px-4 py-3">
                    <span
                      class="civ-badge capitalize"
                      [style.backgroundColor]="statusBg(item.status)"
                      [style.color]="statusFg(item.status)"
                    >
                      <span class="h-1.5 w-1.5 rounded-full bg-current"></span>
                      {{ statusLabel(item.status) }}
                    </span>
                  </td>
                  <td class="px-3 py-3 font-semibold" style="color: var(--text-primary);">{{ item.name }}</td>
                  <td class="px-3 py-3" style="color: var(--text-secondary);">{{ item.endpointOrPin }}</td>
                  <td class="px-3 py-3 font-semibold tabular-nums" style="color: var(--text-primary);">
                    {{ item.metric }}
                  </td>
                  <td class="px-4 py-3 text-right" (click)="$event.stopPropagation()">
                    @if (item.sensorId) {
                      <button
                        type="button"
                        (click)="openCalibrationById(item.sensorId!)"
                        class="civ-btn-secondary px-2.5 py-1 text-xs"
                      >
                        Calibrate
                      </button>
                    } @else {
                      <button
                        type="button"
                        (click)="toggleRow(item)"
                        class="cursor-pointer text-xs font-medium hover:underline"
                        style="color: var(--accent-primary);"
                      >
                        {{ expandedId() === item.id ? 'Hide' : 'Info' }}
                      </button>
                    }
                  </td>
                </tr>
                @if (expandedId() === item.id) {
                  <tr class="border-b" style="border-color: var(--border-subtle); background-color: var(--bg-surface-alt);">
                    <td colspan="5" class="px-4 py-2.5 text-xs" style="color: var(--text-secondary);">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <span>{{ item.detail }}</span>
                        <span class="tabular-nums" style="color: var(--text-muted);">
                          {{ item.version }}{{ item.latencyMs !== null ? ' · ' + item.latencyMs + ' ms' : '' }}
                        </span>
                      </div>
                    </td>
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Remote Sensor Calibration Slide-Over Drawer (on click only) -->
    @if (selectedSensor(); as s) {
      <div class="fixed inset-0 z-50 flex justify-end bg-black/40" (click)="selectedSensor.set(null)">
        <aside
          class="flex h-full w-full max-w-md flex-col justify-between overflow-y-auto border-l p-5"
          style="background-color: var(--bg-surface); border-color: var(--border-strong);"
          (click)="$event.stopPropagation()"
        >
          <div class="space-y-4">
            <div class="flex items-start justify-between gap-4 border-b pb-3" style="border-color: var(--border-subtle);">
              <div>
                <div class="text-xs font-semibold" style="color: var(--accent-primary);">Sensor Calibration</div>
                <h2 class="mt-0.5 text-lg font-bold" style="color: var(--text-primary);">{{ s.name }}</h2>
                <p class="text-xs" style="color: var(--text-muted);">{{ s.locationLabel }} · {{ s.code }}</p>
              </div>
              <button
                type="button"
                (click)="selectedSensor.set(null)"
                class="civ-btn-secondary px-2 py-0.5 text-sm"
              >
                ×
              </button>
            </div>

            <div class="civ-card-alt grid grid-cols-2 gap-2.5 p-3.5 text-xs tabular-nums">
              <div><span style="color: var(--text-muted);">Range:</span> <strong>{{ s.rangeMin }}–{{ s.rangeMax }} {{ s.unit }}</strong></div>
              <div><span style="color: var(--text-muted);">Resolution:</span> <strong>{{ s.resolution }}</strong></div>
              <div><span style="color: var(--text-muted);">Linearity:</span> <strong>±{{ s.linearityErrPct }}%</strong></div>
              <div><span style="color: var(--text-muted);">Drift:</span> <strong>{{ s.driftRatePerMonth }} {{ s.unit }}/mo</strong></div>
            </div>

            <form [formGroup]="calForm" (ngSubmit)="saveCalibration()" class="space-y-3">
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label class="mb-1 block text-xs" style="color: var(--text-muted);">Scale Factor</label>
                  <input type="number" step="0.05" formControlName="calScaleM" class="civ-input w-full px-2.5 py-1.5 text-xs tabular-nums" />
                </div>
                <div>
                  <label class="mb-1 block text-xs" style="color: var(--text-muted);">Zero Offset</label>
                  <input type="number" step="0.1" formControlName="calOffsetB" class="civ-input w-full px-2.5 py-1.5 text-xs tabular-nums" />
                </div>
                <div>
                  <label class="mb-1 block text-xs" style="color: var(--text-muted);">Tolerance (±{{ s.unit }})</label>
                  <input type="number" step="0.05" formControlName="accuracyTolerance" class="civ-input w-full px-2.5 py-1.5 text-xs tabular-nums" />
                </div>
                <div>
                  <label class="mb-1 block text-xs" style="color: var(--text-muted);">Drift Offset ({{ s.unit }})</label>
                  <input type="number" step="0.05" formControlName="driftOffset" class="civ-input w-full px-2.5 py-1.5 text-xs tabular-nums" />
                </div>
              </div>

              <div class="flex gap-2 pt-3">
                <button type="button" class="civ-btn-secondary flex-1 text-xs" (click)="selectedSensor.set(null)">
                  Cancel
                </button>
                <button type="submit" class="civ-btn-primary flex-1 text-xs" [disabled]="calForm.invalid">
                  Save Calibration
                </button>
              </div>
            </form>
          </div>
        </aside>
      </div>
    }
  `,
})
export class OperationsPageComponent {
  readonly dam = inject(DamStateService);
  private readonly fb = inject(FormBuilder);

  readonly activeLayer = signal<LayerFilter>('ALL');
  readonly selectedSensor = signal<SensorHealthItem | null>(null);
  readonly expandedId = signal<string | null>(null);

  readonly layerTabs: { label: string; value: LayerFilter }[] = [
    { label: 'All (15)', value: 'ALL' },
    { label: 'Sensors (6)', value: 'Sensors' },
    { label: 'Field & Radio (2)', value: 'Edge & Radio' },
    { label: 'Gateway (3)', value: 'Fog & Network' },
    { label: 'Cloud (4)', value: 'Cloud & AI' },
  ];

  readonly filteredComponents = computed(() => {
    const layer = this.activeLayer();
    const list = this.dam.componentHealth();
    return layer === 'ALL' ? list : list.filter((c) => c.layer === layer);
  });

  readonly calForm = this.fb.nonNullable.group({
    calScaleM: [1.0, [Validators.required, Validators.min(0.1), Validators.max(10)]],
    calOffsetB: [0.0, [Validators.required, Validators.min(-500), Validators.max(500)]],
    accuracyTolerance: [0.5, [Validators.required, Validators.min(0), Validators.max(100)]],
    driftOffset: [0.0, [Validators.required, Validators.min(-100), Validators.max(100)]],
  });

  runDiagnostics(): void {
    this.dam.runFullDiagnostics(false);
    this.dam.fetchLiveDashboard(true);
  }

  toggleRow(item: ComponentHealthItem): void {
    this.expandedId.update((cur) => (cur === item.id ? null : item.id));
  }

  openCalibrationById(sensorId: string): void {
    const sensor = this.dam.sensorHealth().find((s) => s.id === sensorId);
    if (!sensor) return;
    this.selectedSensor.set(sensor);
    this.calForm.reset({
      calScaleM: sensor.calScaleM,
      calOffsetB: sensor.calOffsetB,
      accuracyTolerance: sensor.accuracyTolerance,
      driftOffset: sensor.driftOffset,
    });
  }

  saveCalibration(): void {
    const s = this.selectedSensor();
    if (!s || this.calForm.invalid) return;
    this.dam.updateSensorCalibration(s.id, this.calForm.getRawValue());
    this.selectedSensor.set(null);
  }

  statusLabel(status: ComponentStatus): string {
    if (status === 'operational') return 'OK';
    if (status === 'degraded') return 'Watch';
    if (status === 'fault') return 'Fault';
    return 'Offline';
  }

  statusBg(status: ComponentStatus): string {
    switch (status) {
      case 'operational':
        return 'var(--risk-0-bg)';
      case 'degraded':
        return 'var(--risk-1-bg)';
      case 'fault':
      case 'offline':
        return 'var(--risk-2-bg)';
    }
  }

  statusFg(status: ComponentStatus): string {
    switch (status) {
      case 'operational':
        return 'var(--risk-0-fg)';
      case 'degraded':
        return 'var(--risk-1-fg)';
      case 'fault':
      case 'offline':
        return 'var(--risk-2-fg)';
    }
  }
}
