<script setup lang="ts">
import { askPrompt } from '@/utils/dialog';
// Withdrawals paid by hand from the business phone (Daraja off):
// "I'm sending" -> send from M-PESA -> the "sent to" SMS marks it paid ->
// the EchoStake message follows (automatically, or with the button).
import { computed, onMounted, onUnmounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime, formatKES, timeAgo } from '@/utils/format';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';

interface Line { key: string; label: string; balance: number | null; at: number | null; sentToday: number; dailyLimit: number | null; leftToday: number | null }
interface Next { id: number; userId: number; phone: string; amount: number; createdAt: number; line: string | null; waitingAfter: number }
interface Report { date: string; sent: { count: number; amount: number }; fees: number; wait: { averageMinutes: number; medianMinutes: number; longestMinutes: number; late: number } | null; cancelled: number; refunded: number; byAdmin: { name: string; count: number; amount: number }[]; byLine: { name: string; count: number; amount: number }[] }
interface Item { line: string | null; id: number; userId: number; phone: string; amount: number; createdAt: number; state: 'queued' | 'sending'; by: string | null; byId: number | null; since: number | null; late: boolean }
interface Unlinked { id: number; code: string; amount: number; phone: string | null; name: string | null; note: string | null; createdAt: number }
interface Sent { id: number; userId: number; phone: string; amount: number; receipt: string | null; sentAt: number; messagedAt: number | null }
interface Queue { lines: Line[]; items: Item[]; waiting: number; float: { amount: number; at: number } | null; short: boolean | null; hours: { start: number; end: number }; unlinked: Unlinked[]; sent: Sent[] }

const emit = defineEmits<{ changed: [] }>();
const auth = useAuth();
const ui = useUi();
const q = ref<Queue | null>(null);
const busy = ref<string | null>(null);
const codes = ref<Record<number, string>>({});
const linkTo = ref<Record<number, number | null>>({});
let timer: ReturnType<typeof setInterval> | undefined;

const byHand = computed(() => ui.config.payments.daraja === false);
const show = computed(() => !!q.value && (byHand.value || q.value.items.length > 0 || q.value.unlinked.length > 0));
const hours = computed(() => (q.value ? (q.value.hours.start === q.value.hours.end ? '24 hours' : `${q.value.hours.start}:00–${q.value.hours.end}:00`) : ''));

const lineLabel = (key: string | null) => (key ? (q.value?.lines.find((l) => l.key === key)?.label ?? key) : null);

// ---- "Send next": one at a time, oldest first; moves on when its SMS arrives ----
const next = ref<Next | null>(null);
const focus = ref(false);
const nextCode = ref('');
async function takeNext(announce = false) {
  try {
    const r = await post<{ next: Next | null }>('/admin/withdrawals/next');
    next.value = r.next;
    nextCode.value = '';
    if (!r.next) {
      focus.value = false;
      ui.toast(announce ? 'All sent. Nothing else waiting.' : 'Nothing waiting to be sent');
    } else if (announce) ui.toast('Sent. Here is the next one.', 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not get the next one', 'error');
  }
}
async function startNext() {
  focus.value = true;
  await takeNext();
}
async function stopNext(putBack: boolean) {
  if (putBack && next.value) await post(`/admin/withdrawals/${next.value.id}/release`).catch(() => undefined);
  focus.value = false;
  next.value = null;
  await load();
}
async function markNext() {
  if (!next.value) return;
  try {
    await post(`/admin/withdrawals/${next.value.id}/sent`, { receipt: nextCode.value.trim() });
    await load();
    await takeNext(true);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not mark it sent', 'error');
  }
}

// ---- Daily report ----
const reportDate = ref(new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10));
const report = ref<Report | null>(null);
async function loadReport() {
  try {
    report.value = await get<Report>(`/admin/withdrawals/report?date=${reportDate.value}`);
  } catch {
    report.value = null;
  }
}
function onReportToggle(e: Event) {
  if ((e.target as HTMLDetailsElement).open) void loadReport();
}

async function load() {
  try {
    q.value = await get<Queue>('/admin/withdrawals/queue');
    // In "Send next", the current one disappears from the queue when its SMS marks it sent: move on.
    if (focus.value && next.value && !q.value.items.some((i) => i.id === next.value!.id)) await takeNext(true);
  } catch {
    /* hidden when it fails */
  }
}
async function act(key: string, fn: () => Promise<unknown>, done?: string) {
  busy.value = key;
  try {
    await fn();
    if (done) ui.toast(done, 'success');
    await load();
    emit('changed');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'That did not work', 'error');
  } finally {
    busy.value = null;
  }
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    ui.toast(`Copied ${text}`);
  } catch {
    /* number is on screen */
  }
}
const claim = (i: Item) => act(`c${i.id}`, () => post(`/admin/withdrawals/${i.id}/sending`), `Now send ${formatKES(i.amount)} to ${i.phone} from the business phone`);
const release = (i: Item) => act(`r${i.id}`, () => post(`/admin/withdrawals/${i.id}/release`));
const markSent = (i: Item) => act(`s${i.id}`, () => post(`/admin/withdrawals/${i.id}/sent`, { receipt: (codes.value[i.id] ?? '').trim() }), 'Marked as sent');
async function refund(i: Item) {
  const reason = await askPrompt(`Return ${formatKES(i.amount)} to ${i.phone}'s wallet instead of sending it?\n\nReason (the player sees it):`);
  if (!reason || reason.trim().length < 3) return;
  void act(`f${i.id}`, () => post(`/admin/withdrawals/${i.id}/refund`, { reason: reason.trim() }), 'Refunded to the wallet');
}
const message = (s: Sent) => act(`m${s.id}`, () => post(`/admin/withdrawals/${s.id}/message`), `EchoStake message sent to ${s.phone}`);
const link = (u: Unlinked) => act(`l${u.id}`, () => post(`/admin/withdrawals/sent-sms/${u.id}/link`, { paymentId: linkTo.value[u.id] }), 'Linked and marked as sent');
const dismiss = (u: Unlinked) => act(`d${u.id}`, () => post(`/admin/withdrawals/sent-sms/${u.id}/dismiss`));

onMounted(() => {
  void load();
  timer = setInterval(load, 10_000); // the "sent to" SMS closes items by itself
});
onUnmounted(() => clearInterval(timer));
defineExpose({ load });
</script>

<template>
  <section v-if="show && q" class="card card-pad pq">
    <div class="head">
      <h2><AppIcon name="wallet" :size="18" /> Payouts to send <span v-if="q.items.length" class="count">{{ q.items.length }}</span></h2>
      <span class="hd-r">
        <span class="muted small">Payout hours {{ hours }}</span>
        <button v-if="!focus && q.items.some((i) => i.state === 'queued' || i.byId === auth.user?.id)" class="btn btn-primary btn-sm" @click="startNext"><AppIcon name="arrow-up" :size="14" /> Send next</button>
      </span>
    </div>

    <!-- "Send next": the one to pay now, big and simple. -->
    <div v-if="focus && next" class="focus" role="region" aria-label="Send next">
      <span class="muted small">Send now{{ next.line ? ` from ${lineLabel(next.line)}` : '' }} · {{ next.waitingAfter }} more waiting</span>
      <strong class="num huge">{{ formatKES(next.amount) }}</strong>
      <span class="to-big">
        to <strong class="num">{{ next.phone }}</strong>
        <button class="btn btn-ghost btn-sm" @click="copy(next.phone)"><AppIcon name="copy" :size="14" /> Copy number</button>
      </span>
      <span class="small muted">Send it from M-PESA on the business phone. When M-PESA's SMS arrives this moves to the next one by itself.</span>
      <div class="acts">
        <input v-model="nextCode" class="input num code" maxlength="12" placeholder="M-PESA code" aria-label="M-PESA code" @input="nextCode = nextCode.toUpperCase()" />
        <button class="btn btn-sm" :disabled="nextCode.trim().length < 8" @click="markNext">Mark sent</button>
        <button class="btn btn-ghost btn-sm" @click="stopNext(true)">Put back &amp; stop</button>
        <button class="btn btn-ghost btn-sm" @click="stopNext(false)">Stop</button>
      </div>
    </div>

    <div class="float" :class="{ bad: q.short }">
      <div><span class="muted small">Business M-PESA balance</span><strong class="num">{{ q.float ? formatKES(q.float.amount) : '—' }}</strong><span v-if="q.float" class="muted small">from the last SMS, {{ timeAgo(q.float.at) }}</span></div>
      <div><span class="muted small">Waiting to be sent</span><strong class="num">{{ formatKES(q.waiting) }}</strong></div>
      <div v-if="q.lines.length > 1 || q.lines.some((l) => l.dailyLimit)" class="lines">
        <span v-for="l in q.lines" :key="l.key" class="line small">
          <strong>{{ l.label }}</strong> {{ l.balance != null ? formatKES(l.balance) : '—' }}
          <template v-if="l.leftToday != null"> · {{ formatKES(l.leftToday) }} left today</template>
        </span>
      </div>
      <p v-if="q.short" class="small"><AppIcon name="info" :size="14" /> Not enough to pay everyone waiting: top up the business line.</p>
    </div>

    <ol class="steps small muted">
      <li>Tap <strong>I'm sending</strong>, then send the exact amount from the business phone's M-PESA to the number shown.</li>
      <li>M-PESA's "sent to" SMS marks it sent here by itself, and the EchoStake message follows to the player.</li>
      <li>No SMS? Type the M-PESA code and tap <strong>Mark sent</strong>.</li>
    </ol>

    <p v-if="!q.items.length" class="muted small"><AppIcon name="check-circle" :size="14" /> Nothing waiting.</p>
    <article v-for="i in q.items" :key="i.id" class="item" :class="{ sending: i.state === 'sending', late: i.late }">
      <div class="info">
        <strong class="num amt">{{ formatKES(i.amount) }}</strong>
        <span class="to">
          to <strong class="num">{{ i.phone }}</strong>
          <button class="icon-btn" :aria-label="`Copy ${i.phone}`" @click="copy(i.phone)"><AppIcon name="copy" :size="14" /></button>
          <RouterLink :to="`/admin/users/${i.userId}`" class="section-link small">player</RouterLink>
        </span>
        <span class="small muted">#{{ i.id }} · asked {{ timeAgo(i.createdAt) }}<template v-if="i.state === 'sending'"> · {{ i.byId === auth.user?.id ? 'you are sending' : `${i.by} is sending` }}</template></span>
        <span v-if="i.late" class="status-pill failed">Late</span>
        <span v-if="i.line" class="small muted">send from {{ lineLabel(i.line) }}</span>
      </div>
      <div class="acts">
        <template v-if="i.state === 'queued'">
          <button class="btn btn-primary btn-sm" :disabled="!!busy" @click="claim(i)">I'm sending</button>
        </template>
        <template v-else-if="i.byId === auth.user?.id">
          <input v-model="codes[i.id]" class="input num code" maxlength="12" placeholder="M-PESA code" :aria-label="`M-PESA code for withdrawal ${i.id}`" @input="codes[i.id] = (codes[i.id] ?? '').toUpperCase()" />
          <button class="btn btn-primary btn-sm" :disabled="!!busy || (codes[i.id] ?? '').trim().length < 8" @click="markSent(i)">Mark sent</button>
          <button class="btn btn-ghost btn-sm" :disabled="!!busy" @click="release(i)">Put back</button>
        </template>
        <button class="btn btn-ghost btn-sm" :disabled="!!busy" @click="refund(i)">Refund</button>
      </div>
    </article>

    <div v-if="q.unlinked.length" class="sub">
      <h3>Sent but not linked</h3>
      <p class="muted small">M-PESA says money went out, but it didn't match a withdrawal being sent (different number or amount). Link it, or mark it as not a withdrawal.</p>
      <div v-for="u in q.unlinked" :key="u.id" class="item">
        <div class="info">
          <strong class="num">{{ formatKES(u.amount) }}</strong>
          <span class="small">to {{ u.name }} <span class="num">{{ u.phone ?? '—' }}</span> · <code>{{ u.code }}</code> · {{ dateTime(u.createdAt) }}</span>
          <span v-if="u.note" class="small muted">{{ u.note }}</span>
        </div>
        <div class="acts">
          <select v-model="linkTo[u.id]" class="input sel" :aria-label="`Withdrawal for ${u.code}`">
            <option :value="null">Link to…</option>
            <option v-for="i in q.items" :key="i.id" :value="i.id">#{{ i.id }} · {{ formatKES(i.amount) }} · {{ i.phone }}</option>
          </select>
          <button class="btn btn-sm" :disabled="!!busy || !linkTo[u.id]" @click="link(u)">Link</button>
          <button class="btn btn-ghost btn-sm" :disabled="!!busy" @click="dismiss(u)">Not a withdrawal</button>
        </div>
      </div>
    </div>

    <details class="sub" @toggle="onReportToggle">
      <summary><strong>Daily payout report</strong></summary>
      <div class="rep">
        <input v-model="reportDate" class="input day" type="date" aria-label="Day" @change="loadReport" />
        <template v-if="report">
          <dl class="tots">
            <div><dt>Sent</dt><dd class="num">{{ formatKES(report.sent.amount) }}</dd><span class="small muted">{{ report.sent.count }} withdrawals</span></div>
            <div><dt>M-PESA fees</dt><dd class="num">{{ formatKES(report.fees) }}</dd></div>
            <div><dt>Average wait</dt><dd class="num">{{ report.wait ? `${report.wait.averageMinutes} min` : '—' }}</dd><span v-if="report.wait" class="small muted">longest {{ report.wait.longestMinutes }} min · {{ report.wait.late }} late</span></div>
            <div><dt>Cancelled / refunded</dt><dd class="num">{{ report.cancelled }} / {{ report.refunded }}</dd></div>
          </dl>
          <p v-if="report.byAdmin.length" class="small"><strong>By admin:</strong> <span v-for="a in report.byAdmin" :key="a.name">{{ a.name }} {{ a.count }} ({{ formatKES(a.amount) }}) · </span></p>
          <p v-if="report.byLine.length" class="small"><strong>By line:</strong> <span v-for="l in report.byLine" :key="l.name">{{ l.name }} {{ l.count }} ({{ formatKES(l.amount) }}) · </span></p>
        </template>
      </div>
    </details>

    <div v-if="q.sent.length" class="sub">
      <h3>Recently sent</h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Sent</th><th>Player</th><th class="r">Amount</th><th>M-PESA</th><th>EchoStake message</th></tr></thead>
          <tbody>
            <tr v-for="s in q.sent" :key="s.id">
              <td class="muted">{{ timeAgo(s.sentAt) }}</td>
              <td class="num">{{ s.phone }}</td>
              <td class="r num">{{ formatKES(s.amount) }}</td>
              <td class="num">{{ s.receipt ?? '—' }}</td>
              <td>
                <span v-if="s.messagedAt" class="small muted">sent {{ timeAgo(s.messagedAt) }} · </span>
                <button class="btn btn-ghost btn-sm" :disabled="!!busy || !s.receipt" @click="message(s)"><AppIcon name="chat" :size="14" /> {{ s.messagedAt ? 'Send again' : 'Send EchoStake message' }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pq {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-color: color-mix(in srgb, var(--violet) 40%, var(--border));
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.head h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.count {
  padding: 0 8px;
  border-radius: 999px;
  background: var(--violet-soft);
  color: var(--violet);
  font-size: var(--fs-sm);
}
.hd-r {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.focus {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
  padding: 16px;
  border-radius: 14px;
  border: 2px solid var(--violet);
  background: var(--violet-soft);
}
.huge {
  font-size: clamp(1.8rem, 6vw, 2.6rem);
  line-height: 1.1;
}
.to-big {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: var(--fs-lg);
}
.lines {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.line {
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
}
.rep {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.day {
  width: auto;
  align-self: flex-start;
}
.tots {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
}
.tots > div {
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
}
.tots dt {
  font-size: var(--fs-sm);
  color: var(--muted);
}
.tots dd {
  margin: 2px 0;
  font-weight: 800;
}
@media (max-width: 700px) {
  .tots {
    grid-template-columns: 1fr 1fr;
  }
}
.float {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 12px;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.float > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.float strong {
  font-size: var(--fs-lg);
}
.float p {
  grid-column: 1 / -1;
  margin: 0;
  display: flex;
  gap: 6px;
  align-items: center;
}
.float.bad {
  border-color: var(--coral);
  background: color-mix(in srgb, var(--coral) 10%, transparent);
}
.steps {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 3px;
}
.item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
}
.item.sending {
  background: var(--violet-soft);
}
.item.late {
  border-color: var(--coral);
}
.info {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.amt {
  font-size: var(--fs-lg);
}
.to {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.icon-btn {
  display: inline-flex;
  padding: 4px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--muted);
  cursor: pointer;
}
.icon-btn:hover {
  color: var(--text);
}
.acts {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.code {
  width: 140px;
  padding: 6px 8px;
}
.sel {
  width: auto;
  padding: 6px 8px;
}
.sub {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sub h3 {
  margin: 0;
}
.sub p {
  margin: 0;
}
</style>
