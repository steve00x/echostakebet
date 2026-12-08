<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// One chat: messages arrive live; tap a message for Report / Delete / Block.
// A warning shows on messages that ask for money or a PIN.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import BottomSheet from '@/components/BottomSheet.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import OnlineDot from '@/components/ui/OnlineDot.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { useBadges } from '@/stores/badges';
import { presenceLabel, usePresenceOf } from '@/stores/presence';
import { useCalls } from '@/stores/calls';
import { useGroupCalls } from '@/stores/groupCalls';
import ChatWallpaper from '@/components/chat/ChatWallpaper.vue';
import { useChatPrefs } from '@/stores/chatPrefs';
import { WALLPAPERS } from '@shared/wallpapers';
import ChatMedia from '@/components/chat/ChatMedia.vue';
import GroupAvatar from '@/components/chat/GroupAvatar.vue';
import { blobToDataUrl, prepareVideo, recordingType, shrinkPhoto } from '@/utils/chatMedia';
import { ApiError, del, get, patch, post, put, uploadBinary } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { eventText, useChat, type ChatMessage, type Reaction } from '@/stores/chat';
import { t } from '@/i18n';

interface Member { id: number; username: string | null; avatar: string; role: string; blockedByMe: boolean }
type Who = 'all' | 'admins';
interface GroupSettings { editInfo: Who; send: Who; add: Who; approve: boolean }
interface Conv {
  id: number; kind: 'dm' | 'group'; name: string; avatar: string | null; role: 'owner' | 'admin' | 'member' | null; members: number;
  inviteCode: string | null; other: { id: number; blocked: boolean; onChat: boolean } | null; memberList: Member[];
  description: string | null; photoAt: number | null; settings: GroupSettings | null; pending: number;
  can: { editInfo: boolean; send: boolean; add: boolean; settings: boolean; approve: boolean };
  /** Calls from new accounts need the other person's OK first. */
  /** A group call going on in this group right now. */
  groupCall?: { id: number; joined: number; max: number } | null;
  callPermit?: { needed: boolean; state: 'none' | 'pending' | 'allowed' | 'declined'; declinedAt: number | null; incoming: boolean } | null;
  /** Private chats: the other person has read up to this message (null: read receipts off). */
  readUpTo?: number | null;
  muted?: boolean; mutedUntil?: number | null; pinned?: boolean; archived?: boolean;
}
interface JoinRequest { userId: number; username: string | null; avatar: string; addedBy: string | null; at: number }

withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false });
const route = useRoute();
const router = useRouter();
const auth = useAuth();
const ui = useUi();
const chat = useChat();
const id = computed(() => Number(route.params.id));
const conv = ref<Conv | null>(null);
const calls = useCalls();
const groupCalls = useGroupCalls();
const chatPrefs = useChatPrefs();
void chatPrefs.load();
const wallOpen = ref(false);
async function pickWall(key: string, vip: boolean) {
  if (vip && !chatPrefs.vip) {
    ui.toast(t('Gold wallpapers are for VIP members'), 'info');
    void router.push('/vip');
    return;
  }
  await chatPrefs.setWallpaper(key);
}
const msgs = ref<ChatMessage[]>([]);
const more = ref(false);
const text = ref('');
const sending = ref(false);
const scroller = ref<HTMLElement | null>(null);
const error = ref<string | null>(null);

const canModerate = computed(() => conv.value?.kind === 'group' && (conv.value.role === 'owner' || conv.value.role === 'admin'));

function atBottom() {
  const el = scroller.value;
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
}
async function toBottom(smooth = false) {
  await nextTick();
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

async function reloadConv() {
  try {
    conv.value = (await get<{ conversation: Conv }>(`/chat/${id.value}`)).conversation;
  } catch {
    // Keep what we have.
  }
}
// ---- Calls from new accounts: ask first ----
const lastCallRequestId = computed(() => [...msgs.value].reverse().find((m) => m.event?.type === 'call_request')?.id ?? null);
async function tryCall(video: boolean) {
  const c = conv.value;
  if (!c) return;
  const p = c.callPermit;
  if (p?.needed) {
    const name = c.name;
    if (p.state === 'pending') return ui.toast(t('Waiting for {name} to allow calls', { name }), 'info');
    if (!(await askConfirm(t('New accounts need permission to make calls for their first day. Ask {name} to allow calls?', { name })))) return;
    try {
      const r = await post<{ state: string }>(`/chat/${c.id}/call-request`);
      if (r.state === 'allowed') return void calls.start(c.id, video);
      ui.toast(t('Request sent. You can call once {name} allows it.', { name }), 'success');
    } catch (e) {
      ui.toast(e instanceof ApiError ? e.message : t('Not sent. Check your connection.'), 'error');
    }
    return void reloadConv();
  }
  void calls.start(c.id, video);
}
const answeringPermit = ref(false);
async function answerPermit(allow: boolean) {
  if (!conv.value) return;
  answeringPermit.value = true;
  try {
    await post(`/chat/${conv.value.id}/call-request/answer`, { allow });
    await reloadConv();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Not sent. Check your connection.'), 'error');
  } finally {
    answeringPermit.value = false;
  }
}

async function load() {
  error.value = null;
  try {
    conv.value = (await get<{ conversation: Conv }>(`/chat/${id.value}`)).conversation;
    const r = await get<{ messages: ChatMessage[]; more: boolean }>(`/chat/${id.value}/messages`);
    msgs.value = r.messages;
    more.value = r.more;
    void chat.refresh();
    await toBottom();
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : t('Could not open this chat');
  }
}
async function older() {
  const first = msgs.value[0];
  if (!first) return;
  const el = scroller.value;
  const h = el?.scrollHeight ?? 0;
  const r = await get<{ messages: ChatMessage[]; more: boolean }>(`/chat/${id.value}/messages?before=${first.id}`);
  msgs.value = [...r.messages, ...msgs.value];
  more.value = r.more;
  await nextTick();
  if (el) el.scrollTop = el.scrollHeight - h;
}

let off: (() => void) | undefined;
let typingTick: ReturnType<typeof setInterval> | undefined;
/** Who is typing here right now (they stop showing a few seconds after the last signal). */
const typers = ref(new Map<number, { name: string; until: number }>());
const typingLine = computed(() => {
  const names = [...typers.value.values()].map((v) => v.name);
  if (!names.length) return '';
  if (conv.value?.kind === 'dm') return t('typing…');
  return names.length === 1 ? t('{a} is typing…', { a: names[0]! }) : t('{n} people are typing…', { n: names.length });
});
onMounted(() => {
  chat.openId = id.value;
  load();
  off = chat.on({
    message: async (m) => {
      if (m.conversationId !== id.value || msgs.value.some((x) => x.id === m.id)) return;
      // Our own message arriving live before the send finished: it takes the early copy's place.
      const early = m.userId === auth.user?.id ? msgs.value.find((x) => x.pending === 'sending' && x.body === m.body) : undefined;
      if (early) {
        settle(early, m);
        return;
      }
      const stick = atBottom() || m.userId === auth.user?.id;
      msgs.value.push(m);
      typers.value.delete(m.userId);
      if (m.event?.type === 'call_request' || m.event?.type === 'call_permit' || m.event?.type === 'group_call') void reloadConv();
      if (stick) await toBottom(true);
      void post(`/chat/${id.value}/read`).catch(() => undefined);
    },
    deleted: (d) => {
      const m = msgs.value.find((x) => x.id === d.id);
      if (m) Object.assign(m, { deleted: true, body: null, media: null });
    },
    edited: (d) => {
      const m = msgs.value.find((x) => x.id === d.id);
      if (m) Object.assign(m, { body: d.body, edited: true });
    },
    reaction: (d) => {
      const m = msgs.value.find((x) => x.id === d.id);
      if (m) m.reactions = d.reactions;
    },
    read: (d) => {
      if (d.conversationId === id.value && conv.value?.kind === 'dm' && d.userId !== auth.user?.id && conv.value.readUpTo != null) conv.value.readUpTo = Math.max(conv.value.readUpTo, d.lastReadId);
    },
    typing: (d) => {
      if (d.conversationId !== id.value || d.userId === auth.user?.id) return;
      typers.value.set(d.userId, { name: d.username, until: Date.now() + 4500 });
      typers.value = new Map(typers.value);
    },
  });
  typingTick = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [k, v] of typers.value) if (v.until < now) { typers.value.delete(k); changed = true; }
    if (changed) typers.value = new Map(typers.value);
  }, 1000);
});
onBeforeUnmount(() => {
  off?.();
  clearInterval(typingTick);
  chat.openId = null;
});

/** Replying to, or editing, a message (shown above the message box). */
const replyTo = ref<ChatMessage | null>(null);
const editingMsg = ref<ChatMessage | null>(null);
async function send() {
  const body = text.value.trim();
  if (!body || sending.value) return;
  if (editingMsg.value) {
    sending.value = true;
    try {
      await patch(`/chat/messages/${editingMsg.value.id}`, { body });
      Object.assign(editingMsg.value, { body, edited: true });
      editingMsg.value = null;
      text.value = '';
    } catch (e) {
      ui.toast(e instanceof ApiError ? e.message : t('Message not sent'), 'error');
    } finally {
      sending.value = false;
    }
    return;
  }
  // A new message shows at once with a clock; the box clears so the next one can be typed.
  const r = replyTo.value;
  const temp: ChatMessage = reactive({
    id: -(++localSeq),
    conversationId: id.value,
    userId: auth.user?.id ?? 0,
    username: auth.user?.username ?? null,
    avatar: auth.user?.avatar ?? '',
    body,
    deleted: false,
    createdAt: Date.now(),
    media: null,
    reply: r ? { id: r.id, username: r.username, body: r.body, media: r.media?.kind ?? null, deleted: r.deleted } : null,
    reactions: [],
    pending: 'sending',
    replyToId: r?.id ?? null,
  });
  msgs.value.push(temp);
  text.value = '';
  replyTo.value = null;
  void toBottom(true);
  await deliver(temp);
}

let localSeq = 0;
/** Save a shown-early message on the server, then swap in the real one (or mark it not sent). */
async function deliver(temp: ChatMessage) {
  temp.pending = 'sending';
  try {
    const { message } = await post<{ message: ChatMessage }>(`/chat/${temp.conversationId}/messages`, { body: temp.body, replyTo: temp.replyToId ?? null });
    settle(temp, message);
  } catch (e) {
    temp.pending = 'failed';
    ui.toast(e instanceof ApiError ? e.message : t('Message not sent'), 'error');
  }
}
/** The server's copy replaces the early one (it may already have arrived live). */
function settle(temp: ChatMessage, real: ChatMessage) {
  const i = msgs.value.indexOf(temp);
  if (i === -1) return;
  if (msgs.value.some((x) => x.id === real.id)) msgs.value.splice(i, 1);
  else msgs.value.splice(i, 1, real);
}
function retry(m: ChatMessage) {
  if (m.pending === 'failed') void deliver(m);
}
// ---- Photos ----
const photoInput = ref<HTMLInputElement | null>(null);
const cameraInput = ref<HTMLInputElement | null>(null);
const photo = ref<{ data: string; width: number; height: number } | null>(null);
const caption = ref('');
const uploading = ref(false);
async function pickPhoto(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  if (file.type.startsWith('video/')) return void sendVideo(file);
  if (!file.type.startsWith('image/')) return ui.toast(t('Choose a photo or video'), 'error');
  try {
    photo.value = await shrinkPhoto(file);
    caption.value = text.value.trim();
  } catch {
    ui.toast(t('That photo could not be used. Try another one.'), 'error');
  }
}
async function upload(payload: object) {
  uploading.value = true;
  try {
    const { message } = await post<{ message: ChatMessage }>(`/chat/${id.value}/media`, payload);
    if (!msgs.value.some((x) => x.id === message.id)) msgs.value.push(message);
    await toBottom(true);
    return true;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Not sent. Check your connection.'), 'error');
    return false;
  } finally {
    uploading.value = false;
  }
}
// ---- Video clips (up to 30 s; shrunk on the phone if needed; gone after 72 hours) ----
const videoProgress = ref<number | null>(null);
const sendPct = ref<number | null>(null);
async function sendVideo(file: File) {
  videoProgress.value = 0;
  try {
    const v = await prepareVideo(file, (k) => (videoProgress.value = k));
    sendPct.value = 0;
    const q = new URLSearchParams({ durationMs: String(v.durationMs), width: String(v.width), height: String(v.height) });
    if (text.value.trim()) q.set('caption', text.value.trim());
    if (replyTo.value) q.set('replyTo', String(replyTo.value.id));
    uploading.value = true;
    let ok = false;
    try {
      const { message } = await uploadBinary<{ message: ChatMessage }>(`/chat/${id.value}/media/video?${q}`, v.blob, (k) => (sendPct.value = k));
      if (!msgs.value.some((x) => x.id === message.id)) msgs.value.push(message);
      await toBottom(true);
      ok = true;
    } catch (e) {
      ui.toast(e instanceof ApiError ? e.message : t('Not sent. Check your connection.'), 'error');
    } finally {
      uploading.value = false;
    }
    if (ok) {
      replyTo.value = null;
      text.value = '';
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : '';
    ui.toast(m === 'TOO_LONG' ? t('Videos can be up to 30 seconds') : m === 'TOO_BIG' ? t('That video is too big. Try a shorter one.') : t('That video could not be used. Try another one.'), 'error');
  } finally {
    videoProgress.value = null;
    sendPct.value = null;
  }
}
const camMenu = ref(false);
const videoCamInput = ref<HTMLInputElement | null>(null);

async function sendPhoto() {
  if (!photo.value) return;
  const ok = await upload({ kind: 'image', data: photo.value.data, width: photo.value.width, height: photo.value.height, caption: caption.value.trim() || undefined, replyTo: replyTo.value?.id ?? null });
  if (ok) replyTo.value = null;
  if (ok) {
    if (caption.value.trim() === text.value.trim()) text.value = '';
    photo.value = null;
    caption.value = '';
  }
}

// ---- Voice notes ----
const canRecord = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && !!recordingType();
const rec = ref(false);
const recMs = ref(0);
let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let startedAt = 0;
let tick: ReturnType<typeof setInterval> | undefined;
let keep = false;
const MAX_MS = 60_000;
async function startRecording() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    return ui.toast(t('Allow the microphone to record voice notes.'), 'error');
  }
  const type = recordingType();
  // About 24 kbit/s: clear speech, and a minute stays well under the upload limit.
  recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 24_000 });
  chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = finishRecording;
  recorder.start(250);
  startedAt = Date.now();
  recMs.value = 0;
  rec.value = true;
  tick = setInterval(() => {
    recMs.value = Date.now() - startedAt;
    if (recMs.value >= MAX_MS) stopRecording(true);
  }, 200);
}
function stopRecording(send: boolean) {
  keep = send;
  clearInterval(tick);
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  else finishRecording();
}
async function finishRecording() {
  const ms = Math.min(MAX_MS, Date.now() - startedAt);
  stream?.getTracks().forEach((tr) => tr.stop());
  stream = null;
  rec.value = false;
  const type = recorder?.mimeType || recordingType() || 'audio/webm';
  recorder = null;
  if (!keep) return;
  if (ms < 700) return ui.toast(t('Hold on a little longer to record a voice note.'));
  const data = await blobToDataUrl(new Blob(chunks, { type }));
  chunks = [];
  if (await upload({ kind: 'audio', data, durationMs: ms, replyTo: replyTo.value?.id ?? null })) replyTo.value = null;
}
onBeforeUnmount(() => {
  keep = false;
  clearInterval(tick);
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  stream?.getTracks().forEach((tr) => tr.stop());
});
const clockOf = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !window.matchMedia('(pointer: coarse)').matches) {
    e.preventDefault();
    void send();
  }
}

// Scams: money requests, PINs, "send to this number".
const RISKY = /\b(pin|send (me )?(money|cash|ksh|kes)|tuma (pesa|hela)|nitumie|m-?pesa|paybill|till|07\d{8}|01\d{8}|2547\d{8}|loan|mkopo|fixed match|sure odds|usdt|btc|bitcoin|crypto|binance|wallet address|trc20|erc20)\b|\b(0x[0-9a-f]{40}|T[1-9A-HJ-NP-Za-km-z]{33}|bc1[0-9a-z]{20,})\b/i;
const risky = (m: ChatMessage) => !!m.body && m.userId !== auth.user?.id && RISKY.test(m.body);

// ---- Message menu ----
const picked = ref<ChatMessage | null>(null);
const reportOpen = ref(false);
const reason = ref('');
const mine = (m: ChatMessage) => m.userId === auth.user?.id;
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '⚽', '🙏'];
const EDIT_MS = 15 * 60_000;
const canEdit = (m: ChatMessage) => mine(m) && !m.deleted && !m.event && Date.now() - m.createdAt < EDIT_MS && (!!m.body || !!m.media);
async function react(m: ChatMessage, emoji: string) {
  picked.value = null;
  try {
    m.reactions = (await post<{ reactions: Reaction[] }>(`/chat/messages/${m.id}/react`, { emoji })).reactions;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not react'), 'error');
  }
}
const myReaction = (m: ChatMessage) => m.reactions?.find((r) => r.users.includes(auth.user?.id ?? -1))?.emoji ?? null;
function startReply(m: ChatMessage) {
  replyTo.value = m;
  editingMsg.value = null;
  picked.value = null;
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus());
}
function startEdit(m: ChatMessage) {
  editingMsg.value = m;
  replyTo.value = null;
  text.value = m.body ?? '';
  picked.value = null;
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus());
}
function cancelCompose() {
  if (editingMsg.value) text.value = '';
  editingMsg.value = null;
  replyTo.value = null;
}
async function copyText(m: ChatMessage) {
  picked.value = null;
  try {
    await navigator.clipboard.writeText(m.body ?? '');
    ui.toast(t('Copied'), 'success');
  } catch {
    /* not allowed here */
  }
}
/** Tap a quote: jump to the message it answers. */
function jumpTo(msgId: number) {
  const el = document.getElementById(`m${msgId}`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1200);
}
/**
 * ✓ sent, grey ✓✓ delivered (their app was open after you sent it - known when
 * they share their online status), gold ✓✓ read (read receipts on both sides).
 */
const ticks = (m: ChatMessage) => {
  if (conv.value?.kind !== 'dm' || !mine(m)) return '';
  if (conv.value.readUpTo != null && conv.value.readUpTo >= m.id) return 'read';
  const p = presence.of(conv.value.other?.id);
  return p && (p.online || (p.lastSeen ?? 0) >= m.createdAt) ? 'delivered' : 'sent';
};
// Emoji picker for the composer.
const EMOJI = ['😀', '😂', '🤣', '😊', '😍', '😎', '🤔', '😅', '😭', '😡', '🙏', '👏', '👍', '👎', '💪', '🔥', '⚽', '🏆', '🎱', '🎯', '💰', '🤑', '🎉', '❤️', '💚', '💛', '✅', '❌', '👀', '😴', '🥳', '😮', '🤝', '✌️', '👌', '💯'];
const emojiOpen = ref(false);
function addEmoji(e: string) {
  const el = document.querySelector<HTMLTextAreaElement>('.composer textarea');
  const at = el?.selectionStart ?? text.value.length;
  text.value = text.value.slice(0, at) + e + text.value.slice(at);
  void nextTick(() => {
    el?.focus();
    el?.setSelectionRange(at + e.length, at + e.length);
  });
}
// Keyboard opening (Android) or the window resizing: stay at the latest message if you were there.
let nearBottom = true;
const onScrollPos = () => {
  const el = scroller.value;
  if (el) nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
};
const keepBottom = () => nearBottom && void toBottom();
onMounted(() => {
  window.visualViewport?.addEventListener('resize', keepBottom);
  window.addEventListener('resize', keepBottom);
});
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', keepBottom);
  window.removeEventListener('resize', keepBottom);
});
const quoteText = (r: NonNullable<ChatMessage['reply']>) => (r.deleted ? t('Message deleted') : r.body || (r.media === 'image' ? t('Photo') : r.media === 'audio' ? t('Voice note') : r.media === 'video' ? t('Video') : ''));
async function removeMsg(m: ChatMessage) {
  try {
    await del(`/chat/messages/${m.id}`);
    Object.assign(m, { deleted: true, body: null });
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not delete'), 'error');
  }
  picked.value = null;
}
async function sendReport() {
  if (!picked.value) return;
  try {
    await post(`/chat/messages/${picked.value.id}/report`, { reason: reason.value });
    ui.toast(t('Thanks. Our team will look at this message.'), 'success');
    reportOpen.value = false;
    picked.value = null;
    reason.value = '';
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not send the report'), 'error');
  }
}
async function block(userId: number, name: string | null) {
  if (!await askConfirm(t('Block {name}? They can no longer message you, and you will not see their messages.', { name: name ?? t('this player') }))) return;
  await post(`/chat/blocks/${userId}`);
  ui.toast(t('Blocked'), 'success');
  picked.value = null;
  await load();
}
async function unblock(userId: number) {
  await del(`/chat/blocks/${userId}`);
  await load();
}

// ---- Group info ----
const infoOpen = ref(false);
// Your own choices for this chat: mute, pin, archive.
const muteOpen = ref(false);
async function setPrefs(p: { mute?: '8h' | '1w' | 'always' | 'off'; pinned?: boolean; archived?: boolean }) {
  try {
    const r = await put<{ conversation: Conv }>(`/chat/${id.value}/prefs`, p);
    if (conv.value) Object.assign(conv.value, { muted: r.conversation.muted, mutedUntil: r.conversation.mutedUntil, pinned: r.conversation.pinned, archived: r.conversation.archived });
    muteOpen.value = false;
    void chat.refresh();
    ui.toast(p.mute ? (p.mute === 'off' ? t('Notifications on') : t('Muted')) : p.pinned !== undefined ? (p.pinned ? t('Pinned to the top') : t('Unpinned')) : p.archived ? t('Chat archived') : t('Chat unarchived'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
const mutedLabel = computed(() => {
  const u = conv.value?.mutedUntil;
  if (!conv.value?.muted || !u) return '';
  return u - Date.now() > 365 * 24 * 3600_000 ? t('Muted') : t('Muted until {t}', { t: new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(u) });
});
// Pool challenge cards: sit down at the friend's table.
const joiningPool = ref(false);
async function joinPool(code: string) {
  joiningPool.value = true;
  try {
    const { match } = await post<{ match: { id: number } }>('/pool/rooms/join', { code });
    void router.push(`/pool/match/${match.id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not join that game'), 'error');
  } finally {
    joiningPool.value = false;
  }
}
// Online status: the other person in a private chat, and the members while the info sheet is open.
const presence = usePresenceOf(() => [conv.value?.kind === 'dm' && !conv.value.other?.blocked ? conv.value.other?.id : null, ...(infoOpen.value ? (conv.value?.memberList ?? []).map((m) => m.id) : [])]);
const otherStatus = computed(() => (conv.value?.kind === 'dm' ? presenceLabel(presence.of(conv.value.other?.id)) : ''));
const editName = ref('');
const editDesc = ref('');
const editing = ref(false);
const requests = ref<JoinRequest[]>([]);
const groupPhotoInput = ref<HTMLInputElement | null>(null);
watch(infoOpen, async (o) => {
  if (!o || !conv.value) return;
  editName.value = conv.value.name;
  editDesc.value = conv.value.description ?? '';
  editing.value = false;
  requests.value = conv.value.can.approve && conv.value.pending ? (await get<{ requests: JoinRequest[] }>(`/chat/${id.value}/requests`)).requests : [];
});
async function saveInfo() {
  try {
    await patch(`/chat/${id.value}/info`, { name: editName.value, description: editDesc.value });
    editing.value = false;
    ui.toast(t('Group info saved'), 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
async function pickGroupPhoto(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  try {
    const p = await shrinkPhoto(file, 512, 250 * 1024);
    await put(`/chat/${id.value}/photo`, { data: p.data });
    await load();
  } catch (err) {
    ui.toast(err instanceof ApiError ? err.message : t('That photo could not be used. Try another one.'), 'error');
  }
}
async function removeGroupPhoto() {
  await del(`/chat/${id.value}/photo`);
  await load();
}
async function setSetting(patchBody: Partial<GroupSettings>) {
  try {
    await put(`/chat/${id.value}/settings`, patchBody);
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
async function decide(r: JoinRequest, approve: boolean) {
  try {
    await post(`/chat/${id.value}/requests/${r.userId}`, { approve });
    requests.value = requests.value.filter((x) => x.userId !== r.userId);
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
const SETTINGS: { key: 'editInfo' | 'send' | 'add'; label: string; hint: string }[] = [
  { key: 'editInfo', label: 'Edit group info', hint: 'Name, photo and description' },
  { key: 'send', label: 'Send messages', hint: 'Only admins: an announcement group' },
  { key: 'add', label: 'Add members', hint: 'Add players and share the invite code' },
];
const addName = ref('');
async function addMember() {
  try {
    const r = await post<{ added: string[]; requested: string[]; skipped: string[] }>(`/chat/${id.value}/members`, { usernames: [addName.value] });
    if (r.added.length) ui.toast(t('{n} added', { n: r.added.join(', ') }), 'success');
    else if (r.requested.length) ui.toast(t('{n} will join once a group admin approves', { n: r.requested.join(', ') }), 'success');
    else ui.toast(t('Could not add {n}', { n: addName.value }), 'error');
    addName.value = '';
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not add'), 'error');
  }
}
const opening = ref<number | null>(null);
async function messageMember(m: Member) {
  if (!m.username) return;
  opening.value = m.id;
  try {
    const r = await post<{ id: number }>('/chat/dm', { username: m.username });
    infoOpen.value = false;
    router.push(`/chat/${r.id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not start the chat'), 'error');
  } finally {
    opening.value = null;
  }
}
async function removeMember(m: Member) {
  if (!await askConfirm(t('Remove {name} from the group?', { name: m.username ?? '' }))) return;
  await del(`/chat/${id.value}/members/${m.id}`);
  await load();
}
async function setRole(m: Member, role: 'admin' | 'member') {
  await put(`/chat/${id.value}/members/${m.id}/role`, { role });
  await load();
}
async function newCode() {
  const r = await post<{ code: string }>(`/chat/${id.value}/invite-code`);
  if (conv.value) conv.value.inviteCode = r.code;
}
// The invite as a QR code: a join link anyone can scan with their phone camera.
const qrOpen = ref(false);
const qrImg = ref<string | null>(null);
const inviteLink = computed(() => (conv.value?.inviteCode ? `${location.origin}/chat/join/${conv.value.inviteCode}` : ''));
async function showQr() {
  qrOpen.value = !qrOpen.value;
  if (!qrOpen.value || !inviteLink.value) return;
  const QR = await import('qrcode');
  qrImg.value = await QR.toDataURL(inviteLink.value, { width: 520, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0b0d0c', light: '#ffffff' } });
}
watch(() => conv.value?.inviteCode, () => {
  qrImg.value = null;
  if (qrOpen.value) {
    qrOpen.value = false;
    void showQr();
  }
});
async function shareInvite() {
  const text = t('Join {name} on EchoStake', { name: conv.value?.name ?? '' });
  try {
    if (navigator.share) await navigator.share({ title: conv.value?.name ?? 'EchoStake', text, url: inviteLink.value });
    else {
      await navigator.clipboard.writeText(inviteLink.value);
      ui.toast(t('Invite link copied'), 'success');
    }
  } catch {
    /* share sheet closed */
  }
}
async function copyCode() {
  if (!conv.value?.inviteCode) return;
  try {
    await navigator.clipboard.writeText(conv.value.inviteCode);
    ui.toast(t('Invite code copied'), 'success');
  } catch {
    /* shown on screen anyway */
  }
}
async function leave() {
  if (!await askConfirm(t('Leave this group?'))) return;
  await post(`/chat/${id.value}/leave`);
  router.push('/chat');
}

const time = (ts: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
const day = (ts: number) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi' }).format(ts);
/** Show the sender (in groups) and a date line only when it changes. */
const rows = computed(() =>
  msgs.value.map((m, i) => {
    const prev = msgs.value[i - 1];
    return { m, newDay: !prev || day(prev.createdAt) !== day(m.createdAt), showName: conv.value?.kind === 'group' && !mine(m) && (!prev || prev.userId !== m.userId) };
  }),
);
const otherBlocked = computed(() => conv.value?.kind === 'dm' && conv.value.other?.blocked);
// VIP members get a gold name and a crown frame.
const badgeStore = useBadges();
const vipOf = (id: number | null | undefined) => !!badgeStore.of(id)?.vip;
</script>

<template>
  <div class="chat" :class="{ page: !embedded, embedded }">
    <header class="bar card">
      <RouterLink to="/chat" class="back" :aria-label="$t('Back to chats')"><AppIcon name="chevron-left" :size="22" /></RouterLink>
      <template v-if="conv">
        <button type="button" class="who-btn" :aria-label="conv.kind === 'group' ? $t('Group info and members') : $t('Chat info')" @click="infoOpen = true">
          <span v-if="conv.kind === 'dm'" class="avw" :class="{ 'vip-frame': vipOf(conv.other?.id) }"><PlayerAvatar :avatar="conv.avatar" :size="38" /><OnlineDot :user-id="conv.other?.id" :size="11" /></span>
          <GroupAvatar v-else :id="conv.id" :photo-at="conv.photoAt" :size="38" />
          <span class="title">
            <strong><span :class="{ 'vip-name': conv.kind === 'dm' && vipOf(conv.other?.id) }">{{ conv.name }}</span><UserBadges v-if="conv.kind === 'dm'" :user-id="conv.other?.id" :size="15" /></strong>
            <span v-if="typingLine" class="small typing">{{ typingLine }}</span>
            <span v-else-if="otherStatus" class="small presence" :class="{ on: presence.of(conv.other?.id)?.online }">{{ otherStatus }}</span>
            <span v-else class="small muted">{{ conv.kind === 'group' ? $t('{n} members · tap to see them', { n: conv.members }) : conv.other && !conv.other.onChat ? $t('Not on chat yet: they will see your messages when they join') : $t('Private chat') }}</span>
          </span>
        </button>
        <button v-if="conv.kind === 'dm' && conv.other && !conv.other.blocked && conv.other.onChat" class="icon" :aria-label="$t('Voice call')" :title="$t('Voice call')" @click="tryCall(false)"><AppIcon name="phone" :size="19" /></button>
        <button v-if="conv.kind === 'dm' && conv.other && !conv.other.blocked && conv.other.onChat" class="icon" :aria-label="$t('Video call')" :title="$t('Video call')" @click="tryCall(true)">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2.5" /><path d="M16 10l6-3v10l-6-3" /></svg>
        </button>
        <button v-if="conv.kind === 'group' && conv.can.send" class="icon" :aria-label="$t('Group call')" :title="$t('Group call')" @click="groupCalls.start(conv.id)"><AppIcon name="phone" :size="19" /></button>
        <button class="icon" :aria-label="$t('Chat info')" @click="infoOpen = true"><AppIcon name="info" :size="20" /></button>
      </template>
    </header>
    <!-- A group call is going on: join it. -->
    <div v-if="conv?.groupCall && groupCalls.call?.id !== conv.groupCall.id" class="gcbar">
      <AppIcon name="phone" :size="16" />
      <span>{{ $t('Group call going on') }} · {{ conv.groupCall.joined }}/{{ conv.groupCall.max }}</span>
      <button type="button" class="btn btn-primary btn-sm" :disabled="conv.groupCall.joined >= conv.groupCall.max" @click="groupCalls.join(conv.groupCall.id)">
        {{ conv.groupCall.joined >= conv.groupCall.max ? $t('Full') : $t('Join') }}
      </button>
    </div>

    <div v-if="error" class="card empty">{{ error }} <RouterLink to="/chat" class="btn btn-ghost btn-sm">{{ $t('Back to chats') }}</RouterLink></div>
    <template v-else>
      <!-- Wallpaper (your choice; gold ones for VIP). Stays put while messages scroll. -->
      <ChatWallpaper class="wall" :kind="chatPrefs.wallpaper" />
      <div ref="scroller" class="msgs" @scroll.passive="onScrollPos">
        <div class="mod small muted"><AppIcon name="shield" :size="13" /> {{ $t('Chats are moderated to keep everyone safe.') }}</div>
        <button v-if="more" class="btn btn-ghost btn-sm older" @click="older">{{ $t('Older messages') }}</button>
        <template v-for="r in rows" :key="r.m.id">
          <div v-if="r.newDay" class="day small muted">{{ day(r.m.createdAt) }}</div>
          <div v-if="r.m.event?.type === 'pool_invite'" class="pinv card" :class="{ me: mine(r.m) }">
            <span class="pi-ico" aria-hidden="true"><AppIcon name="pool" :size="22" /></span>
            <span class="pi-txt">
              <strong>{{ mine(r.m) ? $t('You sent a pool challenge') : $t('{a} challenged you to pool', { a: r.m.username ?? $t('Someone') }) }}</strong>
              <span class="small muted">{{ $t('Room code') }} <b class="num">{{ r.m.event.code }}</b> · {{ time(r.m.createdAt) }}</span>
            </span>
            <button v-if="!mine(r.m)" class="btn btn-primary btn-sm" :disabled="joiningPool" @click="joinPool(r.m.event.code)">{{ $t('Join') }}</button>
            <RouterLink v-else to="/pool" class="btn btn-ghost btn-sm">{{ $t('Open table') }}</RouterLink>
          </div>
          <div v-else-if="r.m.event?.type === 'call_request' && !mine(r.m) && conv?.callPermit?.incoming && r.m.id === lastCallRequestId" class="pinv card">
            <span class="pi-ico" aria-hidden="true"><AppIcon name="phone" :size="22" /></span>
            <span class="pi-txt">
              <strong>{{ $t('{a} wants to call you', { a: r.m.username ?? $t('Someone') }) }}</strong>
              <span class="small muted">{{ $t('New account: allow voice and video calls from them?') }}</span>
            </span>
            <span class="pi-acts">
              <button class="btn btn-ghost btn-sm" :disabled="answeringPermit" @click="answerPermit(false)">{{ $t('Not now') }}</button>
              <button class="btn btn-primary btn-sm" :disabled="answeringPermit" @click="answerPermit(true)">{{ $t('Allow') }}</button>
            </span>
          </div>
          <p v-else-if="r.m.event" class="notice small">{{ eventText(r.m.event, r.m.username, t) }}</p>
          <div v-else :id="`m${r.m.id}`" class="msg" :class="{ me: mine(r.m) }">
            <PlayerAvatar v-if="conv?.kind === 'group' && !mine(r.m)" :avatar="r.m.avatar" :size="28" class="mav" :class="{ ghost: !r.showName }" />
            <span class="bcol">
            <button class="bubble" :class="{ del: r.m.deleted, hid: r.m.hidden, failed: r.m.pending === 'failed' }" @click="r.m.pending ? retry(r.m) : !r.m.deleted && (picked = r.m)">
              <span v-if="r.showName" class="who"><span :class="{ 'vip-name': vipOf(r.m.userId) }">{{ r.m.username }}</span><UserBadges :user-id="r.m.userId" :size="12" /></span>
              <span v-if="r.m.reply && !r.m.deleted && !r.m.hidden" class="quoted" role="link" @click.stop="jumpTo(r.m.reply.id)">
                <strong>{{ r.m.reply.username }}</strong><span>{{ quoteText(r.m.reply) }}</span>
              </span>
              <span v-if="r.m.deleted" class="body muted">{{ $t('Message deleted') }}</span>
              <span v-else-if="r.m.hidden" class="body muted">{{ $t('Message from a player you blocked') }}</span>
              <template v-else>
                <ChatMedia v-if="r.m.media" :media="r.m.media" :mine="mine(r.m)" />
                <span v-if="r.m.body" class="body">{{ r.m.body }}</span>
              </template>
              <span class="at">
                <span v-if="r.m.edited && !r.m.deleted" class="ed">{{ $t('edited') }}</span>{{ time(r.m.createdAt) }}
                <span v-if="r.m.pending === 'sending'" class="tk sending" role="img" :aria-label="$t('Sending')">🕓</span>
                <span v-else-if="r.m.pending === 'failed'" class="tk notsent">{{ $t('Not sent · tap to retry') }}</span>
                <span v-else-if="ticks(r.m)" class="tk" :class="ticks(r.m)" :aria-label="ticks(r.m) === 'read' ? $t('Read') : ticks(r.m) === 'delivered' ? $t('Delivered') : $t('Sent')">{{ ticks(r.m) === 'sent' ? '✓' : '✓✓' }}</span>
              </span>
            </button>
            <span v-if="r.m.reactions?.length && !r.m.deleted" class="reacts">
              <button v-for="x in r.m.reactions" :key="x.emoji" type="button" class="react" :class="{ on: x.users.includes(auth.user?.id ?? -1) }" @click="react(r.m, x.emoji)">
                {{ x.emoji }}<span v-if="x.users.length > 1" class="num">{{ x.users.length }}</span>
              </button>
            </span>
            </span>
          </div>
          <p v-if="risky(r.m)" class="warn small"><AppIcon name="info" :size="14" /> {{ $t('Careful: never send money or share your M-PESA PIN with someone from chat.') }}</p>
        </template>
        <p v-if="!msgs.length && conv" class="small muted hello">{{ conv.kind === 'group' ? $t('Say hello to the group!') : $t('Say hello!') }}</p>
      </div>

      <div v-if="conv?.kind === 'group' && !conv.can.send" class="card card-pad blockedbar small">
        <span><AppIcon name="megaphone" :size="14" /> {{ $t('Only admins can send messages in this group.') }}</span>
      </div>
      <div v-else-if="otherBlocked" class="card card-pad blockedbar small">
        {{ $t('You blocked this player.') }}
        <button class="btn btn-ghost btn-sm" @click="unblock(conv!.other!.id)">{{ $t('Unblock') }}</button>
      </div>
      <div v-else-if="rec" class="composer card recbar" role="status">
        <button type="button" class="icon danger" :aria-label="$t('Cancel recording')" @click="stopRecording(false)"><AppIcon name="trash" :size="20" /></button>
        <span class="recdot" aria-hidden="true" />
        <span class="num rect">{{ clockOf(recMs) }}</span>
        <span class="small muted recmax">{{ $t('max {n}s', { n: 60 }) }}</span>
        <button type="button" class="btn btn-primary send" :aria-label="$t('Send voice note')" @click="stopRecording(true)"><AppIcon name="chevron-right" :size="22" /></button>
      </div>
      <div v-if="(replyTo || editingMsg) && !rec && !(conv?.kind === 'group' && !conv.can.send) && !otherBlocked" class="card composebar small">
        <span class="cb-ico"><AppIcon :name="editingMsg ? 'edit' : 'chat'" :size="15" /></span>
        <span class="cb-txt">
          <strong>{{ editingMsg ? $t('Editing message') : $t('Replying to {n}', { n: replyTo?.username ?? '' }) }}</strong>
          <span class="muted">{{ editingMsg ? editingMsg.body : replyTo?.body || (replyTo?.media?.kind === 'image' ? $t('Photo') : replyTo?.media?.kind === 'video' ? $t('Video') : $t('Voice note')) }}</span>
        </span>
        <button type="button" class="icon" :aria-label="$t('Cancel')" @click="cancelCompose"><AppIcon name="close" :size="16" /></button>
      </div>
      <div v-if="emojiOpen && !rec" class="emojis card" role="dialog" :aria-label="$t('Emoji')">
        <button v-for="e in EMOJI" :key="e" type="button" class="emo" @click="addEmoji(e)">{{ e }}</button>
      </div>
      <div v-if="camMenu" class="cam-menu card">
        <button type="button" @click="camMenu = false; cameraInput?.click()"><AppIcon name="camera" :size="16" class="ei" /> {{ $t('Take a photo') }}</button>
        <button type="button" @click="camMenu = false; videoCamInput?.click()"><AppIcon name="video" :size="16" class="ei" /> {{ $t('Record a video') }}</button>
      </div>
      <div v-if="videoProgress !== null" class="vprog card" role="status">
        <span><AppIcon name="video" :size="16" class="ei" /> {{ videoProgress < 1 ? $t('Preparing video… {p}%', { p: Math.round(videoProgress * 100) }) : $t('Sending video… {p}%', { p: Math.round((sendPct ?? 0) * 100) }) }}</span>
        <span class="vbar"><i :style="{ width: `${Math.round((sendPct ?? videoProgress) * 100)}%` }" /></span>
      </div>
      <form v-if="!rec && !(conv?.kind === 'group' && !conv.can.send) && !otherBlocked" class="composer card" @submit.prevent="send(); emojiOpen = false">
        <input ref="photoInput" type="file" accept="image/*,video/*" class="sr-only" @change="pickPhoto" />
        <input ref="cameraInput" type="file" accept="image/*" capture="environment" class="sr-only" @change="pickPhoto" />
        <input ref="videoCamInput" type="file" accept="video/*" capture="environment" class="sr-only" @change="pickPhoto" />
        <button type="button" class="icon attach" :disabled="uploading" :aria-label="$t('Attach a photo')" :title="$t('Attach a photo')" @click="photoInput?.click()">
          <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" /></svg>
        </button>
        <div class="field">
          <textarea v-model="text" class="input" rows="1" maxlength="1000" :placeholder="$t('Type a message…')" :aria-label="$t('Message')" @keydown="onKey" @input="!editingMsg && chat.typing(id)" @focus="nearBottom = true; keepBottom()" />
          <button type="button" class="icon emo-btn" :class="{ on: emojiOpen }" :aria-label="$t('Emoji')" :aria-expanded="emojiOpen" @click="emojiOpen = !emojiOpen">
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" /><circle cx="9" cy="10" r=".6" fill="currentColor" /><circle cx="15" cy="10" r=".6" fill="currentColor" /></svg>
          </button>
          <button type="button" class="icon cam-btn" :disabled="uploading" :aria-label="$t('Camera')" :title="$t('Camera')" @click="camMenu = !camMenu">
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="14" rx="3" /><circle cx="12" cy="13" r="3.5" /><path d="M8.5 6l1.5-2h4l1.5 2" /></svg>
          </button>
        </div>
        <button v-if="text.trim() || !canRecord" class="btn btn-primary send" type="submit" :disabled="sending || !text.trim()" :aria-label="$t('Send')">
          <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3L10 14" /><path d="M21 3l-7 18-4-7-7-4z" /></svg>
        </button>
        <button v-else type="button" class="btn btn-primary send" :disabled="uploading" :aria-label="$t('Record a voice note')" @click="startRecording">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
        </button>
      </form>

      <!-- Photo preview before sending -->
      <BottomSheet :open="!!photo" :title="$t('Send photo')" @update:open="(o: boolean) => !o && (photo = null)">
        <form v-if="photo" class="menu" @submit.prevent="sendPhoto">
          <img :src="photo.data" alt="" class="preview" />
          <input v-model="caption" class="input" maxlength="1000" :placeholder="$t('Add a caption (optional)')" />
          <button class="btn btn-primary btn-block" type="submit" :disabled="uploading" :aria-busy="uploading">{{ $t('Send photo') }}</button>
        </form>
      </BottomSheet>
    </template>

    <!-- Message menu -->
    <BottomSheet :open="!!picked && !reportOpen" :title="$t('Message')" @update:open="(o: boolean) => !o && (picked = null)">
      <div v-if="picked" class="menu">
        <div class="rrow" role="group" :aria-label="$t('React')">
          <button v-for="e in REACTIONS" :key="e" type="button" class="remoji" :class="{ on: myReaction(picked) === e }" @click="react(picked, e)">{{ e }}</button>
        </div>
        <p v-if="picked.body" class="quote small">{{ picked.body }}</p>
        <button class="li" @click="startReply(picked)"><AppIcon name="chat" :size="18" /> {{ $t('Reply') }}</button>
        <button v-if="canEdit(picked)" class="li" @click="startEdit(picked)"><AppIcon name="edit" :size="18" /> {{ $t('Edit') }}</button>
        <button v-if="picked.body" class="li" @click="copyText(picked)"><AppIcon name="copy" :size="18" /> {{ $t('Copy text') }}</button>
        <button v-if="!mine(picked)" class="li" @click="reportOpen = true"><AppIcon name="flag" :size="18" /> {{ $t('Report this message') }}</button>
        <button v-if="mine(picked) || canModerate" class="li danger" @click="removeMsg(picked)"><AppIcon name="trash" :size="18" /> {{ $t('Delete message') }}</button>
        <button v-if="!mine(picked)" class="li danger" @click="block(picked.userId, picked.username)"><AppIcon name="lock" :size="18" /> {{ $t('Block {name}', { name: picked.username ?? '' }) }}</button>
      </div>
    </BottomSheet>

    <BottomSheet v-model:open="reportOpen" :title="$t('Report message')">
      <form class="menu" @submit.prevent="sendReport">
        <p class="small muted">{{ $t('Tell us what is wrong. Our team will review this chat and act.') }}</p>
        <div class="reasons">
          <button v-for="r in ['Threats or bullying', 'Scam or asking for money', 'Hate or insults', 'Spam']" :key="r" type="button" class="chip" :class="{ on: reason === $t(r) }" @click="reason = $t(r)">{{ $t(r) }}</button>
        </div>
        <textarea v-model="reason" class="input" rows="2" maxlength="300" :placeholder="$t('Or describe it')" />
        <button class="btn btn-primary btn-block" type="submit" :disabled="reason.trim().length < 3">{{ $t('Send report') }}</button>
      </form>
    </BottomSheet>

    <!-- Chat info -->
    <BottomSheet v-model:open="wallOpen" :title="$t('Chat wallpaper')">
      <div class="walls">
        <button v-for="w in WALLPAPERS" :key="w.key" type="button" class="wp" :class="{ on: chatPrefs.wallpaper === w.key, locked: w.vip && !chatPrefs.vip }" @click="pickWall(w.key, w.vip)">
          <ChatWallpaper :kind="w.key" class="wp-art" />
          <span class="wp-name"><AppIcon v-if="w.vip" name="crown" :size="13" filled class="ei ei-gold" /> {{ $t(w.name) }}</span>
          <span v-if="chatPrefs.wallpaper === w.key" class="wp-tick" aria-hidden="true">✓</span>
        </button>
      </div>
      <p class="small muted wp-note">{{ $t('Gold wallpapers are for VIP members. Your choice applies to all your chats.') }}</p>
    </BottomSheet>
    <BottomSheet v-model:open="infoOpen" :title="conv?.kind === 'group' ? $t('Group') : $t('Private chat')">
      <div v-if="conv" class="menu">
        <div class="cprefs">
          <button class="li" @click="conv.muted ? setPrefs({ mute: 'off' }) : (muteOpen = !muteOpen)">
            <AppIcon :name="conv.muted ? 'bell' : 'bell-off'" :size="18" /> {{ conv.muted ? $t('Unmute') : $t('Mute notifications') }}
            <span v-if="mutedLabel" class="small muted">· {{ mutedLabel }}</span>
          </button>
          <div v-if="muteOpen && !conv.muted" class="mute-opts">
            <button class="btn btn-ghost btn-sm" @click="setPrefs({ mute: '8h' })">{{ $t('8 hours') }}</button>
            <button class="btn btn-ghost btn-sm" @click="setPrefs({ mute: '1w' })">{{ $t('1 week') }}</button>
            <button class="btn btn-ghost btn-sm" @click="setPrefs({ mute: 'always' })">{{ $t('Always') }}</button>
          </div>
          <button class="li" @click="setPrefs({ pinned: !conv.pinned })"><AppIcon name="pin" :size="18" /> {{ conv.pinned ? $t('Unpin chat') : $t('Pin to the top') }}</button>
          <button class="li" @click="wallOpen = true"><AppIcon name="palette" :size="18" /> {{ $t('Chat wallpaper') }}</button>
          <button class="li" @click="setPrefs({ archived: !conv.archived })"><AppIcon name="download" :size="18" /> {{ conv.archived ? $t('Unarchive chat') : $t('Archive chat') }}</button>
        </div>
        <template v-if="conv.kind === 'group'">
          <div class="gprof">
            <div class="gpic">
              <GroupAvatar :id="conv.id" :photo-at="conv.photoAt" :size="96" />
              <template v-if="conv.can.editInfo">
                <input ref="groupPhotoInput" type="file" accept="image/*" class="sr-only" @change="pickGroupPhoto" />
                <button type="button" class="cam" :aria-label="$t('Change group photo')" @click="groupPhotoInput?.click()"><AppIcon name="edit" :size="14" /></button>
              </template>
            </div>
            <button v-if="conv.can.editInfo && conv.photoAt" type="button" class="linkish small" @click="removeGroupPhoto">{{ $t('Remove photo') }}</button>
            <template v-if="!editing">
              <h2 class="gname">{{ conv.name }}</h2>
              <p class="gdesc small" :class="{ muted: !conv.description }">{{ conv.description || (conv.can.editInfo ? $t('Add a group description') : '') }}</p>
              <button v-if="conv.can.editInfo" type="button" class="btn btn-ghost btn-sm" @click="editing = true"><AppIcon name="edit" :size="14" /> {{ $t('Edit name and description') }}</button>
            </template>
            <form v-else class="gedit" @submit.prevent="saveInfo">
              <input v-model="editName" class="input" maxlength="40" :aria-label="$t('Group name')" />
              <textarea v-model="editDesc" class="input" rows="3" maxlength="300" :placeholder="$t('What is this group about? Rules, kick-off times...')" />
              <span class="gbtns"><button type="button" class="btn btn-ghost btn-sm" @click="editing = false">{{ $t('Cancel') }}</button><button class="btn btn-primary btn-sm" type="submit" :disabled="editName.trim().length < 3">{{ $t('Save') }}</button></span>
            </form>
          </div>

          <div v-if="requests.length" class="reqs">
            <h3>{{ $t('Waiting to join') }}</h3>
            <div v-for="r in requests" :key="r.userId" class="mem">
              <PlayerAvatar :avatar="r.avatar" :size="34" />
              <span class="mn"><strong>{{ r.username }}</strong><span v-if="r.addedBy" class="small muted"> · {{ $t('added by {n}', { n: r.addedBy }) }}</span></span>
              <button class="btn btn-primary btn-sm" @click="decide(r, true)">{{ $t('Let in') }}</button>
              <button class="btn btn-ghost btn-sm" @click="decide(r, false)">{{ $t('Decline') }}</button>
            </div>
          </div>

          <div v-if="conv.can.settings && conv.settings" class="gsets">
            <h3>{{ $t('Group settings') }}</h3>
            <div v-for="st in SETTINGS" :key="st.key" class="gset">
              <span><strong>{{ $t(st.label) }}</strong><span class="small muted">{{ $t(st.hint) }}</span></span>
              <span class="seg small-seg">
                <button type="button" class="seg-btn" :class="{ active: conv.settings[st.key] === 'all' }" @click="setSetting({ [st.key]: 'all' })">{{ $t('All members') }}</button>
                <button type="button" class="seg-btn" :class="{ active: conv.settings[st.key] === 'admins' }" @click="setSetting({ [st.key]: 'admins' })">{{ $t('Only admins') }}</button>
              </span>
            </div>
            <label class="gset tog">
              <span><strong>{{ $t('Approve new members') }}</strong><span class="small muted">{{ $t('People joining with the invite code, or added by members, wait for an admin') }}</span></span>
              <input type="checkbox" :checked="conv.settings.approve" @change="setSetting({ approve: ($event.target as HTMLInputElement).checked })" />
            </label>
          </div>

          <div v-if="conv.inviteCode" class="code">
            <span class="small muted">{{ $t('Invite code: anyone with it can join') }}</span>
            <span class="row-c"><strong class="num">{{ conv.inviteCode }}</strong>
              <button class="btn btn-ghost btn-sm" @click="copyCode"><AppIcon name="copy" :size="14" /> {{ $t('Copy') }}</button>
              <button class="btn btn-ghost btn-sm" @click="showQr">{{ qrOpen ? $t('Hide QR') : $t('QR code') }}</button>
              <button v-if="canModerate" class="btn btn-ghost btn-sm" @click="newCode">{{ $t('New code') }}</button></span>
          </div>
          <div v-if="qrOpen && conv.inviteCode" class="qr-card">
            <p class="qr-name">{{ conv.name }}</p>
            <img v-if="qrImg" :src="qrImg" :alt="$t('QR code to join {name}', { name: conv.name })" class="qr-img" />
            <div v-else class="qr-img skeleton" />
            <p class="small muted">{{ $t('Scan with any phone camera to join') }}</p>
            <div class="qr-acts">
              <button class="btn btn-primary btn-sm" @click="shareInvite"><AppIcon name="share" :size="14" /> {{ $t('Share link') }}</button>
              <a v-if="qrImg" :href="qrImg" :download="`echostake-${conv.inviteCode}.png`" class="btn btn-ghost btn-sm"><AppIcon name="download" :size="14" /> {{ $t('Save QR') }}</a>
            </div>
          </div>
          <form v-if="conv.can.add" class="add" @submit.prevent="addMember">
            <input v-model="addName" class="input" :placeholder="$t('Add a player by username')" autocomplete="off" autocapitalize="off" />
            <button class="btn btn-primary btn-sm" type="submit" :disabled="addName.trim().length < 3">{{ $t('Add') }}</button>
          </form>
          <h3>{{ $t('{n} members', { n: conv.members }) }}</h3>
          <div v-for="m in conv.memberList" :key="m.id" class="mem">
            <button v-if="m.id !== auth.user?.id && !m.blockedByMe" type="button" class="mtap" :aria-label="$t('Message {name} privately', { name: m.username ?? '' })" :disabled="opening === m.id" @click="messageMember(m)">
              <span class="avw"><PlayerAvatar :avatar="m.avatar" :size="34" /><OnlineDot :user-id="m.id" :size="10" /></span>
              <span class="mn"><strong><span :class="{ 'vip-name': vipOf(m.id) }">{{ m.username }}</span><UserBadges :user-id="m.id" :size="13" /></strong><span v-if="m.role !== 'member'" class="small muted"> · {{ m.role === 'owner' ? $t('Owner') : $t('Admin') }}</span></span>
              <span class="dm small"><AppIcon name="chat" :size="15" /> {{ $t('Message') }}</span>
            </button>
            <template v-else>
              <PlayerAvatar :avatar="m.avatar" :size="34" />
              <span class="mn"><strong><span :class="{ 'vip-name': vipOf(m.id) }">{{ m.username }}</span><UserBadges :user-id="m.id" :size="13" /></strong><span v-if="m.id === auth.user?.id" class="small muted"> · {{ $t('You') }}</span><span v-if="m.role !== 'member'" class="small muted"> · {{ m.role === 'owner' ? $t('Owner') : $t('Admin') }}</span></span>
            </template>
            <template v-if="m.id !== auth.user?.id">
              <button v-if="conv.role === 'owner'" class="btn btn-ghost btn-sm" @click="setRole(m, m.role === 'admin' ? 'member' : 'admin')">{{ m.role === 'admin' ? $t('Remove admin') : $t('Make admin') }}</button>
              <button v-if="canModerate && m.role !== 'owner' && !(m.role === 'admin' && conv.role !== 'owner')" class="btn btn-ghost btn-sm" @click="removeMember(m)">{{ $t('Remove') }}</button>
              <button v-if="!m.blockedByMe" class="btn btn-ghost btn-sm" @click="block(m.id, m.username)">{{ $t('Block') }}</button>
              <button v-else class="btn btn-ghost btn-sm" @click="unblock(m.id)">{{ $t('Unblock') }}</button>
            </template>
          </div>
          <button class="li danger" @click="leave"><AppIcon name="logout" :size="18" /> {{ $t('Leave group') }}</button>
        </template>
        <template v-else-if="conv.other">
          <button v-if="!conv.other.blocked" class="li danger" @click="block(conv.other.id, conv.name)"><AppIcon name="lock" :size="18" /> {{ $t('Block {name}', { name: conv.name }) }}</button>
          <button v-else class="li" @click="unblock(conv.other.id)">{{ $t('Unblock {name}', { name: conv.name }) }}</button>
        </template>
        <p class="small muted">{{ $t('Chats are moderated. Report anything that worries you.') }}</p>
      </div>
    </BottomSheet>
  </div>
</template>

<style scoped>
.gcbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 6px 0 2px;
  padding: 8px 10px 8px 14px;
  border-radius: 14px;
  border: 1px solid rgba(57, 221, 160, 0.4);
  background: var(--violet-soft);
  color: var(--violet);
  font-weight: 800;
  font-size: 13px;
}
.gcbar span {
  flex: 1;
  color: var(--text);
}
.chat {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 760px;
  margin: 0 auto;
  height: calc(100dvh - var(--topbar-h) - 40px);
}
/* In the desktop two-pane layout the chat fills its pane; no back button needed. */
@media (min-width: 1023px) {
  .chat.embedded {
    max-width: none;
    height: 100%;
  }
  .chat.embedded .back {
    display: none;
  }
}
@media (max-width: 1022px) {
  .chat {
    height: calc(100dvh - var(--topbar-h) - var(--bottom-nav-h) - 36px - env(safe-area-inset-bottom));
  }
}
.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
}
.back,
.icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: 50%;
  background: none;
  color: inherit;
}
.gav {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: linear-gradient(135deg, #8b5cf6, #ff3d6e);
  color: #fff;
}
.who-btn {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--r);
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.who-btn:hover {
  background: var(--surface-2);
}
.mtap {
  flex: 1 1 220px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--r);
  background: none;
  color: inherit;
  text-align: left;
}
.mtap:hover {
  background: var(--surface-2);
}
.mtap .dm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  color: var(--coral);
  font-weight: 700;
}
.pinv {
  align-self: center;
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(100%, 380px);
  margin: 6px auto;
  padding: 10px 12px;
  border: 1px solid rgba(214, 180, 106, 0.45);
  background: linear-gradient(135deg, rgba(7, 91, 60, 0.35), rgba(16, 20, 18, 0.6));
}
.pi-acts {
  display: flex;
  gap: 6px;
  flex: none;
}
.pi-ico {
  font-size: 26px;
}
.pi-txt {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.presence {
  color: var(--muted);
}
.presence.on {
  color: #22c55e;
  font-weight: 700;
}
.title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.title strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.msgs {
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 2px 10px;
}
.mod {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  margin-bottom: 6px;
}
.older {
  align-self: center;
}
.day {
  align-self: center;
  margin: 8px 0 4px;
  padding: 2px 10px;
  border-radius: var(--pill);
  background: var(--surface-2);
}
.msg {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  max-width: 82%;
}
.msg.me {
  align-self: flex-end;
}
.mav.ghost {
  visibility: hidden;
}
.bubble {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 70px;
  padding: 7px 11px 5px;
  border: 0;
  border-radius: 16px 16px 16px 4px;
  background: var(--surface-2);
  color: var(--text);
  text-align: left;
  animation: pop-in 0.2s var(--ease);
}
.me .bubble {
  border-radius: 16px 16px 4px 16px;
  background: linear-gradient(135deg, #ff7a45, #ff3d6e);
  color: #fff;
}
.bubble.del,
.bubble.hid {
  background: none;
  border: 1px dashed var(--border);
}
.who {
  font-size: 12px;
  font-weight: 800;
  color: var(--coral);
}
.body {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.35;
}
.at {
  align-self: flex-end;
  font-size: 10px;
  opacity: 0.7;
}
@keyframes pop-in {
  from {
    transform: translateY(6px) scale(0.98);
    opacity: 0;
  }
}
.warn {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 4px 34px;
  color: var(--warn, #e0a100);
  font-weight: 600;
}
.hello {
  text-align: center;
  margin-top: 20px;
}
.composer {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 8px;
}
.composer textarea {
  flex: 1;
  resize: none;
  min-height: 44px;
  max-height: 120px;
  field-sizing: content;
}
.send {
  width: 48px;
  min-width: 48px;
  padding: 0;
  border-radius: 50%;
}
.attach {
  flex: none;
  color: var(--muted);
}
.recbar {
  align-items: center;
}
.recdot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--danger);
  animation: recpulse 1s ease-in-out infinite;
}
.rect {
  font-weight: 800;
  font-size: 18px;
}
.recmax {
  flex: 1;
}
@keyframes recpulse {
  50% {
    opacity: 0.3;
  }
}
.preview {
  max-width: 100%;
  max-height: 50vh;
  object-fit: contain;
  border-radius: 12px;
  align-self: center;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
.gprof {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  text-align: center;
}
.gpic {
  position: relative;
}
.cam {
  position: absolute;
  right: 0;
  bottom: 0;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 50%;
  background: var(--coral);
  color: var(--coral-ink);
  box-shadow: 0 0 0 3px var(--surface);
}
.gname {
  margin: 4px 0 0;
}
.gdesc {
  margin: 0;
  max-width: 420px;
  white-space: pre-wrap;
}
.gedit {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.gbtns {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
.gsets,
.reqs {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gset {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.gset > span:first-child {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 180px;
}
.gset.tog {
  cursor: pointer;
}
.gset.tog input {
  width: 22px;
  height: 22px;
  flex: none;
}
.linkish {
  border: 0;
  background: none;
  padding: 0;
  color: var(--coral);
  font-weight: 700;
}
.notice {
  align-self: center;
  max-width: 86%;
  margin: 6px 0;
  padding: 4px 12px;
  border-radius: var(--pill);
  background: var(--surface-2);
  color: var(--muted);
  text-align: center;
}
.bcol {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.me .bcol {
  align-items: flex-end;
}
.quoted {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 2px 0 4px;
  padding: 5px 8px;
  border-left: 3px solid var(--coral);
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.12);
  font-size: 12px;
  cursor: pointer;
  max-width: 260px;
}
.me .quoted {
  border-left-color: #fff;
  background: rgba(0, 0, 0, 0.18);
}
.quoted span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.85;
}
.msg.flash .bubble {
  animation: flashmsg 1.2s ease-out;
}
@keyframes flashmsg {
  0%, 40% { box-shadow: 0 0 0 3px var(--coral); }
  100% { box-shadow: 0 0 0 0 transparent; }
}
.at {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ed {
  font-style: italic;
}
.tk {
  font-size: 11px;
  letter-spacing: -2px;
}
.tk.read {
  color: #7dd3fc;
  font-weight: 800;
}
.tk.sending {
  letter-spacing: 0;
  opacity: 0.75;
}
.tk.notsent {
  letter-spacing: 0;
  color: #fca5a5;
  font-weight: 700;
}
.bubble.failed {
  opacity: 0.75;
  outline: 1px dashed #f87171;
}
.reacts {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin: -4px 6px 2px;
  position: relative;
  z-index: 1;
}
.react {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-height: 26px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: var(--pill);
  background: var(--surface);
  font-size: 14px;
}
.react.on {
  border-color: var(--coral);
  background: color-mix(in srgb, var(--coral) 14%, var(--surface));
}
.react .num {
  font-size: 11px;
  font-weight: 700;
}
.rrow {
  display: flex;
  justify-content: space-between;
  gap: 4px;
}
.remoji {
  width: 42px;
  height: 42px;
  border: 0;
  border-radius: 50%;
  background: var(--surface-2);
  font-size: 22px;
  transition: transform 0.12s var(--ease);
}
.remoji:hover {
  transform: scale(1.15);
}
.remoji.on {
  background: color-mix(in srgb, var(--coral) 25%, var(--surface-2));
}
.composebar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-left: 3px solid var(--coral);
}
.cb-ico {
  color: var(--coral);
}
.cb-txt {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.cb-txt span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.typing {
  color: var(--coral);
  font-weight: 700;
}
.blockedbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.menu {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px 16px 18px;
}
.quote {
  margin: 0;
  padding: 8px 10px;
  border-left: 3px solid var(--coral);
  background: var(--surface-2);
  border-radius: 6px;
  white-space: pre-wrap;
  max-height: 120px;
  overflow: auto;
}
.li {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 48px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  color: inherit;
  text-align: left;
  font-weight: 600;
}
.danger {
  color: var(--danger);
}
.reasons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip.on {
  background: var(--coral);
  color: var(--coral-ink);
  border-color: var(--coral);
}
.code {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px;
  border-radius: var(--r);
  background: var(--surface-2);
}
.row-c {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.row-c strong {
  font-size: 18px;
  letter-spacing: 0.08em;
}
.add {
  display: flex;
  gap: 8px;
}
h3 {
  margin: 4px 0 0;
  font-size: var(--fs-sm);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.mem {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mn {
  flex: 1;
  min-width: 100px;
}
@media (prefers-reduced-motion: reduce) {
  .bubble {
    animation: none;
  }
}

/* ---------- EchoStake 2.0 chat ---------- */
.chat {
  gap: 0;
}
@media (max-width: 1022px) {
  /* The conversation fills the phone: no app bars; the keyboard resizes the page. */
  .chat {
    height: calc(100dvh - 12px - env(safe-area-inset-bottom));
    margin: -4px -12px 0;
    max-width: none;
  }
}
/* Header: emerald glass with a gold edge. */
.bar {
  position: relative;
  z-index: 2;
  padding: 10px 12px;
  border-radius: 0 0 22px 22px;
  border: 0;
  border-bottom: 1px solid rgba(214, 180, 106, 0.55);
  background: radial-gradient(140% 120% at 80% 0%, rgba(20, 160, 107, 0.28), transparent 60%), linear-gradient(180deg, #0c1a14, #07100c);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45);
}
.bar .back {
  color: #e6c987;
}
.bar .icon {
  border: 1px solid rgba(214, 180, 106, 0.55);
  border-radius: 50%;
  color: #e6c987;
  background: rgba(0, 0, 0, 0.25);
}
.who-btn .avw :deep(.pa),
.who-btn > :deep(.pa) {
  box-shadow: 0 0 0 2px #0a120e, 0 0 0 3.5px #d6b46a;
}
.title strong {
  font-size: 17px;
  color: #fff;
}
/* Messages: a quiet backdrop with a faint emerald glow and a gold light streak. */
.msgs {
  gap: 6px;
  padding: 12px 10px 14px;
  background:
    linear-gradient(125deg, transparent 58%, rgba(214, 180, 106, 0.07) 60%, transparent 63%),
    radial-gradient(80% 50% at 20% 30%, rgba(13, 90, 60, 0.18), transparent 70%),
    radial-gradient(60% 40% at 90% 90%, rgba(13, 90, 60, 0.14), transparent 70%);
}
.mod,
.day {
  align-self: center;
  padding: 5px 14px;
  border-radius: var(--pill);
  border: 1px solid rgba(214, 180, 106, 0.35);
  background: rgba(10, 16, 13, 0.75);
  color: #e6c987;
}
.mod {
  color: var(--muted);
}
.msg {
  max-width: 84%;
}
/* Incoming: dark charcoal green. Outgoing: emerald gradient with a fine edge. */
.bubble {
  padding: 9px 13px 6px;
  border-radius: 18px 18px 18px 6px;
  background: linear-gradient(180deg, #17221d, #111a16);
  border: 1px solid rgba(255, 255, 255, 0.06);
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.3);
  font-size: 15px;
  animation: msg-in-left 0.28s var(--ease);
}
.me .bubble {
  border-radius: 18px 18px 6px 18px;
  background: linear-gradient(160deg, #0f7a52 0%, #0a5e3f 55%, #084a32 100%);
  border: 1px solid rgba(110, 240, 190, 0.28);
  color: #fff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 6px 18px rgba(0, 0, 0, 0.35);
  animation-name: msg-in-right;
}
:root[data-theme='light'] .bubble:not(.me .bubble) {
  background: var(--surface);
  color: var(--text);
  border-color: var(--border);
}
.at {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  opacity: 0.75;
}
.tk {
  font-size: 12px;
  font-weight: 800;
  color: rgba(255, 255, 255, 0.7);
}
.tk.delivered {
  color: rgba(255, 255, 255, 0.85);
}
.tk.read {
  color: #53bdeb;
}
@keyframes msg-in-left {
  from {
    opacity: 0;
    transform: translateX(-10px) scale(0.98);
  }
}
@keyframes msg-in-right {
  from {
    opacity: 0;
    transform: translateX(10px) scale(0.98);
  }
}
/* Composer: one glass pill with a gold edge; gold paper-plane send. */
.composer {
  align-items: center;
  gap: 8px;
  margin: 6px 8px 0;
  padding: 6px;
  border-radius: 30px;
  border: 1px solid rgba(214, 180, 106, 0.5);
  background: linear-gradient(180deg, #0f1814, #0a100d);
  box-shadow: 0 -6px 20px rgba(0, 0, 0, 0.35);
}
.composer .attach {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 1px solid rgba(214, 180, 106, 0.3);
  color: #e6c987;
}
.field {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-end;
  gap: 2px;
  padding: 0 4px 0 2px;
  border-radius: 22px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.06);
}
.field textarea {
  flex: 1;
  border: 0;
  background: transparent;
  box-shadow: none;
  min-height: 42px;
  padding: 10px 10px;
  font-size: 15px;
}
.field textarea:focus {
  outline: none;
  box-shadow: none;
}
.field .icon {
  width: 38px;
  height: 42px;
  color: #e6c987;
  background: none;
}
.emo-btn.on {
  color: #39dda0;
}
.send {
  width: 50px;
  min-width: 50px;
  height: 50px;
  background: var(--gold-grad);
  color: #15110a;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 6px 18px rgba(214, 180, 106, 0.35);
}
.send:disabled {
  opacity: 0.85;
  filter: saturate(0.7);
}
/* Emoji picker, just above the composer. */
.emojis {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(42px, 1fr));
  gap: 2px;
  margin: 6px 8px 0;
  padding: 8px;
  max-height: 190px;
  overflow-y: auto;
  border-radius: 18px;
  border: 1px solid rgba(214, 180, 106, 0.35);
  animation: msg-in-right 0.2s var(--ease);
}
.emo {
  height: 42px;
  border: 0;
  border-radius: 10px;
  background: none;
  font-size: 22px;
  cursor: pointer;
}
.emo:hover {
  background: rgba(214, 180, 106, 0.12);
}
@media (prefers-reduced-motion: reduce) {
  .bubble,
  .emojis {
    animation: none;
  }
}

/* The chat wallpaper sits behind the messages and doesn't scroll with them. */
.chat {
  position: relative;
}
.chat > .wall {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  border-radius: inherit;
  opacity: 0.55;
}
.wall svg {
  width: 100%;
  height: 100%;
}
/* Everything in the chat sits above the wallpaper. */
.chat > :not(.wall) {
  position: relative;
  z-index: 1;
}
.msgs {
  background: transparent;
}
:root[data-theme='light'] .wall {
  opacity: 0.12;
}

.cprefs {
  display: flex;
  flex-direction: column;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--border);
}
.mute-opts {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding: 4px 0 8px 34px;
}
.qr-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin: 6px 0 12px;
  padding: 16px;
  border-radius: 20px;
  background: radial-gradient(120% 80% at 50% 0%, rgba(214, 180, 106, 0.16), transparent 60%), linear-gradient(180deg, #0f1814, #0a100d);
  border: 1px solid rgba(214, 180, 106, 0.45);
  text-align: center;
}
.qr-name {
  margin: 0;
  font-family: var(--display);
  font-weight: 800;
  font-size: var(--fs-lg);
  color: #e6c987;
}
.qr-img {
  width: min(240px, 70vw);
  aspect-ratio: 1;
  border-radius: 14px;
  border: 6px solid #fff;
  box-shadow: 0 0 0 2px #d6b46a, 0 10px 26px rgba(0, 0, 0, 0.45);
  background: #fff;
}
.qr-acts {
  display: flex;
  gap: 8px;
}
.walls {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 10px;
}
.wp {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 14px;
  background: none;
  color: inherit;
  cursor: pointer;
}
.wp.on {
  border-color: #d6b46a;
}
.wp-art {
  display: block;
  width: 100%;
  aspect-ratio: 9 / 15;
  border-radius: 12px;
  overflow: hidden;
  background: #050706;
}
.wp.locked .wp-art {
  filter: saturate(0.6) brightness(0.7);
}
.wp-name {
  font-size: 12px;
  font-weight: 700;
  text-align: center;
}
.wp-tick {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--gold-grad);
  color: #15110a;
  font-weight: 900;
}
.wp-note {
  margin: 12px 0 0;
}
.cam-menu,
.vprog {
  display: flex;
  gap: 8px;
  margin: 6px 8px 0;
  padding: 8px;
  border-radius: 16px;
  border: 1px solid rgba(214, 180, 106, 0.4);
}
.cam-menu button {
  flex: 1;
  min-height: 42px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font-weight: 700;
}
.vprog {
  flex-direction: column;
  font-weight: 700;
}
.vbar {
  display: block;
  height: 5px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
}
.vbar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #39dda0, #d6b46a);
}
</style>
