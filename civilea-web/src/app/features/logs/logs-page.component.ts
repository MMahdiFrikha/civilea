import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { HasUnsavedChanges } from '../../core/guards/unsaved-changes.guard';
import { MqttAlertEvent, MqttQos } from '../../core/models/dam.model';
import { DamStateService } from '../../core/services/dam-state.service';
import { RiskBadgeDirective } from '../../shared/directives/risk-badge.directive';
import { FogClassLabelPipe } from '../../shared/pipes/fog-class-label.pipe';

const clearanceRangeValidator: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
  const crit = Number(group.get('criticalClearanceCm')?.value);
  const warn = Number(group.get('warningClearanceCm')?.value);
  if (!Number.isNaN(crit) && !Number.isNaN(warn) && crit >= warn) {
    return { invalidClearanceOrder: true };
  }
  return null;
};

@Component({
  selector: 'app-logs-page',
  standalone: true,
  imports: [DatePipe, ReactiveFormsModule, RiskBadgeDirective, FogClassLabelPipe],
  template: `
    <section class="space-y-4">
      <div class="border-b pb-3" style="border-color: var(--border-subtle);">
        <h1 class="text-xl font-bold tracking-tight" style="color: var(--text-primary);">
          Station Log &amp; Historical Replay
        </h1>
        <p class="mt-0.5 text-xs" style="color: var(--text-muted);">
          Review archived safety events, replay recorded station history or storm drills, and save station alert limits.
        </p>
      </div>

      <!-- Dual-Source Replay Controller (Real Station Archive OR Flash-Flood Crisis Drill) -->
      <div class="civ-panel p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
                {{ usingArchive() ? 'Recorded Station Archive Replay' : '24-Hour Flood Crisis Drill' }}
              </h2>
              <div
                class="inline-flex items-center rounded-md border p-0.5 text-[11px]"
                style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle);"
              >
                <button
                  type="button"
                  (click)="dam.setReplaySource('archive')"
                  class="cursor-pointer rounded px-2 py-0.5 font-medium transition-colors"
                  [style.backgroundColor]="dam.replaySource() === 'archive' ? 'var(--accent-primary)' : 'transparent'"
                  [style.color]="dam.replaySource() === 'archive' ? '#FFFFFF' : 'var(--text-secondary)'"
                >
                  Station Archive ({{ dam.archiveReplaySteps().length }})
                </button>
                <button
                  type="button"
                  (click)="dam.setReplaySource('drill')"
                  class="cursor-pointer rounded px-2 py-0.5 font-medium transition-colors"
                  [style.backgroundColor]="dam.replaySource() === 'drill' ? 'var(--rail-bg)' : 'transparent'"
                  [style.color]="dam.replaySource() === 'drill' ? '#FFFFFF' : 'var(--text-secondary)'"
                >
                  Crisis Drill
                </button>
              </div>
            </div>
            <div class="mt-1 text-xs tabular-nums" style="color: var(--text-muted);">
              {{ currentReplayStep().hourLabel }} · {{ currentReplayStep().phase }}
              · Clearance {{ currentReplayStep().distanceCm }} cm · Outflow {{ currentReplayStep().flowRateLMin }} L/m
            </div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" class="civ-btn-secondary text-xs" (click)="dam.setDataMode('live')">
              Live Readings
            </button>
            <button type="button" class="civ-btn-primary text-xs" (click)="dam.toggleReplay()">
              {{ dam.isReplaying() ? 'Pause Replay' : 'Play Replay' }}
            </button>
          </div>
        </div>

        <div class="mt-3.5">
          <input
            type="range"
            min="0"
            [max]="maxReplayIndex()"
            [value]="safeReplayIndex()"
            (input)="dam.setReplayIndex(+$any($event.target).value)"
            class="w-full accent-[var(--accent-primary)]"
          />
          <div class="mt-1 flex justify-between text-[11px] tabular-nums" style="color: var(--text-muted);">
            @for (tick of visibleTicks(); track tick.idx) {
              <button
                type="button"
                (click)="dam.setReplayIndex(tick.idx)"
                class="cursor-pointer rounded px-1 py-0.5 hover:underline"
                [style.fontWeight]="safeReplayIndex() === tick.idx ? '700' : '400'"
                [style.color]="safeReplayIndex() === tick.idx ? 'var(--accent-primary)' : 'var(--text-muted)'"
              >
                {{ tick.label }}
              </button>
            }
          </div>
        </div>
      </div>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <!-- Left 7 cols: Persisted Station Event Log -->
        <div class="civ-panel p-4 lg:col-span-7">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-2.5" style="border-color: var(--border-subtle);">
            <div class="flex items-center gap-2">
              <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
                Station Event &amp; Safety Log
              </h2>
              @if (dam.unreadAlertCount() > 0) {
                <button
                  type="button"
                  (click)="dam.markAllAlertsRead()"
                  class="cursor-pointer text-[11px] font-semibold hover:underline"
                  style="color: var(--accent-primary);"
                >
                  Mark all read ({{ dam.unreadAlertCount() }})
                </button>
              }
            </div>
            <div class="flex flex-wrap gap-1">
              @for (f of severityFilters; track f.label) {
                <button
                  type="button"
                  (click)="selectedSeverity.set(f.value)"
                  class="cursor-pointer rounded-md border px-2.5 py-0.5 text-xs font-medium transition-colors"
                  [style.backgroundColor]="selectedSeverity() === f.value ? 'var(--accent-primary)' : 'var(--bg-surface)'"
                  [style.color]="selectedSeverity() === f.value ? '#FFFFFF' : 'var(--text-secondary)'"
                  [style.borderColor]="selectedSeverity() === f.value ? 'var(--accent-primary)' : 'var(--border-subtle)'"
                >
                  {{ f.label }}
                </button>
              }
            </div>
          </div>

          <div class="space-y-2">
            @for (evt of filteredAlerts(); track evt.id) {
              <div
                class="civ-card-alt cursor-pointer p-3 transition-colors hover:border-[var(--border-strong)]"
                [style.backgroundColor]="!dam.isAlertRead(evt.id) ? 'var(--accent-primary-soft)' : 'var(--bg-surface-alt)'"
                (click)="toggleEvent(evt.id)"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2">
                    @if (!dam.isAlertRead(evt.id)) {
                      <span class="h-2 w-2 rounded-full" style="background-color: #DC2626;" title="Unread"></span>
                    }
                    <span class="civ-badge" [appRiskBadge]="evt.fogClass">
                      {{ evt.fogClass | fogClassLabel: true }}
                    </span>
                    <span class="text-xs" style="color: var(--text-muted);">
                      {{ categoryLabel(evt) }}
                    </span>
                  </div>
                  <span class="text-xs tabular-nums" style="color: var(--text-muted);">
                    {{ evt.timestamp | date: 'MMM d, HH:mm:ss' }}
                  </span>
                </div>
                <p class="mt-1.5 text-xs leading-relaxed" [class.font-semibold]="!dam.isAlertRead(evt.id)" style="color: var(--text-primary);">
                  {{ evt.message }}
                </p>
                @if (expandedEventId() === evt.id && evt.payloadSummary) {
                  <p class="mt-1.5 border-t pt-1.5 text-xs tabular-nums" style="border-color: var(--border-subtle); color: var(--text-secondary);">
                    {{ evt.payloadSummary }}
                  </p>
                }
              </div>
            } @empty {
              <p class="py-8 text-center text-xs" style="color: var(--text-muted);">
                No archived events match this filter yet.
              </p>
            }
          </div>
        </div>

        <!-- Right 5 cols: Persisted Station Alert Limits -->
        <div class="civ-panel p-4 lg:col-span-5">
          <div class="border-b pb-2.5" style="border-color: var(--border-subtle);">
            <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
              Station Alert Limits
            </h2>
            <p class="mt-0.5 text-xs" style="color: var(--text-muted);">
              Changes are stored directly in the station archive and apply across sessions.
            </p>
          </div>

          <form [formGroup]="configForm" (ngSubmit)="onSave()" class="mt-3 space-y-3">
            <div>
              <label class="mb-1 block text-xs" style="color: var(--text-muted);">Station Name</label>
              <input type="text" formControlName="stationName" class="civ-input w-full px-3 py-1.5 text-xs" />
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="mb-1 block text-xs" style="color: var(--text-muted);">Critical Clearance (cm)</label>
                <input type="number" formControlName="criticalClearanceCm" class="civ-input w-full px-3 py-1.5 text-xs tabular-nums" />
              </div>
              <div>
                <label class="mb-1 block text-xs" style="color: var(--text-muted);">Watch Clearance (cm)</label>
                <input type="number" formControlName="warningClearanceCm" class="civ-input w-full px-3 py-1.5 text-xs tabular-nums" />
              </div>
            </div>

            @if (configForm.hasError('invalidClearanceOrder')) {
              <p class="text-xs font-semibold" style="color: var(--accent-grenadine);">
                Critical clearance must be lower than Watch clearance.
              </p>
            }

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="mb-1 block text-xs" style="color: var(--text-muted);">Alert Sensitivity</label>
                <input type="number" step="0.05" formControlName="edgeAnomalyThreshold" class="civ-input w-full px-3 py-1.5 text-xs tabular-nums" />
              </div>
              <div>
                <label class="mb-1 block text-xs" style="color: var(--text-muted);">Check-In Interval (s)</label>
                <input type="number" formControlName="heartbeatSeconds" class="civ-input w-full px-3 py-1.5 text-xs tabular-nums" />
              </div>
            </div>

            <label class="flex cursor-pointer items-center gap-2 pt-1 text-xs" style="color: var(--text-secondary);">
              <input type="checkbox" formControlName="autoValveTriggerClass2" class="h-3.5 w-3.5 accent-[var(--accent-primary)]" />
              Recommend stepwise 70% sluice opening during critical flood surges
            </label>

            <div class="flex items-center justify-end gap-2 pt-2">
              <button type="button" class="civ-btn-secondary text-xs" (click)="onReset()">Reset</button>
              <button
                type="submit"
                class="civ-btn-primary text-xs"
                [disabled]="configForm.invalid || configForm.pristine || dam.isSavingConfig()"
              >
                {{ dam.isSavingConfig() ? 'Saving...' : 'Save Limits' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  `,
})
export class LogsPageComponent implements HasUnsavedChanges {
  readonly dam = inject(DamStateService);
  private readonly fb = inject(FormBuilder);

  readonly selectedSeverity = signal<MqttQos | 'all'>('all');
  readonly expandedEventId = signal<string | null>(null);
  readonly severityFilters: { label: string; value: MqttQos | 'all' }[] = [
    { label: 'All', value: 'all' },
    { label: 'Critical', value: 2 },
    { label: 'Advisories', value: 1 },
    { label: 'Routine', value: 0 },
  ];

  readonly usingArchive = computed(
    () => this.dam.replaySource() === 'archive' && this.dam.archiveReplaySteps().length >= 2,
  );

  readonly maxReplayIndex = computed(() => Math.max(0, this.dam.activeReplaySteps().length - 1));

  readonly safeReplayIndex = computed(() =>
    Math.max(0, Math.min(this.maxReplayIndex(), this.dam.replayIndex())),
  );

  readonly currentReplayStep = computed(
    () => this.dam.activeReplaySteps()[this.safeReplayIndex()] ?? this.dam.replaySteps[0],
  );

  readonly visibleTicks = computed(() => {
    const list = this.dam.activeReplaySteps();
    const n = list.length;
    if (n <= 11) {
      return list.map((s, idx) => ({ idx, label: s.hourLabel }));
    }
    const count = 8;
    const ticks: { idx: number; label: string }[] = [];
    for (let k = 0; k < count; k++) {
      const idx = Math.round((k / (count - 1)) * (n - 1));
      if (!ticks.some((t) => t.idx === idx)) {
        ticks.push({ idx, label: list[idx].hourLabel });
      }
    }
    return ticks;
  });

  readonly filteredAlerts = computed(() => {
    const sev = this.selectedSeverity();
    const list = this.dam.alerts();
    return sev === 'all' ? list : list.filter((e) => e.qos === sev);
  });

  readonly configForm = this.fb.nonNullable.group(
    {
      stationName: [this.dam.config().stationName, [Validators.required, Validators.minLength(3)]],
      devEui: [this.dam.config().devEui, [Validators.required]],
      criticalClearanceCm: [this.dam.config().criticalClearanceCm, [Validators.required, Validators.min(4), Validators.max(30)]],
      warningClearanceCm: [this.dam.config().warningClearanceCm, [Validators.required, Validators.min(8), Validators.max(38)]],
      edgeAnomalyThreshold: [this.dam.config().edgeAnomalyThreshold, [Validators.required, Validators.min(0.1), Validators.max(10)]],
      heartbeatSeconds: [this.dam.config().heartbeatSeconds, [Validators.required, Validators.min(5), Validators.max(900)]],
      autoValveTriggerClass2: [this.dam.config().autoValveTriggerClass2],
    },
    { validators: [clearanceRangeValidator] },
  );

  constructor() {
    // Hydrate form cleanly whenever live Supabase station config loads (never overwriting active edits)
    effect(() => {
      const cfg = this.dam.config();
      if (this.configForm.pristine) {
        this.configForm.reset(cfg, { emitEvent: false });
      }
    });
  }

  toggleEvent(id: string): void {
    this.dam.markAlertRead(id);
    this.expandedEventId.update((cur) => (cur === id ? null : id));
  }

  categoryLabel(evt: MqttAlertEvent): string {
    if (evt.category === 'action') return 'Gate & Operator Action';
    if (evt.category === 'config') return 'Station Settings';
    if (evt.category === 'alert' || evt.topic === 'civilea/cloud/alerts') return 'Flood Safety Alert';
    if (evt.category === 'maintenance' || evt.topic === 'civilea/cloud/maintenance') return 'Instrument Inspection';
    return 'Forecast & Telemetry';
  }

  hasUnsavedChanges(): boolean {
    return this.configForm.dirty;
  }

  onSave(): void {
    if (this.configForm.invalid) return;
    this.dam.saveConfig(this.configForm.getRawValue());
    this.configForm.markAsPristine();
  }

  onReset(): void {
    this.configForm.reset(this.dam.config());
  }
}
