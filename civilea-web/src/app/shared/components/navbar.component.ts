import { DatePipe } from '@angular/common';
import { Component, EventEmitter, Output, inject, input, signal } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { MqttAlertEvent } from '../../core/models/dam.model';
import { DamStateService } from '../../core/services/dam-state.service';
import { ThemeService } from '../../core/services/theme.service';
import { RiskBadgeDirective } from '../directives/risk-badge.directive';
import { FogClassLabelPipe } from '../pipes/fog-class-label.pipe';

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [DatePipe, RouterLink, RouterLinkActive, RiskBadgeDirective, FogClassLabelPipe],
  template: `
    <!-- Top Compact 48px Bar -->
    <header
      class="sticky top-0 z-30 flex h-12 items-center justify-between gap-3 border-b px-4 sm:px-6"
      style="background-color: var(--bg-surface); border-color: var(--border-subtle);"
    >
      <div class="flex min-w-0 items-center gap-3">
        <!-- Classic Left Sidebar Collapse / Expand Toggle Button (Desktop) -->
        <button
          type="button"
          (click)="toggleSidebar.emit()"
          class="hidden h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors hover:bg-black/[0.03] lg:flex"
          style="background-color: var(--bg-surface); border-color: var(--border-subtle); color: var(--text-secondary);"
          [attr.aria-label]="sidebarCollapsed() ? 'Expand sidebar' : 'Collapse sidebar'"
          [title]="sidebarCollapsed() ? 'Expand sidebar' : 'Collapse sidebar'"
        >
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="9" y1="4" x2="9" y2="20" />
            @if (sidebarCollapsed()) {
              <polyline points="13 10 15 12 13 14" />
            } @else {
              <polyline points="15 10 13 12 15 14" />
            }
          </svg>
        </button>

        <!-- Mobile Bespoke Brand Mark -->
        <a routerLink="/overview" class="flex items-center gap-2 no-underline lg:hidden">
          <svg class="h-6 w-6 shrink-0" viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <rect width="36" height="36" rx="8" fill="#006B8F" />
            <path d="M5.5 17.5C8 16.3 10.5 18.7 13 17.5" stroke="#9CE5FA" stroke-width="1.7" stroke-linecap="round" />
            <path d="M12.5 10.5H25.5C27.2 10.5 28.5 11.4 29.5 13L30.5 26H11.5L12.5 10.5Z" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round" />
            <path d="M16.5 10.8L14.8 25.8M21 10.8L20.5 25.8M25.5 11L26.5 25.8" stroke="#FFFFFF" stroke-width="1.75" stroke-linecap="round" />
          </svg>
          <span class="text-xs font-bold tracking-wider" style="color: var(--text-primary);">CIVILEA</span>
        </a>

        <div class="hidden min-w-0 items-center gap-2 text-xs sm:flex">
          <span class="truncate font-semibold" style="color: var(--text-primary);">
            Barrage Beni M'Tir
          </span>
          <span style="color: var(--border-strong);">·</span>
          <span class="truncate" style="color: var(--text-muted);">
            Jendouba, Tunisia
          </span>
        </div>

        <!-- Mode Toggle Segmented Switch -->
        <div
          class="flex items-center rounded-md border p-0.5 text-xs"
          style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle);"
        >
          <button
            type="button"
            (click)="dam.setDataMode('live')"
            class="cursor-pointer rounded px-2.5 py-0.5 font-medium transition-colors"
            [style.backgroundColor]="dam.dataMode() === 'live' ? 'var(--accent-primary)' : 'transparent'"
            [style.color]="dam.dataMode() === 'live' ? '#FFFFFF' : 'var(--text-secondary)'"
          >
            Live
          </button>
          <button
            type="button"
            (click)="dam.setDataMode('mock')"
            class="cursor-pointer rounded px-2.5 py-0.5 font-medium transition-colors"
            [style.backgroundColor]="dam.dataMode() === 'mock' ? 'var(--rail-bg)' : 'transparent'"
            [style.color]="dam.dataMode() === 'mock' ? '#FFFFFF' : 'var(--text-secondary)'"
          >
            24h Replay
          </button>
        </div>
      </div>

      <!-- Right Status, Notifications & Controls -->
      <div class="flex items-center gap-2">
        @if (dam.weatherOverride().enabled) {
          <span
            class="hidden rounded-full border px-2.5 py-0.5 text-[11px] font-semibold md:inline-flex"
            style="background-color: var(--accent-grenadine-soft); border-color: var(--accent-grenadine); color: var(--accent-grenadine);"
          >
            Storm Test · {{ dam.weatherOverride().precipNext6hMm }} mm
          </span>
        }

        <a
          routerLink="/operations"
          class="hidden items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs tabular-nums no-underline md:inline-flex"
          style="background-color: var(--bg-surface-alt); border-color: var(--border-subtle); color: var(--text-primary);"
          title="System Health"
        >
          <span
            class="h-2 w-2 rounded-full"
            [style.backgroundColor]="dam.operationalSummary().fault > 0 || dam.operationalSummary().offline > 0 ? 'var(--accent-grenadine)' : 'var(--accent-olive)'"
          ></span>
          {{ dam.operationalSummary().operational }}/{{ dam.operationalSummary().total }} OK
        </a>

        <span class="civ-badge" [appRiskBadge]="dam.telemetry().fogClass">
          <span class="h-1.5 w-1.5 rounded-full bg-current"></span>
          {{ dam.telemetry().fogClass | fogClassLabel: true }}
        </span>

        <button
          type="button"
          (click)="dam.fetchLiveDashboard(false)"
          class="hidden h-7 cursor-pointer items-center rounded-md border px-2.5 text-xs sm:inline-flex"
          style="background-color: var(--bg-surface); border-color: var(--border-subtle); color: var(--text-secondary);"
          title="Refresh live readings"
        >
          {{ dam.isSyncingLive() ? 'Syncing...' : 'Refresh' }}
        </button>

        <!-- Notification Bell with Red Unread Count Badge -->
        <div class="relative">
          <button
            type="button"
            (click)="toggleNotifications()"
            class="relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border transition-colors hover:bg-black/[0.03]"
            style="background-color: var(--bg-surface); border-color: var(--border-subtle); color: var(--text-primary);"
            aria-label="Notifications"
            title="Station notifications"
          >
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
            @if (dam.unreadAlertCount() > 0) {
              <span
                class="absolute -top-1.5 -right-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none text-white tabular-nums"
                style="background-color: #DC2626;"
              >
                {{ dam.unreadAlertCount() > 9 ? '9+' : dam.unreadAlertCount() }}
              </span>
            }
          </button>

          <!-- Notifications Popover Dropdown -->
          @if (notifOpen()) {
            <div class="fixed inset-0 z-40" (click)="notifOpen.set(false)"></div>
            <div
              class="absolute top-9 right-0 z-50 w-80 overflow-hidden rounded-md border sm:w-96"
              style="background-color: var(--bg-surface); border-color: var(--border-strong); box-shadow: 0 10px 28px rgba(15, 24, 28, 0.14);"
            >
              <div
                class="flex items-center justify-between border-b px-3.5 py-2.5"
                style="border-color: var(--border-subtle); background-color: var(--bg-surface-alt);"
              >
                <div class="flex items-center gap-2">
                  <span class="text-xs font-semibold" style="color: var(--text-primary);">Notifications</span>
                  @if (dam.unreadAlertCount() > 0) {
                    <span
                      class="rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums"
                      style="background-color: #DC2626;"
                    >
                      {{ dam.unreadAlertCount() }} unread
                    </span>
                  }
                </div>
                @if (dam.unreadAlertCount() > 0) {
                  <button
                    type="button"
                    (click)="dam.markAllAlertsRead()"
                    class="cursor-pointer text-[11px] font-semibold hover:underline"
                    style="color: var(--accent-primary);"
                  >
                    Mark all read
                  </button>
                }
              </div>

              <div class="max-h-80 divide-y overflow-y-auto" style="border-color: var(--border-subtle);">
                @for (evt of dam.alerts().slice(0, 8); track evt.id) {
                  <button
                    type="button"
                    (click)="openAlert(evt)"
                    class="flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-black/[0.02]"
                    [style.backgroundColor]="!dam.isAlertRead(evt.id) ? 'var(--accent-primary-soft)' : 'transparent'"
                  >
                    <span
                      class="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                      [style.backgroundColor]="!dam.isAlertRead(evt.id) ? '#DC2626' : 'transparent'"
                    ></span>
                    <div class="min-w-0 flex-1">
                      <div class="flex items-center justify-between gap-2">
                        <span class="civ-badge" [appRiskBadge]="evt.fogClass">
                          {{ evt.fogClass | fogClassLabel: true }}
                        </span>
                        <span class="text-[11px] tabular-nums" style="color: var(--text-muted);">
                          {{ evt.timestamp | date: 'HH:mm' }}
                        </span>
                      </div>
                      <p class="mt-1 text-xs leading-snug" [class.font-semibold]="!dam.isAlertRead(evt.id)" style="color: var(--text-primary);">
                        {{ evt.message }}
                      </p>
                    </div>
                  </button>
                } @empty {
                  <div class="px-4 py-8 text-center text-xs" style="color: var(--text-muted);">
                    No station notifications yet.
                  </div>
                }
              </div>

              <div class="border-t px-3.5 py-2 text-right" style="border-color: var(--border-subtle); background-color: var(--bg-surface-alt);">
                <a
                  routerLink="/logs"
                  (click)="notifOpen.set(false)"
                  class="text-xs font-semibold no-underline hover:underline"
                  style="color: var(--accent-primary);"
                >
                  Open Station Log →
                </a>
              </div>
            </div>
          }
        </div>

        <button
          type="button"
          (click)="theme.toggle()"
          class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border transition-colors"
          style="background-color: var(--bg-surface); border-color: var(--border-subtle); color: var(--text-primary);"
          [attr.aria-label]="theme.mode() === 'light' ? 'Switch to dark mode' : 'Switch to bright mode'"
          [attr.title]="theme.mode() === 'light' ? 'Dark mode' : 'Bright mode'"
        >
          @if (theme.mode() === 'light') {
            <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          } @else {
            <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="5" />
              <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
            </svg>
          }
        </button>
      </div>
    </header>

    <!-- Compact Mobile Navigation Strip -->
    <nav
      class="flex items-center gap-1 overflow-x-auto border-b px-3 py-1.5 lg:hidden"
      style="background-color: var(--rail-bg); border-color: var(--rail-border);"
      aria-label="Mobile navigation"
    >
      @for (item of navItems; track item.path) {
        <a
          [routerLink]="item.path"
          routerLinkActive="civ-mobile-active"
          class="shrink-0 rounded-md px-2.5 py-1 text-xs font-medium no-underline"
          style="color: var(--rail-fg);"
        >
          {{ item.shortLabel }}
        </a>
      }
    </nav>
  `,
  styles: [
    `
      .civ-mobile-active {
        background-color: var(--accent-primary) !important;
        color: #ffffff !important;
      }
    `,
  ],
})
export class NavbarComponent {
  readonly dam = inject(DamStateService);
  readonly theme = inject(ThemeService);

  readonly sidebarCollapsed = input<boolean>(false);
  @Output() toggleSidebar = new EventEmitter<void>();

  readonly notifOpen = signal(false);

  readonly navItems = [
    { path: '/overview', shortLabel: 'Overview' },
    { path: '/analytics', shortLabel: 'Forecasts' },
    { path: '/history', shortLabel: 'History' },
    { path: '/operations', shortLabel: 'Operations' },
    { path: '/actions', shortLabel: 'Actions' },
    { path: '/logs', shortLabel: 'Logs' },
  ];

  toggleNotifications(): void {
    this.notifOpen.update((v) => !v);
  }

  openAlert(evt: MqttAlertEvent): void {
    this.dam.markAlertRead(evt.id);
  }
}
