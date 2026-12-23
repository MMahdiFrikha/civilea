import { DatePipe } from '@angular/common';
import { Component, ElementRef, ViewChild, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { McpService } from '../../core/services/mcp.service';

@Component({
  selector: 'app-mcp-copilot',
  standalone: true,
  imports: [FormsModule, DatePipe],
  template: `
    <!-- Floating Circular Animated Cartoon Mascot Launcher -->
    @if (!isOpen()) {
      <div class="civ-mascot-wrap civ-assistant-font fixed right-5 bottom-5 z-40 flex items-center gap-2.5">
        <!-- Friendly Hover Speech Bubble -->
        <div
          class="civ-mascot-tooltip rounded-full border px-3.5 py-1.5 text-xs font-semibold text-white"
          style="background-color: var(--rail-bg); border-color: rgba(156, 229, 250, 0.35); box-shadow: 0 6px 18px rgba(15, 24, 28, 0.22);"
        >
          Ask Dam Assistant
        </div>

        <!-- 64px Circular Cartoon Hydro-Engineer Button -->
        <button
          type="button"
          (click)="openDrawer()"
          class="civ-mascot-btn relative flex h-16 w-16 cursor-pointer items-center justify-center rounded-full border-2 p-0"
          style="background: radial-gradient(circle at 32% 28%, #168AB0 0%, #006B8F 62%, #004E69 100%); border-color: rgba(255, 255, 255, 0.88);"
          aria-label="Open CIVILEA Dam Assistant"
        >
          <!-- Animated Vector Cartoon Hydro-Engineer Character ("Hydro") -->
          <svg class="h-14 w-14 overflow-visible" viewBox="0 0 64 64" fill="none" aria-hidden="true">
            <!-- Soft water ripple ring beneath character -->
            <ellipse cx="32" cy="54.5" rx="14" ry="3.2" fill="#00394D" opacity="0.38" />

            <!-- Waving little right hand (moves periodically & waves happily on hover!) -->
            <g class="civ-mascot-hand">
              <path
                d="M46 40C49.5 36.5 52.8 33.2 54.5 29.2"
                stroke="#B8EEFC"
                stroke-width="4.4"
                stroke-linecap="round"
              />
              <circle cx="54.8" cy="28.2" r="3.4" fill="#E3F8FF" stroke="#0B5A75" stroke-width="1.2" />
            </g>

            <!-- Left little resting hand -->
            <circle cx="15.5" cy="40.5" r="3.3" fill="#E3F8FF" stroke="#0B5A75" stroke-width="1.2" />

            <!-- Main Character Head & Droplet Body -->
            <g class="civ-mascot-head">
              <!-- Rounded friendly droplet body -->
              <path
                d="M32 15C21 15 16 25.5 16 36.5C16 45.8 22.8 52 32 52C41.2 52 48 45.8 48 36.5C48 25.5 43 15 32 15Z"
                fill="#E3F8FF"
                stroke="#0A5169"
                stroke-width="1.8"
              />
              <!-- Glossy highlight cheek shine -->
              <path
                d="M21 31C21.5 26 24 22.5 27.5 21"
                stroke="#FFFFFF"
                stroke-width="2.4"
                stroke-linecap="round"
                opacity="0.85"
              />

              <!-- Yellow Civil Dam Engineer Safety Hard Hat -->
              <path
                d="M17.5 25C18.5 15.8 24.4 10.5 32 10.5C39.6 10.5 45.5 15.8 46.5 25H17.5Z"
                fill="#F5C242"
                stroke="#8F630A"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
              <!-- Hard hat center safety ridge -->
              <path
                d="M28.5 11.2C29.5 10.2 34.5 10.2 35.5 11.2L36.5 24.2H27.5L28.5 11.2Z"
                fill="#FFD96B"
                stroke="#8F630A"
                stroke-width="1.2"
              />
              <!-- Hard hat brim -->
              <rect x="14.5" y="23.5" width="35" height="4.2" rx="2.1" fill="#F5C242" stroke="#8F630A" stroke-width="1.5" />
              <!-- Mini blue water wave badge on hard hat -->
              <path d="M29.4 18.2C30.8 17.2 33.2 19.2 34.6 18.2" stroke="#006B8F" stroke-width="1.6" stroke-linecap="round" />

              <!-- Cute rosy cheeks -->
              <ellipse cx="22.5" cy="39.5" rx="3" ry="1.8" fill="#F29F8A" opacity="0.58" />
              <ellipse cx="41.5" cy="39.5" rx="3" ry="1.8" fill="#F29F8A" opacity="0.58" />

              <!-- Expressive blinking & glancing eyes -->
              <g class="civ-mascot-eyes">
                <g class="civ-mascot-pupils">
                  <circle cx="25.8" cy="34.6" r="3.1" fill="#1C282C" />
                  <circle cx="38.2" cy="34.6" r="3.1" fill="#1C282C" />
                  <!-- Shiny cartoon eye catchlights -->
                  <circle cx="24.8" cy="33.4" r="1.15" fill="#FFFFFF" />
                  <circle cx="37.2" cy="33.4" r="1.15" fill="#FFFFFF" />
                </g>
              </g>

              <!-- Calm idle smile -->
              <path
                class="civ-mascot-smile-idle"
                d="M27.5 41.2C29.2 43.2 34.8 43.2 36.5 41.2"
                stroke="#1C282C"
                stroke-width="2"
                stroke-linecap="round"
              />
              <!-- Cheerful open grin on hover -->
              <path
                class="civ-mascot-smile-hover"
                d="M26.5 40.5C28.2 45.2 35.8 45.2 37.5 40.5Z"
                fill="#1C282C"
                stroke="#1C282C"
                stroke-width="1.2"
                stroke-linejoin="round"
              />
            </g>
          </svg>

          <!-- Live Assistant Online Status Dot -->
          <span
            class="absolute right-0.5 bottom-0.5 h-3.5 w-3.5 rounded-full border-2 border-white"
            [class.animate-pulse]="mcp.busy()"
            [style.backgroundColor]="mcp.connected() ? '#5B9A77' : '#E0784D'"
          ></span>
        </button>
      </div>
    }

    <!-- Expanded Dam Safety Assistant Drawer (Outfit Conversational Font) -->
    @if (isOpen()) {
      <aside
        class="civ-assistant-font fixed right-4 bottom-4 z-50 flex flex-col overflow-hidden rounded-xl border"
        [style.width]="wideMode() ? 'min(92vw, 640px)' : 'min(92vw, 420px)'"
        style="height: min(82vh, 600px); background-color: var(--bg-surface); border-color: var(--border-strong); box-shadow: 0 18px 42px rgba(15, 24, 28, 0.22);"
        aria-label="CIVILEA Dam Assistant"
      >
        <!-- Friendly Header Bar with Mini Mascot Avatar -->
        <div
          class="flex items-center justify-between gap-2 border-b px-4 py-3 text-white"
          style="background-color: var(--rail-bg); border-color: var(--rail-border);"
        >
          <div class="flex items-center gap-2.5">
            <div
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border"
              style="background: radial-gradient(circle at 35% 30%, #168AB0, #005875); border-color: rgba(255,255,255,0.45);"
            >
              <svg class="h-7 w-7" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                <path d="M32 16C22 16 17 25.5 17 36.5C17 45.5 23.2 51.5 32 51.5C40.8 51.5 47 45.5 47 36.5C47 25.5 42 16 32 16Z" fill="#E3F8FF" />
                <path d="M18 25C19 16.5 24.5 11.5 32 11.5C39.5 11.5 45 16.5 46 25H18Z" fill="#F5C242" />
                <rect x="15" y="23.5" width="34" height="4" rx="2" fill="#F5C242" />
                <circle cx="26" cy="34.5" r="2.8" fill="#1C282C" />
                <circle cx="38" cy="34.5" r="2.8" fill="#1C282C" />
                <circle cx="25.2" cy="33.5" r="1" fill="#FFFFFF" />
                <circle cx="37.2" cy="33.5" r="1" fill="#FFFFFF" />
                <path d="M27.5 41.2C29.2 43.2 34.8 43.2 36.5 41.2" stroke="#1C282C" stroke-width="2.2" stroke-linecap="round" />
              </svg>
            </div>
            <div>
              <div class="text-sm font-semibold tracking-tight text-white">CIVILEA Dam Assistant</div>
            </div>
          </div>

          <div class="flex items-center gap-1.5">
            @if (mcp.messages().length > 1) {
              <button
                type="button"
                (click)="mcp.clearHistory()"
                class="cursor-pointer rounded-md border px-2 py-0.5 text-[11px]"
                style="border-color: var(--rail-border); color: var(--rail-fg);"
                title="Clear conversation"
              >
                Clear
              </button>
            }
            <button
              type="button"
              (click)="wideMode.update(v => !v)"
              class="cursor-pointer rounded-md border px-2 py-0.5 text-xs"
              style="border-color: var(--rail-border); color: var(--rail-fg);"
              [title]="wideMode() ? 'Compact width' : 'Expand width'"
            >
              {{ wideMode() ? '→←' : '←→' }}
            </button>
            <button
              type="button"
              (click)="isOpen.set(false)"
              class="cursor-pointer rounded-md border px-2 py-0.5 text-sm leading-none"
              style="border-color: var(--rail-border); color: var(--rail-fg);"
              aria-label="Close Dam Assistant"
            >
              ×
            </button>
          </div>
        </div>

        <!-- One-Click Operational Check Chips -->
        <div
          class="flex flex-wrap gap-1.5 border-b px-3.5 py-2.5"
          style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle);"
        >
          @for (chip of quickChips; track chip.label) {
            <button
              type="button"
              [disabled]="mcp.busy()"
              (click)="runQuickChip(chip)"
              class="cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors hover:border-[var(--accent-primary)] disabled:opacity-45"
              style="background-color: var(--bg-surface); border-color: var(--border-subtle); color: var(--text-primary);"
            >
              {{ chip.label }}
            </button>
          }
        </div>

        <!-- Conversation Stream -->
        <div #scrollHost class="flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
          @for (msg of mcp.messages(); track msg.id) {
            <div class="flex flex-col" [class.items-end]="msg.role === 'user'" [class.items-start]="msg.role === 'assistant'">
              @if (msg.role === 'user') {
                <div
                  class="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 text-[13px] font-medium text-white"
                  style="background-color: var(--accent-primary);"
                >
                  {{ msg.text }}
                </div>
              } @else {
                <div
                  class="w-full rounded-xl border p-3.5 text-[13px]"
                  [style.borderColor]="msg.isError ? 'var(--accent-grenadine)' : 'var(--border-subtle)'"
                  style="background-color: var(--bg-surface-alt); color: var(--text-primary);"
                >
                  @if (msg.toolUsed) {
                    <div
                      class="mb-2 flex items-center justify-between gap-2 border-b pb-1.5 text-[11px]"
                      style="border-color: var(--border-subtle); color: var(--text-muted);"
                    >
                      <span class="font-semibold" style="color: var(--accent-primary);">{{ friendlyTitle(msg.toolUsed) }}</span>
                      <span class="tabular-nums">{{ msg.timestamp | date: 'HH:mm' }}</span>
                    </div>
                  }

                  <p class="leading-relaxed">{{ msg.text }}</p>

                  @if (msg.summaryRows?.length) {
                    <div
                      class="mt-2.5 grid grid-cols-2 gap-2 rounded-lg border p-2.5"
                      style="background-color: var(--bg-surface); border-color: var(--border-subtle);"
                    >
                      @for (row of msg.summaryRows!; track row.label) {
                        <div class="min-w-0">
                          <div class="truncate text-[11px]" style="color: var(--text-muted);">{{ row.label }}</div>
                          <div
                            class="text-xs leading-snug font-semibold tabular-nums"
                            [style.color]="
                              row.tone === 'crit'
                                ? 'var(--accent-grenadine)'
                                : row.tone === 'warn'
                                  ? 'var(--accent-amber)'
                                  : row.tone === 'ok'
                                    ? 'var(--accent-olive)'
                                    : 'var(--text-primary)'
                            "
                          >
                            {{ row.value }}
                          </div>
                        </div>
                      }
                    </div>
                  }

                  @if (msg.highlights?.length) {
                    <ul class="mt-2 list-disc space-y-1 pl-4 text-xs" style="color: var(--text-secondary);">
                      @for (h of msg.highlights!; track h) {
                        <li>{{ h }}</li>
                      }
                    </ul>
                  }
                </div>
              }
            </div>
          }

          @if (mcp.busy()) {
            <div class="flex items-center gap-2 text-xs" style="color: var(--text-muted);">
              <span class="h-2 w-2 animate-ping rounded-full" style="background-color: var(--accent-primary);"></span>
              Analyzing live reservoir data...
            </div>
          }
        </div>

        <!-- Input Composer -->
        <form
          (ngSubmit)="sendQuery()"
          class="flex items-center gap-2 border-t px-3.5 py-2.5"
          style="background-color: var(--bg-surface); border-color: var(--border-subtle);"
        >
          <input
            type="text"
            [(ngModel)]="draftQuery"
            name="draftQuery"
            [disabled]="mcp.busy()"
            placeholder="Ask anything (e.g. 'What if 70 mm rain hits at 60% gate?')"
            class="civ-input flex-1 px-3 py-2 text-[13px]"
          />
          <button
            type="submit"
            [disabled]="mcp.busy() || !draftQuery.trim()"
            class="civ-btn-primary px-4 py-2 text-[13px]"
          >
            Send
          </button>
        </form>
      </aside>
    }
  `,
})
export class McpCopilotComponent {
  readonly mcp = inject(McpService);

  @ViewChild('scrollHost') scrollHost?: ElementRef<HTMLDivElement>;

  readonly isOpen = signal(false);
  readonly wideMode = signal(false);
  draftQuery = '';

  readonly quickChips = [
    { label: 'Gate Advice', tool: 'recommend_sluice_action', args: {} },
    { label: 'Emergency Level', tool: 'evaluate_eap_emergency_level', args: {} },
    { label: 'Seepage & Piping', tool: 'assess_internal_erosion_piping', args: {} },
    { label: 'Storm Test (60 mm)', tool: 'simulate_what_if_scenario', args: { precip_next_6h_mm: 60, precip_next_24h_mm: 95, rain_probability_pct: 95, proposed_valve_pct: 65 } },
    { label: 'Drawdown Check (75%)', tool: 'check_rapid_drawdown_stability', args: { target_valve_pct: 75, duration_hours: 6 } },
    { label: 'Water Allocation', tool: 'evaluate_drought_water_allocation', args: {} },
  ];

  private readonly toolTitles: Record<string, string> = {
    recommend_sluice_action: 'Sluice Gate Recommendation',
    evaluate_eap_emergency_level: 'Emergency Action Level',
    assess_internal_erosion_piping: 'Embankment Seepage & Piping Audit',
    simulate_what_if_scenario: 'Storm Scenario Simulation',
    check_rapid_drawdown_stability: 'Slope Stability & Gate Ramp Check',
    evaluate_drought_water_allocation: 'Seasonal Rule Curve & Allocation',
    get_beni_mtir_weather: 'Regional Weather Outlook',
    get_sensor_health: 'Dam Instrument Status',
    get_dam_status: 'Reservoir Status Summary',
  };

  constructor() {
    effect(() => {
      this.mcp.messages();
      setTimeout(() => {
        const el = this.scrollHost?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight;
      }, 40);
    });
  }

  openDrawer(): void {
    this.isOpen.set(true);
    if (!this.mcp.tools().length) {
      this.mcp.discoverCapabilities();
    }
  }

  friendlyTitle(toolKey: string): string {
    return this.toolTitles[toolKey] ?? 'Dam Operations Advisory';
  }

  async sendQuery(): Promise<void> {
    const q = this.draftQuery.trim();
    if (!q) return;
    this.draftQuery = '';
    await this.mcp.askNaturalLanguage(q);
  }

  async runQuickChip(chip: { label: string; tool: string; args: Record<string, unknown> }): Promise<void> {
    await this.mcp.invokeTool(chip.tool, chip.args, chip.label);
  }
}
