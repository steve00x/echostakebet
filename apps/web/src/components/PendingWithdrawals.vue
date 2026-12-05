<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// The withdrawal tracker: each withdrawal step by step, like a parcel tracker.
// Requested → (Security check) → (In the queue) → Sending to M-PESA → Received,
// with the time of each step, your place in the queue, the M-PESA code when it
// arrives, and what happened if it was cancelled, declined or reversed.
// Updates live (when a wallet notification arrives) and every 15 s while one is on its way.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { formatKESExact } from '@/utils/format';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { useNotifications } from '@/stores/notifications';
import { t } from '@/i18n';

type Stage = 'checking' | 'queued' | 'sending' | 'sent' | 'failed';
interface Item {
  id: number; amount: number; to: string; stage: Stage; checked: boolean; manual: boolean;
  requestedAt: number; checkedAt: number | null; sendingAt: number | null; doneAt: number | null;
  receipt: string | null; outcome: 'cancelled' | 'declined' | 'reversed' | null; reason: string | null;
  ahead: number | null; canCancel: boolean;
}
interface Step { title: string; at: number | null; state: 'done' | 'now' | 'todo' | 'failed'; note?: string }

const auth = useAuth();
const ui = useUi();
const notes = useNotifications();
const items = ref<Item[]>([]);
const hours = ref<{ start: number; end: number } | null>(null);
const busy = ref<number | null>(null);
const openId = ref<number | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

const active = computed(() => items.value.filter((i) => i.stage !== 'sent' && i.stage !== 'failed'));
const finished = computed(() => items.value.filter((i) => i.stage === 'sent' || i.stage === 'failed'));

async function load() {
  try {
    const r = await get<{ items: Item[]; hours: { start: number; end: number } | null }>('/wallet/withdrawals/track');
    items.value = r.items;
    hours.value = r.hours;
  } catch {
    /* keep what we have */
  }
}

async function cancel(i: Item) {
  if (!await askConfirm(t('Cancel this withdrawal of {amount}? The money goes back to your wallet.', { amount: formatKESExact(i.amount) }))) return;
  busy.value = i.id;
  try {
    const r = await post<{ balance: number }>(`/wallet/withdrawals/${i.id}/cancel`);
    auth.setBalance(r.balance);
    ui.toast(t('Withdrawal cancelled. The money is back in your wallet.'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not cancel'), 'error');
  } finally {
    busy.value = null;
    await load();
  }
}

async function copy(code: string) {
  try {
    await navigator.clipboard.writeText(code);
    ui.toast(t('M-PESA code copied'), 'success');
  } catch {
    /* clipboard blocked: the code is on screen */
  }
}

const ORDER: Stage[] = ['checking', 'queued', 'sending', 'sent'];
/** The steps of one withdrawal, as far as it got. */
function steps(i: Item): Step[] {
  const at = ORDER.indexOf(i.stage);
  const st = (s: Stage): Step['state'] => (at > ORDER.indexOf(s) ? 'done' : at === ORDER.indexOf(s) ? 'now' : 'todo');
  const out: Step[] = [{ title: t('Requested'), at: i.requestedAt, state: 'done', note: t('{amount} to {to}', { amount: formatKESExact(i.amount), to: i.to }) }];
  if (i.stage === 'failed') {
    if (i.checked && i.outcome !== 'declined') out.push({ title: t('Security check'), at: i.checkedAt, state: 'done' });
    if (i.outcome === 'reversed' && i.sendingAt) out.push({ title: t('Sending to M-PESA'), at: i.sendingAt, state: 'done' });
    const title = i.outcome === 'cancelled' ? t('Cancelled') : i.outcome === 'declined' ? t('Not approved') : t('Reversed');
    const why = i.outcome !== 'cancelled' && i.reason ? `${i.reason}. ` : '';
    out.push({ title, at: i.doneAt, state: 'failed', note: why + t('{amount} is back in your wallet.', { amount: formatKESExact(i.amount) }) });
    return out;
  }
  if (i.checked) {
    out.push({
      title: t('Security check'),
      at: i.checkedAt,
      state: st('checking'),
      note: i.stage === 'checking' ? t('Our team is checking it to keep your account safe. This usually takes a few minutes.') : t('Approved'),
    });
  }
  if (i.manual) {
    out.push({
      title: t('In the queue'),
      at: null,
      state: st('queued'),
      note: i.stage === 'queued' ? (i.ahead ? t('{n} ahead of you', { n: i.ahead }) : t('You are next')) : undefined,
    });
  }
  out.push({ title: t('Sending to M-PESA'), at: at >= ORDER.indexOf('sending') ? i.sendingAt : null, state: st('sending'), note: i.stage === 'sending' ? t('On its way to {to}', { to: i.to }) : undefined });
  out.push({ title: t('Received'), at: i.doneAt, state: i.stage === 'sent' ? 'done' : 'todo', note: i.receipt ? t('M-PESA code {code}', { code: i.receipt }) : undefined });
  return out;
}

const chip = (i: Item) =>
  i.stage === 'sent' ? { text: t('Received'), cls: 'ok' }
  : i.stage === 'failed' ? { text: i.outcome === 'cancelled' ? t('Cancelled') : i.outcome === 'declined' ? t('Not approved') : t('Reversed'), cls: 'bad' }
  : i.stage === 'checking' ? { text: t('Being checked'), cls: 'wait' }
  : i.stage === 'queued' ? { text: t('In the queue'), cls: 'wait' }
  : { text: t('Being sent'), cls: 'go' };

const fmtTime = (ts: number) => {
  const d = new Date(ts);
  const today = new Date().toDateString() === d.toDateString();
  return new Intl.DateTimeFormat('en-GB', today ? { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(d);
};

/** Payout hours (sending by hand): is it outside them right now? */
const offHours = computed(() => {
  const h = hours.value;
  if (!h || h.start === h.end) return false;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Africa/Nairobi' }).format(new Date()));
  return h.start < h.end ? hour < h.start || hour >= h.end : hour < h.start && hour >= h.end;
});

// Live: a wallet notification (being sent, sent, reversed...) refreshes the tracker at once.
watch(
  () => notes.items[0]?.id,
  (id, old) => {
    if (id && id !== old && notes.items[0]?.kind === 'wallet') void load();
  },
);
onMounted(() => {
  void load();
  timer = setInterval(() => {
    if (active.value.length && document.visibilityState === 'visible') void load();
  }, 15_000);
});
onUnmounted(() => clearInterval(timer));
defineExpose({ load });
</script>

<template>
  <section v-if="items.length" class="card card-pad wt">
    <h2>{{ $t('Your withdrawals') }}</h2>
    <p v-if="active.length && hours" class="muted small hours">
      <AppIcon name="clock" :size="14" />
      <span>
        <template v-if="offHours">{{ $t('We send withdrawals between {a}:00 and {b}:00. Yours will go out first thing when sending resumes.', { a: hours.start, b: hours.end }) }}</template>
        <template v-else>{{ hours.start === hours.end ? $t('We send withdrawals around the clock.') : $t('We send withdrawals between {a}:00 and {b}:00, usually within 30 minutes.', { a: hours.start, b: hours.end }) }}</template>
        {{ $t('You get an SMS from EchoStake when yours is sent.') }}
      </span>
    </p>

    <!-- On the way: the full timeline -->
    <article v-for="i in active" :key="i.id" class="item live">
      <div class="top">
        <strong class="num amt">{{ formatKESExact(i.amount) }}</strong>
        <span class="chip" :class="chip(i).cls">{{ chip(i).text }}</span>
      </div>
      <ol class="tl">
        <li v-for="(s, k) in steps(i)" :key="k" :class="s.state">
          <span class="mark" aria-hidden="true"><AppIcon v-if="s.state === 'done'" name="check" :size="12" /></span>
          <span class="body">
            <span class="row"><strong>{{ s.title }}</strong><span v-if="s.at" class="small muted num">{{ fmtTime(s.at) }}</span></span>
            <span v-if="s.note" class="small muted">{{ s.note }}</span>
          </span>
        </li>
      </ol>
      <button v-if="i.canCancel" class="btn btn-ghost btn-sm" :disabled="busy === i.id" @click="cancel(i)">{{ $t('Cancel withdrawal') }}</button>
    </article>

    <!-- Finished in the last 30 days: tap for the details -->
    <template v-if="finished.length">
      <h3 class="small muted">{{ $t('Last 30 days') }}</h3>
      <div class="done-list">
        <article v-for="i in finished" :key="i.id" class="item small-item" :class="{ open: openId === i.id }">
          <button type="button" class="sum" :aria-expanded="openId === i.id" @click="openId = openId === i.id ? null : i.id">
            <span class="num amt">{{ formatKESExact(i.amount) }}</span>
            <span class="small muted">{{ fmtTime(i.doneAt ?? i.requestedAt) }}</span>
            <span class="chip" :class="chip(i).cls">{{ chip(i).text }}</span>
            <AppIcon name="chevron-down" :size="16" class="chev" />
          </button>
          <template v-if="openId === i.id">
            <ol class="tl">
              <li v-for="(s, k) in steps(i)" :key="k" :class="s.state">
                <span class="mark" aria-hidden="true"><AppIcon v-if="s.state === 'done'" name="check" :size="12" /></span>
                <span class="body">
                  <span class="row"><strong>{{ s.title }}</strong><span v-if="s.at" class="small muted num">{{ fmtTime(s.at) }}</span></span>
                  <span v-if="s.note" class="small muted">{{ s.note }}</span>
                </span>
              </li>
            </ol>
            <button v-if="i.receipt" class="btn btn-ghost btn-sm" @click="copy(i.receipt)"><AppIcon name="copy" :size="14" /> {{ $t('Copy M-PESA code') }}</button>
          </template>
        </article>
      </div>
    </template>
  </section>
</template>

<style scoped>
.wt {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 14px;
}
.wt h2 {
  margin: 0;
  font-size: var(--fs-lg);
}
.wt h3 {
  margin: 4px 0 0;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.hours {
  display: flex;
  gap: 6px;
  margin: 0;
}
.hours :deep(svg) {
  flex: none;
  margin-top: 2px;
}
.item {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 14px;
  border: 1px solid var(--border);
}
.item.live {
  border-color: color-mix(in srgb, var(--violet) 45%, var(--border));
  background: color-mix(in srgb, var(--violet) 6%, transparent);
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.amt {
  font-size: 17px;
  font-weight: 800;
}
.chip {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
}
.chip.ok {
  background: color-mix(in srgb, var(--success) 16%, transparent);
  color: var(--success);
}
.chip.bad {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  color: var(--danger);
}
.chip.wait {
  background: color-mix(in srgb, var(--warn) 16%, transparent);
  color: var(--warn);
}
.chip.go {
  background: color-mix(in srgb, var(--violet) 18%, transparent);
  color: var(--violet);
}

/* The timeline */
.tl {
  list-style: none;
  margin: 0;
  padding: 0;
}
.tl li {
  position: relative;
  display: flex;
  gap: 12px;
  padding-bottom: 14px;
}
.tl li:last-child {
  padding-bottom: 0;
}
/* the line joining the dots */
.tl li:not(:last-child)::before {
  content: '';
  position: absolute;
  left: 9px;
  top: 20px;
  bottom: 0;
  width: 2px;
  background: var(--border);
}
.tl li.done:not(:last-child)::before {
  background: var(--success);
}
.mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid var(--border);
  background: var(--surface);
  color: #fff;
  z-index: 1;
}
.done .mark {
  border-color: var(--success);
  background: var(--success);
}
.now .mark {
  border-color: var(--violet);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--violet) 22%, transparent);
  animation: wt-pulse 1.6s ease-in-out infinite;
}
.now .mark::after {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--violet);
}
.failed .mark {
  border-color: var(--danger);
  background: var(--danger);
}
.failed .mark::after {
  content: '✕';
  font-size: 11px;
  font-weight: 900;
  line-height: 1;
}
.todo .body {
  opacity: 0.5;
}
.body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.body .row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.now .body strong {
  color: var(--violet);
}
.failed .body strong {
  color: var(--danger);
}
.item .btn {
  align-self: flex-start;
}

/* Finished list */
.done-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.small-item {
  padding: 0;
  gap: 0;
}
.small-item.open {
  padding-bottom: 12px;
}
.small-item .tl,
.small-item .btn {
  margin: 0 12px;
}
.small-item .tl {
  margin-top: 4px;
  margin-bottom: 10px;
}
.sum {
  display: grid;
  grid-template-columns: auto 1fr auto auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 8px 12px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.chev {
  transition: transform 0.2s;
  color: var(--muted);
}
.open .chev {
  transform: rotate(180deg);
}
@keyframes wt-pulse {
  50% {
    box-shadow: 0 0 0 7px color-mix(in srgb, var(--violet) 8%, transparent);
  }
}
@media (prefers-reduced-motion: reduce) {
  .now .mark {
    animation: none;
  }
}
</style>
