import { type EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { IpcTransport, isTauri } from './ipc-transport';
import { MockTransport } from './mock/mock-transport';
import { TauriTransport } from './tauri-transport';

export interface IpcOptions {
  /** Force the fake backend even inside Tauri, for demos and screenshots. */
  readonly forceMock?: boolean;
}

/**
 * Wire the transport: the real one inside Tauri, the fake one in a plain
 * browser. Serving the app with `nx serve` therefore works with no Rust build.
 */
export function provideIpc(options: IpcOptions = {}): EnvironmentProviders {
  const useMock = options.forceMock === true || !isTauri();
  return makeEnvironmentProviders([
    useMock
      ? [MockTransport, { provide: IpcTransport, useExisting: MockTransport }]
      : [TauriTransport, { provide: IpcTransport, useExisting: TauriTransport }],
  ]);
}
