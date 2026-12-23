import { Component, inject } from '@angular/core';
import { ConfirmService } from '../../core/services/confirm.service';

@Component({
  selector: 'app-confirm-dialog',
  standalone: true,
  template: `
    @if (confirm.active(); as req) {
      <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs">
        <div class="civ-card w-full max-w-md p-6">
          <h3 class="text-lg font-bold" style="color: var(--text-primary);">{{ req.title }}</h3>
          <p class="mt-2 text-sm leading-relaxed" style="color: var(--text-secondary);">
            {{ req.message }}
          </p>
          <div class="mt-6 flex justify-end gap-3">
            <button type="button" class="civ-btn-secondary text-sm" (click)="confirm.respond(false)">
              {{ req.cancelLabel ?? 'Cancel' }}
            </button>
            <button type="button" class="civ-btn-primary text-sm" (click)="confirm.respond(true)">
              {{ req.confirmLabel ?? 'Confirm' }}
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class ConfirmDialogComponent {
  readonly confirm = inject(ConfirmService);
}
