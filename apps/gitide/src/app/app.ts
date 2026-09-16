import { ChangeDetectionStrategy, Component } from '@angular/core';
import { AppShell } from '@gitide/feature-shell';

@Component({
  selector: 'gi-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppShell],
  template: '<gi-app-shell />',
})
export class App {}
