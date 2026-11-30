<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import OtpStep from './OtpStep.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { normalizeKenyanPhone } from '@shared/phone';
import './auth.css';

const auth = useAuth();
const ui = useUi();
const route = useRoute();
const router = useRouter();

const step = ref<'details' | 'verify'>('details');
const phone = ref('');
const password = ref('');
const confirm = ref('');
const terms = ref(false);
const age = ref(false);
const show = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const touched = ref(false);
const devCode = ref<string | null>(null);

const errors = computed(() => ({
  phone: normalizeKenyanPhone(phone.value) ? null : 'Enter a valid Kenyan mobile number, e.g. 0712345678',
  password: password.value.length >= 8 ? null : 'Use at least 8 characters',
  confirm: confirm.value === password.value ? null : 'Passwords do not match',
  terms: terms.value && age.value ? null : 'Confirm you are 18+ and accept the terms',
}));
const valid = computed(() => Object.values(errors.value).every((e) => !e));

async function submit() {
  touched.value = true;
  if (!valid.value) return;
  busy.value = true;
  error.value = null;
  try {
    const r = await auth.register(phone.value, password.value);
    devCode.value = r.devCode ?? null;
    step.value = 'verify';
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Registration failed';
  } finally {
    busy.value = false;
  }
}

async function verify(code: string) {
  busy.value = true;
  error.value = null;
  try {
    await auth.verify(phone.value, code);
    ui.toast('Account created. Make a deposit to start playing.', 'success', 5000);
    router.replace((route.query.redirect as string) || '/account/deposit');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Verification failed';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="auth card">
    <h1>{{ step === 'details' ? 'Create account' : 'Verify your phone' }}</h1>
    <p class="sub muted small">{{ step === 'details' ? 'Join in under a minute.' : 'Almost there.' }}</p>
    <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>

    <OtpStep v-if="step === 'verify'" v-model:dev-code="devCode" :phone="phone" purpose="verify" :busy="busy" @submit="verify">
      <button type="button" class="btn btn-ghost btn-sm btn-block" style="margin-bottom: 10px" @click="step = 'details'">Change number</button>
    </OtpStep>

    <form v-else novalidate @submit.prevent="submit">
      <div class="field">
        <label for="phone">Phone number</label>
        <input id="phone" v-model="phone" class="input" type="tel" inputmode="tel" autocomplete="tel" placeholder="07XX XXX XXX" :aria-invalid="touched && !!errors.phone" />
        <span v-if="touched && errors.phone" class="field-error">{{ errors.phone }}</span>
      </div>
      <div class="field">
        <label for="password">Password</label>
        <div class="pw">
          <input id="password" v-model="password" class="input" :type="show ? 'text' : 'password'" autocomplete="new-password" :aria-invalid="touched && !!errors.password" />
          <button type="button" class="toggle" @click="show = !show">{{ show ? 'Hide' : 'Show' }}</button>
        </div>
        <span v-if="touched && errors.password" class="field-error">{{ errors.password }}</span>
      </div>
      <div class="field">
        <label for="confirm">Confirm password</label>
        <input id="confirm" v-model="confirm" class="input" :type="show ? 'text' : 'password'" autocomplete="new-password" :aria-invalid="touched && !!errors.confirm" />
        <span v-if="touched && errors.confirm" class="field-error">{{ errors.confirm }}</span>
      </div>
      <label class="check"><input v-model="age" type="checkbox" /> <span>I am 18 years or older</span></label>
      <label class="check">
        <input v-model="terms" type="checkbox" />
        <span>I accept the <RouterLink to="/legal/terms" target="_blank" style="color: var(--coral)">Terms</RouterLink> and
          <RouterLink to="/legal/privacy" target="_blank" style="color: var(--coral)">Privacy Policy</RouterLink></span>
      </label>
      <p v-if="touched && errors.terms" class="field-error">{{ errors.terms }}</p>
      <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy">{{ busy ? 'Creating account…' : 'Register' }}</button>
      <p class="alt">Already have an account? <RouterLink :to="{ name: 'login', query: route.query }">Log in</RouterLink></p>
    </form>
  </section>
</template>
