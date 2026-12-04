import { defineStore } from 'pinia';
import { reactive, ref } from 'vue';
import { io, type Socket } from 'socket.io-client';
import type { AppNotification, MatchDTO, MatchUpdate, OddsUpdate, OutcomeDTO } from '@/api/types';
import { getAccessToken } from '@/api/client';
import { useNotifications } from './notifications';

/** Holds the latest odds / match state pushed over the socket. */
export const useLive = defineStore('live', () => {
  const outcomes = reactive(new Map<number, OddsUpdate>());
  const matches = reactive(new Map<number, MatchUpdate>());
  const connected = ref(false);
  let socket: Socket | null = null;

  function connect(): Socket {
    if (socket) return socket;
    // The token (if any) joins this connection to the user's private notification room.
    socket = io({ path: '/socket.io', transports: ['websocket', 'polling'], extraHeaders: { 'ngrok-skip-browser-warning': '1' }, auth: (cb) => cb({ token: getAccessToken() }) });
    // Online status: this tab counts while it's in the foreground.
    const sendActive = () => socket?.emit('presence:active', document.visibilityState === 'visible');
    socket.on('connect', () => {
      connected.value = true;
      sendActive();
    });
    document.addEventListener('visibilitychange', sendActive);
    socket.on('disconnect', () => (connected.value = false));
    socket.on('odds', (list: OddsUpdate[]) => {
      for (const u of list) outcomes.set(u.id, u);
    });
    socket.on('matches', (list: MatchUpdate[]) => {
      for (const u of list) matches.set(u.id, u);
    });
    socket.on('notification', (n: AppNotification) => useNotifications().receive(n));
    return socket;
  }

  /** Reconnects so the server re-reads the (new or cleared) access token. */
  function reauth() {
    if (!socket) return;
    socket.disconnect();
    socket.connect();
  }

  function outcome<T extends Pick<OutcomeDTO, 'id' | 'odds' | 'status'>>(o: T): T {
    const l = outcomes.get(o.id);
    return l ? { ...o, odds: l.odds, status: l.status } : o;
  }

  function match<T extends Pick<MatchDTO, 'id' | 'status' | 'minute' | 'homeScore' | 'awayScore' | 'suspended'>>(m: T): T {
    const l = matches.get(m.id);
    return l ? { ...m, ...l } : m;
  }

  function setOdds(id: number, odds: number) {
    const prev = outcomes.get(id);
    outcomes.set(id, { id, odds, status: prev?.status ?? 'active' });
  }

  return { outcomes, matches, connected, connect, reauth, outcome, match, setOdds, socket: () => socket };
});
