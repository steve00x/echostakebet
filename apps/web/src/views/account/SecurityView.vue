<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { post, setAccessToken } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import TwoStepSetup from '@/components/TwoStepSetup.vue';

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
