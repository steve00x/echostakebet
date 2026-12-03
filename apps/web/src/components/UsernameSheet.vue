<script setup lang="ts">
// Choose a username: what other players see (e.g. in the Crash bet list)
// instead of a masked phone number. Rules are checked as you type, then the
// server confirms the name is free.
import { computed, ref, watch } from 'vue';
import BottomSheet from './BottomSheet.vue';
import AppIcon from './AppIcon.vue';
import PlayerAvatar from './ui/PlayerAvatar.vue';
import { ApiError, get, put } from '@/api/client';
import type { User } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { USERNAME_CHANGE_DAYS, USERNAME_MAX, USERNAME_MIN, usernameProblem } from '@shared/username';
import { t } from '@/i18n';

const open = defineModel<boolean>('open', { required: true });
const auth = useAuth();
const ui = useUi();
const name = ref('');
const busy = ref(false);
const check = ref<{ name: string; ok: boolean; message: string | null } | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

watch(open, (o) => {
  if (o) {
    name.value = auth.user?.username ?? '';
    check.value = null;
  }
});

const trimmed = computed(() => name.value.trim());
const unchanged = computed(() => trimmed.value === (auth.user?.username ?? ''));
const localProblem = computed(() => (trimmed.value ? usernameProblem(trimmed.value) : null));
/** Locked for a while after a change, unless only the capitals differ. */
const lockedUntil = computed(() => {
  const at = auth.user?.usernameChangeAt;
  if (!at || at <= Date.now()) return null;
  if (trimmed.value.toLowerCase() === (auth.user?.username ?? '').toLowerCase()) return null;
  return at;
});
const dateOf = (ts: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi' }).format(ts);

// Ask the server whether it's free, shortly after typing stops.
watch(trimmed, (n) => {
  clearTimeout(timer);
  check.value = null;
  if (!n || unchanged.value || localProblem.value) return;
  timer = setTimeout(async () => {
    try {
      const r = await get<{ ok: boolean; message: string | null }>(`/me/username/check?name=${encodeURIComponent(n)}`);
      if (trimmed.value === n) check.value = { name: n, ...r };
    } catch {
      /* the save will tell them */
    }
  }, 350);
});

const status = computed<{ kind: 'ok' | 'bad' | 'muted'; text: string } | null>(() => {
  if (!trimmed.value) return { kind: 'muted', text: t('{a}-{b} letters and numbers, _ or . allowed', { a: USERNAME_MIN, b: USERNAME_MAX }) };
  if (unchanged.value) return null;
  if (localProblem.value) return { kind: 'bad', text: t(localProblem.value) };
  if (lockedUntil.value) return { kind: 'bad', text: t('You can change your username again on {d}', { d: dateOf(lockedUntil.value) }) };
  if (!check.value) return { kind: 'muted', text: t('Checking…') };
  return check.value.ok ? { kind: 'ok', text: t('{n} is available', { n: check.value.name }) } : { kind: 'bad', text: t(check.value.message ?? 'That username is taken') };
});
const canSave = computed(() => !busy.value && !!trimmed.value && !unchanged.value && !localProblem.value && !lockedUntil.value && check.value?.ok === true && check.value.name === trimmed.value);

async function save() {
  if (!canSave.value) return;
  busy.value = true;
  try {
    auth.setUser((await put<{ user: User }>('/me/username', { username: trimmed.value })).user);
    ui.toast(t('Username saved'), 'success');
    open.value = false;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not save your username'), 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BottomSheet v-model:open="open" :title="$t('Username')">
    <form v-if="auth.user" class="un" @submit.prevent="save">
      <div class="preview">
        <PlayerAvatar :avatar="auth.user.avatar" :size="44" />
        <div>
          <span class="small muted">{{ $t('Other players will see') }}</span>
          <strong>{{ trimmed && !localProblem ? trimmed : auth.user.username ?? `${auth.user.phone.slice(0, 3)}****${auth.user.phone.slice(-3)}` }}</strong>
        </div>
      </div>
      <div class="field">
        <label for="un-input">{{ $t('Username') }}</label>
        <input
          id="un-input"
          v-model="name"
          class="input"
          :class="{ bad: status?.kind === 'bad' }"
          :maxlength="USERNAME_MAX"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :placeholder="$t('e.g. Mtu_Wa_Bet')"
          aria-describedby="un-status"
        />
        <p v-if="status" id="un-status" class="small st" :class="status.kind" role="status">
          <AppIcon v-if="status.kind === 'ok'" name="check-circle" :size="14" />{{ status.text }}
        </p>
      </div>
      <ul class="rules small muted">
        <li>{{ $t("Don't use your phone number or real full name.") }}</li>
        <li>{{ $t('You can change it once every {n} days.', { n: USERNAME_CHANGE_DAYS }) }}</li>
        <li>{{ $t('Offensive names or names that pretend to be EchoStake staff are removed.') }}</li>
      </ul>
      <button class="btn btn-primary btn-block" type="submit" :disabled="!canSave" :aria-busy="busy">{{ $t('Save username') }}</button>
    </form>
  </BottomSheet>
</template>

<style scoped>
.un {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 16px 18px;
}
.preview {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--r);
  background: var(--surface-2);
}
.preview div {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.preview strong {
  font-size: 17px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.field {
  margin: 0;
}
.input.bad {
  border-color: var(--danger);
}
.st {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 6px 0 0;
}
.st.ok {
  color: var(--success);
  font-weight: 700;
}
.st.bad {
  color: var(--danger);
}
.st.muted {
  color: var(--muted);
}
.rules {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
</style>
