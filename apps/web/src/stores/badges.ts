// Badges next to players' names (gold VIP crown, blue tick). Public information:
// components say which players they show; the store fetches them together.
import { defineStore } from 'pinia';
import { onBeforeUnmount, reactive, watch } from 'vue';
import { get } from '@/api/client';

export interface Badges { vip: boolean; verified: boolean }

export const useBadges = defineStore('badges', () => {
  const map = reactive(new Map<number, Badges | null>());
  const pending = new Set<number>();
  let soon: ReturnType<typeof setTimeout> | undefined;

  async function fetchNow() {
    const ids = [...pending].slice(0, 200);
    pending.clear();
    if (!ids.length) return;
    try {
      const { badges } = await get<{ badges: Record<string, Badges> }>(`/badges?ids=${ids.join(',')}`);
      for (const id of ids) map.set(id, badges[id] ?? null);
    } catch {
      /* try again next time they're shown */
    }
  }
  /** Ask for these players' badges (each is fetched once per visit; refresh() forgets). */
  function want(ids: number[]) {
    let added = false;
    for (const id of ids) {
      if (id > 0 && !map.has(id) && !pending.has(id)) {
        pending.add(id);
        added = true;
      }
    }
    if (added) {
      clearTimeout(soon);
      soon = setTimeout(fetchNow, 120);
    }
  }
  const of = (id: number | null | undefined) => (id ? map.get(id) ?? null : null);
  function forget(id?: number) {
    if (id) map.delete(id);
    else map.clear();
  }
  return { want, of, forget };
});

/** Fetches badges for the players a component shows. */
export function useBadgesOf(ids: () => (number | null | undefined)[]) {
  const store = useBadges();
  const stop = watch(() => ids().filter((x): x is number => !!x).join(','), (k) => k && store.want(k.split(',').map(Number)), { immediate: true });
  onBeforeUnmount(stop);
  return store;
}
