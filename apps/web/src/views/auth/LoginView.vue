<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import OtpStep from './OtpStep.vue';
import { ApiError } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import './auth.css';

const auth = useAuth();
const ui = useUi();
const route = useRoute();
const router = useRouter();

const phone = ref('');
const password = ref('');
const show = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const needsVerify = ref(false);
const devCode = ref<string | null>(null);

const redirect = () => router.replace((route.query.redirect as string) || '/');

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    await auth.login(phone.value, password.value);
    ui.toast('Welcome back!', 'success');
    redirect();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'NOT_VERIFIED') {
      needsVerify.value = true;
      devCode.value = (e.details as { devCode?: string } | undefined)?.devCode ?? null;
    } else error.value = e instanceof Error ? e.message : 'Login failed';
  } finally {
    busy.value = false;
  }
}

async function verify(code: string) {
  busy.value = true;
  error.value = null;
  try {
    await auth.verify(phone.value, code);
    ui.toast('Phone verified. Welcome!', 'success');
    redirect();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Verification failed';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="auth card">
    <h1>{{ needsVerify ? $t('Verify your phone') : $t('Log in') }}</h1>
    <p class="sub muted small">{{ needsVerify ? $t('Finish setting up your account.') : $t('Welcome back to EchoStake.') }}</p>
    <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>

    <OtpStep v-if="needsVerify" v-model:dev-code="devCode" :phone="phone" purpose="verify" :busy="busy" @submit="verify" />

    <form v-else novalidate @submit.prevent="submit">
      <div class="field">
        <label for="phone">{{ $t('Phone number') }}</label>
        <input id="phone" v-model="phone" class="input" type="tel" inputmode="tel" autocomplete="tel" :placeholder="$t('07XX XXX XXX')" required />
      </div>
      <div class="field">
        <label for="password">{{ $t('Password') }}</label>
        <div class="pw">
          <input id="password" v-model="password" class="input" :type="show ? 'text' : 'password'" autocomplete="current-password" required />
          <button type="button" class="toggle" @click="show = !show">{{ show ? $t('Hide') : $t('Show') }}</button>
        </div>
      </div>
      <RouterLink to="/forgot-password" class="forgot">{{ $t('Forgot password?') }}</RouterLink>
      <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy || !phone || !password">{{ busy ? $t('Logging in…') : $t('Log in') }}</button>
      <p class="alt">{{ $t('New to EchoStake?') }} <RouterLink :to="{ name: 'register', query: route.query }">{{ $t('Create an account') }}</RouterLink></p>
    </form>
  </section>
</template>
