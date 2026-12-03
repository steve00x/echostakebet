<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import SendMoneyCard from '@/components/SendMoneyCard.vue';
import PaidClaim from '@/components/PaidClaim.vue';
import { get, post } from '@/api/client';
import type { Payment } from '@/api/types';
import { useAuth } from '@/stores/auth';
import RegionNotice from '@/components/RegionNotice.vue';
import { useUi } from '@/stores/ui';
import { formatKES, formatKESExact } from '@/utils/format';

const auth = useAuth();
const ui = useUi();
const amount = ref<number | null>(500);
const phone = ref(auth.user?.phone ?? '');
const busy = ref(false);
const error = ref<string | null>(null);
const payment = ref<Payment | null>(null);
const quick = [100, 250, 500, 1000, 2500, 5000];
let poll: ReturnType<typeof setInterval> | undefined;

async function deposit() {
  error.value = null;
  busy.value = true;
  try {
    payment.value = (await post<{ payment: Payment }>('/wallet/deposits', { amount: amount.value, phone: phone.value })).payment;
    poll = setInterval(check, 2000);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Deposit failed';
  } finally {
    busy.value = false;
  }
}

async function check() {
  if (!payment.value) return;
  try {
    const r = await get<{ payment: Payment; balance: number }>(`/wallet/payments/${payment.value.id}`);
    payment.value = r.payment;
    if (r.payment.status !== 'pending') finish(r.balance);
  } catch {
    /* keep polling */
  }
}

/** Simulator only: plays the part of the customer responding to the M-Pesa prompt on their phone. */
async function respond(approve: boolean) {
  if (!payment.value?.checkoutRequestId) return;
  busy.value = true;
  try {
    const r = await post<{ payment: Payment; balance: number }>(`/payments/simulator/stk/${payment.value.checkoutRequestId}`, { approve });
    payment.value = r.payment;
    finish(r.balance);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Simulator error';
  } finally {
    busy.value = false;
  }
}

function finish(balance: number) {
  clearInterval(poll);
  auth.setBalance(balance);
  if (payment.value?.status === 'completed') ui.toast(`${formatKESExact(payment.value.amount)} deposited`, 'success');
}

function reset() {
  payment.value = null;
  error.value = null;
}

onBeforeUnmount(() => clearInterval(poll));
</script>

<template>
  <div class="page narrow">
    <div class="page-title"><h1>{{ $t('Deposit') }}</h1><RouterLink to="/account/withdraw" class="small" style="color: var(--coral)">{{ $t('Withdraw →') }}</RouterLink></div>
    <RegionNotice v-if="auth.user?.canBet === false" />
    <template v-else>

    <!-- Daraja switched off: no STK prompt; players send money and the M-PESA SMS credits them. -->
    <template v-if="ui.config.payments.daraja === false">
      <SendMoneyCard v-if="ui.config.payments.sendTo" />
      <div v-else class="card card-pad">
        <p class="muted">{{ $t('Deposits are paused for a moment. Please try again later or contact Support.') }}</p>
      </div>
    </template>
    <template v-else>
    <section v-if="!payment" class="card card-pad">
      <div class="method"><span class="mpesa">M</span> <div><strong>{{ $t('M-Pesa') }}</strong><div class="muted small">{{ $t('Instant STK push to your phone') }}</div></div></div>
      <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>
      <form @submit.prevent="deposit">
        <div class="field">
          <label for="amt">Amount (KES)</label>
          <input id="amt" v-model.number="amount" class="input big" type="number" inputmode="numeric" :min="ui.config.payments.depositMinKes" :max="ui.config.payments.depositMaxKes" step="1" required />
          <span class="muted small">Min KES {{ ui.config.payments.depositMinKes }} · Max KES {{ ui.config.payments.depositMaxKes.toLocaleString() }}</span>
        </div>
        <div class="quick">
          <button v-for="q in quick" :key="q" type="button" class="chip" :class="{ active: amount === q }" @click="amount = q">{{ q.toLocaleString() }}</button>
        </div>
        <div class="field">
          <label for="ph">{{ $t('M-Pesa number') }}</label>
          <input id="ph" v-model="phone" class="input" type="tel" inputmode="tel" required />
        </div>
        <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy || !amount">{{ busy ? 'Sending request…' : `Deposit ${amount ? formatKES(amount * 100) : ''}` }}</button>
      </form>
      <p v-if="ui.testPayments" class="muted small note">
        <AppIcon name="info" :size="14" /> {{ $t('Payments are simulated and no money is moved.') }}
      </p>
      <ol v-else class="steps small muted">
        <li>{{ $t('Tap') }} <strong>{{ $t('Deposit') }}</strong>{{ $t('. An M-Pesa prompt appears on your phone.') }}</li>
        <li>{{ $t('Enter your M-Pesa PIN to confirm.') }}</li>
        <li>Your balance updates as soon as M-Pesa confirms (usually within seconds).</li>
      </ol>
    </section>

    <section v-else class="card card-pad status">
      <template v-if="payment.status === 'pending'">
        <div class="spinner" aria-hidden="true" />
        <h2>{{ $t('Check your phone') }}</h2>
        <p class="muted">{{ $t('We sent an M-Pesa prompt for') }} <strong>{{ formatKESExact(payment.amount) }}</strong> to {{ payment.phone }}. Enter your PIN on your phone to complete.</p>
        <p v-if="!ui.testPayments" class="muted small">{{ $t('No prompt? Check that your phone is on and unlocked, then try again in a minute. This page updates automatically.') }}</p>

        <div v-if="ui.config.payments.simulated" class="sim">
          <div class="sim-head"><AppIcon name="phone" :size="18" /> {{ $t('M-Pesa simulator') }}</div>
          <p class="small muted">{{ $t('No real prompt is sent. Choose how the customer responds:') }}</p>
          <div class="sim-btns">
            <button class="btn btn-ghost" :disabled="busy" @click="respond(false)">{{ $t('Decline') }}</button>
            <button class="btn btn-primary" :aria-busy="busy" :disabled="busy" @click="respond(true)">{{ $t('Approve payment') }}</button>
          </div>
        </div>
      </template>
      <template v-else-if="payment.status === 'completed'">
        <div class="result ok"><AppIcon name="check" :size="30" /></div>
        <h2>{{ $t('Deposit successful') }}</h2>
        <p class="muted">{{ formatKESExact(payment.amount) }} has been added to your balance.<br />Receipt {{ payment.receipt }}</p>
        <div class="sim-btns">
          <button class="btn btn-ghost" @click="reset">{{ $t('Deposit again') }}</button>
          <RouterLink to="/" class="btn btn-primary">{{ $t('Start betting') }}</RouterLink>
        </div>
      </template>
      <template v-else>
        <div class="result bad"><AppIcon name="close" :size="30" /></div>
        <h2>{{ $t('Deposit failed') }}</h2>
        <p class="muted">{{ payment.failureReason ?? $t('The payment was not completed.') }}</p>
        <button class="btn btn-primary" @click="reset">{{ $t('Try again') }}</button>
      </template>
    </section>

    <SendMoneyCard v-if="ui.config.payments.sendTo" />
    </template>

    <PaidClaim v-if="ui.config.payments.sendTo || ui.config.payments.paybill" />

    <!-- Paying from the M-Pesa menu: credited automatically when Safaricom confirms. -->
    <section v-if="ui.config.payments.paybill" class="card card-pad paybill">
      <h2><AppIcon name="phone" :size="18" /> {{ $t('Or pay from the M-Pesa menu') }}</h2>
      <ol class="steps small">
        <li>{{ $t('Open M-Pesa and choose Lipa na M-Pesa, then Pay Bill.') }}</li>
        <li>{{ $t('Business number:') }} <strong class="num">{{ ui.config.payments.paybill }}</strong></li>
        <li>{{ $t('Account number:') }} <strong class="num">{{ auth.user?.phone }}</strong> {{ $t('(your EchoStake phone number)') }}</li>
        <li>{{ $t('Enter the amount and your PIN. Your balance updates as soon as M-Pesa confirms.') }}</li>
      </ol>
      <p class="small muted">{{ $t('Use the exact account number above so we can find your account. Wrong account? Contact support with the M-Pesa code.') }}</p>
    </section>
    </template>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 520px;
  margin: 0 auto;
}
.method {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--r);
  border: 1px solid var(--coral);
  background: color-mix(in srgb, var(--coral) 8%, transparent);
  margin-bottom: 16px;
}
.mpesa {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: #3aa53a;
  color: #fff;
  font-weight: 800;
}
.big {
  font-size: var(--fs-xl);
  font-weight: 700;
}
.quick {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: -4px 0 16px;
}
.quick .chip {
  cursor: pointer;
}
.note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 14px 0 0;
}
.status {
  text-align: center;
}
.steps {
  margin: 14px 0 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.status h2 {
  margin: 8px 0;
}
.spinner {
  width: 46px;
  height: 46px;
  margin: 6px auto;
  border-radius: 50%;
  border: 4px solid var(--surface-3);
  border-top-color: var(--coral);
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.sim {
  margin-top: 16px;
  padding: 14px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--warn);
  background: color-mix(in srgb, var(--warn) 8%, transparent);
  text-align: left;
}
.sim-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  margin-bottom: 6px;
}
.sim-btns {
  display: flex;
  gap: 8px;
  justify-content: center;
  margin-top: 12px;
}
.result {
  width: 60px;
  height: 60px;
  margin: 6px auto;
  border-radius: 50%;
  display: grid;
  place-items: center;
  animation: pop 0.4s var(--ease);
}
.result.ok {
  background: color-mix(in srgb, var(--success) 20%, transparent);
  color: var(--success);
}
.result.bad {
  background: color-mix(in srgb, var(--danger) 20%, transparent);
  color: var(--danger);
}
.paybill {
  margin-top: 12px;
}
.paybill h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
}
.paybill .steps {
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 8px;
}
</style>
