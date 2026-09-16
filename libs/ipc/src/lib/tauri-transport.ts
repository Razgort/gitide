import { Service } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  CommandArgs,
  CommandName,
  CommandResult,
  EventName,
  EventPayload,
} from './contracts/commands';
import { GitError } from './git-error';
import { IpcTransport, type Unlisten } from './ipc-transport';

/** The real transport: Tauri commands and events. */
@Service({ autoProvided: false })
export class TauriTransport extends IpcTransport {
  async invoke<K extends CommandName>(
    command: K,
    args: CommandArgs<K>,
  ): Promise<CommandResult<K>> {
    try {
      return await invoke<CommandResult<K>>(command, args);
    } catch (thrown) {
      // Tauri rejects with the serialized `Err` payload, which is a structured
      // GitError rather than an Error instance.
      throw GitError.from(thrown);
    }
  }

  async listen<E extends EventName>(
    event: E,
    handler: (payload: EventPayload<E>) => void,
  ): Promise<Unlisten> {
    return listen<EventPayload<E>>(event, (e) => handler(e.payload));
  }
}
