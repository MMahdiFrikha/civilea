import { Pipe, PipeTransform } from '@angular/core';
import { FogClass } from '../../core/models/dam.model';

@Pipe({
  name: 'fogClassLabel',
  standalone: true,
})
export class FogClassLabelPipe implements PipeTransform {
  transform(value: FogClass, compact = false): string {
    switch (value) {
      case 0:
        return compact ? 'Safe' : 'Class 0 · Safe';
      case 1:
        return compact ? 'Warning' : 'Class 1 · Warning';
      case 2:
        return compact ? 'Danger' : 'Class 2 · Critical Surge';
      case 3:
        return compact ? 'Fault' : 'Class 3 · Hardware Fault';
    }
  }
}
