import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig).catch(reportFatal);

/**
 * Show a failed bootstrap instead of leaving an empty window.
 *
 * Inside the desktop shell there is no address bar and no obvious devtools, so
 * a swallowed startup error looks exactly like a hung app. Printing it into
 * the page turns ten minutes of guessing into one glance.
 */
function reportFatal(error: unknown): void {
  console.error(error);

  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? (error.stack ?? '') : '';

  const panel = document.createElement('div');
  panel.setAttribute(
    'style',
    [
      'position:fixed',
      'inset:0',
      'z-index:9999',
      'padding:32px',
      'overflow:auto',
      'background:#0f1116',
      'color:#e6e9ef',
      "font-family:'Segoe UI',system-ui,sans-serif",
      'font-size:13px',
    ].join(';'),
  );

  const title = document.createElement('h1');
  title.textContent = 'GitIDE failed to start';
  title.setAttribute('style', 'margin:0 0 8px;font-size:20px;color:#f87171');

  const summary = document.createElement('p');
  summary.textContent = message;
  summary.setAttribute('style', 'margin:0 0 16px;color:#a9b1c1');

  const details = document.createElement('pre');
  details.textContent = stack;
  details.setAttribute(
    'style',
    [
      'margin:0',
      'padding:12px',
      'background:#161920',
      'border:1px solid #272c37',
      'border-radius:6px',
      "font-family:'Cascadia Code',Consolas,monospace",
      'font-size:11px',
      'white-space:pre-wrap',
      'overflow-wrap:anywhere',
      'color:#a9b1c1',
    ].join(';'),
  );

  panel.append(title, summary, details);
  document.body.append(panel);
}
