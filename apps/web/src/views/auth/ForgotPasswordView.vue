<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { post } from '@/api/client';
import { useUi } from '@/stores/ui';
import './auth.css';

const ui = useUi();
const router = useRouter();
const step = ref<'phone' | 'reset'>('phone');
const phone = ref('');
const code = ref('');
const password = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const info = ref<string | null>(null);
const devCode = ref<string | null>(null);

async function request() {
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ message: string; devCode?: string }>('/auth/forgot', { phone: phone.value });
    info.value = r.message;
    devCode.value = r.devCode ?? null;
    step.value = 'reset';
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Request failed';
  } finally {
    busy.value = false;
  }
}

async function reset() {
  busy.value = true;
  error.value = null;
  try {
    await post('/auth/reset', { phone: phone.value, code: code.value, password: password.value });
    ui.toast('Password updated. Please log in.', 'success');
    router.replace('/login');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Reset failed';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="auth card">
    <h1>{{ $t('Reset password') }}</h1>
    <p class="sub muted small">{{ $t('We\'ll send a reset code to your phone.') }}</p>
    <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>

    <form v-if="step === 'phone'" @submit.prevent="request">
      <div class="field">
        <label for="phone">{{ $t('Phone number') }}</label>
        <input id="phone" v-model="phone" class="input" type="tel" inputmode="tel" :placeholder="$t('07XX XXX XXX')" required />
      </div>
      <button class="btn btn-primary btn-block" :aria-busy="busy" :disabled="busy || !phone">{{ busy ? $t('Sending…') : $t('Send reset code') }}</button>
    </form>

    <form v-else @submit.prevent="reset">
      <div v-if="info" class="alert">{{ info }}</div>
      <div v-if="devCode" class="alert alert-warn">{{ $t('SMS sending is off, so here is your code:') }} <strong class="num">{{ devCode }}</strong>.</div>
      <div class="field">
        <label for="code">{{ $t('Reset code') }}</label>
        <input id="code" v-model="code" class="input num" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required />
      </div>
      <div class="field">
        <label for="newpw">{{ $t('New password') }}</label>
        <input id="newpw" v-model="password" class="input" type="password" autocomplete="new-password" minlength="8" required />
      </div>
      <button class="btn btn-primary btn-block" :aria-busy="busy" :disabled="busy || code.length !== 6 || password.length < 8">{{ busy ? $t('Saving…') : $t('Set new password') }}</button>
    </form>
    <p class="alt"><RouterLink to="/login">{{ $t('Back to log in') }}</RouterLink></p>
  </section>
</template>
