import { Directive, HostBinding, input } from '@angular/core';
import { FogClass } from '../../core/models/dam.model';

@Directive({
  selector: '[appRiskBadge]',
  standalone: true,
})
export class RiskBadgeDirective {
  readonly appRiskBadge = input.required<FogClass>();

  @HostBinding('style.backgroundColor')
  get bgColor(): string {
    return `var(--risk-${this.appRiskBadge()}-bg)`;
  }

  @HostBinding('style.color')
  get textColor(): string {
    return `var(--risk-${this.appRiskBadge()}-fg)`;
  }
}
