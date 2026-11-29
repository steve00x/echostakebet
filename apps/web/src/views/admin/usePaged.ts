import { ref, watch, type Ref } from 'vue';
import { get } from '@/api/client';

/** Paginated admin list: refetches when the path (filters) or page changes. */
export function usePaged<T>(path: () => string, key: string) {
  const items = ref<T[] | null>(null) as Ref<T[] | null>;
  const total = ref(0);
  const page = ref(1);
  const error = ref<string | null>(null);
  const loading = ref(false);

  async function load() {
    loading.value = true;
    error.value = null;
    try {
      const sep = path().includes('?') ? '&' : '?';
      const r = await get<Record<string, unknown> & { total: number }>(`${path()}${sep}page=${page.value}`);
      items.value = r[key] as T[];
      total.value = r.total;
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to load';
    } finally {
      loading.value = false;
    }
  }

  watch(path, () => {
    page.value = 1;
    load();
  });
  watch(page, load);
  load();

  return { items, total, page, error, loading, reload: load, pages: () => Math.max(1, Math.ceil(total.value / 25)) };
}
