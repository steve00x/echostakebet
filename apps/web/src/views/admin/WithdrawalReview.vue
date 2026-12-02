<script setup lang="ts">
// Withdrawals held by the safety checks, waiting for an admin decision.
import { computed, onMounted, ref } from 'vue';
import { get, post } from '@/api/client';
import { dateTime, formatKES, timeAgo } from '@/utils/format';
import { useUi } from '@/stores/ui';
import { useAuth } from '@/stores/auth';

const emit = defineEmits<{ changed: [] }>();
interface Held {
  id: number; userId: number; phone: string; amount: number; createdAt: number; reasons: string[];
  needsSecond: boolean; firstApproval: { adminId: number; admin: string; at: number } | null;
  player: { joinedAt: number; balance: number; deposited: number; withdrawn: number; staked: number };
}
const ui = useUi();
const auth = useAuth();
// The second approval of a big withdrawal: a CEO or Director who didn't give the first.
const canSecond = (w: Held) => !!auth.user?.permissions?.includes('approve') && w.firstApproval?.adminId !== auth.user?.id;
// Daraja off: the money is sent by hand from the business phone; the last approval records its M-PESA code.
const byHand = computed(() => ui.config.payments.daraja === false);
const isFinal = (w: Held) => !w.needsSecond || !!w.firstApproval;
const receipts = ref<Record<number, string>>({});
const approveLabel = (w: Held) => byHand.value && isFinal(w) ? 'Mark as sent' : (!w.needsSecond ? 'Approve & send' : w.firstApproval ? 'Second approval & send' : 'First approval');
const items = ref<Held[] | null>(null);
const busy = ref<number | null>(null);
const rejecting = ref<number | null>(null);
const reason = ref('');
const error = ref<string | null>(null);

async function load() {
  try {
    items.value = (await get<{ withdrawals: Held[] }>('/admin/withdrawals/review')).withdrawals;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
async function approve(w: Held) {
  const first = w.needsSecond && !w.firstApproval;
  const code = (receipts.value[w.id] ?? '').trim().toUpperCase();
  if (byHand.value && !first && !/^[A-Z0-9]{8,12}$/.test(code)) {
    error.value = 'Send the money from the business phone first, then enter the M-PESA code from the confirmation SMS.';
    return;
  }
  if (!confirm(byHand.value && !first ? `Record ${formatKES(w.amount)} to ${w.phone} as sent by hand with M-PESA code ${code}?` : first ? `Give the first approval for ${formatKES(w.amount)} to ${w.phone}? A CEO or Director must then give the second.` : `Send ${formatKES(w.amount)} to ${w.phone} by M-Pesa now?`)) return;
  busy.value = w.id;
  error.value = null;
  try {
    const r = await post<{ status: string }>(`/admin/withdrawals/${w.id}/approve`, byHand.value && !first ? { receipt: code } : {});
    ui.toast(r.status === 'waiting_second' ? `First approval given. Withdrawal #${w.id} now needs a CEO or Director.` : `Withdrawal #${w.id} approved and sent`, 'success');
    await load();
    emit('changed');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not approve';
    await load();
  } finally {
    busy.value = null;
  }
}
async function reject(w: Held) {
  busy.value = w.id;
  error.value = null;
  try {
    await post(`/admin/withdrawals/${w.id}/reject`, { reason: reason.value });
    ui.toast(`Withdrawal #${w.id} rejected; the money is back in the player's wallet`);
    rejecting.value = null;
    reason.value = '';
    await load();
    emit('changed');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not reject';
  } finally {
    busy.value = null;
  }
}
onMounted(load);
defineExpose({ load });
</script>

<template>
  <section v-if="items && items.length" class="card review">
    <div class="rh">
      <h2>Needs review <span class="count">{{ items.length }}</span></h2>
      <span class="muted small">Held by the withdrawal safety checks. The money is held, not sent, until you decide.</span>
    </div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <article v-for="w in items" :key="w.id" class="item">
      <div class="main">
        <div class="amt">
          <strong class="num">{{ formatKES(w.amount) }}</strong>
          <RouterLink :to="`/admin/users/${w.userId}`" class="section-link">{{ w.phone }}</RouterLink>
          <span class="muted small">#{{ w.id }} · {{ timeAgo(w.createdAt) }}</span>
        </div>
        <p v-if="w.needsSecond" class="second small">
          <strong>Two approvals needed.</strong>
          <template v-if="w.firstApproval"> First approval by {{ w.firstApproval.admin }} {{ timeAgo(w.firstApproval.at) }}. Waiting for a CEO or Director.</template>
          <template v-else> Any admin gives the first; a different CEO or Director gives the second.</template>
        </p>
        <ul class="reasons">
          <li v-for="r in w.reasons" :key="r">{{ r }}</li>
        </ul>
        <dl class="facts small">
          <div><dt>Joined</dt><dd>{{ dateTime(w.player.joinedAt) }}</dd></div>
          <div><dt>Deposited</dt><dd class="num">{{ formatKES(w.player.deposited) }}</dd></div>
          <div><dt>Staked</dt><dd class="num">{{ formatKES(w.player.staked) }}</dd></div>
          <div><dt>Withdrawn</dt><dd class="num">{{ formatKES(w.player.withdrawn) }}</dd></div>
          <div><dt>Balance now</dt><dd class="num">{{ formatKES(w.player.balance) }}</dd></div>
        </dl>
      </div>
      <div class="acts">
        <template v-if="rejecting !== w.id">
          <input v-if="byHand && isFinal(w) && (!w.firstApproval || canSecond(w))" v-model="receipts[w.id]" class="input num code" maxlength="12" placeholder="M-PESA code" :aria-label="`M-PESA code for withdrawal ${w.id}`" @input="receipts[w.id] = (receipts[w.id] ?? '').toUpperCase()" />
          <button v-if="!w.firstApproval || canSecond(w)" class="btn btn-primary btn-sm" :disabled="busy === w.id" @click="approve(w)">{{ approveLabel(w) }}</button>
          <button class="btn btn-ghost btn-sm" :disabled="busy === w.id" @click="rejecting = w.id; reason = ''">Reject</button>
        </template>
        <form v-else class="rej" @submit.prevent="reject(w)">
          <label :for="`rr${w.id}`" class="small">Reason (the player sees this)</label>
          <input :id="`rr${w.id}`" v-model="reason" class="input" maxlength="200" placeholder="e.g. Please contact support to verify your identity" required />
          <div class="row">
            <button class="btn btn-danger btn-sm" type="submit" :disabled="busy === w.id || reason.trim().length < 3">Reject &amp; refund</button>
            <button class="btn btn-ghost btn-sm" type="button" @click="rejecting = null">Cancel</button>
          </div>
        </form>
      </div>
    </article>
  </section>
</template>

<style scoped>
.code {
  max-width: 150px;
  padding: 6px 8px;
}
.second {
  margin: 0;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--violet-soft);
  color: var(--text);
}
.review {
  border-color: color-mix(in srgb, var(--warn) 45%, var(--border));
}
.rh {
  padding: 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.rh h2 {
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
.item {
  display: flex;
  gap: 14px;
  justify-content: space-between;
  padding: 14px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.item:last-child {
  border-bottom: 0;
}
.main {
  flex: 1;
  min-width: 260px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.amt {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.amt strong {
  font-size: var(--fs-lg);
}
.reasons {
  margin: 0;
  padding-left: 18px;
  color: var(--warn);
  font-weight: 600;
  font-size: var(--fs-sm);
}
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin: 0;
}
.facts dt {
  color: var(--muted);
}
.facts dd {
  margin: 0;
  font-weight: 700;
}
.acts {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  flex-wrap: wrap;
}
.rej {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 260px;
}
.row {
  display: flex;
  gap: 8px;
}
</style>
