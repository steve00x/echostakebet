<script setup lang="ts">
// Write to the EchoStake team and read their replies.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime, timeAgo } from '@/utils/format';
import { t } from '@/i18n';
import { useUi } from '@/stores/ui';

type Topic = 'deposit' | 'withdrawal' | 'bet' | 'account' | 'games' | 'other';
interface Row { id: number; subject: string; topic: Topic; status: 'open' | 'answered' | 'closed'; updatedAt: number; unread: boolean }
interface Ticket extends Row { createdAt: number; messages: { id: number; staff: boolean; body: string; author: string; createdAt: number }[] }

const route = useRoute();
const router = useRouter();
const ui = useUi();
const rows = ref<Row[]>([]);
const ticket = ref<Ticket | null>(null);
const writing = ref(false);
const subject = ref(typeof route.query.subject === 'string' ? route.query.subject.slice(0, 120) : '');
const topic = ref<Topic>('other');
const body = ref('');
const reply = ref('');
const busy = ref(false);
const id = computed(() => (route.params.id ? Number(route.params.id) : null));

const TOPICS = computed<{ v: Topic; label: string }[]>(() => [
  { v: 'deposit', label: t('Deposit') },
  { v: 'withdrawal', label: t('Withdrawal') },
  { v: 'bet', label: t('A bet') },
  { v: 'account', label: t('My account') },
  { v: 'games', label: t('Games') },
  { v: 'other', label: t('Something else') },
]);
const statusLabel = (s: Row['status']) => ({ open: t('Waiting for our team'), answered: t('Answered'), closed: t('Closed') })[s];

async function load() {
  try {
    rows.value = (await get<{ tickets: Row[] }>('/support/tickets')).tickets;
    ticket.value = id.value ? (await get<{ ticket: Ticket }>(`/support/tickets/${id.value}`)).ticket : null;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not load'), 'error');
  }
}
async function create() {
  busy.value = true;
  try {
    const r = await post<{ ticket: Ticket }>('/support/tickets', { subject: subject.value.trim(), topic: topic.value, body: body.value.trim() });
    ui.toast(t('Sent. Our team will reply here and you will get a notification.'), 'success');
    writing.value = false;
    subject.value = body.value = '';
    await router.push(`/account/support/${r.ticket.id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not send'), 'error');
  } finally {
    busy.value = false;
  }
}
async function send() {
  if (!ticket.value) return;
  busy.value = true;
  try {
    ticket.value = (await post<{ ticket: Ticket }>(`/support/tickets/${ticket.value.id}/reply`, { body: reply.value.trim() })).ticket;
    reply.value = '';
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not send'), 'error');
  } finally {
    busy.value = false;
  }
}
watch(id, load);
onMounted(() => {
  if (route.query.new) writing.value = true;
  void load();
});
</script>

<template>
  <div class="support">
    <div class="page-title">
      <h1>{{ $t('Support') }}</h1>
      <button v-if="!writing && !ticket" class="btn btn-primary btn-sm" @click="writing = true"><AppIcon name="plus" :size="16" /> {{ $t('Write to us') }}</button>
      <RouterLink v-if="ticket" to="/account/support" class="btn btn-ghost btn-sm"><AppIcon name="chevron-left" :size="16" /> {{ $t('All conversations') }}</RouterLink>
    </div>

    <form v-if="writing && !ticket" class="card card-pad form" @submit.prevent="create">
      <p class="muted small">{{ $t('Tell us what happened. For payments, include the M-Pesa code and the time.') }}</p>
      <div class="field">
        <label for="st-topic">{{ $t('About') }}</label>
        <select id="st-topic" v-model="topic" class="input"><option v-for="o in TOPICS" :key="o.v" :value="o.v">{{ o.label }}</option></select>
      </div>
      <div class="field"><label for="st-sub">{{ $t('Subject') }}</label><input id="st-sub" v-model="subject" class="input" maxlength="120" required /></div>
      <div class="field"><label for="st-body">{{ $t('Message') }}</label><textarea id="st-body" v-model="body" class="input" rows="5" maxlength="4000" required /></div>
      <div class="row">
        <button class="btn btn-primary" type="submit" :disabled="busy || subject.trim().length < 3 || !body.trim()">{{ $t('Send') }}</button>
        <button class="btn btn-ghost" type="button" @click="writing = false">{{ $t('Cancel') }}</button>
      </div>
    </form>

    <section v-if="ticket" class="card card-pad thread">
      <div>
        <h2>{{ ticket.subject }}</h2>
        <span class="small muted">#{{ ticket.id }} · {{ statusLabel(ticket.status) }} · {{ dateTime(ticket.createdAt) }}</span>
      </div>
      <ol class="msgs">
        <li v-for="m in ticket.messages" :key="m.id" :class="{ staff: m.staff }">
          <p>{{ m.body }}</p>
          <span class="small muted">{{ m.staff ? $t('EchoStake team') : $t('You') }} · {{ dateTime(m.createdAt) }}</span>
        </li>
      </ol>
      <form class="form" @submit.prevent="send">
        <label for="st-reply" class="small muted">{{ ticket.status === 'closed' ? $t('Writing again reopens this conversation.') : $t('Add a message') }}</label>
        <textarea id="st-reply" v-model="reply" class="input" rows="3" maxlength="4000" />
        <div class="row"><button class="btn btn-primary btn-sm" type="submit" :disabled="busy || !reply.trim()">{{ $t('Send') }}</button></div>
      </form>
    </section>

    <section v-else-if="!writing" class="card list">
      <RouterLink v-for="r in rows" :key="r.id" :to="`/account/support/${r.id}`" class="item">
        <span class="top"><strong>{{ r.subject }}</strong><span v-if="r.unread" class="dot" :aria-label="$t('New reply')" /></span>
        <span class="small muted">{{ statusLabel(r.status) }} · {{ timeAgo(r.updatedAt) }}</span>
      </RouterLink>
      <div v-if="!rows.length" class="empty">
        <AppIcon name="chat" :size="28" />
        <p>{{ $t('No conversations yet. If something is wrong with a payment, a bet or your account, write to us.') }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.support {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 760px;
}
.page-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.form .field {
  margin: 0;
}
.row {
  display: flex;
  gap: 8px;
}
.list {
  display: flex;
  flex-direction: column;
}
.item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
  color: var(--text);
}
.item:hover {
  background: var(--surface-2, var(--surface));
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--coral);
  flex: none;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 28px 16px;
  text-align: center;
  color: var(--muted);
}
.thread {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.thread h2 {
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
  align-self: flex-end;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--violet-soft);
}
.msgs li.staff {
  align-self: flex-start;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.msgs p {
  margin: 0 0 4px;
  white-space: pre-wrap;
}
</style>
