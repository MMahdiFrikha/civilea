import {
  AfterViewInit,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { SensorHealthItem } from '../../core/models/dam.model';
import { DamStateService } from '../../core/services/dam-state.service';

export type OrbitViewId = 'spillway' | 'embankment' | 'watershed' | 'crest' | 'reservoir';

interface OrbitStopSpec {
  id: OrbitViewId;
  label: string;
  componentTitle: string;
  specBadge: string;
  description: string;
  frame: number;
  /** Subtle cinematic push-in zoom when clicking this dam component (1.0 = full wide orbit) */
  zoom: number;
  /** Normalized focal point (0..1) inside the 16:9 frame that the zoom gently centers toward */
  focusU: number;
  focusV: number;
  sensorIds: string[];
  /** Architectural SVG highlight polygon in normalized 0..100 video-frame coordinates */
  highlightPoly?: string;
  highlightLine?: { x1: number; y1: number; x2: number; y2: number };
  highlightBox?: { x: number; y: number; w: number; h: number };
  highlightLabel?: { x: number; y: number; text: string };
}

interface TrackKeyframe {
  frame: number;
  u: number; // 0..100 normalized horizontal video coordinate
  v: number; // 0..100 normalized vertical video coordinate
}

interface ScreenPin {
  sensorId: string;
  label: string;
  reading: string;
  status: SensorHealthItem['status'];
  anchorX: number;
  anchorY: number;
  pinX: number;
  pinY: number;
  visible: boolean;
  inComponent: boolean;
}

const CHECKPOINT_LABELS: Record<string, string> = {
  's-ultra-0': 'Water Level',
  's-flow-0': 'Outflow',
  's-puck-0': 'Overflow',
  's-rain-0': 'Rainfall',
  's-soil-0': 'Soil Moisture',
  's-tds-0': 'Water Quality',
};

interface CoverRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

const TOTAL_FRAMES = 180;
const LAST_FRAME = TOTAL_FRAMES - 1;
const FRAME_W = 1280;
const FRAME_H = 720;

const ORBIT_STOPS: OrbitStopSpec[] = [
  {
    id: 'crest',
    label: 'Dam Crest',
    componentTitle: 'Concrete Buttress Crest',
    specBadge: '483 m Crest · Symmetrical Axis',
    description: 'Curved concrete roadway crest with blue-trimmed upstream parapet monitored continuously for clearance and overflow.',
    frame: 140,
    zoom: 1.15,
    focusU: 0.46,
    focusV: 0.48,
    sensorIds: ['s-ultra-0', 's-puck-0'],
    highlightPoly: '41.5,87 43.2,36 44.5,24 46.8,24 47.6,36 50.8,87',
    highlightLine: { x1: 46.0, y1: 86, x2: 45.6, y2: 24.5 },
    highlightLabel: { x: 56.5, y: 37.5, text: 'CREST AXIS' },
  },
  {
    id: 'reservoir',
    label: 'Reservoir',
    componentTitle: 'Reservoir & Intake Tower',
    specBadge: '73M m³ Capacity · Intake & Basin',
    description: 'Upstream Oued Ellil storage basin and vertical concrete intake towers tracked for water quality and storage head.',
    frame: 178,
    zoom: 1.14,
    focusU: 0.34,
    focusV: 0.44,
    sensorIds: ['s-tds-0', 's-ultra-0'],
    highlightPoly: '2,28 16,25 32,27 39,41 45,67 43,78 18,86 2,86',
    highlightBox: { x: 39.2, y: 33.2, w: 3.4, h: 12.2 },
    highlightLabel: { x: 22.0, y: 52.0, text: 'UPSTREAM BASIN' },
  },
  {
    id: 'spillway',
    label: 'Spillway',
    componentTitle: 'Concrete Buttresses & Sluice',
    specBadge: '78 m Height · 610 m³/s Spillway',
    description: 'Hollow concrete buttress piers and active downstream discharge zone monitored for outflow volume and surge pressure.',
    frame: 12,
    zoom: 1.16,
    focusU: 0.60,
    focusV: 0.50,
    sensorIds: ['s-flow-0', 's-puck-0'],
    highlightPoly: '26,53 69,30 74,45 92,50 88,66 61,60 36,72',
    highlightLabel: { x: 80.5, y: 44.0, text: 'SPILLWAY DISCHARGE' },
  },
  {
    id: 'embankment',
    label: 'Embankment',
    componentTitle: 'Embankment Wing & Seepage Toe',
    specBadge: 'Riprap Apron · Toe Drainage',
    description: 'Downstream stone riprap shoulder, drainage toe, and valley inspection road monitored for soil saturation and seepage.',
    frame: 48,
    zoom: 1.15,
    focusU: 0.42,
    focusV: 0.72,
    sensorIds: ['s-soil-0', 's-rain-0'],
    highlightPoly: '10,69 31,71 53,77 68,82 54,85 25,83 7,78',
    highlightLabel: { x: 52.0, y: 74.5, text: 'SEEPAGE TOE APRON' },
  },
  {
    id: 'watershed',
    label: 'Kroumirie',
    componentTitle: "Barrage Beni M'Tir Basin",
    specBadge: 'Orbital Drone Twin · 60 FPS Scrub',
    description: 'Continuous aerial orbit uniting the reservoir, buttress crest, active spillway discharge, and seepage toe.',
    frame: 72,
    zoom: 1.0,
    focusU: 0.5,
    focusV: 0.5,
    sensorIds: ['s-ultra-0', 's-flow-0', 's-puck-0', 's-rain-0', 's-soil-0', 's-tds-0'],
  },
];

// Motion-tracked pixel-calibrated keyframes across frames [0, 36, 72, 108, 140, 179]
const SENSOR_TRACKS: Record<string, TrackKeyframe[]> = {
  's-tds-0': [
    { frame: 0, u: 35.3, v: 37.5 },
    { frame: 36, u: 35.2, v: 37.5 },
    { frame: 72, u: 34.4, v: 37.5 },
    { frame: 108, u: 36.7, v: 38.0 },
    { frame: 140, u: 41.6, v: 38.5 },
    { frame: 179, u: 40.8, v: 38.0 },
  ],
  's-ultra-0': [
    { frame: 0, u: 24.0, v: 47.5 },
    { frame: 36, u: 24.5, v: 48.0 },
    { frame: 72, u: 25.0, v: 51.0 },
    { frame: 108, u: 31.5, v: 55.0 },
    { frame: 140, u: 45.8, v: 55.0 },
    { frame: 179, u: 53.8, v: 55.5 },
  ],
  's-puck-0': [
    { frame: 0, u: 62.6, v: 27.5 },
    { frame: 36, u: 57.5, v: 27.0 },
    { frame: 72, u: 50.8, v: 25.5 },
    { frame: 108, u: 46.2, v: 25.5 },
    { frame: 140, u: 44.4, v: 25.5 },
    { frame: 179, u: 33.2, v: 27.0 },
  ],
  's-flow-0': [
    { frame: 0, u: 72.5, v: 52.5 },
    { frame: 36, u: 69.5, v: 52.5 },
    { frame: 72, u: 64.5, v: 51.5 },
    { frame: 108, u: 62.0, v: 47.0 },
    { frame: 140, u: 59.5, v: 45.5 },
    { frame: 179, u: 59.5, v: 44.5 },
  ],
  's-soil-0': [
    { frame: 0, u: 52.5, v: 69.5 },
    { frame: 36, u: 54.5, v: 70.5 },
    { frame: 72, u: 56.5, v: 69.0 },
    { frame: 108, u: 64.0, v: 69.0 },
    { frame: 140, u: 67.5, v: 68.5 },
    { frame: 179, u: 82.0, v: 66.5 },
  ],
  's-rain-0': [
    { frame: 0, u: 14.5, v: 55.0 },
    { frame: 36, u: 15.5, v: 58.0 },
    { frame: 72, u: 19.0, v: 63.0 },
    { frame: 108, u: 24.5, v: 73.5 },
    { frame: 140, u: 44.0, v: 76.5 },
    { frame: 179, u: 69.0, v: 75.0 },
  ],
};

@Component({
  selector: 'app-dam-scroll-world',
  standalone: true,
  imports: [RouterLink],
  template: `
    <div class="civ-panel flex flex-col overflow-hidden">
      <!-- Single-Row Architectural Component Header -->
      <div
        class="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 xl:flex-nowrap"
        style="border-color: var(--border-subtle); background-color: var(--bg-surface);"
      >
        <div class="flex min-w-0 items-center gap-2">
          <span class="civ-label shrink-0" style="color: var(--accent-primary);">SITE VIEW</span>
          <span class="truncate text-xs font-semibold" style="color: var(--text-primary);">
            {{ activeView().componentTitle }}
          </span>
        </div>

        <div class="flex shrink-0 flex-wrap items-center gap-1">
          @for (v of views; track v.id) {
            <button
              type="button"
              (click)="flyToView(v.id)"
              class="cursor-pointer rounded border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors"
              [style.backgroundColor]="activeViewId() === v.id ? 'var(--accent-primary)' : 'var(--bg-surface)'"
              [style.color]="activeViewId() === v.id ? '#FFFFFF' : 'var(--text-secondary)'"
              [style.borderColor]="activeViewId() === v.id ? 'var(--accent-primary)' : 'var(--border-subtle)'"
            >
              {{ v.label }}
            </button>
          }

          <span class="mx-0.5 h-4 w-px" style="background-color: var(--border-subtle);"></span>

          <button
            type="button"
            (click)="toggleHighlight()"
            class="cursor-pointer rounded border px-2 py-1 font-mono text-[11px] font-medium transition-colors"
            [style.backgroundColor]="highlightActive() ? 'var(--bg-surface-alt)' : 'var(--bg-surface)'"
            [style.color]="highlightActive() ? 'var(--accent-primary)' : 'var(--text-muted)'"
            [style.borderColor]="highlightActive() ? 'var(--accent-primary)' : 'var(--border-subtle)'"
            title="Toggle component architectural highlight"
          >
            {{ highlightActive() ? 'Highlight' : 'Highlight Off' }}
          </button>

          <button
            type="button"
            (click)="toggleDroneTour()"
            class="cursor-pointer rounded border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors"
            [style.backgroundColor]="droneTour() ? 'var(--accent-olive)' : 'var(--bg-surface)'"
            [style.color]="droneTour() ? '#FFFFFF' : 'var(--text-secondary)'"
            [style.borderColor]="droneTour() ? 'var(--accent-olive)' : 'var(--border-subtle)'"
          >
            {{ droneTour() ? 'Stop Tour' : 'Drone Tour' }}
          </button>
        </div>
      </div>

      <!-- 60 FPS Scroll-World Photographic Orbital Viewport -->
      <div
        #viewport
        class="relative h-[400px] w-full overflow-hidden select-none sm:h-[460px]"
        style="background-color: #162126; cursor: grab;"
        (pointerdown)="onPointerDown($event)"
        (pointermove)="onPointerMove($event)"
        (pointerup)="onPointerUp()"
        (pointerleave)="onPointerUp()"
        (wheel)="onWheel($event)"
      >
        <!-- Crisp 60 FPS Frame-Scrubbing + Smooth Zoom Canvas -->
        <canvas #canvas class="block h-full w-full"></canvas>

        <!-- Subtle Cinematic Edge Vignette for HUD Contrast -->
        <div
          class="pointer-events-none absolute inset-0"
          style="background: linear-gradient(180deg, rgba(16,25,29,0.22) 0%, rgba(16,25,29,0.0) 24%, rgba(16,25,29,0.0) 68%, rgba(16,25,29,0.44) 100%);"
        ></div>

        <!-- Frame- & Zoom-Locked SVG Architectural Component Highlight -->
        @if (highlightActive() && highlightOpacity() > 0.02 && activeView().highlightPoly) {
          <svg
            class="pointer-events-none absolute z-10"
            [style.left.px]="coverRect().dx"
            [style.top.px]="coverRect().dy"
            [style.width.px]="coverRect().dw"
            [style.height.px]="coverRect().dh"
            [style.opacity]="highlightOpacity()"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <polygon
              [attr.points]="activeView().highlightPoly"
              fill="rgba(0, 148, 198, 0.16)"
              stroke="#4AD0FF"
              stroke-width="0.32"
              stroke-dasharray="1.4 0.8"
            />
            @if (activeView().highlightLine; as ln) {
              <line
                [attr.x1]="ln.x1"
                [attr.y1]="ln.y1"
                [attr.x2]="ln.x2"
                [attr.y2]="ln.y2"
                stroke="#8CE6FF"
                stroke-width="0.26"
                stroke-dasharray="1.2 1.0"
              />
            }
            @if (activeView().highlightBox; as bx) {
              <rect
                [attr.x]="bx.x"
                [attr.y]="bx.y"
                [attr.width]="bx.w"
                [attr.height]="bx.h"
                fill="rgba(74, 208, 255, 0.14)"
                stroke="#7CE0FF"
                stroke-width="0.30"
                rx="0.4"
              />
            }
          </svg>

          <!-- Crisp Un-Stretched Architectural Component Label -->
          @if (activeView().highlightLabel; as lbl) {
            <span
              class="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-[#E8F9FF]"
              [style.left.px]="coverRect().dx + (lbl.x / 100) * coverRect().dw"
              [style.top.px]="coverRect().dy + (lbl.y / 100) * coverRect().dh"
              [style.opacity]="highlightOpacity()"
              style="background-color: rgba(16, 26, 30, 0.78); border-color: rgba(74, 208, 255, 0.55);"
            >
              {{ lbl.text }}
            </span>
          }
        }

        <!-- Motion- & Zoom-Tracked Live Sensor Pins & Anchor Dots -->
        <div class="pointer-events-none absolute inset-0 z-10 overflow-hidden">
          @for (pin of screenPins(); track pin.sensorId) {
            @if (pin.visible) {
              <span
                class="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/90"
                [style.left.px]="pin.anchorX"
                [style.top.px]="pin.anchorY"
                [style.backgroundColor]="statusColor(pin.status)"
                style="box-shadow: 0 0 0 3px rgba(0, 107, 143, 0.32);"
              ></span>

              <button
                type="button"
                (pointerdown)="$event.stopPropagation()"
                (click)="selectSensorById(pin.sensorId)"
                class="civ-map-pin pointer-events-auto absolute top-0 left-0"
                [class.is-active]="selectedSensor()?.id === pin.sensorId || pin.inComponent"
                [style.transform]="'translate3d(' + pin.pinX + 'px, ' + (pin.pinY - 10) + 'px, 0) translate(-50%, -100%)'"
                [style.opacity]="pin.inComponent || selectedSensor()?.id === pin.sensorId ? 1 : 0.78"
              >
                <span class="pin-dot" [style.backgroundColor]="statusColor(pin.status)"></span>
                <span>{{ pin.label }}</span>
                <span class="font-medium opacity-85">{{ pin.reading }}</span>
              </button>
            }
          }
        </div>

        <!-- Top-Left Live Reservoir Telemetry HUD -->
        <div
          class="pointer-events-none absolute top-3 left-3 z-20 flex flex-col gap-1 rounded border px-3 py-2 font-mono text-[11px] text-white backdrop-blur-xs"
          style="background-color: rgba(20, 30, 34, 0.84); border-color: rgba(255,255,255,0.18);"
        >
          <div class="flex items-center gap-2">
            <span
              class="h-2 w-2 rounded-full"
              [style.backgroundColor]="dam.telemetry().fogClass === 2 ? '#E0784D' : dam.telemetry().fogClass === 3 ? '#C0A9AC' : '#84A592'"
            ></span>
            <span class="font-semibold tracking-wide">
              STORAGE {{ dam.fillPercentage() }}% · {{ dam.beniMtirVolumeMm3() }} / 73.0M m³
            </span>
          </div>
          <div class="flex items-center gap-3 text-[10px] text-white/80 tabular-nums">
            <span>CLR {{ dam.telemetry().distanceCm >= 0 ? dam.telemetry().distanceCm.toFixed(1) + ' cm' : 'FAULT' }}</span>
            <span>OUT {{ dam.telemetry().flowRateLMin.toFixed(1) }} L/m</span>
            <span>VALVE {{ dam.valveOpeningPct() }}%</span>
          </div>
        </div>

        <!-- Selected Checkpoint Details Card (revealed only when clicked on the map) -->
        @if (selectedSensorLive(); as s) {
          <div
            class="absolute right-3 bottom-3 z-30 w-76 rounded-md border p-4"
            style="background-color: rgba(255, 255, 255, 0.97); border-color: var(--border-strong); color: #1F2A2E;"
            (pointerdown)="$event.stopPropagation()"
          >
            <div class="flex items-start justify-between gap-2 border-b pb-2.5" style="border-color: #E6E2DE;">
              <div>
                <div class="flex items-center gap-1.5">
                  <span class="h-2 w-2 rounded-full" [style.backgroundColor]="statusColor(s.status)"></span>
                  <span class="text-xs font-semibold" style="color: #006B8F;">{{ checkpointLabel(s.id) }}</span>
                  <span class="text-[11px] capitalize" style="color: #768084;">· {{ s.status }}</span>
                </div>
                <div class="mt-0.5 text-sm font-bold leading-snug">{{ s.name }}</div>
                <div class="text-xs" style="color: #768084;">{{ s.locationLabel }}</div>
              </div>
              <button
                type="button"
                (click)="selectedSensor.set(null)"
                class="cursor-pointer rounded border px-2 py-0.5 text-xs"
                style="border-color: #E6E2DE; color: #515E63;"
                aria-label="Close checkpoint details"
              >
                ×
              </button>
            </div>

            <div class="mt-3 flex items-baseline justify-between">
              <span class="text-xl font-bold tabular-nums">{{ cleanReading(s) }}</span>
              <span class="text-[11px]" style="color: #768084;">Range {{ s.rangeMin }}–{{ s.rangeMax }} {{ s.unit }}</span>
            </div>
            <p class="mt-1.5 text-xs leading-relaxed" style="color: #515E63;">{{ s.note }}</p>

            <div class="mt-3 flex items-center justify-between border-t pt-2.5 text-xs" style="border-color: #E6E2DE;">
              <span style="color: #768084;">Instrument: {{ s.code }}</span>
              <a
                routerLink="/operations"
                class="font-semibold no-underline hover:underline"
                style="color: #006B8F;"
              >
                Calibrate →
              </a>
            </div>
          </div>
        }

        <!-- Subtle Progressive Preload Hairline -->
        @if (loadedCount() < totalFrames) {
          <div class="pointer-events-none absolute right-0 bottom-0 left-0 z-30 h-0.5 bg-white/10">
            <div
              class="h-full transition-all duration-150"
              style="background-color: #4AD0FF;"
              [style.width.%]="(loadedCount() / totalFrames) * 100"
            ></div>
          </div>
        }
      </div>
    </div>
  `,
})
export class DamScrollWorldComponent implements AfterViewInit, OnDestroy {
  readonly dam = inject(DamStateService);
  private readonly zone = inject(NgZone);

  @ViewChild('viewport') viewportRef?: ElementRef<HTMLDivElement>;
  @ViewChild('canvas') canvasRef?: ElementRef<HTMLCanvasElement>;

  readonly totalFrames = TOTAL_FRAMES;
  readonly views = ORBIT_STOPS;

  readonly activeViewId = signal<OrbitViewId>('watershed');
  readonly selectedSensor = signal<SensorHealthItem | null>(null);
  readonly highlightActive = signal(true);
  readonly droneTour = signal(false);

  readonly orbitFrame = signal<number>(72);
  readonly loadedCount = signal<number>(0);
  readonly coverRect = signal<CoverRect>({ dx: 0, dy: 0, dw: 1000, dh: 460 });
  readonly screenPins = signal<ScreenPin[]>([]);

  readonly activeView = computed<OrbitStopSpec>(
    () => this.views.find((v) => v.id === this.activeViewId()) ?? this.views[4],
  );

  readonly highlightOpacity = computed(() => {
    const view = this.activeView();
    if (!view.highlightPoly) return 0;
    const dist = Math.abs(this.orbitFrame() - view.frame);
    return Math.max(0, Math.min(1, 1 - (dist - 3) / 14));
  });

  readonly selectedSensorLive = computed(() => {
    const cur = this.selectedSensor();
    if (!cur) return null;
    return this.dam.sensorHealth().find((s) => s.id === cur.id) ?? cur;
  });

  // Frame image cache & 60 FPS Scrub + Zoom Engine state
  private frames: (HTMLImageElement | null)[] = new Array(TOTAL_FRAMES).fill(null);
  private loadedFlags: boolean[] = new Array(TOTAL_FRAMES).fill(false);
  private ctx: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private destroyed = false;

  private displayFrame = 72;
  private targetFrame = 72;
  private displayZoom = 1.0;
  private targetZoom = 1.0;
  private displayFocusU = 0.5;
  private targetFocusU = 0.5;
  private displayFocusV = 0.5;
  private targetFocusV = 0.5;

  private lastDrawnIdx = -1;
  private lastDrawnZoom = -1;
  private lastDrawnFocusU = -1;
  private lastDrawnFocusV = -1;
  private lastCanvasW = 1000;
  private lastCanvasH = 460;

  // Smooth cubic-eased flight state when jumping between component stops
  private flightActive = false;
  private flightStartMs = 0;
  private flightDurationMs = 1400;
  private flightFrom = 72;
  private flightTo = 72;
  private flightFromZoom = 1.0;
  private flightToZoom = 1.0;
  private flightFromU = 0.5;
  private flightToU = 0.5;
  private flightFromV = 0.5;
  private flightToV = 0.5;

  // Pointer drag-scrub state
  private isDragging = false;
  private lastPointerX = 0;
  private tourDir = 1;
  private uiSyncTick = 0;

  ngAfterViewInit(): void {
    if (!this.canvasRef || !this.viewportRef) return;
    this.ctx = this.canvasRef.nativeElement.getContext('2d', { alpha: false });
    this.syncCanvasSize();

    this.resizeObserver = new ResizeObserver(() => {
      this.syncCanvasSize();
      this.lastDrawnIdx = -1;
    });
    this.resizeObserver.observe(this.viewportRef.nativeElement);

    this.preloadFramesProgressively();

    this.zone.runOutsideAngular(() => {
      this.animate(performance.now());
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
  }

  flyToView(id: OrbitViewId): void {
    this.activeViewId.set(id);
    this.droneTour.set(false);
    this.selectedSensor.set(null);
    const spec = this.views.find((v) => v.id === id) ?? this.views[4];
    this.startOrbitFlight(spec.frame, spec.zoom, spec.focusU, spec.focusV);
  }

  toggleHighlight(): void {
    this.highlightActive.update((v) => !v);
  }

  toggleDroneTour(): void {
    const next = !this.droneTour();
    this.droneTour.set(next);
    if (next) {
      this.flightActive = false;
      this.selectedSensor.set(null);
      this.activeViewId.set('watershed');
      this.resetZoomWide();
    }
  }

  selectSensorById(sensorId: string): void {
    const sensor = this.dam.sensorHealth().find((s) => s.id === sensorId);
    if (sensor) this.focusSensorCard(sensor);
  }

  focusSensorCard(sensor: SensorHealthItem): void {
    this.droneTour.set(false);
    this.selectedSensor.set(sensor);
    this.dam.selectedSensorId.set(sensor.id);

    const viewMap: Record<string, OrbitViewId> = {
      's-ultra-0': 'crest',
      's-puck-0': 'crest',
      's-flow-0': 'spillway',
      's-tds-0': 'reservoir',
      's-soil-0': 'embankment',
      's-rain-0': 'embankment',
    };
    const targetId = viewMap[sensor.id] ?? 'watershed';
    this.activeViewId.set(targetId);
    const spec = this.views.find((v) => v.id === targetId) ?? this.views[4];
    this.startOrbitFlight(spec.frame, spec.zoom, spec.focusU, spec.focusV);
  }

  isSensorInActiveComponent(sensorId: string): boolean {
    return this.activeView().sensorIds.includes(sensorId);
  }

  checkpointLabel(sensorId: string): string {
    return CHECKPOINT_LABELS[sensorId] ?? sensorId;
  }

  cleanReading(s: SensorHealthItem): string {
    if (s.id === 's-puck-0') return s.status === 'fault' ? 'Overflow Alert' : 'Dry';
    if (s.id === 's-rain-0') return s.reading.replace(/\s*\(\d+\)/, '');
    if (s.id === 's-soil-0') return s.reading.replace(/\s*\(\d+\)/, '');
    return s.reading;
  }

  private compactPinReading(s: SensorHealthItem): string {
    if (s.id === 's-ultra-0') return s.status === 'fault' ? 'Fault' : `${this.dam.telemetry().distanceCm.toFixed(1)} cm`;
    if (s.id === 's-flow-0') return `${this.dam.telemetry().flowRateLMin.toFixed(0)} L/m`;
    if (s.id === 's-puck-0') return s.status === 'fault' ? 'ALERT' : 'Dry';
    if (s.id === 's-rain-0') return this.dam.rainStatusLabel().replace(' Rain', '');
    if (s.id === 's-soil-0') return `${this.dam.soilSaturationPct()}%`;
    if (s.id === 's-tds-0') return `${this.dam.telemetry().tdsVoltage.toFixed(2)} V`;
    return s.reading.split(' ')[0];
  }

  statusColor(status: SensorHealthItem['status']): string {
    if (status === 'fault') return '#B84A1B';
    if (status === 'warning') return '#C48A24';
    return '#5B6E63';
  }

  onPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    this.isDragging = true;
    this.lastPointerX = ev.clientX;
    this.droneTour.set(false);
    this.flightActive = false;
    this.resetZoomWide();
    if (this.viewportRef) this.viewportRef.nativeElement.style.cursor = 'grabbing';
  }

  onPointerMove(ev: PointerEvent): void {
    if (!this.isDragging) return;
    const dx = ev.clientX - this.lastPointerX;
    this.lastPointerX = ev.clientX;
    this.targetFrame = Math.max(0, Math.min(LAST_FRAME, this.targetFrame + dx * 0.24));
    this.syncNearestViewId(this.targetFrame);
  }

  onPointerUp(): void {
    this.isDragging = false;
    if (this.viewportRef) this.viewportRef.nativeElement.style.cursor = 'grab';
  }

  onWheel(ev: WheelEvent): void {
    if (!ev.shiftKey && Math.abs(ev.deltaX) < Math.abs(ev.deltaY)) return;
    ev.preventDefault();
    this.droneTour.set(false);
    this.flightActive = false;
    this.resetZoomWide();
    const delta = Math.abs(ev.deltaX) >= Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
    this.targetFrame = Math.max(0, Math.min(LAST_FRAME, this.targetFrame + delta * 0.09));
    this.syncNearestViewId(this.targetFrame);
  }

  private resetZoomWide(): void {
    this.targetZoom = 1.0;
    this.targetFocusU = 0.5;
    this.targetFocusV = 0.5;
  }

  private startOrbitFlight(toFrame: number, toZoom: number, toU: number, toV: number): void {
    const clamped = Math.max(0, Math.min(LAST_FRAME, toFrame));
    const span = Math.abs(clamped - this.displayFrame);
    const zoomSpan = Math.abs(toZoom - this.displayZoom);

    this.flightFrom = this.displayFrame;
    this.flightTo = clamped;
    this.targetFrame = clamped;

    this.flightFromZoom = this.displayZoom;
    this.flightToZoom = toZoom;
    this.targetZoom = toZoom;

    this.flightFromU = this.displayFocusU;
    this.flightToU = toU;
    this.targetFocusU = toU;

    this.flightFromV = this.displayFocusV;
    this.flightToV = toV;
    this.targetFocusV = toV;

    // Slight extra dwell so the subtle camera push-in feels effortless even on short hops
    this.flightDurationMs = Math.max(850, Math.min(1850, 720 + span * 7.2));
    this.flightStartMs = performance.now();
    this.flightActive = span > 0.25 || zoomSpan > 0.005;
  }

  private syncNearestViewId(frame: number): void {
    let best = this.views[0];
    let bestDist = Infinity;
    for (const v of this.views) {
      const d = Math.abs(v.frame - frame);
      if (d < bestDist) {
        bestDist = d;
        best = v;
      }
    }
    if (best.id !== this.activeViewId()) {
      this.activeViewId.set(best.id);
    }
  }

  private computeZoomedCoverRect(zoom: number, focusU: number, focusV: number): CoverRect {
    const w = this.lastCanvasW || 1000;
    const h = this.lastCanvasH || 460;
    const baseScale = Math.max(w / FRAME_W, h / FRAME_H);
    const dw = FRAME_W * baseScale * zoom;
    const dh = FRAME_H * baseScale * zoom;
    const idealDx = w * 0.5 - focusU * dw;
    const idealDy = h * 0.5 - focusV * dh;
    // Strictly clamp to viewport bounds so zooming NEVER reveals empty edges
    const dx = Math.min(0, Math.max(w - dw, idealDx));
    const dy = Math.min(0, Math.max(h - dh, idealDy));
    return { dx, dy, dw, dh };
  }

  private syncCanvasSize(): void {
    if (!this.canvasRef || !this.viewportRef) return;
    const host = this.viewportRef.nativeElement;
    const w = host.clientWidth || 1000;
    const h = host.clientHeight || 460;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const canvas = this.canvasRef.nativeElement;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    this.lastCanvasW = w;
    this.lastCanvasH = h;
    const rect = this.computeZoomedCoverRect(this.displayZoom, this.displayFocusU, this.displayFocusV);
    this.coverRect.set(rect);

    // Immediately repaint active frame after resize so sidebar collapse/expand never flashes black
    const bestIdx = this.findBestLoadedFrame(Math.max(0, Math.min(LAST_FRAME, Math.round(this.displayFrame))));
    const img = bestIdx !== -1 ? this.frames[bestIdx] : null;
    if (this.ctx && img) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
      this.ctx.drawImage(img, rect.dx, rect.dy, rect.dw, rect.dh);
      this.lastDrawnIdx = bestIdx;
    }
  }

  private preloadFramesProgressively(): void {
    const prioritySet = new Set<number>([72, 12, 48, 140, 178, 0, LAST_FRAME]);
    for (let i = 0; i < TOTAL_FRAMES; i += 10) prioritySet.add(i);

    const priorityQueue = Array.from(prioritySet);
    const backfillQueue: number[] = [];
    for (let i = 0; i < TOTAL_FRAMES; i++) {
      if (!prioritySet.has(i)) backfillQueue.push(i);
    }

    const loadOne = (idx: number): Promise<void> =>
      new Promise((resolve) => {
        if (this.destroyed || this.loadedFlags[idx]) {
          resolve();
          return;
        }
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          if (this.destroyed) {
            resolve();
            return;
          }
          this.frames[idx] = img;
          this.loadedFlags[idx] = true;
          this.zone.run(() => {
            this.loadedCount.update((n) => n + 1);
          });
          if (Math.round(this.displayFrame) === idx || this.lastDrawnIdx === -1) {
            this.lastDrawnIdx = -1;
          }
          resolve();
        };
        img.onerror = () => resolve();
        img.src = `drone-frames/frame_${String(idx).padStart(3, '0')}.webp`;
      });

    const runPool = async (indices: number[], concurrency: number): Promise<void> => {
      let cursor = 0;
      const worker = async () => {
        while (!this.destroyed && cursor < indices.length) {
          const next = indices[cursor++];
          await loadOne(next);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    };

    void runPool(priorityQueue, 6).then(() => runPool(backfillQueue, 6));
  }

  private findBestLoadedFrame(targetIdx: number): number {
    if (this.loadedFlags[targetIdx]) return targetIdx;
    for (let delta = 1; delta < TOTAL_FRAMES; delta++) {
      if (targetIdx - delta >= 0 && this.loadedFlags[targetIdx - delta]) return targetIdx - delta;
      if (targetIdx + delta < TOTAL_FRAMES && this.loadedFlags[targetIdx + delta]) return targetIdx + delta;
    }
    return -1;
  }

  private interpolateTrack(sensorId: string, frame: number): [number, number] {
    const keys = SENSOR_TRACKS[sensorId];
    if (!keys || keys.length === 0) return [50, 50];
    if (frame <= keys[0].frame) return [keys[0].u, keys[0].v];
    const last = keys[keys.length - 1];
    if (frame >= last.frame) return [last.u, last.v];

    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i];
      const b = keys[i + 1];
      if (frame >= a.frame && frame <= b.frame) {
        const t = (frame - a.frame) / Math.max(1, b.frame - a.frame);
        const s = t * t * (3 - 2 * t);
        return [a.u + (b.u - a.u) * s, a.v + (b.v - a.v) * s];
      }
    }
    return [last.u, last.v];
  }

  private animate(nowMs: number): void {
    this.rafId = requestAnimationFrame((t) => this.animate(t));
    if (!this.ctx || !this.canvasRef) return;

    // 1. Advance drone flight / tour / spring-damped scrub & cinema push-in zoom
    if (this.droneTour()) {
      this.targetFrame += this.tourDir * 0.24;
      if (this.targetFrame >= LAST_FRAME) {
        this.targetFrame = LAST_FRAME;
        this.tourDir = -1;
      } else if (this.targetFrame <= 0) {
        this.targetFrame = 0;
        this.tourDir = 1;
      }
      this.displayFrame += (this.targetFrame - this.displayFrame) * 0.18;
      this.displayZoom += (1.0 - this.displayZoom) * 0.12;
      this.displayFocusU += (0.5 - this.displayFocusU) * 0.12;
      this.displayFocusV += (0.5 - this.displayFocusV) * 0.12;
    } else if (this.flightActive) {
      const raw = Math.min(1, (nowMs - this.flightStartMs) / this.flightDurationMs);
      // Cubic ease-in-out for orbital sweep
      const ease = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
      this.displayFrame = this.flightFrom + (this.flightTo - this.flightFrom) * ease;

      // Subtle cinema breathe-out mid-orbit on long hops, followed by silky push-in arrival on target
      const longHop = Math.abs(this.flightTo - this.flightFrom) > 22;
      const baseZoom = this.flightFromZoom + (this.flightToZoom - this.flightFromZoom) * ease;
      const breatheDip = longHop ? -Math.sin(raw * Math.PI) * 0.045 : 0;
      this.displayZoom = Math.max(1.0, baseZoom + breatheDip);
      this.displayFocusU = this.flightFromU + (this.flightToU - this.flightFromU) * ease;
      this.displayFocusV = this.flightFromV + (this.flightToV - this.flightFromV) * ease;

      if (raw >= 1) {
        this.displayFrame = this.flightTo;
        this.displayZoom = this.flightToZoom;
        this.displayFocusU = this.flightToU;
        this.displayFocusV = this.flightToV;
        this.flightActive = false;
      }
    } else {
      const diff = this.targetFrame - this.displayFrame;
      this.displayFrame = Math.abs(diff) > 0.02 ? this.displayFrame + diff * 0.16 : this.targetFrame;

      const zDiff = this.targetZoom - this.displayZoom;
      this.displayZoom = Math.abs(zDiff) > 0.0005 ? this.displayZoom + zDiff * 0.14 : this.targetZoom;

      const uDiff = this.targetFocusU - this.displayFocusU;
      this.displayFocusU = Math.abs(uDiff) > 0.0005 ? this.displayFocusU + uDiff * 0.14 : this.targetFocusU;

      const vDiff = this.targetFocusV - this.displayFocusV;
      this.displayFocusV = Math.abs(vDiff) > 0.0005 ? this.displayFocusV + vDiff * 0.14 : this.targetFocusV;
    }

    const rect = this.computeZoomedCoverRect(this.displayZoom, this.displayFocusU, this.displayFocusV);

    // 2. Redraw HiDPI canvas whenever frame OR smooth camera push-in changes
    const desiredIdx = Math.max(0, Math.min(LAST_FRAME, Math.round(this.displayFrame)));
    const bestIdx = this.findBestLoadedFrame(desiredIdx);
    const cameraChanged =
      Math.abs(this.displayZoom - this.lastDrawnZoom) > 0.0004 ||
      Math.abs(this.displayFocusU - this.lastDrawnFocusU) > 0.0004 ||
      Math.abs(this.displayFocusV - this.lastDrawnFocusV) > 0.0004;

    if (bestIdx !== -1 && (bestIdx !== this.lastDrawnIdx || cameraChanged)) {
      const img = this.frames[bestIdx];
      if (img) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.ctx.imageSmoothingEnabled = true;
        this.ctx.imageSmoothingQuality = 'high';
        this.ctx.drawImage(img, rect.dx, rect.dy, rect.dw, rect.dh);
        this.lastDrawnIdx = bestIdx;
        this.lastDrawnZoom = this.displayZoom;
        this.lastDrawnFocusU = this.displayFocusU;
        this.lastDrawnFocusV = this.displayFocusV;
      }
    }

    // 3. Project motion- & zoom-tracked sensor coordinates & SVG rect (~30 Hz or every frame while zooming)
    this.uiSyncTick++;
    if (this.uiSyncTick % 2 === 0 || cameraChanged) {
      const w = this.lastCanvasW || 1000;
      const h = this.lastCanvasH || 460;
      const sensors = this.dam.sensorHealth();
      const viewId = this.activeViewId();
      const activeSensors = this.activeView().sensorIds;
      const selectedId = this.selectedSensor()?.id ?? null;
      const isOverviewOrTour = viewId === 'watershed' || this.droneTour() || this.isDragging;

      const pins: ScreenPin[] = [];
      for (const s of sensors) {
        const [u, v] = this.interpolateTrack(s.id, this.displayFrame);
        const anchorX = Math.round(rect.dx + (u / 100) * rect.dw);
        const anchorY = Math.round(rect.dy + (v / 100) * rect.dh);
        const inComp = activeSensors.includes(s.id);
        const shouldShow = isOverviewOrTour || inComp || s.id === selectedId;
        const onScreen = anchorX >= 14 && anchorX <= w - 14 && anchorY >= 14 && anchorY <= h - 14;

        let pinX = Math.max(66, Math.min(w - 66, anchorX));
        let pinY = Math.max(44, Math.min(h - 24, anchorY));
        if (pinX < 292 && pinY < 86) {
          pinY = 92;
        }

        pins.push({
          sensorId: s.id,
          label: this.checkpointLabel(s.id),
          reading: this.compactPinReading(s),
          status: s.status,
          anchorX,
          anchorY,
          pinX,
          pinY,
          visible: shouldShow && onScreen,
          inComponent: inComp,
        });
      }

      const vis = pins.filter((p) => p.visible);
      for (let i = 0; i < vis.length; i++) {
        for (let j = i + 1; j < vis.length; j++) {
          const a = vis[i];
          const b = vis[j];
          if (Math.abs(a.pinX - b.pinX) < 104 && Math.abs(a.pinY - b.pinY) < 30) {
            if (a.pinY <= b.pinY) {
              a.pinY = Math.max(44, a.pinY - 28);
            } else {
              b.pinY = Math.max(44, b.pinY - 28);
            }
          }
        }
      }

      this.zone.run(() => {
        this.coverRect.set(rect);
        this.orbitFrame.set(this.displayFrame);
        this.screenPins.set(pins);
      });
    }
  }
}
