<script setup lang="ts">
// "Send money to this number": deposits confirmed from the business phone's
// M-PESA SMS. The wallet is matched by the number the money comes FROM, so
// the player must pay from their registered number.
import { computed } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

const auth = useAuth();
const ui = useUi();
const to = computed(() => ui.config.payments.sendTo ?? null);
const mine = computed(() => auth.user?.phone ?? '');
const paybill = computed(() => to.value?.type === 'paybill');

const steps = computed(() => {
  const s = to.value;
  if (!s) return [];
  if (s.type === 'till') return [t('Open M-PESA, choose Lipa na M-PESA, then Buy Goods and Services.'), t('Till number: {n}', { n: s.number })];
  if (s.type === 'paybill') return [t('Open M-PESA, choose Lipa na M-PESA, then Pay Bill.'), t('Business number: {n}', { n: s.number }), t('Account number: {n} (your EchoStake number)', { n: mine.value })];
  return [t('Open M-PESA and choose Send Money.'), t('Send to: {n}', { n: s.number })];
});

function toPaid() {
  const el = document.getElementById('paid');
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el?.querySelector('input')?.focus({ preventScroll: true });
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text.replace(/\s/g, ''));
    ui.toast(t('Copied'), 'success');
  } catch {
    /* clipboard blocked: the number is on screen */
  }
}
</script>

<template>
  <section v-if="to" class="card card-pad send">
    <h2><AppIcon name="phone" :size="18" /> {{ $t('Send money with M-PESA') }}</h2>

    <div class="who">
      <span class="muted small">{{ to.type === 'till' ? $t('Till number') : to.type === 'paybill' ? $t('Business number') : $t('Send to') }}</span>
      <strong class="num big">{{ to.number }}</strong>
      <button class="btn btn-ghost btn-sm" type="button" @click="copy(to.number)"><AppIcon name="copy" :size="14" /> {{ $t('Copy') }}</button>
    </div>
    <!-- Paybill: the account number is the player's EchoStake number; that's how we find their wallet. -->
    <div v-if="to.type === 'paybill'" class="who acct">
      <span class="muted small">{{ $t('Account number') }} <strong>{{ $t('(your EchoStake number)') }}</strong></span>
      <strong class="num big">{{ mine }}</strong>
      <button class="btn btn-ghost btn-sm" type="button" @click="copy(mine)"><AppIcon name="copy" :size="14" /> {{ $t('Copy') }}</button>
    </div>
    <p v-if="to.name" class="small check"><AppIcon name="check-circle" :size="14" /> {{ $t('Before you enter your PIN, M-PESA should show the name') }} <strong>{{ to.name }}</strong>. {{ $t('If it shows another name, stop.') }}</p>

    <ol class="steps small">
      <li v-for="s in steps" :key="s">{{ s }}</li>
      <li>{{ $t('Enter the amount and your PIN.') }}</li>
      <li><strong>{{ $t('Enter the M-PESA code from your confirmation SMS in the box below.') }}</strong> {{ $t('Your wallet is credited within a minute.') }} <a href="#paid" @click.prevent="toPaid">{{ $t('Go to the box') }}</a></li>
    </ol>

    <div v-if="paybill" class="alert alert-warn small" role="note">
      <strong>{{ $t('Type your EchoStake number exactly as the account number: {n}', { n: mine }) }}</strong><br />
      {{ $t('That is how we find your wallet, even if you pay from another phone. A wrong account number cannot be matched automatically: write to Support with the M-PESA code and we will sort it out.') }}
    </div>
    <div v-else class="alert alert-warn small" role="note">
      <strong>{{ $t('Send from your registered number: {n}', { n: mine }) }}</strong><br />
      {{ $t('We credit the account that matches the number the money comes from. Money sent from another number cannot be matched automatically: write to Support with the M-PESA code and we will sort it out.') }}
    </div>
  </section>
</template>

<style scoped>
.send {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.send h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.who {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.acct {
  border-color: var(--coral);
}
.big {
  font-size: var(--fs-xl);
  letter-spacing: 0.06em;
}
.check {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  margin: 0;
}
.steps {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
}
</style>
