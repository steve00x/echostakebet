<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { get, post } from '@/api/client';
import type { Payment } from '@/api/types';
import { useAuth } from '@/stores/auth';
import RegionNotice from '@/components/RegionNotice.vue';
import { useUi } from '@/stores/ui';
import { formatKESExact } from '@/utils/format';
import PendingWithdrawals from '@/components/PendingWithdrawals.vue';

const pending = ref<InstanceType<typeof PendingWithdrawals> | null>(null);

const auth = useAuth();
const ui = useUi();
const amount = ref<number | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const payment = ref<Payment | null>(null);
let poll: ReturnType<typeof setInterval> | undefined;

async function withdraw() {
  error.value = null;
  busy.value = true;
  try {
    const r = await post<{ payment: Payment; balance: number }>('/wallet/withdrawals', { amount: amount.value });
    payment.value = r.payment;
    auth.setBalance(r.balance);
    void pending.value?.load();
    // A held withdrawal waits for our team; check less often.
    // Held, or paid by hand from the business phone: our team sends it, so check less often.
    poll = setInterval(check, r.payment.inReview || ui.config.payments.daraja === false ? 15_000 : 1500);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Withdrawal failed';
  } finally {
    busy.value = false;
  }
}

async function check() {
  if (!payment.value) return;
  const r = await get<{ payment: Payment; balance: number }>(`/wallet/payments/${payment.value.id}`).catch(() => null);
  if (!r) return;
  payment.value = r.payment;
  if (r.payment.status !== 'pending') {
    clearInterval(poll);
    auth.setBalance(r.balance);
    ui.toast(r.payment.status === 'completed' ? 'Withdrawal sent to M-Pesa' : 'Withdrawal failed and was reversed', r.payment.status === 'completed' ? 'success' : 'error');
  }
}

onBeforeUnmount(() => clearInterval(poll));
</script>

<template>
  <div class="page narrow">
    <div class="page-title"><h1>{{ $t('Withdraw') }}</h1><RouterLink to="/account/deposit" class="small" style="color: var(--coral)">{{ $t('Deposit →') }}</RouterLink></div>
    <RegionNotice v-if="auth.user?.canBet === false" />
    <template v-else>
    <section class="card card-pad">
      <div class="kv"><span>{{ $t('Available balance') }}</span><strong>{{ formatKESExact(auth.user?.balance ?? 0) }}</strong></div>
      <div class="kv"><span>{{ $t('Paid to') }}</span><strong>{{ auth.user?.phone }} (M-Pesa)</strong></div>
      <hr />
      <template v-if="!payment">
        <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>
        <form @submit.prevent="withdraw">
          <div class="field">
            <label for="amt">Amount (KES)</label>
            <input id="amt" v-model.number="amount" class="input" type="number" inputmode="numeric" :min="ui.config.payments.withdrawMinKes" :max="ui.config.payments.withdrawMaxKes" step="1" required />
            <span class="muted small">Min KES {{ ui.config.payments.withdrawMinKes }} · Max KES {{ ui.config.payments.withdrawMaxKes.toLocaleString() }}</span>
          </div>
          <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy || !amount">{{ busy ? $t('Processing…') : $t('Withdraw') }}</button>
        </form>
      </template>
      <div v-else class="center">
        <span class="status-pill" :class="payment.status">{{ payment.inReview && payment.status === 'pending' ? $t('Being checked') : payment.status }}</span>
        <template v-if="payment.status === 'pending' && payment.inReview">
          <p>{{ $t('Your withdrawal of {amount} is being checked by our team. This usually takes less than a day. The money is held safely and you will get a notification when it is sent.', { amount: formatKESExact(payment.amount) }) }}</p>
          <button class="btn btn-ghost btn-sm" @click="payment = null; amount = null">{{ $t('Done') }}</button>
        </template>
        <template v-else-if="payment.status === 'pending' && ui.config.payments.daraja === false">
          <p>{{ $t('Your withdrawal of {amount} is in the queue. Our team sends it to {phone} by M-PESA, and you get an SMS from EchoStake when it is sent.', { amount: formatKESExact(payment.amount), phone: payment.phone }) }}</p>
          <button class="btn btn-ghost btn-sm" @click="payment = null; amount = null">{{ $t('Done') }}</button>
        </template>
        <p v-else-if="payment.status === 'pending'">Sending {{ formatKESExact(payment.amount) }} to {{ payment.phone }}…</p>
        <p v-else-if="payment.status === 'completed'">{{ formatKESExact(payment.amount) }} sent. M-Pesa ref {{ payment.receipt }}.</p>
        <p v-else>{{ payment.failureReason }}. The funds were returned to your balance.</p>
        <button v-if="payment.status !== 'pending'" class="btn btn-ghost btn-sm" @click="payment = null; amount = null">{{ $t('New withdrawal') }}</button>
      </div>
    </section>
    <PendingWithdrawals ref="pending" />
    </template>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 520px;
  margin: 0 auto;
}
hr {
  border: 0;
  border-top: 1px solid var(--border);
  margin: 12px 0 16px;
}
.center {
  text-align: center;
}
.center p {
  margin: 12px 0;
}
</style>
