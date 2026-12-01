<script setup lang="ts">
// One bet slot. Players can run two of these side by side, each with its own
// stake, auto cash-out and auto-bet, and each cashed out independently.
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { computePayout } from '@shared/money';
import { formatKES } from '@/utils/format';
import { load, save } from '@/utils/storage';
import { t } from '@/i18n';
import type { MyBet, Phase, Slot } from './types';
import { sfx } from '@/utils/gameAudio';

const props = defineProps<{ slot: Slot; phase: Phase | undefined; roundId: number | undefined; bet: MyBet | null; multiplier: number; removable?: boolean }>();
const emit = defineEmits<{ change: [bet: MyBet | null]; remove: [] }>();

const auth = useAuth();
const ui = useUi();
const router = useRouter();
const route = useRoute();

const QUICK = [50, 100, 500, 1000];
const ROUNDS = [5, 10, 25, 50];
const storeKey = `es.crash.panel.${props.slot}`;
const prefs = reactive(load(storeKey, { mode: 'manual' as 'manual' | 'auto', stake: props.slot ? 50 : 100, useAuto: false, auto: 2, rounds: 10 }));
watch(prefs, (p) => save(storeKey, p), { deep: true });

const busy = ref(false);
/** Bet queued for the next betting window (placed while a round was in flight). */
const queued = ref(false);
/** Auto-bet rounds left; 0 = auto-bet off. */
const autoLeft = ref(0);

const limits = computed(() => ui.config.crash);
const live = computed(() => (props.bet && props.bet.roundId === props.roundId ? props.bet : null));
const active = computed(() => live.value?.status === 'active');
const autoOn = computed(() => autoLeft.value > 0);
const cashoutAuto = computed(() => (prefs.mode === 'auto' || prefs.useAuto ? prefs.auto : null));
const potential = computed(() => (active.value ? computePayout(live.value!.stake, props.multiplier, ui.config.tax).payout : 0));
const stakeValid = computed(() => Number.isInteger(prefs.stake) && prefs.stake >= limits.value.minStakeKes && prefs.stake <= limits.value.maxStakeKes);
const autoValid = computed(() => cashoutAuto.value == null || (cashoutAuto.value >= limits.value.minAuto && cashoutAuto.value <= limits.value.maxAuto));

type Action = 'login' | 'cashout' | 'cancel' | 'unqueue' | 'bet' | 'queue' | 'stop';
const action = computed<Action>(() => {
  if (!auth.loggedIn) return 'login';
  if (active.value && props.phase === 'running') return 'cashout';
  if (active.value && props.phase === 'betting') return autoOn.value ? 'stop' : 'cancel';
  if (autoOn.value) return 'stop';
  if (queued.value) return 'unqueue';
  if (props.phase === 'betting') return 'bet';
  return 'queue';
});

const label = computed(() => {
  const stake = formatKES(prefs.stake * 100);
  switch (action.value) {
    case 'login': return t('Log in to play');
    case 'cashout': return t('Cash out {amount}', { amount: formatKES(potential.value) });
    case 'cancel': return t('Cancel {amount}', { amount: formatKES(live.value!.stake) });
    case 'unqueue': return t('Waiting for next round · Cancel');
    case 'stop': return t('Stop auto ({n} left)', { n: autoLeft.value });
    case 'bet': return prefs.mode === 'auto' ? t('Start auto · {stake}', { stake }) : t('Bet {stake}', { stake });
    default: return prefs.mode === 'auto' ? t('Start auto · {stake}', { stake }) : t('Bet {stake} next round', { stake });
  }
});

function fail(e: unknown, fallback: string) {
  ui.toast(e instanceof ApiError ? e.message : fallback, 'error');
}

async function place() {
  if (!stakeValid.value || !autoValid.value) {
    ui.toast(!stakeValid.value ? `Stake between KES ${limits.value.minStakeKes} and KES ${limits.value.maxStakeKes.toLocaleString()}` : `Auto cash-out between ${limits.value.minAuto}x and ${limits.value.maxAuto}x`, 'error');
    autoLeft.value = 0;
    queued.value = false;
    return;
  }
  busy.value = true;
  try {
    const r = await post<{ bet: MyBet; balance: number }>('/crash/bets', { stake: prefs.stake, autoCashout: cashoutAuto.value, slot: props.slot });
    auth.setBalance(r.balance);
    emit('change', r.bet);
    sfx.bet();
    if (autoLeft.value > 0) autoLeft.value -= 1;
    queued.value = false;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'BETTING_CLOSED') {
      // Missed the window by a moment: carry the bet over to the next round.
      if (!autoOn.value) queued.value = true;
      ui.toast('The round just started. Your bet will go into the next round.', 'info');
    } else {
      fail(e, 'Bet failed');
      autoLeft.value = 0; // never keep auto-betting through an error (e.g. low balance)
      queued.value = false;
    }
  } finally {
    busy.value = false;
  }
}

async function cancel() {
  busy.value = true;
  try {
    const r = await post<{ balance: number }>('/crash/bets/cancel', { slot: props.slot });
    auth.setBalance(r.balance);
    emit('change', null);
    sfx.cancel();
  } catch (e) {
    fail(e, 'Could not cancel');
  } finally {
    busy.value = false;
  }
}

async function cashOut() {
  busy.value = true;
  try {
    const r = await post<{ bet: MyBet; balance: number }>('/crash/cashout', { slot: props.slot });
    auth.setBalance(r.balance);
    emit('change', r.bet);
    ui.toast(`Cashed out at ${r.bet.cashoutAt?.toFixed(2)}x: ${formatKES(r.bet.payout)}`, 'success');
  } catch (e) {
    fail(e, 'Cash out failed');
  } finally {
    busy.value = false;
  }
}

function onAction() {
  switch (action.value) {
    case 'login': return router.push({ name: 'login', query: { redirect: route.fullPath } });
    case 'cashout': return cashOut();
    case 'cancel': return cancel();
    case 'unqueue': queued.value = false; return;
    case 'stop': autoLeft.value = 0; return;
    case 'bet':
      if (prefs.mode === 'auto') autoLeft.value = prefs.rounds;
      return place();
    case 'queue':
      if (prefs.mode === 'auto') autoLeft.value = prefs.rounds;
      else queued.value = true;
  }
}

// A new betting window opened: place a queued bet or the next auto-bet.
watch(
  () => [props.phase, props.roundId] as const,
  ([phase], [prevPhase]) => {
    if (phase === 'betting' && prevPhase !== 'betting' && !live.value && (queued.value || autoOn.value)) place();
  },
);

// Stop auto-betting if the player logs out.
watch(() => auth.loggedIn, (v) => {
  if (!v) {
    autoLeft.value = 0;
    queued.value = false;
  }
});

const setStake = (v: number) => (prefs.stake = Math.min(limits.value.maxStakeKes, Math.max(limits.value.minStakeKes, Math.round(v))));
const locked = computed(() => active.value || autoOn.value || queued.value);
// The latest settled bet stays on show (marked "Last round") until a new one is placed.
const result = computed(() => {
  const b = props.bet;
  if (!b || b.status === 'active' || (live.value && live.value !== b)) return null;
  const prefix = b.roundId === props.roundId ? '' : 'Last round: ';
  return b.status === 'cashed_out'
    ? { kind: 'won', text: `${prefix}Won ${formatKES(b.payout)} at ${b.cashoutAt?.toFixed(2)}x` }
    : { kind: 'lost', text: `${prefix}Lost ${formatKES(b.stake)}` };
});
</script>

<template>
  <section class="bp card" :class="{ armed: active && phase === 'running' }" :aria-label="`Bet ${slot + 1}`">
    <header>
      <div class="modes" role="tablist" :aria-label="`Bet ${slot + 1} mode`">
        <button role="tab" :aria-selected="prefs.mode === 'manual'" :class="{ on: prefs.mode === 'manual' }" :disabled="locked" @click="prefs.mode = 'manual'">{{ $t('Manual') }}</button>
        <button role="tab" :aria-selected="prefs.mode === 'auto'" :class="{ on: prefs.mode === 'auto' }" :disabled="locked" @click="prefs.mode = 'auto'">{{ $t('Auto') }}</button>
      </div>
      <span class="slot muted small">Bet {{ slot + 1 }}</span>
      <button v-if="removable" class="rm" type="button" :disabled="locked" :aria-label="`Remove bet ${slot + 1}`" @click="emit('remove')">−</button>
    </header>

    <div class="row">
      <div class="stake">
        <div class="stake-in">
          <button type="button" :disabled="locked" :aria-label="$t('Halve stake')" @click="setStake(prefs.stake / 2)">½</button>
          <input v-model.number="prefs.stake" class="num" type="number" inputmode="numeric" :min="limits.minStakeKes" :max="limits.maxStakeKes" :disabled="locked" :aria-label="`Bet ${slot + 1} stake in KES`" :aria-invalid="!stakeValid" />
          <button type="button" :disabled="locked" :aria-label="$t('Double stake')" @click="setStake(prefs.stake * 2)">2×</button>
        </div>
        <div class="quick">
          <button v-for="q in QUICK" :key="q" type="button" class="num" :class="{ on: prefs.stake === q }" :disabled="locked" @click="prefs.stake = q">{{ q.toLocaleString() }}</button>
        </div>
      </div>
      <button class="go" :class="`a-${action}`" :aria-busy="busy" :disabled="busy" @click="onAction">
        <span>{{ label }}</span>
        <small v-if="action === 'cashout'" class="num">{{ multiplier.toFixed(2) }}x</small>
        <small v-else-if="action === 'cancel'">{{ $t('Before take-off') }}</small>
      </button>
    </div>

    <div class="opts">
      <label v-if="prefs.mode === 'manual'" class="check small">
        <input v-model="prefs.useAuto" type="checkbox" :disabled="locked" /> <span>{{ $t('Auto cash-out') }}</span>
      </label>
      <span v-else class="small muted">{{ $t('Cash out at') }}</span>
      <input v-if="prefs.mode === 'auto' || prefs.useAuto" v-model.number="prefs.auto" class="mult num" type="number" step="0.01" :min="limits.minAuto" :max="limits.maxAuto" :disabled="locked" :aria-label="`Bet ${slot + 1} auto cash-out multiplier`" :aria-invalid="!autoValid" />
      <span v-if="prefs.mode === 'auto' || prefs.useAuto" class="small muted">x</span>
      <template v-if="prefs.mode === 'auto'">
        <label class="small muted" :for="`rounds-${slot}`">for</label>
        <select :id="`rounds-${slot}`" v-model.number="prefs.rounds" class="rounds" :disabled="locked">
          <option v-for="n in ROUNDS" :key="n" :value="n">{{ n }} rounds</option>
        </select>
      </template>
    </div>

    <p v-if="result" class="res small" :class="result.kind" role="status">{{ $t(result.text) }}</p>
    <p v-else-if="active && live?.autoCashout" class="res small muted">Auto cash-out at {{ live.autoCashout.toFixed(2) }}x</p>
  </section>
</template>

<style scoped>
.bp {
  container-type: inline-size;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: box-shadow 0.2s var(--ease), border-color 0.2s var(--ease);
}
.bp.armed {
  border-color: color-mix(in srgb, var(--gold) 60%, var(--border));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--gold) 40%, transparent), var(--shadow);
}
header {
  display: flex;
  align-items: center;
  gap: 8px;
}
.modes {
  display: inline-flex;
  padding: 3px;
  border-radius: var(--pill);
  background: var(--surface-2);
}
.modes button {
  border: 0;
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: var(--fs-xs);
  font-weight: 700;
  padding: 5px 14px;
  border-radius: var(--pill);
  cursor: pointer;
}
.modes button.on {
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
}
.modes button:disabled {
  cursor: not-allowed;
}
.slot {
  margin-left: auto;
}
.rm {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--muted);
  font-weight: 800;
  cursor: pointer;
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
  gap: 10px;
}
.stake {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.stake-in {
  display: grid;
  grid-template-columns: 34px 1fr 34px;
  align-items: center;
  background: var(--surface-2);
  border-radius: var(--r);
  padding: 3px;
}
.stake-in button,
.quick button {
  border: 0;
  background: var(--surface-3);
  color: var(--text);
  font: inherit;
  font-weight: 700;
  border-radius: var(--r-sm);
  cursor: pointer;
}
.stake-in button {
  height: 32px;
}
.stake-in input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: var(--fs-md);
  font-weight: 800;
  text-align: center;
  appearance: textfield;
}
.stake-in input::-webkit-inner-spin-button {
  display: none;
}
.quick {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
}
.quick button {
  font-size: var(--fs-xs);
  padding: 5px 0;
  background: var(--surface-2);
  color: var(--muted);
}
.quick button.on {
  color: var(--text);
  background: var(--surface-3);
}
button:disabled:not([aria-busy='true']) {
  opacity: 0.55;
}
.go {
  width: 100%;
  min-height: 74px;
  cursor: pointer;
  font-family: inherit;
  align-items: center;
  transition: filter 0.15s var(--ease), transform 0.1s var(--ease);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  font-size: var(--fs-md);
  font-weight: 800;
  border: 0;
  border-radius: var(--r);
  line-height: 1.2;
  text-align: center;
}
.go small {
  font-size: var(--fs-xs);
  font-weight: 700;
  opacity: 0.85;
}
.go:hover:not(:disabled) {
  filter: brightness(1.08);
}
.go:active:not(:disabled) {
  transform: scale(0.98);
}
.a-bet,
.a-queue,
.a-login {
  background: var(--coral);
  color: var(--coral-ink);
}
.a-cashout {
  background: var(--gold);
  color: var(--gold-ink);
  animation: pulse 1s ease-in-out infinite;
}
.a-cancel,
.a-stop,
.a-unqueue {
  background: color-mix(in srgb, var(--danger) 16%, var(--surface-2));
  color: var(--danger);
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
}
@keyframes pulse {
  50% {
    filter: brightness(1.12);
  }
}
@media (prefers-reduced-motion: reduce) {
  .a-cashout {
    animation: none;
  }
}
.opts {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-height: 30px;
}
.mult,
.rounds {
  width: 76px;
  padding: 5px 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-weight: 700;
}
.rounds {
  width: auto;
}
.res {
  margin: 0;
  font-weight: 700;
}
.res.won {
  color: var(--success);
}
.res.lost {
  color: var(--danger);
}
.go span {
  overflow-wrap: anywhere;
}
/* Narrow panel (two bets on a small screen, or beside the betslip): stack. */
@container (max-width: 400px) {
  .row {
    grid-template-columns: 1fr;
  }
  .go {
    min-height: 56px;
  }
}
</style>
