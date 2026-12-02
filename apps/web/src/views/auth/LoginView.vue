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
// Keep me logged in: on by default; untick on a shared phone.
const remember = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);
const needsVerify = ref(false);
const devCode = ref<string | null>(null);
// Two-step login: after the password, the 6-digit code from the authenticator app.
const mfaToken = ref<string | null>(null);
const mfaCode = ref('');

const redirect = () => router.replace((route.query.redirect as string) || '/');

async function submit() {
  busy.value = true;
  error.value = null;
  try {
    const token = await auth.login(phone.value, password.value, remember.value);
    if (token) {
      mfaToken.value = token;
      mfaCode.value = '';
      return;
    }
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

async function submitMfa() {
  if (!mfaToken.value) return;
  busy.value = true;
  error.value = null;
  try {
    await auth.completeMfa(mfaToken.value, mfaCode.value);
    ui.toast('Welcome back!', 'success');
    redirect();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'MFA_EXPIRED') {
      mfaToken.value = null;
      password.value = '';
    }
    mfaCode.value = '';
    error.value = e instanceof Error ? e.message : 'Login failed';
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
    <h1>{{ needsVerify ? $t('Verify your phone') : mfaToken ? $t('Two-step login') : $t('Log in') }}</h1>
    <p class="sub muted small">{{ needsVerify ? $t('Finish setting up your account.') : mfaToken ? $t('Open your authenticator app and enter the 6-digit code for EchoStake.') : $t('Welcome back to EchoStake.') }}</p>
    <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>

    <OtpStep v-if="needsVerify" v-model:dev-code="devCode" :phone="phone" purpose="verify" :busy="busy" @submit="verify" />

    <form v-else-if="mfaToken" novalidate @submit.prevent="submitMfa">
      <div class="field">
        <label for="mfa">{{ $t('6-digit code') }}</label>
        <input id="mfa" v-model="mfaCode" class="input num" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" autofocus required @input="mfaCode = mfaCode.replace(/\D/g, '')" />
      </div>
      <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy || mfaCode.length !== 6">{{ busy ? $t('Checking…') : $t('Continue') }}</button>
      <p class="alt"><button type="button" class="linkish" @click="mfaToken = null">{{ $t('Back') }}</button> · <span class="muted">{{ $t('Lost your phone? Contact support.') }}</span></p>
    </form>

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
      <div class="row-opts">
        <label class="check keep"><input v-model="remember" type="checkbox" /> {{ $t('Keep me logged in') }}</label>
        <RouterLink to="/forgot-password" class="forgot">{{ $t('Forgot password?') }}</RouterLink>
      </div>
      <p v-if="!remember" class="small muted keep-note">{{ $t('You will be logged out when you close the browser. Good for shared phones.') }}</p>
      <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy || !phone || !password">{{ busy ? $t('Logging in…') : $t('Log in') }}</button>
      <p class="alt">{{ $t('New to EchoStake?') }} <RouterLink :to="{ name: 'register', query: route.query }">{{ $t('Create an account') }}</RouterLink></p>
    </form>
  </section>
</template>
