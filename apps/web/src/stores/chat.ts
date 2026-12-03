import { defineStore } from 'pinia';
import { ref } from 'vue';
import { get } from '@/api/client';
import { useLive } from './live';

export interface ChatMessage {
  id: number; conversationId: number; userId: number; username: string | null; avatar: string;
  body: string | null; deleted: boolean; createdAt: number; hidden?: boolean;
  media: { id: number; kind: 'image' | 'audio'; durationMs: number | null; width: number | null; height: number | null } | null;
}

/** Chat badge and live messages. The open chat screen subscribes with `onMessage`. */
export const useChat = defineStore('chat', () => {
  const unread = ref(0);
  const openId = ref<number | null>(null);
  type Fn = (m: ChatMessage) => void;
  type Del = (d: { id: number; conversationId: number }) => void;
  const listeners = new Set<Fn>();
  const deleters = new Set<Del>();
  let wired = false;

  async function refresh() {
    try {
      unread.value = (await get<{ unread: number }>('/chat/unread')).unread;
    } catch {
      unread.value = 0; // no username yet, or chat not accepted
    }
  }

  function wire() {
    if (wired) return;
    wired = true;
    const s = useLive().connect();
    s.on('chat:message', (m: ChatMessage) => {
      listeners.forEach((f) => f(m));
      // Not looking at that chat right now: it counts as unread.
      if (m.conversationId !== openId.value) void refresh();
    });
    s.on('chat:deleted', (d: { id: number; conversationId: number }) => deleters.forEach((f) => f(d)));
  }

  function onMessage(f: Fn, del?: Del) {
    wire();
    listeners.add(f);
    if (del) deleters.add(del);
    return () => {
      listeners.delete(f);
      if (del) deleters.delete(del);
    };
  }

  function clear() {
    unread.value = 0;
  }

  return { unread, openId, refresh, wire, onMessage, clear };
});
