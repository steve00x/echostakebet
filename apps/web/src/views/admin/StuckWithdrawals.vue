<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// Withdrawals sent to M-Pesa whose result never came back: refund or mark paid.
import { onMounted, ref } from 'vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime, formatKES, timeAgo } from '@/utils/format';
import { useUi } from '@/stores/ui';

const emit = defineEmits<{ changed: [] }>();
interface Stuck { id: number; userId: number; phone: string; amount: number; createdAt: number; lastCheck: { at: number; status: string; message: string | null } | null }
const ui = useUi();
const items = ref<Stuck[]>([]);
const canCheck = ref(false);
let poll: ReturnType<typeof setTimeout> | undefined;
const busy = ref<number | null>(null);
const paying = ref<number | null>(null);
const receipt = ref('');

async function load() {
  try {
    const r = await get<{ withdrawals: Stuck[]; canCheck: boolean }>('/admin/withdrawals/stuck');
    items.value = r.withdrawals;
    canCheck.value = r.canCheck;
    // Safaricom answers within a minute or so: look again while a question is open.
    clearTimeout(poll);
    if (r.withdrawals.some((w) => w.lastCheck?.status === 'pending')) poll = setTimeout(load, 5000);
  } catch {
    /* hidden when it fails */
  }
}
async function resolve(w: Stuck, action: 'refund' | 'paid') {
  if (action === 'refund' && !await askConfirm(`Return ${formatKES(w.amount)} to ${w.phone}'s EchoStake wallet?\n\nOnly do this if the money did NOT reach their M-Pesa.`)) return;
  busy.value = w.id;
  try {
    await post(`/admin/withdrawals/${w.id}/resolve`, action === 'refund'
      ? { action, reason: 'M-Pesa did not confirm this withdrawal' }
      : { action, receipt: receipt.value, reason: 'Confirmed paid by admin' });
    ui.toast(action === 'refund' ? `${formatKES(w.amount)} returned to ${w.phone}'s wallet` : `Withdrawal #${w.id} marked as paid`, 'success');
    paying.value = null;
    receipt.value = '';
    await load();
    emit('changed');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not update', 'error');
  } finally {
    busy.value = null;
  }
}
async function ask(w: Stuck) {
  busy.value = w.id;
  try {
    await post(`/admin/withdrawals/${w.id}/check`);
    ui.toast('Asked Safaricom. If they say it was paid or failed, it settles by itself.');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not ask Safaricom', 'error');
  } finally {
    busy.value = null;
  }
}
const checkText = (c: NonNullable<Stuck['lastCheck']>) => (c.status === 'pending' ? 'Waiting for Safaricom…' : c.message ?? (c.status === 'failed' ? 'Safaricom could not say' : 'Checked'));
onMounted(load);
</script>

<template>
  <section v-if="items.length" class="card st">
    <div class="sh">
      <h2>Stuck withdrawals <span class="count">{{ items.length }}</span></h2>
      <span class="muted small">Sent to M-Pesa, but Safaricom never said whether the money arrived. We ask Safaricom automatically every few minutes and settle it when they give a clear answer. Otherwise check your M-Pesa statement, then refund it or mark it paid.</span>
    </div>
    <div v-for="w in items" :key="w.id" class="row">
      <div class="info">
        <strong class="num">{{ formatKES(w.amount) }}</strong>
        <RouterLink :to="`/admin/users/${w.userId}`" class="section-link">{{ w.phone }}</RouterLink>
        <span class="small muted">#{{ w.id }} · {{ dateTime(w.createdAt) }} ({{ timeAgo(w.createdAt) }})</span>
        <span v-if="w.lastCheck" class="small">Safaricom check {{ timeAgo(w.lastCheck.at) }}: {{ checkText(w.lastCheck) }}</span>
      </div>
      <div class="acts">
        <template v-if="paying !== w.id">
          <button v-if="canCheck" class="btn btn-ghost btn-sm" :disabled="busy === w.id || w.lastCheck?.status === 'pending'" @click="ask(w)">Ask Safaricom</button>
          <button class="btn btn-ghost btn-sm" :disabled="busy === w.id" @click="resolve(w, 'refund')">Refund to wallet</button>
          <button class="btn btn-ghost btn-sm" :disabled="busy === w.id" @click="paying = w.id; receipt = ''">Mark as paid</button>
        </template>
        <form v-else class="paid" @submit.prevent="resolve(w, 'paid')">
          <input v-model="receipt" class="input" maxlength="12" placeholder="M-Pesa code, e.g. QX12AB34CD" :aria-label="`M-Pesa code for withdrawal ${w.id}`" required />
          <button class="btn btn-primary btn-sm" type="submit" :disabled="busy === w.id || receipt.trim().length < 8">Mark paid</button>
          <button class="btn btn-ghost btn-sm" type="button" @click="paying = null">Cancel</button>
        </form>
      </div>
    </div>
  </section>
</template>

<style scoped>
.st {
  border-color: color-mix(in srgb, var(--warn) 45%, var(--border));
}
.sh {
  padding: 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sh h2 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
.count {
  font-size: var(--fs-xs);
  padding: 2px 8px;
  border-radius: var(--pill);
  background: color-mix(in srgb, var(--warn) 18%, transparent);
  color: var(--warn);
}
.row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.row:last-child {
  border-bottom: 0;
}
.info {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.acts,
.paid {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.paid .input {
  width: 220px;
}
</style>
