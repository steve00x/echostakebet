<script setup lang="ts">
import { ref } from 'vue';
import AdminPager from './AdminPager.vue';
import WithdrawalReview from './WithdrawalReview.vue';
import StuckWithdrawals from './StuckWithdrawals.vue';
import PaybillUnmatched from './PaybillUnmatched.vue';
import SmsDeposits from './SmsDeposits.vue';
import SendMpesa from './SendMpesa.vue';
import { usePaged } from './usePaged';
import { dateTime, formatKESExact } from '@/utils/format';
import { useUi } from '@/stores/ui';
// Remounts the "Payments to assign" list after an SMS is pasted.
const umKey = ref(0);

const ui = useUi();

interface Row { id: number; userId: number; phone: string; direction: string; amount: number; status: string; receipt: string | null; failureReason: string | null; createdAt: number; review: string | null }
const status = ref('all');
const list = usePaged<Row>(() => `/admin/payments?status=${status.value}`, 'payments');
</script>

<template>
  <SendMpesa />
  <WithdrawalReview @changed="list.reload()" />
  <StuckWithdrawals @changed="list.reload()" />
  <PaybillUnmatched :key="umKey" />
  <SmsDeposits @changed="umKey++; list.reload()" />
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
            <td class="muted">{{ p.receipt || p.failureReason || '—' }}</td>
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
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
</style>
