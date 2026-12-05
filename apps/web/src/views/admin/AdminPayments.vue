<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
import { ref } from 'vue';
import AdminPager from './AdminPager.vue';
import WithdrawalReview from './WithdrawalReview.vue';
import StuckWithdrawals from './StuckWithdrawals.vue';
import PaybillUnmatched from './PaybillUnmatched.vue';
import SmsDeposits from './SmsDeposits.vue';
import ClaimsReview from './ClaimsReview.vue';
import StatementImport from './StatementImport.vue';
import SendMpesa from './SendMpesa.vue';
import PayoutQueue from './PayoutQueue.vue';
import { usePaged } from './usePaged';
import { ApiError, post } from '@/api/client';
import { dateTime, formatKESExact } from '@/utils/format';
import { useUi } from '@/stores/ui';
// Remounts the "Payments to assign" list after an SMS is pasted.
const umKey = ref(0);

const ui = useUi();

interface Row { id: number; userId: number; phone: string; direction: string; amount: number; status: string; receipt: string | null; failureReason: string | null; createdAt: number; review: string | null; movable?: boolean }
const status = ref('all');
const list = usePaged<Row>(() => `/admin/payments?status=${status.value}`, 'payments');

// A Paybill / SMS deposit credited to the wrong player: move it to the right one.
const moving = ref<number | null>(null);
const moveTo = ref('');
const moveWhy = ref('');
async function move(p: Row) {
  if (!await askConfirm(`Move ${formatKESExact(p.amount)} (M-PESA ${p.receipt}) from ${p.phone} to ${moveTo.value.trim()}?

It is taken back from ${p.phone}'s wallet. Both players are notified.`)) return;
  try {
    const r = await post<{ phone: string }>(`/admin/payments/${p.id}/move`, { phone: moveTo.value.trim(), reason: moveWhy.value.trim() });
    ui.toast(`Moved to ${r.phone}`, 'success');
    moving.value = null;
    moveTo.value = moveWhy.value = '';
    list.reload();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not move the deposit', 'error');
  }
}
</script>

<template>
  <SendMpesa />
  <PayoutQueue @changed="list.reload()" />
  <WithdrawalReview @changed="list.reload()" />
  <StuckWithdrawals @changed="list.reload()" />
  <PaybillUnmatched :key="umKey" />
  <ClaimsReview :key="`c${umKey}`" />
  <SmsDeposits @changed="umKey++; list.reload()" />
  <StatementImport @changed="umKey++; list.reload()" />
  <section class="card">
    <div class="toolbar">
      <div class="seg">
        <button v-for="s in ['all', 'pending', 'completed', 'failed']" :key="s" class="seg-btn" :class="{ active: status === s }" @click="status = s">{{ s[0]!.toUpperCase() + s.slice(1) }}</button>
      </div>
      <span class="muted small">M-Pesa{{ ui.testPayments ? ' (simulated)' : '' }}</span>
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>ID</th><th>Player</th><th>Type</th><th class="r">Amount</th><th>Status</th><th>Receipt / reason</th><th>Created</th></tr></thead>
        <tbody>
          <tr v-for="p in list.items.value ?? []" :key="p.id">
            <td class="num">#{{ p.id }}</td>
            <td><RouterLink :to="`/admin/users/${p.userId}`" class="section-link">{{ p.phone }}</RouterLink></td>
            <td>{{ p.direction === 'deposit' ? 'Deposit' : 'Withdrawal' }}</td>
            <td class="r num" :class="p.direction === 'deposit' ? 'up' : ''">{{ p.direction === 'deposit' ? '+' : '−' }}{{ formatKESExact(p.amount) }}</td>
            <td><span class="status-pill" :class="p.status">{{ p.review === 'held' && p.status === 'pending' ? 'in review' : p.status }}</span></td>
            <td class="muted">
              {{ p.receipt || p.failureReason || '—' }}
              <button v-if="p.movable && moving !== p.id" class="btn btn-ghost btn-sm mv" @click="moving = p.id; moveTo = ''; moveWhy = ''">Wrong player?</button>
              <form v-if="moving === p.id" class="mvf" @submit.prevent="move(p)">
                <input v-model="moveTo" class="input" placeholder="Right player's phone" aria-label="Right player's phone" required />
                <input v-model="moveWhy" class="input" placeholder="Reason" aria-label="Reason" required />
                <button class="btn btn-primary btn-sm" type="submit" :disabled="moveTo.trim().length < 9 || moveWhy.trim().length < 3">Move</button>
                <button class="btn btn-ghost btn-sm" type="button" @click="moving = null">Cancel</button>
              </form>
            </td>
            <td class="muted">{{ dateTime(p.createdAt) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="list.items.value && !list.items.value.length" class="empty">No payments.</div>
    </div>
    <AdminPager :page="list.page.value" :pages="list.pages()" :total="list.total.value" @go="list.page.value = $event" />
  </section>
</template>

<style scoped>
.mv {
  margin-left: 6px;
}
.mvf {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.mvf .input {
  width: 150px;
  padding: 6px 8px;
}
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
</style>
