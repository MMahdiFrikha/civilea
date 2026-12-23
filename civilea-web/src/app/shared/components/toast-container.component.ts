import { Component, inject } from '@angular/core';
import { ToastService } from '../../core/services/toast.service';

@Component({
  selector: 'app-toast-container',
  standalone: true,
  template: `
    <div class="fixed top-14 right-5 z-50 flex max-w-sm flex-col gap-2" aria-live="polite">
      @for (toast of toastService.toasts(); track toast.id) {
        <div
          class="civ-card flex items-start justify-between gap-3 px-4 py-3 text-sm"
          style="border-left: 4px solid;"
          [style.borderLeftColor]="
            toast.kind === 'error'
              ? 'var(--accent-grenadine)'
              : toast.kind === 'warning'
                ? 'var(--accent-olive)'
                : 'var(--accent-primary)'
          "
        >
          <span style="color: var(--text-primary);">{{ toast.message }}</span>
          <button
            type="button"
            (click)="toastService.dismiss(toast.id)"
            class="text-xs font-bold opacity-60 hover:opacity-100"
            style="color: var(--text-secondary);"
          >
            ✕
          </button>
        </div>
      }
    </div>
  `,
})
export class ToastContainerComponent {
  readonly toastService = inject(ToastService);
}
