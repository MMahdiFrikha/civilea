import { Component, computed, input, signal } from '@angular/core';

interface AccuracyDivider {
  id: string;
  x: number;
  timeLabel: string;
  leftLabel: string;
  rightLabel: string;
  tooltipX: number;
  tooltipWidth: number;
  summary: string;
}

export type CurveViewMode = 'compare' | 'original' | 'weather';

@Component({
  selector: 'app-forecast-chart',
  standalone: true,
  template: `
    <div class="w-full">
      <!-- Header + Interactive Curve Mode Switcher (Original vs. With Weather vs. Compare Both) -->
      @if (title() || secondaryValues().length) {
        <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            @if (title()) {
              <h4 class="text-sm font-semibold" style="color: var(--text-primary);">{{ title() }}</h4>
            }
            @if (subtitle()) {
              <p class="mt-0.5 text-xs" style="color: var(--text-muted);">{{ subtitle() }}</p>
            }
          </div>

          @if (secondaryValues().length) {
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <!-- Calm live difference pill so operators immediately know whether rainfall curved the forecast -->
              <span
                class="rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums"
                [style.backgroundColor]="hasWeatherShift() ? 'var(--accent-grenadine-soft)' : 'var(--bg-surface-alt)'"
                [style.borderColor]="hasWeatherShift() ? 'var(--accent-grenadine)' : 'var(--border-subtle)'"
                [style.color]="hasWeatherShift() ? 'var(--accent-grenadine)' : 'var(--text-muted)'"
              >
                @if (hasWeatherShift()) {
                  Weather shift {{ signedPeakShift() }} {{ unit() }}
                } @else {
                  Dry sky · matches original
                }
              </span>

              <!-- 3-Way Curve Selector -->
              <div
                class="inline-flex items-center rounded-md border p-0.5 text-[11px]"
                style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle);"
                role="group"
                aria-label="Forecast curve view"
              >
                <button
                  type="button"
                  (click)="viewMode.set('compare')"
                  class="cursor-pointer rounded px-2 py-0.5 font-medium transition-colors"
                  [style.backgroundColor]="viewMode() === 'compare' ? 'var(--accent-primary)' : 'transparent'"
                  [style.color]="viewMode() === 'compare' ? '#FFFFFF' : 'var(--text-secondary)'"
                >
                  Compare
                </button>
                <button
                  type="button"
                  (click)="viewMode.set('original')"
                  class="inline-flex cursor-pointer items-center gap-1.5 rounded px-2 py-0.5 font-medium transition-colors"
                  [style.backgroundColor]="viewMode() === 'original' ? 'var(--rail-bg)' : 'transparent'"
                  [style.color]="viewMode() === 'original' ? '#FFFFFF' : 'var(--text-secondary)'"
                >
                  <span
                    class="inline-block w-2.5 border-t-2 border-dashed"
                    [style.borderColor]="viewMode() === 'original' ? '#FFFFFF' : 'var(--chart-line-ai)'"
                  ></span>
                  {{ primaryLegend() }}
                </button>
                <button
                  type="button"
                  (click)="viewMode.set('weather')"
                  class="inline-flex cursor-pointer items-center gap-1.5 rounded px-2 py-0.5 font-medium transition-colors"
                  [style.backgroundColor]="viewMode() === 'weather' ? secondaryColor() : 'transparent'"
                  [style.color]="viewMode() === 'weather' ? '#FFFFFF' : 'var(--text-secondary)'"
                >
                  <span
                    class="inline-block h-0.5 w-2.5 rounded-full"
                    [style.backgroundColor]="viewMode() === 'weather' ? '#FFFFFF' : secondaryColor()"
                  ></span>
                  {{ secondaryLegend() }}
                </button>
              </div>
            </div>
          }
        </div>
      }

      <!-- Fixed-Height 24h SVG Chart (Continuous Pointer Handler — Zero Hover Jitter!) -->
      <div class="relative w-full">
        <svg
          viewBox="0 0 680 202"
          class="block h-auto w-full select-none"
          role="img"
          [attr.aria-label]="title() || '24-Hour Forecast Chart'"
          (mousemove)="onSvgPointerMove($event)"
          (mouseleave)="onSvgPointerLeave()"
        >
          <!-- Horizontal Hairline Grid & Y-Axis Ticks -->
          @for (g of yGrid(); track g.y) {
            <line x1="48" [attr.y1]="g.y" x2="664" [attr.y2]="g.y" stroke="var(--chart-grid)" stroke-width="1" />
            <text
              x="40"
              [attr.y]="g.y + 3.5"
              text-anchor="end"
              font-size="10.5"
              fill="var(--text-muted)"
              class="tabular-nums"
            >
              {{ g.label }}
            </text>
          }

          <!-- Minimal Vertical Accuracy Divider Bars (accuracy appears ONLY when hovering a divider line) -->
          @if (showConfidenceZones() && dividers().length) {
            @for (div of dividers(); track div.id; let dIdx = $index) {
              <g pointer-events="none">
                <line
                  [attr.x1]="div.x"
                  y1="14"
                  [attr.x2]="div.x"
                  y2="170"
                  [attr.stroke]="hoveredDividerIndex() === dIdx ? 'var(--accent-primary)' : 'var(--border-strong)'"
                  [attr.stroke-width]="hoveredDividerIndex() === dIdx ? '1.8' : '1'"
                  [attr.stroke-dasharray]="hoveredDividerIndex() === dIdx ? null : '3 4'"
                  [attr.opacity]="hoveredDividerIndex() === dIdx ? '1' : '0.65'"
                />
                <circle
                  [attr.cx]="div.x"
                  cy="14"
                  [attr.r]="hoveredDividerIndex() === dIdx ? 3.5 : 2.2"
                  [attr.fill]="hoveredDividerIndex() === dIdx ? 'var(--accent-primary)' : 'var(--border-strong)'"
                />
              </g>
            }
          }

          <!-- Critical Threshold Line -->
          @if (thresholdY() !== null) {
            <line
              x1="48"
              [attr.y1]="thresholdY()!"
              x2="664"
              [attr.y2]="thresholdY()!"
              stroke="var(--accent-grenadine)"
              stroke-width="1.2"
              stroke-dasharray="4 3"
              pointer-events="none"
            />
            <rect
              x="548"
              [attr.y]="thresholdY()! - 15"
              width="114"
              height="14"
              rx="3"
              fill="var(--bg-surface)"
              opacity="0.92"
              pointer-events="none"
            />
            <text
              x="660"
              [attr.y]="thresholdY()! - 4.5"
              text-anchor="end"
              font-size="9.5"
              font-weight="600"
              fill="var(--accent-grenadine)"
              pointer-events="none"
            >
              {{ thresholdLabel() }}
            </text>
          }

          <!-- Expanding Uncertainty Band -->
          @if (bandPolygon()) {
            <polygon [attr.points]="bandPolygon()" [attr.fill]="activeBandFill()" pointer-events="none" />
          }

          <!-- Shaded Rainfall Impact Ribbon between Original & With-Weather Curves (Compare mode when shifted) -->
          @if (viewMode() === 'compare' && hasWeatherShift() && deltaRibbonPolygon()) {
            <polygon
              [attr.points]="deltaRibbonPolygon()"
              fill="var(--accent-grenadine)"
              opacity="0.14"
              pointer-events="none"
            />
          }

          <!-- Original Sensor-Only Curve (shown in Compare & Original modes) -->
          @if (showOriginal()) {
            <polyline
              fill="none"
              [attr.stroke]="viewMode() === 'original' ? 'var(--accent-primary)' : 'var(--chart-line-ai)'"
              [attr.stroke-width]="viewMode() === 'original' ? '2.5' : '1.9'"
              [attr.stroke-dasharray]="secondaryValues().length && viewMode() === 'compare' ? '5 4' : null"
              stroke-linecap="round"
              stroke-linejoin="round"
              [attr.points]="primaryLinePoints()"
              pointer-events="none"
            />
          }

          <!-- Rainfall-Adjusted Operational Curve (shown in Compare & Weather modes) -->
          @if (showWeather() && secondaryLinePoints()) {
            <polyline
              fill="none"
              [attr.stroke]="secondaryColor()"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              [attr.points]="secondaryLinePoints()"
              pointer-events="none"
            />
          }

          <!-- Vertical Hover Crosshair -->
          @if (hoveredPoint(); as hp) {
            @if (hoveredDividerIndex() === null) {
              <line
                [attr.x1]="hp.x"
                y1="14"
                [attr.x2]="hp.x"
                y2="170"
                stroke="var(--border-strong)"
                stroke-width="1.2"
                stroke-dasharray="2 3"
                pointer-events="none"
              />
            }
          }

          <!-- Data Nodes & Real Local Clock X-Axis Labels -->
          @for (pt of points(); track pt.index; let idx = $index) {
            <g pointer-events="none">
              @if (showOriginal() && (hoveredIndex() === idx || (viewMode() === 'original' && pt.isTick) || points().length <= 8)) {
                <circle
                  [attr.cx]="pt.x"
                  [attr.cy]="pt.y"
                  [attr.r]="hoveredIndex() === idx ? 4.4 : 2.8"
                  [attr.fill]="viewMode() === 'original' ? 'var(--accent-primary)' : 'var(--chart-line-ai)'"
                  stroke="var(--bg-surface)"
                  stroke-width="1.5"
                />
              }

              @if (showWeather() && pt.y2 !== null && (hoveredIndex() === idx || pt.isTick)) {
                <circle
                  [attr.cx]="pt.x"
                  [attr.cy]="pt.y2"
                  [attr.r]="hoveredIndex() === idx ? 5.2 : 3.0"
                  [attr.fill]="secondaryColor()"
                  stroke="var(--bg-surface)"
                  stroke-width="1.6"
                />
              }

              @if (pt.isTick) {
                <line [attr.x1]="pt.x" y1="170" [attr.x2]="pt.x" y2="175" stroke="var(--border-strong)" stroke-width="1" />
                <text
                  [attr.x]="pt.x"
                  y="190"
                  text-anchor="middle"
                  font-size="10.5"
                  [attr.font-weight]="hoveredIndex() === idx ? '700' : '500'"
                  [attr.fill]="hoveredIndex() === idx ? 'var(--accent-primary)' : 'var(--text-muted)'"
                  class="tabular-nums"
                >
                  {{ pt.clockLabel }}
                </text>
              }
            </g>
          }

          <!-- Floating Hover-Only Accuracy Tooltip Pill directly on the Hovered Divider Bar -->
          @if (hoveredDivider(); as hd) {
            <g pointer-events="none">
              <rect
                [attr.x]="hd.tooltipX"
                y="22"
                [attr.width]="hd.tooltipWidth"
                height="24"
                rx="4"
                fill="#1C282C"
                opacity="0.94"
              />
              <text
                [attr.x]="hd.tooltipX + hd.tooltipWidth / 2"
                y="37.5"
                text-anchor="middle"
                font-size="9.5"
                font-weight="600"
                fill="#FFFFFF"
                class="tabular-nums"
              >
                {{ hd.leftLabel }}  →  {{ hd.rightLabel }}
              </text>
            </g>
          }

          <!-- Single Invisible Full-Area Hit Plane (zero gaps, zero layout-shift vibration) -->
          <rect
            x="44"
            y="10"
            width="626"
            height="190"
            fill="transparent"
            [class.cursor-col-resize]="hoveredDividerIndex() !== null"
            [class.cursor-crosshair]="hoveredDividerIndex() === null"
          />
        </svg>

        <!-- Permanent Fixed-Height Readout Bar (Zero Layout Shift) -->
        <div
          class="mt-1.5 flex h-8 items-center justify-between gap-2 rounded-md border px-3 text-xs tabular-nums"
          style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle); color: var(--text-primary);"
        >
          @if (hoveredDivider(); as hd) {
            <span class="font-semibold" style="color: var(--accent-primary);">
              Accuracy Boundary · {{ hd.timeLabel }}
            </span>
            <span class="truncate" style="color: var(--text-secondary);">
              {{ hd.summary }}
            </span>
          } @else if (hoveredPoint(); as hp) {
            <span class="font-semibold" style="color: var(--accent-primary);">
              {{ hp.clockLabel }}
            </span>
            <div class="flex items-center gap-3.5 truncate">
              @if (showOriginal()) {
                <span>{{ primaryLegend() }}: <strong>{{ hp.val }} {{ unit() }}</strong></span>
              }
              @if (showWeather() && hp.val2 !== null) {
                <span>
                  {{ secondaryLegend() }}:
                  <strong [style.color]="secondaryColor()">{{ hp.val2 }} {{ unit() }}</strong>
                  @if (hp.delta !== null && hp.delta !== 0) {
                    <span class="font-medium" style="color: var(--accent-grenadine);">
                      ({{ hp.delta > 0 ? '+' : '' }}{{ hp.delta }})
                    </span>
                  }
                </span>
              }
              @if (hp.lo !== null && hp.hi !== null) {
                <span class="hidden sm:inline" style="color: var(--text-muted);">
                  Range {{ hp.lo }}–{{ hp.hi }} {{ unit() }}
                </span>
              }
            </div>
          } @else {
            <span style="color: var(--text-muted);">
              {{ viewMode() === 'original' ? 'Showing original sensor-only forecast (no weather adjustment)' : 'Hover the curve to inspect forecast steps' }}
            </span>
            <span class="hidden text-[11px] sm:inline" style="color: var(--text-muted);">
              Hover vertical dividers for forecast accuracy
            </span>
          }
        </div>
      </div>
    </div>
  `,
})
export class ForecastChartComponent {
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  readonly modelBadge = input<string>('');
  readonly steps = input.required<string[]>();
  readonly values = input.required<number[]>();
  readonly secondaryValues = input<number[]>([]);
  readonly primaryLegend = input<string>('Original');
  readonly secondaryLegend = input<string>('With Weather');
  readonly lower = input<number[]>([]);
  readonly upper = input<number[]>([]);
  readonly pureLower = input<number[]>([]);
  readonly pureUpper = input<number[]>([]);
  readonly unit = input<string>('');
  readonly minVal = input<number | null>(null);
  readonly maxVal = input<number | null>(null);
  readonly threshold = input<number | null>(null);
  readonly thresholdLabel = input<string>('');
  readonly lineColor = input<string>('var(--chart-line-1)');
  readonly secondaryColor = input<string>('var(--chart-line-1)');
  readonly bandFill = input<string>('var(--chart-band)');
  readonly showConfidenceZones = input<boolean>(true);

  readonly viewMode = signal<CurveViewMode>('compare');
  readonly hoveredIndex = signal<number | null>(null);
  readonly hoveredDividerIndex = signal<number | null>(null);

  readonly showOriginal = computed(() => !this.secondaryValues().length || this.viewMode() !== 'weather');
  readonly showWeather = computed(() => this.secondaryValues().length > 0 && this.viewMode() !== 'original');

  readonly activeLower = computed(() => {
    if (this.viewMode() === 'original' && this.pureLower().length === this.values().length) {
      return this.pureLower();
    }
    return this.lower();
  });

  readonly activeUpper = computed(() => {
    if (this.viewMode() === 'original' && this.pureUpper().length === this.values().length) {
      return this.pureUpper();
    }
    return this.upper();
  });

  readonly activeBandFill = computed(() =>
    this.viewMode() === 'original' ? 'var(--chart-band)' : this.bandFill(),
  );

  readonly peakWeatherDelta = computed(() => {
    const p = this.values();
    const s = this.secondaryValues();
    if (!p.length || s.length !== p.length) return 0;
    let peak = 0;
    for (let i = 0; i < p.length; i++) {
      const diff = Number((s[i] - p[i]).toFixed(2));
      if (Math.abs(diff) > Math.abs(peak)) peak = diff;
    }
    return peak;
  });

  readonly hasWeatherShift = computed(() => Math.abs(this.peakWeatherDelta()) >= 0.05);

  readonly signedPeakShift = computed(() => {
    const d = this.peakWeatherDelta();
    return `${d > 0 ? '+' : ''}${d.toFixed(1)}`;
  });

  onSvgPointerMove(ev: MouseEvent): void {
    const svg = ev.currentTarget as SVGSVGElement | null;
    const pts = this.points();
    if (!svg || !pts.length) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;

    const svgX = ((ev.clientX - rect.left) / rect.width) * 680;
    if (svgX < 40 || svgX > 672) {
      this.onSvgPointerLeave();
      return;
    }

    const divs = this.dividers();
    let hitDiv: number | null = null;
    if (this.showConfidenceZones() && divs.length) {
      let bestDivDist = 9.5;
      for (let i = 0; i < divs.length; i++) {
        const d = Math.abs(divs[i].x - svgX);
        if (d < bestDivDist) {
          bestDivDist = d;
          hitDiv = i;
        }
      }
    }
    if (this.hoveredDividerIndex() !== hitDiv) {
      this.hoveredDividerIndex.set(hitDiv);
    }

    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.abs(pts[i].x - svgX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (this.hoveredIndex() !== bestIdx) {
      this.hoveredIndex.set(bestIdx);
    }
  }

  onSvgPointerLeave(): void {
    this.hoveredIndex.set(null);
    this.hoveredDividerIndex.set(null);
  }

  private readonly bounds = computed(() => {
    const all = [
      ...this.values(),
      ...this.secondaryValues(),
      ...this.activeLower(),
      ...this.activeUpper(),
    ].filter((n) => Number.isFinite(n));
    if (!all.length) return { min: 0, max: 40 };
    const rawMin = Math.min(...all);
    const rawMax = Math.max(...all);
    const min = this.minVal() ?? Math.floor(rawMin * 0.9);
    const max = this.maxVal() ?? Math.ceil(rawMax * 1.1);
    return { min, max: max === min ? min + 1 : max };
  });

  private mapY(val: number): number {
    const { min, max } = this.bounds();
    const ratio = (val - min) / (max - min);
    return Number((166 - ratio * 134).toFixed(1));
  }

  readonly yGrid = computed(() => {
    const { min, max } = this.bounds();
    return [0, 0.33, 0.66, 1].map((t) => {
      const val = min + (max - min) * t;
      return {
        y: this.mapY(val),
        label: val >= 100 ? Math.round(val).toString() : val.toFixed(0),
      };
    });
  });

  readonly thresholdY = computed(() => {
    const th = this.threshold();
    if (th === null) return null;
    const { min, max } = this.bounds();
    if (th < min || th > max) return null;
    return this.mapY(th);
  });

  readonly points = computed(() => {
    const vals = this.values();
    const sec = this.secondaryValues();
    const lo = this.activeLower();
    const hi = this.activeUpper();
    const st = this.steps();
    const n = vals.length;
    const denom = Math.max(1, n - 1);
    const fallbackAnchor = new Date();

    return vals.map((val, i) => {
      const val2 = sec.length === n ? sec[i] : null;
      const delta = val2 !== null ? Number((val2 - val).toFixed(2)) : null;
      const isTick = n <= 8 || i === 0 || i === 5 || i === 11 || i === 17 || i === n - 1;

      const raw = st[i] ?? '';
      let clockLabel = raw;
      if (!clockLabel || clockLabel.startsWith('t+')) {
        const dt = new Date(fallbackAnchor.getTime() + (i + 1) * 3_600_000);
        clockLabel = `${String(dt.getHours()).padStart(2, '0')}:00`;
      }

      return {
        index: i,
        clockLabel,
        val,
        val2,
        delta,
        lo: lo.length === n ? lo[i] : null,
        hi: hi.length === n ? hi[i] : null,
        x: Number((58 + (i / denom) * 598).toFixed(1)),
        y: this.mapY(val),
        y2: val2 !== null ? this.mapY(val2) : null,
        isTick,
      };
    });
  });

  readonly dividers = computed<AccuracyDivider[]>(() => {
    const pts = this.points();
    if (pts.length < 12) return [];

    const specs = [
      {
        idx: 5,
        id: 'div-6h',
        leftLabel: 'High 99.7% (±0.13 cm)',
        rightLabel: 'Reliable 98.4% (±0.41 cm)',
        summary: '1–6h: High (99.7%, ±0.13 cm)  →  7–12h: Reliable (98.4%, ±0.41 cm)',
      },
      {
        idx: 11,
        id: 'div-12h',
        leftLabel: 'Reliable 98.4% (±0.41 cm)',
        rightLabel: 'Moderate 95.7% (±0.71 cm)',
        summary: '7–12h: Reliable (98.4%, ±0.41 cm)  →  13–18h: Moderate (95.7%, ±0.71 cm)',
      },
      {
        idx: 17,
        id: 'div-18h',
        leftLabel: 'Moderate 95.7% (±0.71 cm)',
        rightLabel: 'Advisory 91.6% (±1.03 cm)',
        summary: '13–18h: Moderate (95.7%, ±0.71 cm)  →  19–24h: Advisory (91.6%, ±1.03 cm)',
      },
    ];

    const list: AccuracyDivider[] = [];
    for (const s of specs) {
      if (pts.length <= s.idx + 1) continue;
      const x = pts[s.idx].x;
      const tooltipWidth = 276;
      const tooltipX = Math.max(52, Math.min(660 - tooltipWidth, x - tooltipWidth / 2));
      list.push({
        id: s.id,
        x,
        timeLabel: pts[s.idx].clockLabel,
        leftLabel: s.leftLabel,
        rightLabel: s.rightLabel,
        tooltipX,
        tooltipWidth,
        summary: s.summary,
      });
    }
    return list;
  });

  readonly hoveredPoint = computed(() => {
    const idx = this.hoveredIndex();
    if (idx === null) return null;
    return this.points()[idx] ?? null;
  });

  readonly hoveredDivider = computed(() => {
    const idx = this.hoveredDividerIndex();
    if (idx === null) return null;
    return this.dividers()[idx] ?? null;
  });

  readonly primaryLinePoints = computed(() =>
    this.points()
      .map((p) => `${p.x},${p.y}`)
      .join(' '),
  );

  readonly secondaryLinePoints = computed(() => {
    const pts = this.points();
    if (!pts.length || pts[0].y2 === null) return '';
    return pts.map((p) => `${p.x},${p.y2}`).join(' ');
  });

  readonly deltaRibbonPolygon = computed(() => {
    const pts = this.points();
    if (!pts.length || pts[0].y2 === null) return '';
    const orig = pts.map((p) => `${p.x},${p.y}`);
    const weatherRev = [...pts].reverse().map((p) => `${p.x},${p.y2}`);
    return [...orig, ...weatherRev].join(' ');
  });

  readonly bandPolygon = computed(() => {
    const lo = this.activeLower();
    const hi = this.activeUpper();
    const pts = this.points();
    if (lo.length !== pts.length || hi.length !== pts.length || !pts.length) return '';
    const top = pts.map((p, i) => `${p.x},${this.mapY(hi[i])}`);
    const bottom = [...pts].reverse().map((p, idx) => {
      const i = pts.length - 1 - idx;
      return `${p.x},${this.mapY(lo[i])}`;
    });
    return [...top, ...bottom].join(' ');
  });
}
