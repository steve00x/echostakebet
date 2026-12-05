// Status: 24-hour posts from your private-chat contacts, public ones from anyone (and your own).
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { del, get, post } from '@/api/client';

export interface StatusItem {
  id: number; kind: 'text' | 'image' | 'video'; body: string | null; bg: string; width: number | null; height: number | null;
  createdAt: number; expiresAt: number; seen: boolean; views: number | null; audience?: 'contacts' | 'everyone';
}
export interface StatusPerson { id: number; username: string; avatar: string }
export interface StatusGroup { user: StatusPerson; statuses: StatusItem[]; allSeen: boolean; latestAt: number }

export const useStatus = defineStore('status', () => {
  const mine = ref<StatusItem[]>([]);
  const contacts = ref<StatusGroup[]>([]);
  /** Public statuses from people who aren't contacts. */
  const everyone = ref<StatusGroup[]>([]);
  const loaded = ref(false);
  async function load() {
    try {
      const r = await get<{ mine: StatusItem[]; contacts: StatusGroup[]; everyone?: StatusGroup[] }>('/status');
      mine.value = r.mine;
      contacts.value = r.contacts;
      everyone.value = r.everyone ?? [];
      loaded.value = true;
    } catch {
      /* chat not set up yet: nothing to show */
    }
  }
  type Audience = 'contacts' | 'everyone';
  async function postText(body: string, bg: string, audience: Audience = 'contacts') {
    await post('/status', { kind: 'text', body, bg, audience });
    await load();
  }
  async function postPhoto(data: string, width: number, height: number, body: string, audience: Audience = 'contacts') {
    await post('/status', { kind: 'image', data, width, height, body, audience });
    await load();
  }
  async function postVideo(data: string, width: number, height: number, durationMs: number, body: string, audience: Audience = 'contacts') {
    await post('/status', { kind: 'video', data, width, height, durationMs, body, audience });
    await load();
  }
  async function markSeen(id: number) {
    for (const g of [...contacts.value, ...everyone.value]) {
      const s = g.statuses.find((x) => x.id === id);
      if (s && !s.seen) {
        s.seen = true;
        g.allSeen = g.statuses.every((x) => x.seen);
        void post(`/status/${id}/view`).catch(() => undefined);
      }
    }
  }
  const reply = (id: number, body: string) => post<{ conversationId: number }>(`/status/${id}/reply`, { body });
  const viewers = (id: number) => get<{ viewers: (StatusPerson & { viewedAt: number })[] }>(`/status/${id}/viewers`).then((r) => r.viewers);
  const report = (id: number, reason: string) => post(`/status/${id}/report`, { reason });
  async function remove(id: number) {
    await del(`/status/${id}`);
    await load();
  }
  return { mine, contacts, everyone, loaded, load, postText, postPhoto, postVideo, markSeen, reply, viewers, report, remove };
});

/** Background styles for text statuses (same keys as the server). */
export const STATUS_BGS: Record<string, string> = {
  emerald: 'radial-gradient(120% 90% at 30% 20%, #14a06b, #075b3c 55%, #04241a)',
  gold: 'radial-gradient(120% 90% at 30% 20%, #f3dfa6, #d6b46a 45%, #8a6a2c)',
  midnight: 'radial-gradient(120% 90% at 30% 20%, #1e3a5f, #0a1a2e 55%, #020306)',
  ruby: 'radial-gradient(120% 90% at 30% 20%, #e04868, #8d1630 55%, #2e0610)',
  ocean: 'radial-gradient(120% 90% at 30% 20%, #3bc6e0, #0b6f8a 55%, #05232e)',
  charcoal: 'radial-gradient(120% 90% at 30% 20%, #3a403d, #1a1d1c 55%, #050606)',
};
