<script setup lang="ts">
import { askPrompt } from '@/utils/dialog';
// Chat moderation (CEO and Directors): reported messages, every group and
// private chat, removing messages and pausing players from chat. Opening a chat
// here is recorded in the audit log (players are not told).
import { onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import ChatMedia from '@/components/chat/ChatMedia.vue';
import AdminStatusReports from './AdminStatusReports.vue';
import { ApiError, get, post } from '@/api/client';
import { useUi } from '@/stores/ui';

interface Report { id: number; messageId: number; conversationId: number; reason: string; body: string; deleted: boolean; authorId: number; author: string | null; reporter: string | null; where: string; createdAt: number; outcome: string | null }
interface ConvRow { id: number; kind: string; name: string | null; members: string[]; memberCount: number; messages: number; openReports: number; lastAt: number }
interface Flag { messageId: number; conversationId: number; reasons: string[]; body: string; deleted: boolean; authorId: number; author: string | null; where: string; createdAt: number; outcome: string | null }
interface Msg { id: number; userId: number; username: string | null; body: string; deleted: boolean; reported: boolean; createdAt: number; event: string | null; edited?: boolean; flags: string[]; earlier: { body: string; at: number }[]; media: { id: number; kind: 'image' | 'audio'; durationMs: number | null; width: number | null; height: number | null } | null }
interface Conv { id: number; kind: string; name: string | null; description: string | null; photoMediaId: number | null; members: { id: number; username: string | null; role: string }[]; messages: Msg[] }

const ui = useUi();
const tab = ref<'flags' | 'reports' | 'closed' | 'chats' | 'status'>('flags');
const flags = ref<Flag[] | null>(null);
const reports = ref<Report[] | null>(null);
const convs = ref<ConvRow[] | null>(null);
const q = ref('');
const open = ref<Conv | null>(null);
const busy = ref(false);

async function loadReports() {
  reports.value = null;
  reports.value = (await get<{ reports: Report[] }>(`/admin/chat/reports?status=${tab.value === 'closed' ? 'closed' : 'open'}`)).reports;
}
async function loadFlags() {
  flags.value = null;
  flags.value = (await get<{ flags: Flag[] }>('/admin/chat/flags')).flags;
}
async function closeFlag(f: Flag) {
  const outcome = await askPrompt('What did you do?', 'Checked: nothing wrong');
  if (!outcome || outcome.trim().length < 3) return;
  return act(() => post(`/admin/chat/flags/${f.messageId}/close`, { outcome: outcome.trim() }), 'Flag closed');
}
async function loadConvs() {
  convs.value = null;
  convs.value = (await get<{ conversations: ConvRow[] }>(`/admin/chat/conversations${q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ''}`)).conversations;
}
async function read(id: number) {
  try {
    open.value = (await get<{ conversation: Conv }>(`/admin/chat/conversations/${id}`)).conversation;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not open the chat', 'error');
  }
}
async function act(fn: () => Promise<unknown>, done: string) {
  busy.value = true;
  try {
    await fn();
    ui.toast(done, 'success');
    if (tab.value === 'chats') await loadConvs();
    else if (tab.value === 'flags') await loadFlags();
    else await loadReports();
    if (open.value) await read(open.value.id);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed', 'error');
  } finally {
    busy.value = false;
  }
}
const removeMsg = (id: number) => act(() => post(`/admin/chat/messages/${id}/remove`), 'Message removed');
async function pause(userId: number, name: string | null) {
  const days = Number(await askPrompt(`Pause ${name ?? 'this player'} from chat for how many days? (0 lifts a pause)`, '7'));
  if (!Number.isFinite(days) || days < 0) return;
  const reason = days > 0 ? await askPrompt('Reason (the player sees this):', 'Threats or bullying') : '';
  if (days > 0 && (!reason || reason.trim().length < 3)) return;
  return act(() => post(`/admin/chat/users/${userId}/ban`, { days: Math.round(days), reason: (reason ?? '').trim() }), days ? `Paused for ${days} days` : 'Pause lifted');
}
async function close(r: Report) {
  const outcome = await askPrompt('What did you do? (the reporter is told)', 'We removed the message and warned the player');
  if (!outcome || outcome.trim().length < 3) return;
  return act(() => post(`/admin/chat/reports/${r.id}/close`, { outcome: outcome.trim() }), 'Report closed');
}

watch(tab, (v) => {
  open.value = null;
  if (v === 'chats') void loadConvs();
  else if (v === 'flags') void loadFlags();
  else void loadReports();
});
onMounted(loadFlags);
const dt = (ts: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
</script>

<template>
  <div class="achat">
    <div class="card card-pad intro small">
      <AppIcon name="shield" :size="16" />
      <span>Players agree that chats are moderated. Use this to stop bullying, threats and scams. Each chat you open is recorded in the audit log.</span>
    </div>
    <div class="seg" role="tablist">
      <button class="seg-btn" :class="{ active: tab === 'flags' }" role="tab" @click="tab = 'flags'">Auto-flagged<span v-if="flags?.length" class="tag red">{{ flags.length }}</span></button>
      <button class="seg-btn" :class="{ active: tab === 'reports' }" role="tab" @click="tab = 'reports'">Reports</button>
      <button class="seg-btn" :class="{ active: tab === 'closed' }" role="tab" @click="tab = 'closed'">Closed reports</button>
      <button class="seg-btn" :class="{ active: tab === 'chats' }" role="tab" @click="tab = 'chats'">All chats</button>
      <button class="seg-btn" :class="{ active: tab === 'status' }" role="tab" @click="tab = 'status'">Status</button>
    </div>

    <AdminStatusReports v-if="tab === 'status'" />
    <div v-else class="cols" :class="{ reading: !!open }">
      <section class="card list">
        <template v-if="tab === 'flags'">
          <div v-if="!flags" class="empty small">Loading…</div>
          <div v-else-if="!flags.length" class="empty small">Nothing flagged. Messages that look like threats, abuse or money and crypto requests show up here.</div>
          <div v-for="f in flags ?? []" :key="f.messageId" class="rep">
            <div class="rh small"><strong>{{ f.author }}</strong> · {{ f.where }} · {{ dt(f.createdAt) }}</div>
            <p class="quote">{{ f.body }}<span v-if="f.deleted" class="tag small">deleted</span></p>
            <p class="small"><span v-for="r in f.reasons" :key="r" class="tag red">{{ r }}</span></p>
            <div class="btns">
              <button class="btn btn-ghost btn-sm" @click="read(f.conversationId)">Read the chat</button>
              <button v-if="!f.deleted" class="btn btn-ghost btn-sm" :disabled="busy" @click="removeMsg(f.messageId)">Remove message</button>
              <button class="btn btn-ghost btn-sm" :disabled="busy" @click="pause(f.authorId, f.author)">Pause {{ f.author }}</button>
              <button class="btn btn-primary btn-sm" :disabled="busy" @click="closeFlag(f)">Close</button>
            </div>
          </div>
        </template>
        <template v-else-if="tab !== 'chats'">
          <div v-if="!reports" class="empty small">Loading…</div>
          <div v-else-if="!reports.length" class="empty small">{{ tab === 'reports' ? 'No open reports.' : 'No closed reports yet.' }}</div>
          <div v-for="r in reports ?? []" :key="r.id" class="rep">
            <div class="rh small"><strong>{{ r.reporter }}</strong> reported <strong>{{ r.author }}</strong> · {{ r.where }} · {{ dt(r.createdAt) }}</div>
            <p class="quote">{{ r.body }}<span v-if="r.deleted" class="tag small">deleted by player</span></p>
            <p class="small"><span class="muted">Reason:</span> {{ r.reason }}</p>
            <p v-if="r.outcome" class="small"><span class="muted">Outcome:</span> {{ r.outcome }}</p>
            <div class="btns">
              <button class="btn btn-ghost btn-sm" @click="read(r.conversationId)">Read the chat</button>
              <template v-if="tab === 'reports'">
                <button v-if="!r.deleted" class="btn btn-ghost btn-sm" :disabled="busy" @click="removeMsg(r.messageId)">Remove message</button>
                <button class="btn btn-ghost btn-sm" :disabled="busy" @click="pause(r.authorId, r.author)">Pause {{ r.author }}</button>
                <button class="btn btn-primary btn-sm" :disabled="busy" @click="close(r)">Close report</button>
              </template>
            </div>
          </div>
        </template>
        <template v-else>
          <form class="search" @submit.prevent="loadConvs">
            <input v-model="q" class="input" placeholder="Username, phone or group name" />
            <button class="btn btn-ghost btn-sm" type="submit">Search</button>
          </form>
          <div v-if="!convs" class="empty small">Loading…</div>
          <div v-else-if="!convs.length" class="empty small">No chats found.</div>
          <button v-for="c in convs ?? []" :key="c.id" class="crow" :class="{ on: open?.id === c.id }" @click="read(c.id)">
            <span><strong>{{ c.kind === 'group' ? c.name : c.members.join(' & ') }}</strong>
              <span class="small muted"> · {{ c.kind === 'group' ? `${c.memberCount} members` : 'private' }} · {{ c.messages }} messages</span></span>
            <span class="small muted">{{ dt(c.lastAt) }}<span v-if="c.openReports" class="tag red"> {{ c.openReports }} reported</span></span>
          </button>
        </template>
      </section>

      <section v-if="open" class="card reader">
        <header class="rd">
          <strong>{{ open.kind === 'group' ? open.name : 'Private chat' }}</strong>
          <button class="btn btn-ghost btn-sm" @click="open = null"><AppIcon name="close" :size="14" /></button>
        </header>
        <div v-if="open.kind === 'group' && (open.photoMediaId || open.description)" class="gp">
          <ChatMedia v-if="open.photoMediaId" :media="{ id: open.photoMediaId, kind: 'image', durationMs: null, width: 1, height: 1 }" base="/admin/chat/media" class="gpic" />
          <p v-if="open.description" class="small">{{ open.description }}</p>
        </div>
        <p class="small muted mems">
          <template v-for="(m, i) in open.members" :key="m.id">{{ i ? ', ' : '' }}<RouterLink :to="`/admin/users/${m.id}`">{{ m.username ?? `#${m.id}` }}</RouterLink><template v-if="m.role !== 'member'"> ({{ m.role }})</template></template>
        </p>
        <div class="msgs">
          <template v-for="m in open.messages" :key="m.id">
          <p v-if="m.event" class="small muted ev">{{ m.event }} · {{ dt(m.createdAt) }}</p>
          <div v-else class="m" :class="{ rep: m.reported || m.flags.length, del: m.deleted }">
            <div class="small"><strong>{{ m.username ?? `#${m.userId}` }}</strong> <span class="muted">{{ dt(m.createdAt) }}</span>
              <span v-if="m.deleted" class="tag small">deleted</span><span v-if="m.reported" class="tag red small">reported</span>
              <span v-for="r in m.flags" :key="r" class="tag red small">{{ r }}</span><span v-if="m.earlier.length" class="tag small">edited</span></div>
            <details v-if="m.earlier.length" class="small earlier">
              <summary>Earlier versions ({{ m.earlier.length }})</summary>
              <p v-for="(e, i) in m.earlier" :key="i"><span class="muted">{{ dt(e.at) }}:</span> {{ e.body }}</p>
            </details>
            <ChatMedia v-if="m.media" :media="m.media" base="/admin/chat/media" />
            <p v-if="m.body">{{ m.body }}</p>
            <div class="mb">
              <button v-if="!m.deleted" class="linkish small" :disabled="busy" @click="removeMsg(m.id)">Remove</button>
              <button class="linkish small" :disabled="busy" @click="pause(m.userId, m.username)">Pause player</button>
            </div>
          </div>
          </template>
          <p v-if="!open.messages.length" class="small muted">No messages.</p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ev {
  text-align: center;
  margin: 6px 0;
}
.earlier summary {
  cursor: pointer;
  color: var(--muted);
}
.earlier p {
  margin: 2px 0 2px 10px;
  white-space: pre-wrap;
}
.gp {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 8px 14px 0;
}
.gp :deep(.ph) {
  width: 64px;
  border-radius: 50%;
}
.gp p {
  margin: 0;
  white-space: pre-wrap;
}
.achat {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.intro {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.cols.reading {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
}
@media (max-width: 900px) {
  .cols.reading {
    grid-template-columns: minmax(0, 1fr);
  }
  .cols.reading .list {
    display: none;
  }
}
.rep {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.quote {
  margin: 6px 0;
  padding: 8px 10px;
  border-left: 3px solid var(--danger);
  background: var(--surface-2);
  border-radius: 6px;
  white-space: pre-wrap;
}
.tag {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--surface-3);
}
.tag.red {
  background: color-mix(in srgb, var(--danger) 18%, transparent);
  color: var(--danger);
}
.btns {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.search {
  display: flex;
  gap: 8px;
  padding: 10px;
}
.crow {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 10px 14px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  color: inherit;
  text-align: left;
}
.crow.on,
.crow:hover {
  background: var(--surface-2);
}
.reader {
  display: flex;
  flex-direction: column;
  max-height: 75vh;
}
.rd {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.mems {
  margin: 0;
  padding: 8px 14px;
}
.msgs {
  overflow-y: auto;
  padding: 6px 14px 14px;
}
.m {
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.m p {
  margin: 2px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.m.rep {
  background: color-mix(in srgb, var(--danger) 8%, transparent);
}
.m.del p {
  text-decoration: line-through;
  opacity: 0.75;
}
.mb {
  display: flex;
  gap: 12px;
}
.linkish {
  border: 0;
  background: none;
  padding: 0;
  color: var(--coral);
  font-weight: 700;
}
</style>
