<script setup lang="ts">
// Chat moderation (CEO and Directors): reported messages, every group and
// private chat, removing messages and pausing players from chat. Opening a chat
// here is recorded in the audit log (players are not told).
import { onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import ChatMedia from '@/components/chat/ChatMedia.vue';
import { ApiError, get, post } from '@/api/client';
import { useUi } from '@/stores/ui';

interface Report { id: number; messageId: number; conversationId: number; reason: string; body: string; deleted: boolean; authorId: number; author: string | null; reporter: string | null; where: string; createdAt: number; outcome: string | null }
interface ConvRow { id: number; kind: string; name: string | null; members: string[]; memberCount: number; messages: number; openReports: number; lastAt: number }
interface Msg { id: number; userId: number; username: string | null; body: string; deleted: boolean; reported: boolean; createdAt: number; media: { id: number; kind: 'image' | 'audio'; durationMs: number | null; width: number | null; height: number | null } | null }
interface Conv { id: number; kind: string; name: string | null; description: string | null; photoMediaId: number | null; members: { id: number; username: string | null; role: string }[]; messages: Msg[] }

const ui = useUi();
const tab = ref<'reports' | 'closed' | 'chats'>('reports');
const reports = ref<Report[] | null>(null);
const convs = ref<ConvRow[] | null>(null);
const q = ref('');
const open = ref<Conv | null>(null);
const busy = ref(false);

async function loadReports() {
  reports.value = null;
  reports.value = (await get<{ reports: Report[] }>(`/admin/chat/reports?status=${tab.value === 'closed' ? 'closed' : 'open'}`)).reports;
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
    else await loadReports();
    if (open.value) await read(open.value.id);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed', 'error');
  } finally {
    busy.value = false;
  }
}
const removeMsg = (id: number) => act(() => post(`/admin/chat/messages/${id}/remove`), 'Message removed');
function pause(userId: number, name: string | null) {
  const days = Number(prompt(`Pause ${name ?? 'this player'} from chat for how many days? (0 lifts a pause)`, '7'));
  if (!Number.isFinite(days) || days < 0) return;
  const reason = days > 0 ? prompt('Reason (the player sees this):', 'Threats or bullying') : '';
  if (days > 0 && (!reason || reason.trim().length < 3)) return;
  return act(() => post(`/admin/chat/users/${userId}/ban`, { days: Math.round(days), reason: (reason ?? '').trim() }), days ? `Paused for ${days} days` : 'Pause lifted');
}
function close(r: Report) {
  const outcome = prompt('What did you do? (the reporter is told)', 'We removed the message and warned the player');
  if (!outcome || outcome.trim().length < 3) return;
  return act(() => post(`/admin/chat/reports/${r.id}/close`, { outcome: outcome.trim() }), 'Report closed');
}

watch(tab, (v) => {
  open.value = null;
  if (v === 'chats') void loadConvs();
  else void loadReports();
});
onMounted(loadReports);
const dt = (ts: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
</script>

<template>
  <div class="achat">
    <div class="card card-pad intro small">
      <AppIcon name="shield" :size="16" />
      <span>Players agree that chats are moderated. Use this to stop bullying, threats and scams. Each chat you open is recorded in the audit log.</span>
    </div>
    <div class="seg" role="tablist">
      <button class="seg-btn" :class="{ active: tab === 'reports' }" role="tab" @click="tab = 'reports'">Reports</button>
      <button class="seg-btn" :class="{ active: tab === 'closed' }" role="tab" @click="tab = 'closed'">Closed reports</button>
      <button class="seg-btn" :class="{ active: tab === 'chats' }" role="tab" @click="tab = 'chats'">All chats</button>
    </div>

    <div class="cols" :class="{ reading: !!open }">
      <section class="card list">
        <template v-if="tab !== 'chats'">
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
          <div v-for="m in open.messages" :key="m.id" class="m" :class="{ rep: m.reported, del: m.deleted }">
            <div class="small"><strong>{{ m.username ?? `#${m.userId}` }}</strong> <span class="muted">{{ dt(m.createdAt) }}</span>
              <span v-if="m.deleted" class="tag small">deleted</span><span v-if="m.reported" class="tag red small">reported</span></div>
            <ChatMedia v-if="m.media" :media="m.media" base="/admin/chat/media" />
            <p v-if="m.body">{{ m.body }}</p>
            <div class="mb">
              <button v-if="!m.deleted" class="linkish small" :disabled="busy" @click="removeMsg(m.id)">Remove</button>
              <button class="linkish small" :disabled="busy" @click="pause(m.userId, m.username)">Pause player</button>
            </div>
          </div>
          <p v-if="!open.messages.length" class="small muted">No messages.</p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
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
