import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { del, get, post } from '@/api/client';
import type { Favorites } from '@/api/types';
import { useUi } from './ui';

export type FavoriteKind = 'team' | 'competition';

export const useFavorites = defineStore('favorites', () => {
  const data = ref<Favorites>({ teams: [], competitions: [] });
  const loaded = ref(false);
  const busy = ref(new Set<string>());

  const teamIds = computed(() => new Set(data.value.teams.map((t) => t.id)));
  const compIds = computed(() => new Set(data.value.competitions.map((c) => c.id)));
  const count = computed(() => data.value.teams.length + data.value.competitions.length);

  async function load() {
    try {
      data.value = await get<Favorites>('/me/favorites');
      loaded.value = true;
    } catch {
      /* signed out */
    }
  }

  const has = (kind: FavoriteKind, id: number) => (kind === 'team' ? teamIds.value : compIds.value).has(id);

  async function toggle(kind: FavoriteKind, id: number, label: string) {
    const key = `${kind}:${id}`;
    if (busy.value.has(key)) return;
    busy.value.add(key);
    const ui = useUi();
    try {
      if (has(kind, id)) {
        data.value = await del<Favorites>(`/me/favorites/${kind}/${id}`);
        ui.toast(`Unfollowed ${label}`);
      } else {
        data.value = await post<Favorites>('/me/favorites', { kind, id });
        ui.toast(`Following ${label}`, 'success');
      }
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : 'Could not update favourites', 'error');
    } finally {
      busy.value.delete(key);
    }
  }

  function clear() {
    data.value = { teams: [], competitions: [] };
    loaded.value = false;
  }

  return { data, loaded, count, load, has, toggle, clear, isBusy: (kind: FavoriteKind, id: number) => busy.value.has(`${kind}:${id}`) };
});
