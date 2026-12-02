<script setup lang="ts">
// Support inbox: conversations from players, newest activity first.
import { onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime, timeAgo } from '@/utils/format';
import { useUi } from '@/stores/ui';

type Status = 'open' | 'answered' | 'closed' | 'all';
interface Row { id: number; subject: string; topic: string; status: Exclude<Status, 'all'>; updatedAt: number; userId: number; phone: string; assignee: string | null; preview: string }
interface Ticket extends Omit<Row, 'preview' | 'assignee'> { createdAt: number; messages: { id: number; staff: boolean; body: string; author: string; createdAt: number }[] }

const ui = useUi();
const status = ref<Status>('open');
const rows = ref<Row[]>([]);
const counts = ref({ open: 0, answered: 0, closed: 0 });
const open = ref<Ticket | null>(null);
const reply = ref('');
const busy = ref(false);
const error = ref<string | null>(null);

async function load() {
  try {
    const r = await get<{ tickets: Row[]; counts: typeof counts.value }>(`/admin/support?status=${status.value}`);
    rows.value = r.tickets;
    counts.value = r.counts;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
async function view(id: number) {
  try {
    open.value = (await get<{ ticket: Ticket }>(`/admin/support/${id}`)).ticket;
    reply.value = '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to open';
  }
}
async function send(close: boolean) {
  if (!open.value) return;
  busy.value = true;
  try {
    open.value = (await post<{ ticket: Ticket }>(`/admin/support/${open.value.id}/reply`, { body: reply.value.trim(), close })).ticket;
    reply.value = '';
    ui.toast(close ? 'Replied and closed' : 'Reply sent. The player gets a notification.', 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not send', 'error');
  } finally {
    busy.value = false;
  }
}
async function setStatus(s: 'open' | 'closed') {
  if (!open.value) return;
  try {
    open.value = (await post<{ ticket: Ticket }>(`/admin/support/${open.value.id}/status`, { status: s })).ticket;
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not update', 'error');
  }
}
watch(status, load);
onMounted(load);
const TABS: { v: Status; label: string }[] = [{ v: 'open', label: 'Waiting for us' }, { v: 'answered', label: 'Answered' }, { v: 'closed', label: 'Closed' }, { v: 'all', label: 'All' }];
</script>

<template>
  <div class="sup">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <div class="seg" role="group" aria-label="Show">
      <button v-for="t in TABS" :key="t.v" class="seg-btn" :class="{ active: status === t.v }" :aria-pressed="status === t.v" @click="status = t.v">
        {{ t.label }}<span v-if="t.v !== 'all' && counts[t.v]" class="count">{{ counts[t.v] }}</span>
      </button>
    </div>
    <div class="cols">
      <section class="card list">
        <button v-for="r in rows" :key="r.id" class="item" :class="{ on: open?.id === r.id }" @click="view(r.id)">
          <span class="top"><strong>{{ r.subject }}</strong><span class="muted small">{{ timeAgo(r.updatedAt) }}</span></span>
          <span class="small muted">{{ r.phone }} · {{ r.topic }}<template v-if="r.assignee"> · {{ r.assignee }}</template></span>
          <span class="small prev">{{ r.preview }}</span>
        </button>
        <p v-if="!rows.length" class="empty muted small"><AppIcon name="check-circle" :size="16" /> Nothing here.</p>
      </section>

      <section v-if="open" class="card card-pad thread">
        <div class="th">
          <div>
            <h2>{{ open.subject }}</h2>
            <span class="small muted"><RouterLink :to="`/admin/users/${open.userId}`" class="section-link">{{ open.phone }}</RouterLink> · {{ open.topic }} · #{{ open.id }} · started {{ dateTime(open.createdAt) }}</span>
          </div>
          <button v-if="open.status !== 'closed'" class="btn btn-ghost btn-sm" @click="setStatus('closed')">Close</button>
          <button v-else class="btn btn-ghost btn-sm" @click="setStatus('open')">Reopen</button>
        </div>
        <ol class="msgs">
          <li v-for="m in open.messages" :key="m.id" :class="{ staff: m.staff }">
            <p>{{ m.body }}</p>
            <span class="small muted">{{ m.staff ? m.author : 'Player' }} · {{ dateTime(m.createdAt) }}</span>
          </li>
        </ol>
        <form class="reply" @submit.prevent="send(false)">
          <label for="sup-r" class="small muted">Reply (the player sees it as "EchoStake team")</label>
          <textarea id="sup-r" v-model="reply" class="input" rows="4" maxlength="4000" />
          <div class="row">
            <button class="btn btn-primary btn-sm" type="submit" :disabled="busy || !reply.trim()">Send reply</button>
            <button class="btn btn-ghost btn-sm" type="button" :disabled="busy || !reply.trim()" @click="send(true)">Send &amp; close</button>
          </div>
        </form>
      </section>
      <section v-else class="card card-pad muted small pick">Choose a conversation.</section>
    </div>
  </div>
</template>

<style scoped>
.sup {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.count {
  margin-left: 6px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--violet-soft);
  color: var(--violet);
  font-size: var(--fs-xs, 12px);
}
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.6fr);
  gap: 14px;
  align-items: start;
}
.list {
  display: flex;
  flex-direction: column;
  max-height: 70vh;
  overflow-y: auto;
}
.item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: left;
  padding: 12px 14px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  color: var(--text);
  cursor: pointer;
}
.item.on,
.item:hover {
  background: var(--violet-soft);
}
.top {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.prev {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 14px;
}
.thread {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.th {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: start;
}
.th h2 {
  margin: 0;
}
.msgs {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.msgs li {
  max-width: 85%;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.msgs li.staff {
  align-self: flex-end;
  background: var(--violet-soft);
}
.msgs p {
  margin: 0 0 4px;
  white-space: pre-wrap;
}
.reply {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.row {
  display: flex;
  gap: 8px;
}
@media (max-width: 860px) {
  .cols {
    grid-template-columns: 1fr;
  }
  .pick {
    display: none;
  }
}
</style>
