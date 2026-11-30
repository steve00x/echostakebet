<script setup lang="ts">
import { ref } from 'vue';
import { ApiError, post } from '@/api/client';

const props = defineProps<{ phone: string; purpose: 'verify' | 'reset'; devCode?: string | null; busy?: boolean }>();
const emit = defineEmits<{ submit: [code: string]; 'update:devCode': [string | null] }>();

const code = ref('');
const resendMsg = ref<string | null>(null);

async function resend() {
  resendMsg.value = null;
  try {
    const r = await post<{ devCode?: string }>('/auth/resend', { phone: props.phone, purpose: props.purpose });
    emit('update:devCode', r.devCode ?? null);
    resendMsg.value = 'A new code has been sent.';
  } catch (e) {
    resendMsg.value = e instanceof ApiError ? e.message : 'Could not resend code';
  }
}
</script>

<template>
  <form @submit.prevent="emit('submit', code)">
    <p class="muted small">{{ $t('Enter the 6-digit code sent by SMS to') }} <strong>{{ phone }}</strong>.</p>
    <div v-if="devCode" class="alert alert-warn">
      {{ $t('SMS sending is off, so here is your code:') }} <strong class="num">{{ devCode }}</strong>.
    </div>
    <div class="field">
      <label for="otp">{{ $t('Verification code') }}</label>
      <input
        id="otp"
        v-model="code"
        class="input otp num"
        inputmode="numeric"
        autocomplete="one-time-code"
        maxlength="6"
        pattern="\d{6}"
        required
      />
    </div>
    <slot />
    <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy || code.length !== 6">{{ busy ? $t('Checking…') : $t('Verify') }}</button>
    <p class="small center">
      {{ $t('Didn\'t get it?') }} <button type="button" class="link" @click="resend">{{ $t('Resend code') }}</button>
    </p>
    <p v-if="resendMsg" class="small muted center">{{ resendMsg }}</p>
  </form>
</template>

<style scoped>
.otp {
  font-size: 22px;
  letter-spacing: 0.4em;
  text-align: center;
  font-weight: 700;
}
.center {
  text-align: center;
  margin-top: 12px;
}
.link {
  border: 0;
  background: none;
  color: var(--coral);
  font-weight: 600;
  padding: 0;
}
</style>
