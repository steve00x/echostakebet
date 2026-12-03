<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ApiError, get, post, put, setAccessToken } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import TwoStepSetup from '@/components/TwoStepSetup.vue';
import { t } from '@/i18n';

const auth = useAuth();
const ui = useUi();
const router = useRouter();
const current = ref('');
const next = ref('');
const delPw = ref('');
const delConfirm = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const delError = ref<string | null>(null);

// Privacy: can players who already have your number find you in chat?
const findByPhone = ref<boolean | null>(null);
const readReceipts = ref(true);
onMounted(async () => {
  try {
    const st = await get<{ findByPhone: boolean; readReceipts: boolean }>('/chat/status');
    findByPhone.value = st.findByPhone;
    readReceipts.value = st.readReceipts;
  } catch {
    findByPhone.value = null;
  }
});
async function setReceipts(on: boolean) {
  try {
    readReceipts.value = (await put<{ readReceipts: boolean }>('/chat/privacy', { readReceipts: on })).readReceipts;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}
async function setFindByPhone(on: boolean) {
  try {
    findByPhone.value = (await put<{ findByPhone: boolean }>('/chat/privacy', { findByPhone: on })).findByPhone;
    ui.toast(on ? t('Players who have your number can find you') : t('Only your username can be searched now'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save'), 'error');
  }
}

async function change() {
  busy.value = true;
  error.value = null;
  try {
    await post('/me/password', { current: current.value, next: next.value });
    current.value = next.value = '';
    ui.toast('Password changed', 'success');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not change password';
  } finally {
    busy.value = false;
  }
}

async function remove() {
  busy.value = true;
  delError.value = null;
  try {
    await post('/me/delete', { password: delPw.value, confirm: delConfirm.value });
    setAccessToken(null);
    auth.user = null;
    ui.toast('Your account has been deleted');
    router.replace('/');
  } catch (e) {
    delError.value = e instanceof Error ? e.message : 'Could not delete account';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="page narrow">
    <div class="page-title"><h1>{{ $t('Password & account') }}</h1></div>
    <section class="card card-pad">
      <h2>{{ $t('Change password') }}</h2>
      <div v-if="error" class="alert alert-error">{{ error }}</div>
      <form @submit.prevent="change">
        <div class="field"><label for="cur">{{ $t('Current password') }}</label><input id="cur" v-model="current" class="input" type="password" autocomplete="current-password" required /></div>
        <div class="field"><label for="new">{{ $t('New password') }}</label><input id="new" v-model="next" class="input" type="password" autocomplete="new-password" minlength="8" required /></div>
        <button class="btn btn-primary" :aria-busy="busy" :disabled="busy || next.length < 8 || !current">Update password</button>
      </form>
    </section>
    <TwoStepSetup />
    <section v-if="findByPhone !== null" class="card card-pad">
      <h2>{{ $t('Privacy') }}</h2>
      <label class="priv">
        <input type="checkbox" :checked="findByPhone" @change="setFindByPhone(($event.target as HTMLInputElement).checked)" />
        <span>
          <strong>{{ $t('Let people who have my phone number find me in chat') }}</strong>
          <span class="small muted">{{ $t('They only see your username (or a hidden number like 072****002), never your full number. Turn this off to be found by username only.') }}</span>
        </span>
      </label>
      <label class="priv">
        <input type="checkbox" :checked="readReceipts" @change="setReceipts(($event.target as HTMLInputElement).checked)" />
        <span>
          <strong>{{ $t('Read receipts in chat') }}</strong>
          <span class="small muted">{{ $t('Others see ✓✓ when you have read their private message. Turn it off and you will not see theirs either.') }}</span>
        </span>
      </label>
    </section>

    <section class="card card-pad danger-zone">
      <h2>{{ $t('Delete account') }}</h2>
      <p class="muted small">{{ $t('Withdraw your balance first. Deleting your account is permanent and signs you out everywhere.') }}</p>
      <div v-if="delError" class="alert alert-error">{{ delError }}</div>
      <form @submit.prevent="remove">
        <div class="field"><label for="dpw">{{ $t('Password') }}</label><input id="dpw" v-model="delPw" class="input" type="password" autocomplete="current-password" required /></div>
        <div class="field"><label for="dc">{{ $t('Type DELETE to confirm') }}</label><input id="dc" v-model="delConfirm" class="input" autocomplete="off" required /></div>
        <button class="btn btn-danger" :aria-busy="busy" :disabled="busy || delConfirm !== 'DELETE' || !delPw">{{ $t('Delete my account') }}</button>
      </form>
    </section>
  </div>
</template>

<style scoped>
.priv {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  cursor: pointer;
}
.priv input {
  width: 20px;
  height: 20px;
  margin-top: 2px;
  flex: none;
}
.priv span {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.narrow {
  max-width: 640px;
  margin: 0 auto;
}
h2 {
  margin-bottom: 12px;
}
.danger-zone {
  border-color: color-mix(in srgb, var(--danger) 40%, var(--border));
}
</style>
