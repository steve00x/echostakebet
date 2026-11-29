import { defineStore } from 'pinia';
import { ref } from 'vue';
import { load, save } from '@/utils/storage';

/** Recently viewed matches - a per-device convenience kept in local storage. */
export interface RecentMatch {
  id: number;
  home: string;
  away: string;
  competition: string;
  sport: string;
  startTime: number;
  viewedAt: number;
}

const KEY = 'echostake-recent';
const MAX = 12;

export const useRecent = defineStore('recent', () => {
  const items = ref<RecentMatch[]>(load<RecentMatch[]>(KEY, []).filter((r) => r && typeof r.id === 'number'));

  function add(m: Omit<RecentMatch, 'viewedAt'>) {
    items.value = [{ ...m, viewedAt: Date.now() }, ...items.value.filter((r) => r.id !== m.id)].slice(0, MAX);
    save(KEY, items.value);
  }

  function clear() {
    items.value = [];
    save(KEY, []);
  }

  return { items, add, clear };
});
