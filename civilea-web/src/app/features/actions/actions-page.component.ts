import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { ConfirmService } from '../../core/services/confirm.service';
import { DamStateService } from '../../core/services/dam-state.service';
import { McpService } from '../../core/services/mcp.service';
import { ToastService } from '../../core/services/toast.service';
import { RiskBadgeDirective } from '../../shared/directives/risk-badge.directive';
import { FogClassLabelPipe } from '../../shared/pipes/fog-class-label.pipe';

@Component({
  selector: 'app-actions-page',
  standalone: true,
  imports: [DatePipe, RiskBadgeDirective, FogClassLabelPipe],
  template: `
    <section class="space-y-4">
      <!-- Clean Header -->
      <div class="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style="border-color: var(--border-subtle);">
        <div>
          <h1 class="text-xl font-bold tracking-tight" style="color: var(--text-primary);">
            Operator Actions &amp; Gate Control
          </h1>
          <p class="mt-0.5 text-xs" style="color: var(--text-muted);">
            Recommended steps based on live readings and 24-hour rainfall outlook. Every dispatched command is saved to the station archive.
          </p>
        </div>
        <span class="civ-badge" [appRiskBadge]="dam.telemetry().fogClass">
          {{ dam.telemetry().fogClass | fogClassLabel }}
        </span>
      </div>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <!-- Left 7 cols: Concise Prioritized Action Checklist -->
        <div class="civ-panel space-y-3 p-4 lg:col-span-7">
          <div class="flex items-center justify-between border-b pb-2.5" style="border-color: var(--border-subtle);">
            <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
              Recommended Steps
            </h2>
            <button
              type="button"
              (click)="showGuardrail.update(v => !v)"
              class="cursor-pointer text-xs font-medium hover:underline"
              style="color: var(--accent-primary);"
            >
              {{ showGuardrail() ? 'Hide safety rules' : 'Safety rules' }}
            </button>
          </div>

          @if (showGuardrail()) {
            <div class="rounded-md border p-3 text-xs" style="border-color: var(--border-subtle); background-color: var(--bg-surface-alt);">
              <div class="font-semibold" style="color: var(--text-primary);">Rapid Drawdown Limit (USACE Standard)</div>
              <p class="mt-1 leading-relaxed" style="color: var(--text-secondary);">
                Limit gate opening increases to <strong>20% per hour</strong> whenever embankment soil moisture exceeds 75% to protect upstream slope stability.
              </p>
            </div>
          }

          <div class="space-y-2.5">
            @for (action of dam.operatorActions(); track action.id) {
              <div
                class="civ-card-alt flex flex-col gap-2.5 p-3.5 transition-opacity"
                [class.opacity-55]="action.completed"
              >
                <div class="flex items-start justify-between gap-3">
                  <label class="flex flex-1 cursor-pointer items-start gap-3">
                    <input
                      type="checkbox"
                      [checked]="action.completed"
                      (change)="dam.toggleActionCompleted(action.id)"
                      class="mt-1 h-4 w-4 accent-[var(--accent-primary)]"
                    />
                    <div class="min-w-0 flex-1">
                      <span
                        class="civ-badge"
                        [style.backgroundColor]="
                          action.priority === 'critical' || action.priority === 'maintenance'
                            ? 'var(--risk-2-bg)'
                            : action.priority === 'warning'
                              ? 'var(--risk-1-bg)'
                              : 'var(--risk-0-bg)'
                        "
                        [style.color]="
                          action.priority === 'critical' || action.priority === 'maintenance'
                            ? 'var(--risk-2-fg)'
                            : action.priority === 'warning'
                              ? 'var(--risk-1-fg)'
                              : 'var(--risk-0-fg)'
                        "
                      >
                        {{ action.horizonTag }}
                      </span>
                      <h3 class="mt-1.5 text-sm font-semibold" [class.line-through]="action.completed" style="color: var(--text-primary);">
                        {{ action.title }}
                      </h3>
                      @if (expandedActionId() === action.id) {
                        <p class="mt-1 text-xs leading-relaxed" style="color: var(--text-secondary);">
                          {{ action.rationale }}
                        </p>
                      }
                    </div>
                  </label>

                  <button
                    type="button"
                    (click)="toggleActionDetail(action.id)"
                    class="shrink-0 cursor-pointer text-xs font-medium hover:underline"
                    style="color: var(--accent-primary);"
                  >
                    {{ expandedActionId() === action.id ? 'Less' : 'Details' }}
                  </button>
                </div>

                @if (action.recommendedValvePct !== undefined) {
                  <div class="flex justify-end">
                    <button
                      type="button"
                      class="civ-btn-primary text-xs"
                      [disabled]="dam.isDispatchingAction()"
                      (click)="applyValveCommand(action.recommendedValvePct!, action.title)"
                    >
                      Dispatch Gate to {{ action.recommendedValvePct }}%
                    </button>
                  </div>
                }
              </div>
            }
          </div>

          <div class="flex flex-wrap gap-2 border-t pt-3" style="border-color: var(--border-subtle);">
            <button type="button" (click)="runMcpDrawdownCheck()" class="civ-btn-secondary text-xs">
              Check Safe Ramp Speed ({{ dam.valveOpeningPct() }}%)
            </button>
            <button type="button" (click)="runMcpEapCheck()" class="civ-btn-secondary text-xs">
              Check Emergency Alert Level
            </button>
          </div>
        </div>

        <!-- Right 5 cols: Bottom Sluice Valve Control -->
        <div class="civ-panel flex flex-col justify-between space-y-4 p-4 lg:col-span-5">
          <div class="space-y-4">
            <div class="border-b pb-2.5" style="border-color: var(--border-subtle);">
              <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
                Bottom Sluice Gate Control
              </h2>
            </div>

            <div class="civ-card-alt space-y-3 p-4">
              <div class="flex items-baseline justify-between">
                <label for="valveSlider" class="text-xs font-semibold" style="color: var(--text-secondary);">
                  Target Gate Opening
                </label>
                <span class="text-2xl font-bold tabular-nums" style="color: var(--accent-primary);">
                  {{ dam.valveOpeningPct() }}%
                </span>
              </div>

              <div class="h-2.5 w-full overflow-hidden rounded-full" style="background-color: var(--border-subtle);">
                <div
                  class="h-full transition-all duration-200"
                  [style.width.%]="dam.valveOpeningPct()"
                  [style.backgroundColor]="dam.valveOpeningPct() >= 70 ? 'var(--accent-grenadine)' : 'var(--accent-primary)'"
                ></div>
              </div>

              <input
                id="valveSlider"
                type="range"
                min="0"
                max="100"
                step="5"
                [value]="dam.valveOpeningPct()"
                (input)="dam.setValveOpening(+$any($event.target).value)"
                class="w-full accent-[var(--accent-primary)]"
              />
            </div>

            <div class="grid grid-cols-2 gap-2.5 tabular-nums">
              <div class="civ-card-alt p-3">
                <div class="text-[11px]" style="color: var(--text-muted);">+6h Clearance</div>
                <div class="mt-1 text-lg font-bold" style="color: var(--text-primary);">{{ projectedT6() }} cm</div>
              </div>
              <div class="civ-card-alt p-3">
                <div class="text-[11px]" style="color: var(--text-muted);">+24h Clearance</div>
                <div class="mt-1 text-lg font-bold" style="color: var(--accent-primary);">{{ projectedT24() }} cm</div>
              </div>
              <div class="civ-card-alt p-3">
                <div class="text-[11px]" style="color: var(--text-muted);">Current Outflow</div>
                <div class="mt-1 text-lg font-bold" style="color: var(--text-primary);">{{ dam.telemetry().flowRateLMin.toFixed(1) }} L/m</div>
              </div>
              <div class="civ-card-alt p-3">
                <div class="text-[11px]" style="color: var(--text-muted);">Reservoir Storage</div>
                <div class="mt-1 text-lg font-bold" style="color: var(--accent-olive);">{{ dam.beniMtirVolumeMm3() }}M m³</div>
              </div>
            </div>
          </div>

          <button
            type="button"
            class="civ-btn-primary w-full text-xs"
            [disabled]="dam.isDispatchingAction()"
            (click)="sendDownlinkCommand()"
          >
            {{ dam.isDispatchingAction() ? 'Saving Command...' : 'Send Sluice Gate Command' }}
          </button>
        </div>
      </div>

      <!-- Persisted Operator Command Log (live from station archive) -->
      <div class="civ-panel p-4">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-2.5" style="border-color: var(--border-subtle);">
          <div>
            <h2 class="text-sm font-semibold" style="color: var(--text-primary);">
              Dispatched Commands &amp; Action Archive
            </h2>
            <p class="mt-0.5 text-xs" style="color: var(--text-muted);">
              Recorded gate adjustments and operator actions stored in the station database.
            </p>
          </div>
          <button
            type="button"
            (click)="dam.fetchActionHistory()"
            class="civ-btn-secondary py-1 text-xs"
          >
            Refresh Archive
          </button>
        </div>

        @if (dam.actionHistory().length) {
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-left text-xs">
              <thead>
                <tr class="border-b text-[11px] font-semibold" style="border-color: var(--border-strong); color: var(--text-muted);">
                  <th class="py-2 pr-4">Time</th>
                  <th class="py-2 pr-4">Command</th>
                  <th class="py-2 pr-4">Gate Target</th>
                  <th class="py-2 pr-4">Note</th>
                  <th class="py-2 pr-4">Status</th>
                  <th class="py-2 text-right">Update</th>
                </tr>
              </thead>
              <tbody class="tabular-nums">
                @for (item of dam.actionHistory().slice(0, 10); track item.actionId) {
                  <tr class="border-b" style="border-color: var(--border-subtle);">
                    <td class="py-2.5 pr-4 whitespace-nowrap" style="color: var(--text-muted);">
                      {{ item.createdAt | date: 'MMM d, HH:mm' }}
                    </td>
                    <td class="py-2.5 pr-4 font-semibold" style="color: var(--text-primary);">
                      {{ formatActionType(item.actionType) }}
                    </td>
                    <td class="py-2.5 pr-4 font-semibold" style="color: var(--accent-primary);">
                      {{ item.commandedValvePct !== null ? item.commandedValvePct + '%' : '—' }}
                    </td>
                    <td class="max-w-xs truncate py-2.5 pr-4" style="color: var(--text-secondary);">
                      {{ item.operatorNote || 'Standard dispatch' }}
                    </td>
                    <td class="py-2.5 pr-4">
                      <span
                        class="civ-badge"
                        [style.backgroundColor]="item.status === 'completed' ? 'var(--risk-0-bg)' : item.status === 'dismissed' ? 'var(--bg-surface-alt)' : 'var(--risk-1-bg)'"
                        [style.color]="item.status === 'completed' ? 'var(--risk-0-fg)' : item.status === 'dismissed' ? 'var(--text-muted)' : 'var(--risk-1-fg)'"
                      >
                        {{ item.status }}
                      </span>
                    </td>
                    <td class="py-2.5 text-right whitespace-nowrap">
                      @if (item.status !== 'completed') {
                        <button
                          type="button"
                          (click)="dam.updateActionStatus(item.actionId, 'completed')"
                          class="cursor-pointer text-xs font-semibold hover:underline"
                          style="color: var(--accent-olive);"
                        >
                          Mark Completed
                        </button>
                      } @else {
                        <span class="text-[11px]" style="color: var(--text-muted);">Verified</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <p class="py-6 text-center text-xs" style="color: var(--text-muted);">
            No gate commands dispatched yet. Use the slider above to log a sluice gate command to the station archive.
          </p>
        }
      </div>
    </section>
  `,
})
export class ActionsPageComponent {
  readonly dam = inject(DamStateService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly mcp = inject(McpService);

  readonly showGuardrail = signal(false);
  readonly expandedActionId = signal<string | null>(null);

  readonly projectedT6 = computed(() => {
    const arr = this.dam.forecast().fusedDistanceCm;
    return (arr[Math.min(5, arr.length - 1)] ?? 0).toFixed(1);
  });

  readonly projectedT24 = computed(() => {
    const arr = this.dam.forecast().fusedDistanceCm;
    return (arr[arr.length - 1] ?? 0).toFixed(1);
  });

  toggleActionDetail(id: string): void {
    this.expandedActionId.update((cur) => (cur === id ? null : id));
  }

  formatActionType(code: string): string {
    if (code === 'VALVE_ADJUST') return 'Sluice Gate Adjustment';
    return code.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  async applyValveCommand(pct: number, reason?: string): Promise<void> {
    const ok = await this.confirm.ask({
      title: `Dispatch Sluice Gate to ${pct}%?`,
      message: `Records a ${pct}% gate target in the station archive and updates the 24-hour clearance outlook.`,
      confirmLabel: `Dispatch ${pct}%`,
    });
    if (ok) {
      this.dam.dispatchOperatorAction({
        actionType: 'VALVE_ADJUST',
        commandedValvePct: pct,
        triggerSource: 'forecast',
        operatorNote: reason || `Recommended sluice opening (${pct}%)`,
      });
    }
  }

  async sendDownlinkCommand(): Promise<void> {
    const pct = this.dam.valveOpeningPct();
    const ok = await this.confirm.ask({
      title: 'Confirm Sluice Gate Command?',
      message: `Send and record remote gate opening command (${pct}%) for Barrage Beni M'Tir bottom outlet?`,
      confirmLabel: 'Send Command',
    });
    if (ok) {
      this.dam.dispatchOperatorAction({
        actionType: 'VALVE_ADJUST',
        commandedValvePct: pct,
        triggerSource: 'manual',
        operatorNote: `Manual operator gate adjustment to ${pct}%`,
      });
    }
  }

  runMcpDrawdownCheck(): void {
    const pct = this.dam.valveOpeningPct();
    this.mcp.invokeTool('check_rapid_drawdown_stability', { target_valve_pct: pct, duration_hours: 6 }, `Check safe ramp speed for ${pct}% gate`);
    this.toast.show('Safe gate ramp schedule posted to Dam Assistant.', 'info');
  }

  runMcpEapCheck(): void {
    this.mcp.invokeTool('evaluate_eap_emergency_level', {}, 'Check current Emergency Alert Level');
    this.toast.show('Emergency alert assessment posted to Dam Assistant.', 'info');
  }
}
