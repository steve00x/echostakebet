<script setup lang="ts">
// "I've paid": the player types the M-PESA code after paying the Paybill, and
// sees at once whether it's in, on its way, or being checked by our team.
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { timeAgo } from '@/utils/format';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

interface Claim { id: number; code: string; status: 'waiting' | 'credited' | 'review' | 'rejected'; amount: number | null; message: string; createdAt: number }
const auth = useAuth();
const ui = useUi();
const route = useRoute();
const code = ref('');
const field = ref<HTMLInputElement | null>(null);
const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;

/** The M-PESA code out of a code or a whole pasted SMS ("UL26E3XSAK Confirmed. ..."). */
function codeFrom(text: string) {
  const up = text.toUpperCase();
  const m2 = up.match(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{10}\b/);
  return m2 ? m2[0] : up.replace(/[^A-Z0-9]/g, '').slice(0, 12);
}
function onPaste(e: ClipboardEvent) {
  const text = e.clipboardData?.getData('text') ?? '';
  if (!text) return;
  e.preventDefault();
  code.value = codeFrom(text);
}
async function pasteCode() {
  try {
    const text = await navigator.clipboard.readText();
    code.value = codeFrom(text);
    if (!code.value) ui.toast(t('Copy the M-PESA message first, then tap Paste.'));
  } catch {
    field.value?.focus();
    ui.toast(t('Long-press the box and choose Paste.'));
  }
}
const busy = ref(false);
const claims = ref<Claim[]>([]);
let timer: ReturnType<typeof setInterval> | undefined;

async function load() {
  try {
    claims.value = (await get<{ claims: Claim[] }>('/wallet/deposits/claims')).claims.slice(0, 5);
    // Something still on its way: look again shortly (and refresh the balance when it lands).
    if (claims.value.some((c) => c.status === 'waiting')) void auth.refreshMe?.();
  } catch {
    /* hidden when it fails */
  }
}
async function send() {
  busy.value = true;
  try {
    const r = await post<{ claim: Claim; balance: number }>('/wallet/deposits/claim', { code: code.value.trim() });
    auth.setBalance(r.balance);
    ui.toast(r.claim.message, r.claim.status === 'credited' ? 'success' : undefined);
    code.value = '';
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not check the code'), 'error');
  } finally {
    busy.value = false;
  }
}
const label = (s: Claim['status']) => ({ waiting: t('On its way'), credited: t('Credited'), review: t('Being checked'), rejected: t('Not found') })[s];
const cls = (s: Claim['status']) => ({ waiting: 'pending', credited: 'completed', review: 'pending', rejected: 'failed' })[s];
onMounted(() => {
  void load();
  // Opened from the "Did you send us money?" reminder: go straight to the box.
  if (route.hash === '#paid') void nextTick(() => {
    document.getElementById('paid')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    field.value?.focus({ preventScroll: true });
  });
  timer = setInterval(load, 15_000);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <section id="paid" class="card card-pad paid">
    <h2><AppIcon name="check-circle" :size="18" /> {{ $t("I've paid: enter your M-PESA code") }}</h2>
    <p class="small">{{ $t('After paying, enter the code from the M-PESA confirmation SMS (the first word, like QGH7AB12CD). It proves the money is yours, so it goes straight into your wallet.') }}</p>
    <form class="row" @submit.prevent="send">
      <input ref="field" v-model="code" class="input num" maxlength="12" autocomplete="off" :placeholder="$t('e.g. QGH7AB12CD')" :aria-label="$t('M-PESA code')" @input="code = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)" @paste="onPaste" />
      <button v-if="canPaste" class="btn btn-ghost" type="button" @click="pasteCode"><AppIcon name="copy" :size="14" /> {{ $t('Paste') }}</button>
      <button class="btn btn-primary" type="submit" :disabled="busy || code.length < 8" :aria-busy="busy">{{ $t('Check') }}</button>
    </form>
    <ul v-if="claims.length" class="list">
      <li v-for="c in claims" :key="c.id">
        <span class="num"><strong>{{ c.code }}</strong></span>
        <span class="status-pill" :class="cls(c.status)">{{ label(c.status) }}</span>
        <span class="small muted msg">{{ c.message }} · {{ timeAgo(c.createdAt) }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.paid {
  scroll-margin-top: 80px;
  border: 1px solid color-mix(in srgb, var(--gold) 45%, var(--border));
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 14px;
}
.paid h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: var(--fs-lg);
}
.paid > p {
  margin: 0;
}
.row {
  display: flex;
  gap: 8px;
}
.row .input {
  flex: 1;
  min-width: 0;
  letter-spacing: 0.08em;
}
.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}
.msg {
  flex-basis: 100%;
}
</style>
