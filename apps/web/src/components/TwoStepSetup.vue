<script setup lang="ts">
// Turn two-step login (authenticator app codes) on or off.
import { onMounted, ref } from 'vue';
import QRCode from 'qrcode';
import AppIcon from './AppIcon.vue';
import { get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

const emit = defineEmits<{ enabled: [] }>();
const auth = useAuth();
const ui = useUi();

const enabled = ref<boolean | null>(null);
const setup = ref<{ secret: string; uri: string; qr: string } | null>(null);
const code = ref('');
const password = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const showOff = ref(false);

onMounted(async () => {
  try {
    enabled.value = (await get<{ enabled: boolean }>('/me/2fa')).enabled;
  } catch {
    enabled.value = false;
  }
});

async function start() {
  busy.value = true;
  error.value = null;
  try {
    const s = await post<{ secret: string; uri: string }>('/me/2fa/setup');
    const qr = await QRCode.toDataURL(s.uri, { margin: 1, width: 220, color: { dark: '#1a1526', light: '#ffffff' } });
    setup.value = { ...s, qr };
    code.value = '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Could not start setup');
  } finally {
    busy.value = false;
  }
}

async function enable() {
  busy.value = true;
  error.value = null;
  try {
    await post('/me/2fa/enable', { code: code.value });
    enabled.value = true;
    setup.value = null;
    if (auth.user) auth.setUser({ ...auth.user, twoStep: true });
    ui.toast(t('Two-step login is on'), 'success');
    emit('enabled');
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Could not turn it on');
    code.value = '';
  } finally {
    busy.value = false;
  }
}

async function disable() {
  busy.value = true;
  error.value = null;
  try {
    await post('/me/2fa/disable', { password: password.value, code: code.value });
    enabled.value = false;
    showOff.value = false;
    password.value = code.value = '';
    if (auth.user) auth.setUser({ ...auth.user, twoStep: false });
    ui.toast(t('Two-step login is off'));
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Could not turn it off');
  } finally {
    busy.value = false;
  }
}

const digits = () => (code.value = code.value.replace(/\D/g, '').slice(0, 6));
const group = (s: string) => s.replace(/(.{4})/g, '$1 ').trim();
async function copyKey() {
  try {
    await navigator.clipboard.writeText(setup.value!.secret);
    ui.toast(t('Key copied'), 'success');
  } catch {
    /* clipboard blocked: the key is on screen */
  }
}
</script>

<template>
  <section class="card card-pad twostep">
    <div class="head">
      <span class="ic" :class="{ on: enabled }"><AppIcon name="shield" :size="20" /></span>
      <div>
        <h2>{{ $t('Two-step login') }}</h2>
        <p class="muted small">{{ $t('After your password, also enter a code from an authenticator app on your phone. A stolen password alone can no longer get in.') }}</p>
      </div>
      <span v-if="enabled !== null" class="badge" :class="enabled ? 'ok' : 'off'">{{ enabled ? $t('On') : $t('Off') }}</span>
    </div>

    <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>

    <template v-if="enabled === false && !setup">
      <button class="btn btn-primary" type="button" :aria-busy="busy" :disabled="busy" @click="start">{{ $t('Turn on two-step login') }}</button>
    </template>

    <form v-else-if="setup" class="setup" @submit.prevent="enable">
      <ol class="steps">
        <li>{{ $t('Install an authenticator app, such as Google Authenticator or Microsoft Authenticator.') }}</li>
        <li>{{ $t('In the app, add an account and scan this code.') }}</li>
      </ol>
      <div class="qr-row">
        <img :src="setup.qr" width="180" height="180" :alt="$t('QR code for your authenticator app')" class="qr" />
        <div class="key">
          <span class="small muted">{{ $t("Can't scan? Enter this key instead:") }}</span>
          <code>{{ group(setup.secret) }}</code>
          <button type="button" class="btn btn-ghost btn-sm" @click="copyKey"><AppIcon name="copy" :size="14" /> {{ $t('Copy key') }}</button>
        </div>
      </div>
      <ol class="steps" start="3"><li>{{ $t('Enter the 6-digit code the app shows.') }}</li></ol>
      <div class="field">
        <label for="tsc">{{ $t('6-digit code') }}</label>
        <input id="tsc" v-model="code" class="input num" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required @input="digits" />
      </div>
      <div class="row">
        <button class="btn btn-primary" type="submit" :aria-busy="busy" :disabled="busy || code.length !== 6">{{ $t('Turn on') }}</button>
        <button class="btn btn-ghost" type="button" @click="setup = null">{{ $t('Cancel') }}</button>
      </div>
    </form>

    <template v-else-if="enabled">
      <p class="small ok-note"><AppIcon name="check" :size="14" /> {{ $t('Your account asks for an authenticator code every time you log in.') }}</p>
      <button v-if="!showOff" class="btn btn-ghost" type="button" @click="showOff = true">{{ $t('Turn off') }}</button>
      <form v-else class="off" @submit.prevent="disable">
        <div class="field"><label for="tsp">{{ $t('Current password') }}</label><input id="tsp" v-model="password" class="input" type="password" autocomplete="current-password" required /></div>
        <div class="field"><label for="tso">{{ $t('6-digit code') }}</label><input id="tso" v-model="code" class="input num" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required @input="digits" /></div>
        <div class="row">
          <button class="btn btn-danger" type="submit" :disabled="busy || !password || code.length !== 6">{{ $t('Turn off two-step login') }}</button>
          <button class="btn btn-ghost" type="button" @click="showOff = false">{{ $t('Cancel') }}</button>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.twostep {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.head > div {
  flex: 1;
  min-width: 0;
}
.head h2 {
  margin-bottom: 4px;
}
.ic {
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: var(--surface-3);
  color: var(--muted);
}
.ic.on {
  background: color-mix(in srgb, var(--success) 16%, transparent);
  color: var(--success);
}
.badge {
  flex: none;
  padding: 4px 10px;
  border-radius: var(--pill);
  font-size: var(--fs-xs);
  font-weight: 800;
}
.badge.ok {
  background: color-mix(in srgb, var(--success) 16%, transparent);
  color: var(--success);
}
.badge.off {
  background: var(--surface-3);
  color: var(--muted);
}
.steps {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--fs-md);
}
.qr-row {
  display: flex;
  gap: 16px;
  align-items: center;
  flex-wrap: wrap;
}
.qr {
  border-radius: 12px;
  background: #fff;
  padding: 6px;
}
.key {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
  min-width: 0;
}
.key code {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.04em;
  word-break: break-all;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
}
.num {
  font-size: 20px;
  letter-spacing: 0.3em;
  max-width: 220px;
}
.row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.ok-note {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--success);
  font-weight: 600;
}
.off {
  display: flex;
  flex-direction: column;
}
</style>
