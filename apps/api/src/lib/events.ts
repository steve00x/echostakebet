import { EventEmitter } from 'node:events';
import type { CrashStateDTO, MatchUpdate, OddsUpdate } from '../../../../packages/shared/types.ts';

export interface BusEvents {
  odds: OddsUpdate[];
  matches: MatchUpdate[];
  'crash:state': CrashStateDTO;
  'crash:players': unknown[];
  notify: { userId: number; notification: unknown };
}

class Bus extends EventEmitter {
  publish<K extends keyof BusEvents>(event: K, payload: BusEvents[K]): void {
    this.emit(event, payload);
  }
}

/** In-process event bus; the socket layer forwards these to browsers. */
export const bus = new Bus();
bus.setMaxListeners(50);
