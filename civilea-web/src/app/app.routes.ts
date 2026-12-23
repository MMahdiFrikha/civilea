import { Routes } from '@angular/router';
import { unsavedChangesGuard } from './core/guards/unsaved-changes.guard';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'overview' },
  {
    path: 'overview',
    loadComponent: () =>
      import('./features/overview/overview-page.component').then((m) => m.OverviewPageComponent),
    title: 'CIVILEA · Site Overview',
  },
  {
    path: 'analytics',
    loadComponent: () =>
      import('./features/analytics/analytics-page.component').then((m) => m.AnalyticsPageComponent),
    title: 'CIVILEA · Forecasts',
  },
  {
    path: 'history',
    loadComponent: () =>
      import('./features/history/history-page.component').then((m) => m.HistoryPageComponent),
    title: 'CIVILEA · Historical Dam Analytics',
  },
  {
    path: 'operations',
    loadComponent: () =>
      import('./features/operations/operations-page.component').then((m) => m.OperationsPageComponent),
    title: 'CIVILEA · Operations',
  },
  {
    path: 'pipeline',
    redirectTo: 'operations',
    pathMatch: 'full',
  },
  {
    path: 'actions',
    loadComponent: () =>
      import('./features/actions/actions-page.component').then((m) => m.ActionsPageComponent),
    title: 'CIVILEA · Operator Actions & Sluice Control',
  },
  {
    path: 'logs',
    loadComponent: () =>
      import('./features/logs/logs-page.component').then((m) => m.LogsPageComponent),
    canDeactivate: [unsavedChangesGuard],
    title: 'CIVILEA · Telemetry Logs & Replay',
  },
  { path: '**', redirectTo: 'overview' },
];
