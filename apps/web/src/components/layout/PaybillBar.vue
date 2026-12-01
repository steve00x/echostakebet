<script setup lang="ts">
// Always-visible deposit strip: the Paybill and account number to pay from the
// M-Pesa menu. Tapping opens the deposit page; the number can be copied.
import { computed } from 'vue';
import AppIcon from '../AppIcon.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

const auth = useAuth();
const ui = useUi();
const paybill = computed(() => ui.config.payments.paybill ?? null);
const account = computed(() => auth.user?.phone ?? null);

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    ui.toast(t('{what} copied', { what }), 'success');
  } catch {
    /* clipboard blocked: the number is on screen */
  }
}
</script>

<template>
  <div class="paybill" role="region" :aria-label="$t('Deposit')">
    <AppIcon name="wallet" :size="15" class="ico" />
    <template v-if="paybill">
      <RouterLink to="/account/deposit" class="txt">
        {{ $t('Deposit: M-Pesa Paybill') }} <strong class="num">{{ paybill }}</strong>
        <span class="acc">· {{ $t('Account') }} <strong class="num">{{ account ?? $t('your phone number') }}</strong></span>
      </RouterLink>
      <button type="button" class="cp" :aria-label="$t('Copy Paybill number')" @click="copy(paybill, $t('Paybill number'))"><AppIcon name="copy" :size="14" /></button>
    </template>
    <RouterLink v-else to="/account/deposit" class="txt">{{ $t('Deposit with M-Pesa in seconds') }} <span class="go">{{ $t('Deposit →') }}</span></RouterLink>
  </div>
</template>

<style scoped>
.paybill {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 34px;
  padding: 6px 16px;
  background: linear-gradient(90deg, #0f7a3f, #13995c 50%, #0f7a3f);
  color: #fff;
  font-size: var(--fs-sm);
  font-weight: 600;
  text-align: center;
}
.txt {
  color: inherit;
  text-decoration: none;
}
.txt strong {
  font-weight: 800;
  letter-spacing: 0.02em;
}
.acc {
  margin-left: 6px;
}
.go {
  font-weight: 800;
  margin-left: 4px;
}
.ico {
  flex: none;
  opacity: 0.9;
}
.cp {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 0;
  background: rgb(255 255 255 / 0.18);
  color: #fff;
}
.cp:hover {
  background: rgb(255 255 255 / 0.3);
}
@media (max-width: 480px) {
  .paybill {
    font-size: var(--fs-xs);
    padding: 5px 10px;
  }
}
</style>
