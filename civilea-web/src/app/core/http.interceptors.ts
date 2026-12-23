import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, finalize, throwError } from 'rxjs';
import { LoadingService } from './services/loading.service';
import { ToastService } from './services/toast.service';

export const civileaHttpInterceptor: HttpInterceptorFn = (req, next) => {
  const loading = inject(LoadingService);
  const toast = inject(ToastService);

  loading.start();
  return next(req).pipe(
    catchError((err) => {
      // Silently allow fallback when json-server isn't started yet
      if (req.url.startsWith('/api/')) {
        return throwError(() => err);
      }
      toast.show('Network request failed — displaying local telemetry cache.', 'warning');
      return throwError(() => err);
    }),
    finalize(() => loading.stop()),
  );
};
