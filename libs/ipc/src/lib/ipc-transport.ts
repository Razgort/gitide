import { inject, InjectionToken } from '@angular/core';
import type {
  CommandArgs,
  CommandName,
  CommandResult,
  EventName,
  EventPayload,
} from './contracts/commands';

/** Removes a previously registered event listener. */
export type Unlisten = () => void;

/**
 * The seam between the app and Tauri.
 *
 * Everything the UI does goes through this interface, so the whole app runs
 * unchanged in a plain browser against a fake backend. That is what makes the
 * frontend testable and lets it be built before the Rust side lands.
 */
export abstract class IpcTransport {
  abstract invoke<K extends CommandName>(
    command: K,
    args: CommandArgs<K>,
  ): Promise<CommandResult<K>>;

  abstract listen<E extends EventName>(
    event: E,
    handler: (payload: EventPayload<E>) => void,
  ): Promise<Unlisten>;
}

/** True when running inside the Tauri shell rather than a plain browser. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const IPC_MOCK_ENABLED = new InjectionToken<boolean>('IPC_MOCK_ENABLED', {
  providedIn: 'root',
  factory: () => !isTauri(),
});

export function injectIpc(): IpcTransport {
  return inject(IpcTransport);
}
