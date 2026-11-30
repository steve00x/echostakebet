<script setup lang="ts">
// Bet builder tray: shows the chosen same-match selections, fetches the
// combined price from the server (legs are correlated, so it is not the
// product of the odds) and places the bet.
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, newIdempotencyKey, post } from '@/api/client';
import type { Bet } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { computePayout, toCents } from '@shared/money';
import { formatKES, odds as fmtOdds } from '@/utils/format';
import { t } from '@/i18n';

export interface Leg { outcomeId: number; marketId: number; market: string; pick: string; odds: number }

const props = defineProps<{ legs: Leg[] }>();
const emit = defineEmits<{ remove: [outcomeId: number]; clear: []; placed: [bet: Bet] }>();

const auth = useAuth();
const ui = useUi();
const router = useRouter();
const route = useRoute();

const price = ref<number | null>(null);
const priceError = ref<string | null>(null);
const pricing = ref(false);
const stake = ref(100);
const placing = ref(false);
let idem = newIdempotencyKey();
let seq = 0;

watch(
  () => props.legs.map((l) => l.outcomeId).join(','),
  async () => {
    idem = newIdempotencyKey();
    price.value = null;
    priceError.value = null;
    if (props.legs.length < 2) return;
    const mine = ++seq;
    pricing.value = true;
    try {
      const r = await post<{ odds: number }>('/builder/price', { outcomeIds: props.legs.map((l) => l.outcomeId) });
      if (mine === seq) price.value = r.odds;
    } catch (e) {
      if (mine === seq) priceError.value = e instanceof ApiError ? e.message : t('Could not price this combination');
    } finally {
      if (mine === seq) pricing.value = false;
    }
  },
  { immediate: true },
);

const payout = computed(() => (price.value ? computePayout(toCents(stake.value || 0), price.value, ui.config.tax).payout : 0));
const product = computed(() => props.legs.reduce((a, l) => a * l.odds, 1));

async function place() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: route.fullPath } });
  if (!price.value) return;
  const { min, max } = ui.config.stake;
  if (stake.value < min || stake.value > max) return ui.toast(`Stake between KES ${min} and KES ${max.toLocaleString()}`, 'error');
  if (auth.user && stake.value * 100 > auth.user.balance) return router.push('/account/deposit');
  placing.value = true;
  try {
    const r = await post<{ bet: Bet; balance: number }>('/bets', {
      selections: props.legs.map((l) => ({ outcomeId: l.outcomeId, odds: l.odds })),
      stake: stake.value,
      builder: true,
      builderOdds: price.value,
      acceptOddsChanges: false,
      idempotencyKey: idem,
    });
    auth.setBalance(r.balance);
    ui.toast(t('Bet builder #{id} placed', { id: r.bet.id }), 'success');
    emit('placed', r.bet);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'ODDS_CHANGED') {
      price.value = (e.details as { builderOdds?: number })?.builderOdds ?? null;
      ui.toast(t('The price changed to {odds}. Check it and place again.', { odds: price.value ? fmtOdds(price.value) : '' }));
    } else ui.toast(e instanceof ApiError ? e.message : t('Could not place the bet'), 'error');
  } finally {
    placing.value = false;
  }
}
</script>

<template>
  <section class="bb card" aria-label="Bet builder">
    <header>
      <strong><AppIcon name="layers" :size="16" /> {{ $t('Bet builder') }}</strong>
      <span class="small muted">{{ legs.length }} {{ legs.length === 1 ? $t('selection') : $t('selections') }}</span>
      <button v-if="legs.length" class="link small" @click="emit('clear')">{{ $t('Clear') }}</button>
    </header>
    <p v-if="!legs.length" class="small muted hint">{{ $t('Pick two or more selections from different markets in this match. We price them together as one bet.') }}</p>
    <ul v-else class="legs">
      <li v-for="l in legs" :key="l.outcomeId">
        <span class="mk small muted">{{ l.market }}</span>
        <strong>{{ l.pick }}</strong>
        <button class="x" :aria-label="$t('Remove')" @click="emit('remove', l.outcomeId)"><AppIcon name="close" :size="13" /></button>
      </li>
    </ul>
    <p v-if="legs.length === 1" class="small muted hint">{{ $t('Add at least one more selection.') }}</p>
    <p v-if="priceError" class="small err" role="alert">{{ priceError }}</p>

    <div v-if="legs.length >= 2 && !priceError" class="foot">
      <div class="price">
        <span class="small muted">{{ $t('Builder odds') }}</span>
        <strong class="num big">{{ pricing ? '…' : price ? fmtOdds(price) : '—' }}</strong>
        <span v-if="price && price < product - 0.005" class="small muted">{{ $t('These selections often happen together, so the price is lower than a multi ({odds}).', { odds: fmtOdds(product) }) }}</span>
      </div>
      <div class="stake">
        <label class="small muted" for="bb-stake">{{ $t('Stake (KES)') }}</label>
        <input id="bb-stake" v-model.number="stake" class="input" type="number" inputmode="numeric" :min="ui.config.stake.min" :max="ui.config.stake.max" />
        <span class="small">{{ $t('Possible payout') }} <strong class="num">{{ formatKES(payout) }}</strong></span>
      </div>
      <button class="btn btn-primary btn-block" :aria-busy="placing" :disabled="placing || pricing || !price" @click="place">
        {{ !auth.loggedIn ? $t('Log in to place bet') : $t('Place bet builder {amount}', { amount: formatKES(Math.round((stake || 0) * 100)) }) }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.bb {
  position: sticky;
  bottom: calc(var(--bottom-nav-h, 0px) + 12px);
  z-index: 5;
  padding: 12px 14px;
  border-color: color-mix(in srgb, var(--violet) 50%, var(--border));
  box-shadow: var(--shadow);
}
@media (min-width: 1023px) {
  .bb {
    bottom: 12px;
  }
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
}
header strong {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.link {
  margin-left: auto;
  border: 0;
  background: none;
  color: var(--coral);
  font-weight: 700;
  cursor: pointer;
}
.hint {
  margin: 8px 0 0;
}
.err {
  margin: 8px 0 0;
  color: var(--danger);
  font-weight: 700;
}
.legs {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.legs li {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 6px 5px 10px;
  border-radius: var(--pill);
  background: var(--violet-soft);
}
.mk {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.x {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 50%;
  background: var(--surface-3);
  color: var(--muted);
  cursor: pointer;
}
.foot {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px 14px;
  margin-top: 12px;
  align-items: end;
}
.price,
.stake {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.big {
  font-family: var(--display);
  font-size: 26px;
  color: var(--violet);
}
.foot .btn {
  grid-column: 1 / -1;
}
@media (max-width: 520px) {
  .foot {
    grid-template-columns: 1fr;
  }
}
</style>
