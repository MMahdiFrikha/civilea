import { inject } from '@angular/core';
import { CanDeactivateFn } from '@angular/router';
import { ConfirmService } from '../services/confirm.service';

export interface HasUnsavedChanges {
  hasUnsavedChanges(): boolean;
}

export const unsavedChangesGuard: CanDeactivateFn<HasUnsavedChanges> = async (component) => {
  if (!component || !component.hasUnsavedChanges()) {
    return true;
  }
  const confirm = inject(ConfirmService);
  return confirm.ask({
    title: 'Unsaved threshold changes',
    message: 'You have modified station alert thresholds that are not saved yet. Leave without saving?',
    confirmLabel: 'Leave page',
    cancelLabel: 'Stay & save',
  });
};
