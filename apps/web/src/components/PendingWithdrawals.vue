<script setup lang="ts">
// The player's withdrawals still on their way: Requested -> Being sent -> Sent,
// with Cancel while nobody has started sending it yet.
import { onMounted, onUnmounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { formatKESExact, timeAgo } from '@/utils/format';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

interface Item { id: number; amount: number; createdAt: number; step: 'checking' | 'queued' | 'sending'; canCancel: boolean }
const auth = useAuth();
const ui = useUi();
const items = ref<Item[]>([]);
const hours = ref<{ start: number; end: number } | null>(null);
const busy = ref<number | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

async function load() {
  try {
    const r = await get<{ items: Item[]; hours: { start: number; end: number } | null }>('/wallet/withdrawals/pending');
    items.value = r.items;
    hours.value = r.hours;
  } catch {
    /* hidden when it fails */
  }
}
async function cancel(i: Item) {
  if (!confirm(t('Cancel this withdrawal of {amount}? The money goes back to your wallet.', { amount: formatKESExact(i.amount) }))) return;
  busy.value = i.id;
  try {
    const r = await post<{ balance: number }>(`/wallet/withdrawals/${i.id}/cancel`);
    auth.setBalance(r.balance);
    ui.toast(t('Withdrawal cancelled. The money is back in your wallet.'), 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not cancel'), 'error');
    await load();
  } finally {
    busy.value = null;
  }
}
const STEPS = ['queued', 'sending'] as const;
const label = (s: Item['step']) => ({ checking: t('Being checked'), queued: t('In the queue'), sending: t('Being sent now') })[s];
onMounted(() => {
  void load();
  timer = setInterval(load, 20_000);
});
onUnmounted(() => clearInterval(timer));
defineExpose({ load });
</script>

<template>
  <section v-if="items.length" class="card card-pad pw">
    <h2>{{ $t('Your withdrawals on the way') }}</h2>
    <p v-if="hours" class="muted small">
      <AppIcon name="clock" :size="14" />
      {{ hours.start === hours.end ? $t('We send withdrawals around the clock.') : $t('We send withdrawals between {a}:00 and {b}:00, usually within 30 minutes.', { a: hours.start, b: hours.end }) }}
      {{ $t('You get an SMS from EchoStake when yours is sent.') }}
    </p>
    <article v-for="i in items" :key="i.id" class="item">
      <div class="top">
        <strong class="num">{{ formatKESExact(i.amount) }}</strong>
        <span class="muted small">{{ timeAgo(i.createdAt) }}</span>
      </div>
      <ol class="track" :aria-label="label(i.step)">
        <li class="done">{{ $t('Requested') }}</li>
        <li :class="{ done: i.step === 'sending', now: i.step !== 'sending' }">{{ label(i.step === 'sending' ? 'queued' : i.step) }}</li>
        <li :class="{ now: i.step === 'sending' }">{{ $t('Being sent now') }}</li>
        <li>{{ $t('Sent') }}</li>
      </ol>
      <button v-if="i.canCancel" class="btn btn-ghost btn-sm" :disabled="busy === i.id" @click="cancel(i)">{{ $t('Cancel withdrawal') }}</button>
    </article>
  </section>
</template>

<style scoped>
.pw {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 14px;
}
.pw h2 {
  margin: 0;
  font-size: var(--fs-lg);
}
.pw > p {
  margin: 0;
}
.item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.track {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
  font-size: var(--fs-xs, 12px);
  color: var(--muted);
}
.track li {
  padding-top: 8px;
  border-top: 3px solid var(--border);
}
.track li.done {
  border-color: var(--violet);
  color: var(--text);
}
.track li.now {
  border-color: var(--coral);
  color: var(--text);
  font-weight: 700;
}
.item .btn {
  align-self: flex-start;
}
</style>
