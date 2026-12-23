import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DamStateService } from './core/services/dam-state.service';
import { LoadingService } from './core/services/loading.service';
import { ThemeService } from './core/services/theme.service';
import { ConfirmDialogComponent } from './shared/components/confirm-dialog.component';
import { McpCopilotComponent } from './shared/components/mcp-copilot.component';
import { NavbarComponent } from './shared/components/navbar.component';
import { ToastContainerComponent } from './shared/components/toast-container.component';

type NavIconId = 'overview' | 'forecasts' | 'history' | 'operations' | 'actions' | 'logs';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    NavbarComponent,
    McpCopilotComponent,
    ToastContainerComponent,
    ConfirmDialogComponent,
  ],
  template: `
    <div class="flex min-h-screen w-full" style="background-color: var(--bg-canvas);">
      @if (loading.isLoading()) {
        <div class="fixed top-0 right-0 left-0 z-50 h-0.5 animate-pulse" style="background-color: var(--accent-primary);"></div>
      }

      <!-- Collapsible Architectural Left Navigation Sidebar (Desktop) -->
      <aside
        class="sticky top-0 hidden h-screen shrink-0 flex-col justify-between border-r transition-[width] duration-200 ease-out lg:flex"
        [class.w-56]="!sidebarCollapsed()"
        [class.w-16]="sidebarCollapsed()"
        style="background-color: var(--rail-bg); border-color: var(--rail-border); color: var(--rail-fg);"
      >
        <div>
          <!-- Bespoke CIVILEA Architectural Dam Brand Block -->
          <a
            routerLink="/overview"
            class="flex h-12 items-center border-b no-underline"
            [class.justify-center]="sidebarCollapsed()"
            [class.px-2]="sidebarCollapsed()"
            [class.gap-2.5]="!sidebarCollapsed()"
            [class.px-4]="!sidebarCollapsed()"
            style="border-color: var(--rail-border);"
            title="CIVILEA · Barrage Beni M'Tir"
          >
            <svg class="h-7 w-7 shrink-0" viewBox="0 0 36 36" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="civLogoGrad" x1="4" y1="3" x2="32" y2="33" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#0E7EA3" />
                  <stop offset="100%" stop-color="#00526E" />
                </linearGradient>
              </defs>
              <rect width="36" height="36" rx="8" fill="url(#civLogoGrad)" />
              <path d="M5.5 17.5C8 16.3 10.5 18.7 13 17.5" stroke="#9CE5FA" stroke-width="1.7" stroke-linecap="round" />
              <path d="M5.5 21.5C8 20.3 10.5 22.7 13 21.5" stroke="#9CE5FA" stroke-width="1.4" stroke-linecap="round" opacity="0.8" />
              <path d="M12.5 10.5H25.5C27.2 10.5 28.5 11.4 29.5 13L30.5 26H11.5L12.5 10.5Z" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round" />
              <path d="M16.5 10.8L14.8 25.8M21 10.8L20.5 25.8M25.5 11L26.5 25.8" stroke="#FFFFFF" stroke-width="1.75" stroke-linecap="round" />
              <path d="M12 10.5H26" stroke="#9CE5FA" stroke-width="1.9" stroke-linecap="round" />
            </svg>
            @if (!sidebarCollapsed()) {
              <div class="min-w-0 leading-none">
                <div class="text-sm font-bold tracking-wider text-white">CIVILEA</div>
                <div class="mt-0.5 text-[10.5px] opacity-65">Dam Monitoring</div>
              </div>
            }
          </a>

          <!-- Primary Navigation -->
          <nav class="space-y-1 p-2.5" aria-label="Primary navigation">
            @if (!sidebarCollapsed()) {
              <div class="px-2.5 pt-2 pb-1.5 text-[11px] font-semibold tracking-wider uppercase opacity-50">
                Monitoring
              </div>
            }
            @for (item of navItems; track item.path) {
              <a
                [routerLink]="item.path"
                routerLinkActive="civ-rail-active"
                class="flex items-center rounded-md py-2 text-[13px] font-medium no-underline transition-colors hover:bg-white/6"
                [class.justify-center]="sidebarCollapsed()"
                [class.px-0]="sidebarCollapsed()"
                [class.justify-between]="!sidebarCollapsed()"
                [class.px-3]="!sidebarCollapsed()"
                style="color: var(--rail-fg);"
                [title]="item.label"
              >
                <span class="flex items-center gap-2.5">
                  @switch (item.icon) {
                    @case ('overview') {
                      <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="3" y="3" width="7" height="7" rx="1" />
                        <rect x="14" y="3" width="7" height="7" rx="1" />
                        <rect x="3" y="14" width="7" height="7" rx="1" />
                        <rect x="14" y="14" width="7" height="7" rx="1" />
                      </svg>
                    }
                    @case ('forecasts') {
                      <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 17l6-6 4 4 8-8" />
                        <path d="M17 7h4v4" />
                      </svg>
                    }
                    @case ('history') {
                      <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21.21 15.89A10 10 0 1 1 8 2.83" />
                        <path d="M22 12A10 10 0 0 0 12 2v10z" />
                      </svg>
                    }
                    @case ('operations') {
                      <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M22 12h-4l-3 8-4-16-3 8H2" />
                      </svg>
                    }
                    @case ('actions') {
                      <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 3v18" />
                        <path d="M5 9h14" />
                        <path d="M5 15h14" />
                      </svg>
                    }
                    @case ('logs') {
                      <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                        <line x1="8" y1="13" x2="16" y2="13" />
                        <line x1="8" y1="17" x2="13" y2="17" />
                      </svg>
                    }
                  }
                  @if (!sidebarCollapsed()) {
                    <span class="truncate">{{ item.label }}</span>
                  }
                </span>

                @if (!sidebarCollapsed() && item.path === '/operations') {
                  <span
                    class="rounded-full px-2 py-0.5 text-[11px] tabular-nums"
                    [style.backgroundColor]="dam.operationalSummary().fault > 0 || dam.operationalSummary().offline > 0 ? 'rgba(184,74,27,0.35)' : 'rgba(91,110,99,0.35)'"
                    style="color: #FFFFFF;"
                  >
                    {{ dam.operationalSummary().operational }}/{{ dam.operationalSummary().total }}
                  </span>
                }
              </a>
            }
          </nav>
        </div>

        <!-- Clean Minimal Site Status Footer -->
        <div
          class="border-t py-3 text-xs"
          [class.px-4]="!sidebarCollapsed()"
          [class.flex]="sidebarCollapsed()"
          [class.justify-center]="sidebarCollapsed()"
          style="border-color: var(--rail-border);"
          [title]="sidebarCollapsed() ? 'Barrage Beni M\\'Tir · Jendouba, Tunisia' : ''"
        >
          @if (!sidebarCollapsed()) {
            <div class="flex items-center gap-2 text-white">
              <span
                class="h-2 w-2 shrink-0 rounded-full"
                [style.backgroundColor]="dam.backendHealth().reachable ? '#84A592' : '#E0784D'"
              ></span>
              <span class="truncate font-medium">Barrage Beni M'Tir</span>
            </div>
            <div class="mt-0.5 pl-4 text-[11px] opacity-60">Jendouba, Tunisia</div>
          } @else {
            <span
              class="h-2.5 w-2.5 rounded-full"
              [style.backgroundColor]="dam.backendHealth().reachable ? '#84A592' : '#E0784D'"
            ></span>
          }
        </div>
      </aside>

      <!-- Main Workspace Column -->
      <div class="flex min-w-0 flex-1 flex-col">
        <app-navbar class="sticky top-0 z-30 block" [sidebarCollapsed]="sidebarCollapsed()" (toggleSidebar)="toggleSidebar()" />

        <main class="mx-auto w-full max-w-[1440px] flex-1 px-4 pt-5 pb-20 sm:px-6">
          <router-outlet />
        </main>

        <footer
          class="flex flex-wrap items-center justify-between gap-2 border-t px-6 py-3 text-xs"
          style="border-color: var(--border-subtle); color: var(--text-muted);"
        >
          <span>CIVILEA · Barrage Beni M'Tir, Jendouba, Tunisia</span>
          <span>Dam Safety &amp; Hydrological Decision Support</span>
        </footer>
      </div>

      <!-- Persistent Floating Dam Assistant -->
      <app-mcp-copilot />

      <app-toast-container />
      <app-confirm-dialog />
    </div>
  `,
  styles: [
    `
      .civ-rail-active {
        background-color: var(--accent-primary) !important;
        color: #ffffff !important;
        font-weight: 600;
      }
    `,
  ],
})
export class AppComponent {
  readonly loading = inject(LoadingService);
  readonly dam = inject(DamStateService);
  readonly _theme = inject(ThemeService);

  readonly sidebarCollapsed = signal<boolean>(this.readInitialCollapsed());

  readonly navItems: { path: string; icon: NavIconId; label: string }[] = [
    { path: '/overview', icon: 'overview', label: 'Site Overview' },
    { path: '/analytics', icon: 'forecasts', label: 'Forecasts' },
    { path: '/history', icon: 'history', label: 'Historical Analytics' },
    { path: '/operations', icon: 'operations', label: 'Operations' },
    { path: '/actions', icon: 'actions', label: 'Operator Actions' },
    { path: '/logs', icon: 'logs', label: 'Logs & Replay' },
  ];

  toggleSidebar(): void {
    this.sidebarCollapsed.update((v) => {
      const next = !v;
      try {
        localStorage.setItem('civilea-sidebar-collapsed', next ? '1' : '0');
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  }

  private readInitialCollapsed(): boolean {
    try {
      return localStorage.getItem('civilea-sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  }
}
