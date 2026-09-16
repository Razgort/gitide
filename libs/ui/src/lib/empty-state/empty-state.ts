import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Placeholder shown where a list or panel has nothing to display. */
@Component({
  selector: 'gi-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="title">{{ title() }}</p>
    @if (hint(); as text) {
      <p class="hint">{{ text }}</p>
    }
    <ng-content />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: var(--space-2);
      padding: var(--space-6) var(--space-4);
      text-align: center;
      color: var(--fg-2);
    }

    .title {
      margin: 0;
      font-size: var(--text-md);
      color: var(--fg-1);
    }

    .hint {
      margin: 0;
      font-size: var(--text-sm);
      max-width: 42ch;
      line-height: 1.5;
    }
  `,
})
export class EmptyState {
  readonly title = input.required<string>();
  readonly hint = input<string | null>(null);
}
