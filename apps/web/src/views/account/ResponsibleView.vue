<script setup lang="ts">
import { ref } from 'vue';
import { post } from '@/api/client';
import type { User } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { dateTime, formatKES } from '@/utils/format';

const auth = useAuth();
const ui = useUi();
const limit = ref<number | null>(auth.user?.dailyDepositLimit ? auth.user.dailyDepositLimit / 100 : null);
const days = ref<1 | 7 | 30 | 90 | 180>(1);
const confirmBreak = ref(false);
const busy = ref(false);

async function saveLimit(clear = false) {
  busy.value = true;
  try {
    const r = await post<{ user: User }>('/me/limits', { dailyDepositLimit: clear ? null : limit.value });
    auth.setUser(r.user);
    if (clear) limit.value = null;
    ui.toast(clear ? 'Deposit limit removed' : 'Deposit limit saved', 'success');
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : 'Could not save', 'error');
  } finally {
    busy.value = false;
  }
}

async function takeBreak() {
  busy.value = true;
  try {
    const r = await post<{ user: User }>('/me/break', { days: days.value });
    auth.setUser(r.user);
    confirmBreak.value = false;
    ui.toast('Your break has started', 'success');
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : 'Could not start break', 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="page narrow">
    <div class="page-title"><h1>{{ $t('Responsible gaming') }}</h1></div>
    <section class="card card-pad">
      <h2>{{ $t('Daily deposit limit') }}</h2>
      <p class="muted small">Cap how much you can deposit per day (East Africa Time).</p>
      <p v-if="auth.user?.dailyDepositLimit" class="small">{{ $t('Current limit:') }} <strong>{{ formatKES(auth.user.dailyDepositLimit) }}</strong></p>
      <form class="row" @submit.prevent="saveLimit()">
        <input v-model.number="limit" class="input" type="number" min="10" max="1000000" :placeholder="$t('Amount in KES')" :aria-label="$t('Daily deposit limit')" required />
        <button class="btn btn-primary" :aria-busy="busy" :disabled="busy || !limit">{{ $t('Save') }}</button>
        <button v-if="auth.user?.dailyDepositLimit" type="button" class="btn btn-ghost" :disabled="busy" @click="saveLimit(true)">{{ $t('Remove') }}</button>
      </form>
    </section>

    <section class="card card-pad">
      <h2>{{ $t('Take a break') }}</h2>
      <p class="muted small">{{ $t('Pause betting and deposits for a period. This cannot be undone early.') }}</p>
      <div v-if="auth.user?.excludedUntil && auth.user.excludedUntil > Date.now()" class="alert alert-warn">
        Break active until {{ dateTime(auth.user.excludedUntil) }}.
      </div>
      <div class="chips">
        <button v-for="d in ([1, 7, 30, 90, 180] as const)" :key="d" class="chip" :class="{ active: days === d }" @click="days = d">
          {{ d === 1 ? '24 hours' : `${d} days` }}
        </button>
      </div>
      <button v-if="!confirmBreak" class="btn btn-ghost" @click="confirmBreak = true">{{ $t('Start break') }}</button>
      <div v-else class="alert alert-warn">
        <p>You won't be able to bet or deposit for {{ days === 1 ? '24 hours' : `${days} days` }}. Continue?</p>
        <div class="row">
          <button class="btn btn-ghost btn-sm" @click="confirmBreak = false">{{ $t('Cancel') }}</button>
          <button class="btn btn-danger btn-sm" :aria-busy="busy" :disabled="busy" @click="takeBreak">{{ $t('Yes, start break') }}</button>
        </div>
      </div>
    </section>

    <section class="card card-pad">
      <h2>{{ $t('Need help?') }}</h2>
      <p class="muted small">{{ $t('If gambling stops being fun, talk to someone. Free, confidential support is available from local counselling and gambling-support services.') }}</p>
    </section>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 640px;
  margin: 0 auto;
}
h2 {
  margin-bottom: 6px;
}
.row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.row .input {
  flex: 1;
  min-width: 160px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 10px 0 14px;
}
.chip {
  cursor: pointer;
}
</style>
