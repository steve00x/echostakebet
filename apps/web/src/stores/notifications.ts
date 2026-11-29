import { defineStore } from 'pinia';
import { ref } from 'vue';
import { get, post } from '@/api/client';
import type { AppNotification } from '@/api/types';
import { useUi } from './ui';

export const useNotifications = defineStore('notifications', () => {
  const items = ref<AppNotification[]>([]);
  const unread = ref(0);
  const total = ref(0);
  const loaded = ref(false);
  const page = ref(1);

  async function load(reset = true) {
    if (reset) page.value = 1;
    try {
      const r = await get<{ items: AppNotification[]; unread: number; total: number }>(`/notifications?page=${page.value}`);
      items.value = reset ? r.items : [...items.value, ...r.items];
      unread.value = r.unread;
      total.value = r.total;
      loaded.value = true;
    } catch {
      /* signed out or offline */
    }
  }

  async function more() {
    page.value++;
    await load(false);
  }

  /** Called for live pushes from the socket. */
  function receive(n: AppNotification) {
    if (items.value.some((i) => i.id === n.id)) return;
    items.value = [n, ...items.value];
    unread.value++;
    total.value++;
    useUi().toast(n.title, n.kind === 'bet' && /won/i.test(n.title) ? 'success' : 'info', 4500);
  }

  async function markRead(ids?: number[]) {
    const r = await post<{ unread: number }>('/notifications/read', ids ? { ids } : {});
    unread.value = r.unread;
    items.value = items.value.map((i) => (!ids || ids.includes(i.id) ? { ...i, read: true } : i));
  }

  function clear() {
    items.value = [];
    unread.value = 0;
    total.value = 0;
    loaded.value = false;
  }

  return { items, unread, total, loaded, load, more, receive, markRead, clear };
});
