// Online status of the players on screen. Components say which players they show
// (usePresenceOf); the store asks the server for all of them together, then again
// every 30 s while any are shown and the app is in the foreground.
// The server only answers for people you know, and only if both of you share it.
import { defineStore } from 'pinia';
import { onBeforeUnmount, reactive, watch } from 'vue';
import { get } from '@/api/client';
import { useAuth } from './auth';
import { t } from '@/i18n';

export interface Presence { online: boolean; lastSeen: number | null }

const POLL_MS = 30_000;

export const usePresence = defineStore('presence', () => {
  const map = reactive(new Map<number, Presence>());
  const counts = new Map<number, number>();
  let soon: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;

  async function fetchNow() {
    const ids = [...counts.keys()];
    if (!ids.length || !useAuth().loggedIn || document.visibilityState !== 'visible') return;
    try {
      const { presence } = await get<{ presence: Record<string, Presence> }>(`/presence?ids=${ids.slice(0, 100).join(',')}`);
      for (const id of ids) {
        const p = presence[id];
        if (p) map.set(id, p);
        else map.delete(id);
      }
    } catch {
      /* try again on the next round */
    }
  }
  function schedule() {
    clearTimeout(soon);
    soon = setTimeout(fetchNow, 250);
    if (!poll) poll = setInterval(fetchNow, POLL_MS);
  }

  /** Start showing these players; returns a function to stop. */
  function track(ids: number[]) {
    const list = [...new Set(ids.filter((id) => id > 0))];
    for (const id of list) counts.set(id, (counts.get(id) ?? 0) + 1);
    if (list.length) schedule();
    return () => {
      for (const id of list) {
        const n = (counts.get(id) ?? 1) - 1;
        if (n > 0) counts.set(id, n);
        else counts.delete(id);
      }
      if (!counts.size && poll) {
        clearInterval(poll);
        poll = undefined;
      }
    };
  }

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && counts.size && schedule());

  const of = (id: number | null | undefined) => (id ? map.get(id) ?? null : null);
  return { map, track, of, refresh: schedule };
});

/** Tracks the players a component shows (re-tracks when the list changes). */
export function usePresenceOf(ids: () => (number | null | undefined)[]) {
  const store = usePresence();
  let stop: (() => void) | null = null;
  watch(
    () => ids().filter((x): x is number => !!x).sort((a, b) => a - b).join(','),
    (key) => {
      stop?.();
      stop = store.track(key ? key.split(',').map(Number) : []);
    },
    { immediate: true },
  );
  onBeforeUnmount(() => stop?.());
  return store;
}

/** "Online", "Active 5 min ago", "Active 3 h ago", "Active yesterday" (or empty). */
export function presenceLabel(p: Presence | null): string {
  if (!p) return '';
  if (p.online) return t('Online');
  if (!p.lastSeen) return '';
  const min = Math.max(1, Math.round((Date.now() - p.lastSeen) / 60_000));
  if (min < 60) return t('Active {n} min ago', { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t('Active {n} h ago', { n: h });
  const d = Math.round(h / 24);
  return d === 1 ? t('Active yesterday') : t('Active {n} days ago', { n: d });
}
