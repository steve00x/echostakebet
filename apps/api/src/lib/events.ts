import { EventEmitter } from 'node:events';
import type { CrashStateDTO, MatchUpdate, OddsUpdate } from '../../../../packages/shared/types.ts';

export interface BusEvents {
  odds: OddsUpdate[];
  matches: MatchUpdate[];
  'crash:state': CrashStateDTO;
  'crash:players': unknown[];
  /** A withdrawal was paid; the EchoStake SMS follows it (db tells test apps apart). */
  'withdrawal:paid': { db: object; paymentId: number };
  /** Admin alert texts (sent only when admin SMS alerts are on). */
  'admin:sms': { db: object; phones: string[]; text: string };
  /** A chat message (new, deleted) for these members' private rooms. */
  chat: { userIds: number[]; event: 'chat:message' | 'chat:deleted' | 'chat:read' | 'chat:edited' | 'chat:reaction'; payload: unknown };
  /** Voice calls: ringing, answered, ended (to the players' private rooms). */
  call: { userIds: number[]; event: 'call:incoming' | 'call:answered' | 'call:ended'; payload: unknown };
  /** Group calls: ringing, who's in it, ended. */
  gcall: { userIds: number[]; event: 'gcall:incoming' | 'gcall:update' | 'gcall:ended'; payload: unknown };
  /** Pool matches: updates for the players' private rooms. */
  pool: { userIds: number[]; event: string; payload: unknown };
  notify: { userId: number; event: string | null; notification: { id: number; kind: string; title: string; body: string; link: string | null; read: boolean; createdAt: number } };
}

class Bus extends EventEmitter {
  publish<K extends keyof BusEvents>(event: K, payload: BusEvents[K]): void {
    this.emit(event, payload);
  }
}

/** In-process event bus; the socket layer forwards these to browsers. */
export const bus = new Bus();
bus.setMaxListeners(50);
