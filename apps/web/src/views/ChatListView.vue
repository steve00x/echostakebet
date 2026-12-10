<script setup lang="ts">
import EmptyState from '@/components/ui/EmptyState.vue';
// Chat: private chats and groups. A player needs a username (so their number
// stays private) and must accept the moderation notice before the first chat.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import BottomSheet from '@/components/BottomSheet.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import OnlineDot from '@/components/ui/OnlineDot.vue';
import StatusRow from '@/components/chat/StatusRow.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { useBadges } from '@/stores/badges';
import { usePresenceOf } from '@/stores/presence';
import GroupAvatar from '@/components/chat/GroupAvatar.vue';
import UsernameSheet from '@/components/UsernameSheet.vue';
import { ApiError, get, post, put } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { useChat } from '@/stores/chat';
import { timeAgo } from '@/utils/format';
import { t } from '@/i18n';

interface Status { enabled: boolean; hasUsername: boolean; accepted: boolean; bannedUntil: number | null; banReason: string | null; findByPhone: boolean; readReceipts: boolean; showOnline: boolean }
interface Conv {
  id: number; kind: 'dm' | 'group'; name: string; avatar: string | null; photoAt?: number | null; members: number; unread: number; lastAt: number;
  muted?: boolean; pinned?: boolean; archived?: boolean;
  other: { id: number; blocked: boolean } | null; last: { body: string | null; event?: boolean; media?: 'image' | 'audio' | 'video' | null; from: string | null; mine: boolean } | null;
}
/** A search result: `name` is the username, or a masked number for someone without one. */
interface Found { id: number; username: string | null; name: string; avatar: string; onChat: boolean }

const props = withDefaults(defineProps<{ embedded?: boolean; activeId?: number | null; jarvisActive?: boolean }>(), { embedded: false, activeId: null, jarvisActive: false });
const emit = defineEmits<{ ready: [boolean] }>();
const auth = useAuth();
const ui = useUi();
const chat = useChat();
const router = useRouter();
const status = ref<Status | null>(null);
const list = ref<Conv[] | null>(null);
const showArchived = ref(false);
const archivedCount = computed(() => (list.value ?? []).filter((c) => c.archived).length);
const shown = computed(() => (list.value ?? []).filter((c) => !!c.archived === showArchived.value));
usePresenceOf(() => (list.value ?? []).map((c) => (c.kind === 'dm' && !c.other?.blocked ? c.other?.id : null)));
const nameOpen = ref(false);
// Jarvis, the owner's EV bot assistant: a private chat for the CEO and Directors only
const hasJarvis = computed(() => !!auth.user?.permissions?.includes('ev-bot' as never));
const busy = ref(false);

async function load() {
  try {
    status.value = await get<Status>('/chat/status');
    if (status.value.enabled && status.value.hasUsername && status.value.accepted && !status.value.bannedUntil) {
      list.value = (await get<{ conversations: Conv[] }>('/chat')).conversations;
      void chat.refresh();
    }
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not load chat'), 'error');
  }
}
async function accept() {
  busy.value = true;
  try {
    status.value = await post<Status>('/chat/accept');
    await load();
  } finally {
    busy.value = false;
  }
}
watch(() => auth.user?.username, (n, o) => n && n !== o && load());

// Live: a new message moves its chat to the top.
let off: (() => void) | undefined;
onMounted(() => {
  load();
  off = chat.onMessage(() => {
    if (list.value) void get<{ conversations: Conv[] }>('/chat').then((r) => (list.value = r.conversations)).catch(() => undefined);
  });
});
onBeforeUnmount(() => off?.());

// ---- Start a private chat ----
const dmOpen = ref(false);
const q = ref('');
const found = ref<Found[]>([]);
let qTimer: ReturnType<typeof setTimeout> | undefined;
watch(q, (v) => {
  clearTimeout(qTimer);
  if (v.trim().length < 2) return (found.value = []);
  qTimer = setTimeout(async () => {
    try {
      found.value = (await get<{ players: Found[] }>(`/chat/players?q=${encodeURIComponent(v.trim())}`)).players;
    } catch {
      found.value = [];
    }
  }, 250);
});
async function startDm(p: Found) {
  try {
    const { id } = await post<{ id: number }>('/chat/dm', p.username ? { username: p.username } : { userId: p.id });
    dmOpen.value = false;
    router.push(`/chat/${id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not start the chat'), 'error');
  }
}

// ---- New group ----
const groupOpen = ref(false);
const groupName = ref('');
const picked = ref<Found[]>([]);
const gq = ref('');
const gFound = ref<Found[]>([]);
let gTimer: ReturnType<typeof setTimeout> | undefined;
watch(gq, (v) => {
  clearTimeout(gTimer);
  if (v.trim().length < 2) return (gFound.value = []);
  gTimer = setTimeout(async () => {
    try {
      gFound.value = (await get<{ players: Found[] }>(`/chat/players?q=${encodeURIComponent(v.trim())}`)).players.filter((p) => p.onChat && p.username && !picked.value.some((x) => x.id === p.id)); // groups: players on chat only
    } catch {
      gFound.value = [];
    }
  }, 250);
});
function pick(p: Found) {
  picked.value.push(p);
  gq.value = '';
  gFound.value = [];
}
async function createGroup() {
  busy.value = true;
  try {
    const { id } = await post<{ id: number }>('/chat/groups', { name: groupName.value, usernames: picked.value.map((p) => p.username) });
    groupOpen.value = false;
    groupName.value = '';
    picked.value = [];
    router.push(`/chat/${id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not create the group'), 'error');
  } finally {
    busy.value = false;
  }
}

// ---- Join with a code ----
const joinOpen = ref(false);
const code = ref('');
async function join() {
  busy.value = true;
  try {
    const { id, pending } = await post<{ id: number; pending: boolean }>('/chat/join', { code: code.value });
    joinOpen.value = false;
    code.value = '';
    if (pending) ui.toast(t('Request sent. A group admin will let you in.'), 'success');
    else router.push(`/chat/${id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('That invite code is not valid'), 'error');
  } finally {
    busy.value = false;
  }
}

/** Typing digits: only a full number is searched (never part of one). */
const looksLikeNumber = (v: string) => /^[+\d\s()-]+$/.test(v.trim());

async function setShowOnline(on: boolean) {
  try {
    status.value = await put<Status>('/chat/privacy', { showOnline: on });
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
async function setReceipts(on: boolean) {
  try {
    status.value = await put<Status>('/chat/privacy', { readReceipts: on });
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
async function setFindByPhone(on: boolean) {
  try {
    status.value = await put<Status>('/chat/privacy', { findByPhone: on });
    ui.toast(on ? t('Players who have your number can find you') : t('Only your username can be searched now'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}

const ready = computed(() => !!status.value && status.value.enabled && status.value.hasUsername && status.value.accepted && !status.value.bannedUntil);
watch(ready, (r) => emit('ready', r), { immediate: true });
// Opening a chat clears its unread count: refresh the list a moment later.
watch(() => props.activeId, () => {
  if (ready.value) setTimeout(() => get<{ conversations: Conv[] }>('/chat').then((r) => (list.value = r.conversations)).catch(() => undefined), 600);
});
const preview = (c: Conv) => {
  if (!c.last) return t('No messages yet');
  if (c.last.body === null) return t('Message deleted');
  if (c.last.event) return c.last.body ?? '';
  const who = c.last.mine ? t('You') + ': ' : c.kind === 'group' && c.last.from ? c.last.from + ': ' : '';
  const what = c.last.media === 'image' ? `📷 ${c.last.body || t('Photo')}` : c.last.media === 'audio' ? `🎤 ${t('Voice note')}` : c.last.media === 'video' ? `🎬 ${c.last.body || t('Video')}` : c.last.body;
  return who + what;
};
const dateTime = (ts: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
// VIP members get a gold name and a crown frame.
const badgeStore = useBadges();
const vipOf = (id: number | null | undefined) => !!badgeStore.of(id)?.vip;
</script>

<template>
  <div class="chats" :class="{ page: !embedded, embedded }">
    <header class="ch">
      <h1><AppIcon name="chat" :size="24" /> {{ $t('Chat') }}</h1>
      <div v-if="ready" class="acts">
        <button class="btn btn-primary btn-sm" @click="dmOpen = true"><AppIcon name="plus" :size="16" /> {{ $t('New chat') }}</button>
        <button class="btn btn-ghost btn-sm" @click="groupOpen = true"><AppIcon name="users" :size="16" /> {{ $t('New group') }}</button>
        <button class="btn btn-ghost btn-sm" @click="joinOpen = true">{{ $t('Join with code') }}</button>
      </div>
    </header>

    <div v-if="!status" class="card"><div v-for="i in 4" :key="i" class="skeleton" style="height: 60px; margin: 10px" /></div>

    <div v-else-if="!status.enabled" class="card empty">{{ $t('Chat is paused right now. Please check back soon.') }}</div>

    <section v-else-if="!status.hasUsername" class="card card-pad gate">
      <AppIcon name="user" :size="34" />
      <h2>{{ $t('Choose a username to chat') }}</h2>
      <p class="muted">{{ $t('Other players see your username, never your phone number.') }}</p>
      <button class="btn btn-primary" @click="nameOpen = true">{{ $t('Choose a username') }}</button>
    </section>

    <section v-else-if="!status.accepted" class="card card-pad gate">
      <AppIcon name="shield" :size="34" />
      <h2>{{ $t('Before you chat') }}</h2>
      <ul class="rules">
        <li>{{ $t('Chats are moderated. To keep everyone safe, EchoStake moderators can read group and private chats.') }}</li>
        <li>{{ $t('Be respectful. Bullying, threats, hate and scams get you removed from chat or banned.') }}</li>
        <li>{{ $t('Never share your M-PESA PIN or send money to someone you met here. EchoStake staff will never ask you to.') }}</li>
        <li>{{ $t('Block anyone who bothers you, and report messages so we can act.') }}</li>
      </ul>
      <button class="btn btn-primary" :aria-busy="busy" :disabled="busy" @click="accept">{{ $t('I understand, start chatting') }}</button>
    </section>

    <section v-else-if="status.bannedUntil" class="card card-pad gate">
      <AppIcon name="lock" :size="34" />
      <h2>{{ $t('You are paused from chat') }}</h2>
      <p class="muted">{{ $t('Until {d}', { d: dateTime(status.bannedUntil) }) }}<template v-if="status.banReason">: {{ status.banReason }}</template></p>
    </section>

    <template v-else>
      <p class="small muted note"><AppIcon name="shield" :size="14" /> {{ $t('Chats are moderated to keep everyone safe.') }}</p>
      <label class="privacy small">
        <input type="checkbox" :checked="status.findByPhone" @change="setFindByPhone(($event.target as HTMLInputElement).checked)" />
        <span>{{ $t('Let people who have my phone number find me in chat') }} <span class="muted">{{ $t('(they see your username, never your full number)') }}</span></span>
      </label>
      <label class="privacy small">
        <input type="checkbox" :checked="status.readReceipts" @change="setReceipts(($event.target as HTMLInputElement).checked)" />
        <span>{{ $t('Read receipts') }} <span class="muted">{{ $t('(others see ✓✓ when you have read their private message; turn it off and you will not see theirs either)') }}</span></span>
      </label>
      <label class="privacy small">
        <input type="checkbox" :checked="status.showOnline" @change="setShowOnline(($event.target as HTMLInputElement).checked)" />
        <span>{{ $t('Show when I am online') }} <span class="muted">{{ $t('(only to people you chat or play with; turn it off and you will not see theirs either)') }}</span></span>
      </label>
      <StatusRow />
      <div v-if="hasJarvis" class="card">
        <RouterLink to="/chat/jarvis" class="row" :class="{ on: jarvisActive }" :aria-current="jarvisActive ? 'page' : undefined">
          <span class="jarvis-av"><AppIcon name="sparkle" :size="24" /></span>
          <span class="mid">
            <span class="top"><strong>Jarvis</strong><span class="small muted when"><AppIcon name="lock" :size="13" /></span></span>
            <span class="small prev muted">{{ $t('Your Basketball EV bot assistant - only you see this chat') }}</span>
          </span>
        </RouterLink>
      </div>
      <div v-if="!list" class="card"><div v-for="i in 4" :key="i" class="skeleton" style="height: 60px; margin: 10px" /></div>
      <div v-else-if="!list.length" class="card">
        <EmptyState icon="chat" :title="$t('No chats yet')" :text="$t('Search for a player by username to start a chat, or create a group for your friends.')" />
      </div>
      <div v-else class="card">
        <button v-if="archivedCount || showArchived" type="button" class="row arch" @click="showArchived = !showArchived">
          <span class="arch-ico"><AppIcon :name="showArchived ? 'chevron-left' : 'download'" :size="20" /></span>
          <span class="mid"><strong>{{ showArchived ? $t('Back to chats') : $t('Archived ({n})', { n: archivedCount }) }}</strong></span>
        </button>
        <p v-if="showArchived && !shown.length" class="small muted arch-empty">{{ $t('No archived chats.') }}</p>
        <RouterLink v-for="c in shown" :key="c.id" :to="`/chat/${c.id}`" class="row" :class="{ unread: c.unread && c.id !== activeId, on: c.id === activeId }" :aria-current="c.id === activeId ? 'page' : undefined">
          <span v-if="c.kind === 'dm'" class="avw" :class="{ 'vip-frame': vipOf(c.other?.id) }"><PlayerAvatar :avatar="c.avatar" :size="46" /><OnlineDot :user-id="c.other?.id" :size="13" /></span>
          <GroupAvatar v-else :id="c.id" :photo-at="c.photoAt" :size="46" />
          <span class="mid">
            <span class="top"><strong><span :class="{ 'vip-name': c.kind === 'dm' && vipOf(c.other?.id) }">{{ c.name }}</span><UserBadges v-if="c.kind === 'dm'" :user-id="c.other?.id" :size="14" /></strong><span class="small muted when"><span v-if="c.muted" class="flag" :title="$t('Muted')" :aria-label="$t('Muted')"><AppIcon name="bell-off" :size="14" /></span><span v-if="c.pinned" class="flag" :title="$t('Pinned')" :aria-label="$t('Pinned')"><AppIcon name="pin" :size="14" /></span>{{ timeAgo(c.lastAt) }}</span></span>
            <span class="small prev" :class="{ muted: !c.unread }">{{ c.other?.blocked ? $t('Blocked') : preview(c) }}</span>
          </span>
          <span v-if="c.unread" class="badge num">{{ c.unread > 99 ? '99+' : c.unread }}</span>
        </RouterLink>
      </div>
    </template>

    <UsernameSheet v-model:open="nameOpen" />

    <BottomSheet v-model:open="dmOpen" :title="$t('New chat')">
      <div class="sheet">
        <input v-model="q" class="input" :placeholder="$t('Username or phone number')" inputmode="text" autocomplete="off" autocapitalize="off" />
        <p class="small muted">{{ $t('Type a username, or a full phone number like 0712 345 678.') }}</p>
        <p v-if="q.trim().length >= 2 && !found.length" class="small muted">{{ looksLikeNumber(q) ? $t('No player found with that number, or they keep it private.') : $t('No player found with that username.') }}</p>
        <button v-for="p in found" :key="p.id" class="pick" @click="startDm(p)">
          <PlayerAvatar :avatar="p.avatar" :size="36" />
          <span class="pn"><strong class="num">{{ p.name }}</strong><span v-if="!p.onChat" class="small muted">{{ $t('Not on chat yet. They will see your message when they join.') }}</span></span>
          <AppIcon name="chevron-right" :size="16" />
        </button>
      </div>
    </BottomSheet>

    <BottomSheet v-model:open="groupOpen" :title="$t('New group')">
      <form class="sheet" @submit.prevent="createGroup">
        <div class="field"><label for="g-name">{{ $t('Group name') }}</label><input id="g-name" v-model="groupName" class="input" maxlength="40" :placeholder="$t('e.g. Weekend punters')" /></div>
        <div class="field">
          <label for="g-add">{{ $t('Add players (you can add more later)') }}</label>
          <div v-if="picked.length" class="chips"><button v-for="p in picked" :key="p.id" type="button" class="chip" @click="picked = picked.filter((x) => x.id !== p.id)">{{ p.username }} <AppIcon name="close" :size="12" /></button></div>
          <input id="g-add" v-model="gq" class="input" :placeholder="$t('Username or phone number')" inputmode="text" autocomplete="off" autocapitalize="off" />
          <button v-for="p in gFound" :key="p.id" type="button" class="pick" @click="pick(p)"><PlayerAvatar :avatar="p.avatar" :size="32" /><strong>{{ p.username }}</strong><AppIcon name="plus" :size="16" /></button>
        </div>
        <button class="btn btn-primary btn-block" type="submit" :disabled="busy || groupName.trim().length < 3" :aria-busy="busy">{{ $t('Create group') }}</button>
      </form>
    </BottomSheet>

    <BottomSheet v-model:open="joinOpen" :title="$t('Join with code')">
      <form class="sheet" @submit.prevent="join">
        <input v-model="code" class="input num" maxlength="16" :placeholder="$t('Invite code')" autocomplete="off" @input="code = code.toUpperCase().replace(/\s+/g, '')" />
        <button class="btn btn-primary btn-block" type="submit" :disabled="busy || code.length < 4" :aria-busy="busy">{{ $t('Join group') }}</button>
      </form>
    </BottomSheet>
  </div>
</template>

<style scoped>
.chats {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 760px;
  margin: 0 auto;
}
.chats.embedded {
  max-width: none;
}
.row.on {
  background: color-mix(in srgb, var(--coral) 12%, var(--surface));
  box-shadow: inset 3px 0 0 var(--coral);
}
.ch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.ch h1 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.ch h1 :deep(svg) {
  color: var(--coral);
}
.acts {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.gate {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 28px 18px;
}
.gate > :deep(svg) {
  color: var(--coral);
}
.gate h2 {
  margin: 0;
}
.rules {
  text-align: left;
  max-width: 460px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 4px 0 8px;
  padding-left: 18px;
}
.arch {
  width: 100%;
  border: 0;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.arch-ico {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 50%;
  background: rgba(214, 180, 106, 0.1);
  color: var(--coral);
}
.arch-empty {
  padding: 14px;
  margin: 0;
  text-align: center;
}
.when {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.flag {
  font-size: 11px;
}
.privacy {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
}
.privacy input {
  margin-top: 2px;
  width: 18px;
  height: 18px;
  flex: none;
}
.note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
}
.empty :deep(svg) {
  color: var(--faint);
}
.jarvis-av {
  width: 46px;
  height: 46px;
  flex: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: #1a1407;
  background: linear-gradient(135deg, var(--gold, #d4af37), var(--primary, #10b981));
}
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  transition: background 0.15s;
}
.row:last-child {
  border-bottom: 0;
}
.row:hover {
  background: var(--surface-2);
}
.gav {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  flex: none;
  border-radius: 50%;
  background: linear-gradient(135deg, #8b5cf6, #ff3d6e);
  color: #fff;
}
.mid {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.top {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.top strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prev {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.unread .prev {
  font-weight: 700;
}
.badge {
  min-width: 22px;
  height: 22px;
  padding: 0 7px;
  border-radius: 11px;
  background: var(--coral);
  color: var(--coral-ink);
  font-size: 12px;
  font-weight: 800;
  line-height: 22px;
  text-align: center;
}
.sheet {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 6px 16px 18px;
}
.pick {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 6px 4px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  color: inherit;
  text-align: left;
}
.pick strong {
  flex: 1;
}
.pn {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.field {
  margin: 0;
}
</style>
