<script setup lang="ts">
// Seeds and the in-browser fairness check for the casino games.
import { ref, watch } from 'vue';
import BottomSheet from '@/components/BottomSheet.vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { sha256Hex, verifyDice, verifyMines, verifyTwoDice, verifyWheel } from '@/utils/casinoVerify';
import { t } from '@/i18n';

interface Fair { serverHash: string; clientSeed: string; nonce: number; serverSeed: string | null }
interface HistoryRound {
  id: number; game: 'dice' | 'mines' | 'twodice' | 'wheel'; fairness: Fair;
  wheel?: { segment: number; segments: number[] };
  dice?: { roll: number };
  twoDice?: { dice: [number, number] };
  mines?: { count: number; mines: number[] | null };
}
const props = defineProps<{ history: HistoryRound[] }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ rotated: [] }>();
const auth = useAuth();

const seed = ref<{ serverHash: string; clientSeed: string; nonce: number } | null>(null);
const newClient = ref('');
const revealed = ref<{ serverSeed: string; serverHash: string; clientSeed: string; nonce: number } | null>(null);
const busy = ref(false);
const error = ref('');
const checks = ref<Record<number, { ok: boolean; detail: string }>>({});

watch(open, async (o) => {
  if (!o || !auth.loggedIn) return;
  error.value = '';
  try {
    seed.value = await get('/casino/seed');
    newClient.value = '';
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : t('Could not load your seeds');
  }
});

async function rotate() {
  busy.value = true;
  error.value = '';
  try {
    const r = await post<{ previous: NonNullable<typeof revealed.value>; current: NonNullable<typeof seed.value> }>('/casino/seed/rotate', newClient.value.trim() ? { clientSeed: newClient.value.trim() } : {});
    revealed.value = r.previous;
    seed.value = r.current;
    newClient.value = '';
    emit('rotated');
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : t('Could not change seeds');
  } finally {
    busy.value = false;
  }
}

async function check(g: HistoryRound) {
  const f = g.fairness;
  if (!f.serverSeed) return;
  const hashOk = (await sha256Hex(f.serverSeed)) === f.serverHash;
  if (g.game === 'wheel') {
    const seg = await verifyWheel(f.serverSeed, f.clientSeed, f.nonce);
    const ok = hashOk && seg === g.wheel!.segment;
    checks.value[g.id] = { ok, detail: t('Recomputed segment {n} ({m}x)', { n: seg + 1, m: (g.wheel!.segments[seg] ?? 0).toFixed(2) }) };
  } else if (g.game === 'twodice') {
    const d = await verifyTwoDice(f.serverSeed, f.clientSeed, f.nonce);
    const ok = hashOk && d[0] === g.twoDice!.dice[0] && d[1] === g.twoDice!.dice[1];
    checks.value[g.id] = { ok, detail: t('Recomputed dice {a} and {b}', { a: d[0], b: d[1] }) };
  } else if (g.game === 'dice') {
    const roll = await verifyDice(f.serverSeed, f.clientSeed, f.nonce);
    const ok = hashOk && roll === g.dice!.roll;
    checks.value[g.id] = { ok, detail: t('Recomputed roll {r}', { r: roll.toFixed(2) }) };
  } else {
    const pos = await verifyMines(f.serverSeed, f.clientSeed, f.nonce, g.mines!.count);
    const ok = hashOk && JSON.stringify(pos) === JSON.stringify(g.mines!.mines);
    checks.value[g.id] = { ok, detail: t('Recomputed mines: {m}', { m: pos.map((p) => p + 1).join(', ') }) };
  }
}
const short = (h: string) => `${h.slice(0, 14)}…${h.slice(-6)}`;
</script>

<template>
  <BottomSheet v-model:open="open" :title="$t('Fairness')">
    <div class="fair">
      <p class="small muted">
        {{ $t('Each game uses HMAC-SHA256 of our server seed with your client seed and a game number (nonce). You see the fingerprint of our seed before you play; change seeds to reveal it and check every game.') }}
      </p>
      <div v-if="!auth.loggedIn" class="empty small">{{ $t('Log in to see your seeds.') }}</div>
      <template v-else>
        <div v-if="error" class="alert alert-error small">{{ error }}</div>
        <div v-if="seed" class="kv"><span class="small muted">{{ $t('Server seed fingerprint (SHA-256)') }}</span><code>{{ short(seed.serverHash) }}</code></div>
        <div v-if="seed" class="kv"><span class="small muted">{{ $t('Your client seed') }}</span><code>{{ seed.clientSeed }}</code></div>
        <div v-if="seed" class="kv"><span class="small muted">{{ $t('Games played with this pair') }}</span><strong class="num">{{ seed.nonce }}</strong></div>
        <form class="rot" @submit.prevent="rotate">
          <label for="cs" class="small">{{ $t('New client seed (optional)') }}</label>
          <div class="row">
            <input id="cs" v-model="newClient" class="input" maxlength="32" pattern="[A-Za-z0-9_-]*" :placeholder="$t('Random if empty')" />
            <button class="btn btn-ghost btn-sm" :disabled="busy" type="submit"><AppIcon name="refresh" :size="14" /> {{ $t('Change seeds') }}</button>
          </div>
        </form>
        <div v-if="revealed" class="alert small rev">
          <strong>{{ $t('Previous server seed revealed:') }}</strong>
          <code>{{ revealed.serverSeed }}</code>
          <span class="muted">{{ $t('Now check your earlier games below.') }}</span>
        </div>

        <h3 class="small">{{ $t('Check your games') }}</h3>
        <div v-if="!history.length" class="empty small">{{ $t('No games yet.') }}</div>
        <div v-for="g in history" :key="g.id" class="g">
          <span>{{ g.game === 'twodice' ? $t('Dice') : g.game === 'dice' ? $t('Number Roll') : g.game === 'wheel' ? $t('Spin & Win') : $t('Mines') }} #{{ g.id }} <span class="muted small">· nonce {{ g.fairness.nonce }}</span></span>
          <template v-if="g.fairness.serverSeed">
            <span v-if="checks[g.id]" class="small" :class="checks[g.id]!.ok ? 'up' : 'down'">
              <AppIcon :name="checks[g.id]!.ok ? 'check' : 'close'" :size="13" /> {{ checks[g.id]!.ok ? $t('Verified') : $t('Does not match') }} · {{ checks[g.id]!.detail }}
            </span>
            <button v-else class="btn btn-ghost btn-sm" type="button" @click="check(g)">{{ $t('Verify') }}</button>
          </template>
          <span v-else class="small muted">{{ $t('Change seeds to check') }}</span>
        </div>
      </template>
    </div>
  </BottomSheet>
</template>

<style scoped>
.fair {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 8px;
}
.kv {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: center;
}
code {
  font-size: var(--fs-sm);
  word-break: break-all;
}
.rot .row {
  display: flex;
  gap: 8px;
  margin-top: 4px;
}
.rot .input {
  flex: 1;
  min-width: 0;
}
.rev {
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--surface-2);
}
h3 {
  margin: 6px 0 0;
}
.g {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.g :deep(svg) {
  vertical-align: -2px;
}
</style>
