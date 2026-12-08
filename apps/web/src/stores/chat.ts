import { defineStore } from 'pinia';
import { ref } from 'vue';
import { get } from '@/api/client';
import { useLive } from './live';

export type ChatEvent =
  | { type: 'created' | 'joined' | 'left' | 'photo' | 'photo_removed' | 'description' }
  | { type: 'added'; names: string[] }
  | { type: 'removed' | 'promoted' | 'demoted' | 'admitted' | 'owner'; name: string }
  | { type: 'renamed'; name: string }
  | { type: 'settings'; changes: string[] }
  /** A pool challenge card (Join button). */
  | { type: 'pool_invite'; code: string }
  /** A voice call (how it ended, how long). */
  | { type: 'call'; status: 'ended' | 'missed' | 'declined'; seconds?: number; video?: boolean }
  /** A new account asks to call; the answer. */
  | { type: 'call_request' }
  | { type: 'call_permit'; allowed: boolean }
  /** A group call started / ended. */
  | { type: 'group_call'; status: 'started' | 'ended'; seconds?: number; people?: number };

export interface Reaction { emoji: string; users: number[] }
export interface ChatMessage {
  id: number; conversationId: number; userId: number; username: string | null; avatar: string;
  body: string | null; deleted: boolean; createdAt: number; hidden?: boolean; edited?: boolean;
  media: { id: number; kind: 'image' | 'audio' | 'video'; durationMs: number | null; width: number | null; height: number | null; expired?: boolean; expiresAt?: number | null } | null;
  /** A group notice ("Bea added Dee") instead of a message. */
  event?: ChatEvent | null;
  reply?: { id: number; username: string | null; body: string | null; media: 'image' | 'audio' | 'video' | null; deleted: boolean } | null;
  reactions?: Reaction[];
  /** Only on this phone: shown at once while the server saves it (negative id until then). */
  pending?: 'sending' | 'failed';
  replyToId?: number | null;
}

/** What the open chat listens to (all optional). */
export interface ChatHandlers {
  message?: (m: ChatMessage) => void;
  deleted?: (d: { id: number; conversationId: number }) => void;
  edited?: (d: { id: number; conversationId: number; body: string }) => void;
  reaction?: (d: { id: number; conversationId: number; reactions: Reaction[] }) => void;
  read?: (d: { conversationId: number; userId: number; lastReadId: number }) => void;
  typing?: (d: { conversationId: number; userId: number; username: string }) => void;
}

/** Chat badge and live updates. The open chat screen subscribes with `on`. */
export const useChat = defineStore('chat', () => {
  const unread = ref(0);
  const openId = ref<number | null>(null);
  const subs = new Set<ChatHandlers>();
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
      subs.forEach((h) => h.message?.(m));
      // Not looking at that chat right now: it counts as unread (notices don't).
      if (m.conversationId !== openId.value && !m.event) void refresh();
    });
    s.on('chat:deleted', (d) => subs.forEach((h) => h.deleted?.(d)));
    s.on('chat:edited', (d) => subs.forEach((h) => h.edited?.(d)));
    s.on('chat:reaction', (d) => subs.forEach((h) => h.reaction?.(d)));
    s.on('chat:read', (d) => subs.forEach((h) => h.read?.(d)));
    s.on('chat:typing', (d) => subs.forEach((h) => h.typing?.(d)));
  }

  /** Subscribe to live chat updates; returns the unsubscribe function. */
  function on(h: ChatHandlers) {
    wire();
    subs.add(h);
    return () => subs.delete(h);
  }
  /** Older screens: messages and deletions only. */
  function onMessage(message: (m: ChatMessage) => void, deleted?: (d: { id: number; conversationId: number }) => void) {
    return on({ message, deleted });
  }

  /** Tell the others in this chat you're typing (the server limits how often). */
  let lastTyping = 0;
  function typing(conversationId: number) {
    const now = Date.now();
    if (now - lastTyping < 2500) return;
    lastTyping = now;
    useLive().connect().emit('chat:typing', conversationId);
  }

  function clear() {
    unread.value = 0;
  }

  return { unread, openId, refresh, wire, on, onMessage, typing, clear };
});

/** A group notice in words (the same wording the server uses, translated). */
export function eventText(e: ChatEvent, actor: string | null, t: (s: string, v?: Record<string, string | number>) => string): string {
  const a = actor ?? t('Someone');
  switch (e.type) {
    case 'created': return t('{a} created the group', { a });
    case 'joined': return t('{a} joined', { a });
    case 'left': return t('{a} left', { a });
    case 'added': return t('{a} added {b}', { a, b: e.names.join(', ') });
    case 'removed': return t('{a} removed {b}', { a, b: e.name });
    case 'promoted': return t('{a} made {b} an admin', { a, b: e.name });
    case 'demoted': return t('{a} removed {b} as admin', { a, b: e.name });
    case 'admitted': return t('{a} let {b} in', { a, b: e.name });
    case 'owner': return t('{b} is now the group owner', { b: e.name });
    case 'renamed': return t('{a} renamed the group to "{b}"', { a, b: e.name });
    case 'pool_invite': return t('{a} sent a pool challenge', { a });
    case 'call': {
      const s = e.seconds ?? 0;
      const ic = e.video ? '📹' : '📞';
      return e.status === 'ended'
        ? `${ic} ${e.video ? t('Video call') : t('Voice call')} · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
        : e.status === 'declined' ? `${ic} ${t('Call declined')}` : `${ic} ${e.video ? t('Missed video call from {a}', { a }) : t('Missed voice call from {a}', { a })}`;
    }
    case 'call_request': return t('{a} asked to call you', { a });
    case 'call_permit': return e.allowed ? t('{a} allowed calls', { a }) : t('{a} said not now to calls', { a });
    case 'group_call': {
      if (e.status === 'started') return `📞 ${t('{a} started a group call', { a })}`;
      const s = e.seconds ?? 0;
      return `📞 ${t('Group call')} · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}${e.people ? ` · ${t('{n} people', { n: e.people })}` : ''}`;
    }
    case 'description': return t('{a} changed the group description', { a });
    case 'photo': return t('{a} changed the group photo', { a });
    case 'photo_removed': return t('{a} removed the group photo', { a });
    case 'settings': return t('{a} changed the settings: {b}', { a, b: e.changes.map((c) => t(c)).join(', ') });
  }
}
