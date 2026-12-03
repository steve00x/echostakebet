<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import OtpStep from './OtpStep.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { normalizePhone } from '@shared/phone';
import { t } from '@/i18n';
import { load, save } from '@/utils/storage';
import PhoneInput from '@/components/PhoneInput.vue';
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
// Invite code from a friend's link (?ref=CODE); kept if they browse around before signing up.
const refQuery = typeof route.query.ref === 'string' && /^[A-Za-z0-9]{4,12}$/.test(route.query.ref) ? route.query.ref.toUpperCase() : null;
if (refQuery) save('es.ref', { code: refQuery });
const refCode = refQuery ?? load<{ code?: string }>('es.ref', {}).code ?? null;

const errors = computed(() => ({
  phone: normalizePhone(phone.value) ? null : t('Enter a valid mobile number for the country you picked'),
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
    const r = await auth.register(phone.value, password.value, refCode);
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
    <h1>{{ step === 'details' ? $t('Create account') : $t('Verify your phone') }}</h1>
    <p class="sub muted small">{{ step === 'details' ? $t('Join in under a minute.') : $t('Almost there.') }}</p>
    <p v-if="refCode && step === 'details'" class="invite small">{{ $t('You were invited by a friend (code {code}).', { code: refCode }) }}</p>
    <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>

    <OtpStep v-if="step === 'verify'" v-model:dev-code="devCode" :phone="phone" purpose="verify" :busy="busy" @submit="verify">
      <button type="button" class="btn btn-ghost btn-sm btn-block" style="margin-bottom: 10px" @click="step = 'details'">{{ $t('Change number') }}</button>
    </OtpStep>

    <form v-else novalidate @submit.prevent="submit">
      <div class="field">
        <label for="phone">{{ $t('Phone number') }}</label>
        <PhoneInput v-model="phone" :invalid="touched && !!errors.phone" />
        <span v-if="touched && errors.phone" class="field-error">{{ errors.phone }}</span>
        <span v-else class="small muted">{{ $t('Outside Kenya? Pick your country first. Betting and payments are for Kenya only; everyone can use scores, stats and chat.') }}</span>
      </div>
      <div class="field">
        <label for="password">{{ $t('Password') }}</label>
        <div class="pw">
          <input id="password" v-model="password" class="input" :type="show ? 'text' : 'password'" autocomplete="new-password" :aria-invalid="touched && !!errors.password" />
          <button type="button" class="toggle" @click="show = !show">{{ show ? $t('Hide') : $t('Show') }}</button>
        </div>
        <span v-if="touched && errors.password" class="field-error">{{ errors.password }}</span>
      </div>
      <div class="field">
        <label for="confirm">{{ $t('Confirm password') }}</label>
        <input id="confirm" v-model="confirm" class="input" :type="show ? 'text' : 'password'" autocomplete="new-password" :aria-invalid="touched && !!errors.confirm" />
        <span v-if="touched && errors.confirm" class="field-error">{{ errors.confirm }}</span>
      </div>
      <label class="check"><input v-model="age" type="checkbox" /> <span>{{ $t('I am 18 years or older') }}</span></label>
      <label class="check">
        <input v-model="terms" type="checkbox" />
        <span>{{ $t('I accept the') }} <RouterLink to="/legal/terms" target="_blank" style="color: var(--coral)">{{ $t('Terms') }}</RouterLink> and
          <RouterLink to="/legal/privacy" target="_blank" style="color: var(--coral)">{{ $t('Privacy Policy') }}</RouterLink></span>
      </label>
      <p v-if="touched && errors.terms" class="field-error">{{ errors.terms }}</p>
      <button class="btn btn-primary btn-block" type="submit" :aria-busy="busy" :disabled="busy">{{ busy ? $t('Creating account…') : $t('Register') }}</button>
      <p class="alt">{{ $t('Already have an account?') }} <RouterLink :to="{ name: 'login', query: route.query }">{{ $t('Log in') }}</RouterLink></p>
    </form>
  </section>
</template>

<style scoped>
.invite {
  margin: -6px 0 12px;
  padding: 8px 12px;
  border-radius: var(--r);
  background: var(--coral-soft);
  color: var(--coral);
  font-weight: 700;
}
</style>
