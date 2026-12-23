import { Injectable, signal } from '@angular/core';

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  resolve: (accepted: boolean) => void;
}

@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly active = signal<ConfirmRequest | null>(null);

  ask(options: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
    return new Promise((resolve) => {
      this.active.set({ ...options, resolve });
    });
  }

  respond(accepted: boolean): void {
    const current = this.active();
    if (current) {
      current.resolve(accepted);
      this.active.set(null);
    }
  }
}
