<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '../AppIcon.vue';
import ShareCode from '../ShareCode.vue';
import { useBetslip } from '@/stores/betslip';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { ApiError } from '@/api/client';
import type { Bet } from '@/api/types';
import { dateTime, formatKES, odds } from '@/utils/format';
import { t } from '@/i18n';

withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false });
const emit = defineEmits<{ placed: [] }>();

const slip = useBetslip();
const auth = useAuth();
const ui = useUi();
const router = useRouter();
const route = useRoute();

const placed = ref<Bet | null>(null);
const shareCode = ref('');
const quick = [50, 100, 500, 1000];

const stakeError = computed(() => {
  const fb = slip.freeBet;
  if (fb) return slip.count && slip.totalOdds < fb.minOdds - 1e-9 ? t('This free bet needs total odds of at least {odds}', { odds: fb.minOdds.toFixed(2) }) : null;
  const { min, max } = ui.config.stake;
  if (!slip.stake || slip.stake < min) return `Minimum stake is KES ${min}`;
  if (slip.stake > max) return `Maximum stake is KES ${max.toLocaleString()}`;
  if (auth.user && slip.stake * 100 > auth.user.balance) return 'Stake is higher than your balance';
  return null;
});

const action = computed(() => {
  if (!auth.loggedIn) return { label: 'Log in to place bet', kind: 'login' } as const;
  if (auth.user?.canBet === false) return { label: t('Betting is only available in Kenya'), kind: 'region' } as const;
  if (slip.hasUnavailable) return { label: 'Remove unavailable selections', kind: 'remove' } as const;
  if (slip.hasChanges && !slip.acceptAny) return { label: 'Accept odds changes', kind: 'accept' } as const;
  if (slip.freeBet) return { label: t('Place free bet {amount}', { amount: formatKES(slip.freeBet.amount) }), kind: 'place' } as const;
  if (auth.user && slip.stake * 100 > auth.user.balance) return { label: 'Deposit to place bet', kind: 'deposit' } as const;
  return { label: `Place bet ${formatKES(Math.round(slip.stake * 100))}`, kind: 'place' } as const;
});

function onStakeInput(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  slip.stake = Number.isFinite(v) ? Math.max(0, Math.round(v * 100) / 100) : 0;
}

async function primary() {
  const a = action.value.kind;
  if (a === 'login') return router.push({ name: 'login', query: { redirect: route.fullPath } });
  if (a === 'deposit') return router.push('/account/deposit');
  if (a === 'region') return;
  if (a === 'remove') return slip.removeUnavailable();
  if (a === 'accept') return slip.acceptChanges();
  if (stakeError.value) return;
  try {
    const r = await slip.place();
    if (r) {
      placed.value = r.bet;
      auth.setBalance(r.balance);
      ui.toast(`Bet #${r.bet.id} placed`, 'success');
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) router.push({ name: 'login', query: { redirect: route.fullPath } });
  }
}

async function loadCode() {
  const code = shareCode.value.trim();
  if (!code) return;
  try {
    const n = await slip.loadShared(code);
    ui.toast(n ? `Loaded ${n} selection${n > 1 ? 's' : ''}` : 'Those selections are no longer available', n ? 'success' : 'error');
    shareCode.value = '';
  } catch {
    ui.toast('Share code not found', 'error');
  }
}

function done(goToBets: boolean) {
  placed.value = null;
  emit('placed');
  if (goToBets) router.push('/mybets');
}
</script>

<template>
  <section class="slip" :class="{ card: !embedded, embedded }">
    <header v-if="!embedded" class="head">
      <h2 data-slip-target>{{ $t('Betslip') }} <span v-if="slip.count" class="badge" :key="slip.count">{{ slip.count }}</span></h2>
      <button v-if="slip.count" class="link" @click="slip.clear()"><AppIcon name="trash" :size="15" /> {{ $t('Clear') }}</button>
    </header>

    <!-- Success -->
    <div v-if="placed" class="success">
      <div class="tick"><AppIcon name="check" :size="28" /></div>
      <h3>{{ $t('Bet placed') }}</h3>
      <p class="muted small">Bet #{{ placed.id }} · {{ placed.selections?.length }} selection(s) · Odds {{ odds(placed.totalOdds) }}</p>
      <div class="kv"><span>{{ $t('Stake') }}</span><strong>{{ formatKES(placed.stake) }}</strong></div>
      <div class="kv"><span>{{ $t('Potential payout') }}</span><strong>{{ formatKES(placed.potentialWin) }}</strong></div>
      <ShareCode v-if="placed.kind === 'sports'" :code="placed.shareCode" :load="() => slip.shareBet(placed!.id)" />
      <div class="row-btns">
        <button class="btn btn-ghost btn-sm" @click="done(false)">{{ $t('Continue betting') }}</button>
        <button class="btn btn-primary btn-sm" @click="done(true)">{{ $t('View my bets') }}</button>
      </div>
    </div>

    <!-- Empty -->
    <div v-else-if="!slip.count" class="empty-slip">
      <AppIcon name="ticket" :size="36" />
      <p><strong>{{ $t('Your betslip is empty') }}</strong></p>
      <p class="muted small">{{ $t('Tap any odds to add a selection. Add more for an accumulator.') }}</p>
      <form class="code" @submit.prevent="loadCode">
        <input v-model="shareCode" class="input" :placeholder="$t('Have a share code?')" :aria-label="$t('Share code')" maxlength="16" />
        <button class="btn btn-sm" type="submit">{{ $t('Load') }}</button>
      </form>
    </div>

    <!-- Selections -->
    <template v-else>
      <div v-if="embedded" class="sub-head">
        <span class="muted small">{{ slip.count }} selection{{ slip.count > 1 ? 's' : '' }}</span>
        <button class="link" @click="slip.clear()"><AppIcon name="trash" :size="15" /> {{ $t('Clear all') }}</button>
      </div>
      <ul class="items">
        <li v-for="i in slip.items" :key="i.outcomeId" class="item" :class="{ bad: i.status !== 'active' }">
          <button class="x" :aria-label="`Remove ${i.home} v ${i.away}`" @click="slip.remove(i.outcomeId)"><AppIcon name="close" :size="14" /></button>
          <div class="sel">
            <div class="pick">{{ i.pick }} <span class="muted">· {{ i.market }}</span></div>
            <RouterLink :to="`/m/${i.matchId}`" class="match muted small">{{ i.home }} v {{ i.away }}</RouterLink>
            <div v-if="i.status !== 'active'" class="warn small">{{ $t('Suspended') }}</div>
          </div>
          <div class="price num" :class="i.dir">
            <span v-if="i.changed" class="was">{{ odds(i.odds) }}</span>
            {{ odds(i.current) }}
          </div>
        </li>
      </ul>

      <div class="foot">
        <div v-if="auth.loggedIn && slip.freeBets.length" class="fb">
          <label for="fb-pick" class="small"><AppIcon name="gift" :size="15" /> {{ $t('Use a free bet') }}</label>
          <select id="fb-pick" v-model="slip.freeBetId" class="input">
            <option :value="null">{{ $t('No, use my balance') }}</option>
            <option v-for="f in slip.freeBets" :key="f.id" :value="f.id">
              {{ formatKES(f.amount) }} · {{ $t('min odds') }} {{ f.minOdds.toFixed(2) }} · {{ $t('until') }} {{ dateTime(f.expiresAt) }}
            </option>
          </select>
          <p v-if="slip.freeBet" class="small muted">{{ $t('Free bets pay the winnings only, not the stake.') }}</p>
        </div>
        <div v-if="!slip.freeBet" class="stake-row">
          <label for="stake" class="small muted">Stake (KES)</label>
          <input
            id="stake"
            class="input stake"
            type="number"
            inputmode="decimal"
            :min="ui.config.stake.min"
            :max="ui.config.stake.max"
            step="1"
            :value="slip.stake"
            :aria-invalid="!!stakeError"
            @input="onStakeInput"
          />
        </div>
        <div v-if="!slip.freeBet" class="quick">
          <button v-for="q in quick" :key="q" class="chip" @click="slip.stake = Math.min(ui.config.stake.max, (slip.stake || 0) + q)">+{{ q }}</button>
        </div>
        <p v-if="stakeError && auth.loggedIn" class="field-error">{{ stakeError }}</p>

        <div class="summary">
          <div class="kv"><span>{{ $t('Total odds') }}</span><strong>{{ odds(slip.totalOdds) }}</strong></div>
          <div v-if="slip.freeBet" class="kv"><span>{{ $t('Free bet stake') }}</span><strong>{{ formatKES(slip.freeBet.amount) }}</strong></div>
          <template v-else>
            <div class="kv"><span>Excise duty ({{ Math.round(ui.config.tax.excise * 1000) / 10 }}%)</span><strong>{{ formatKES(slip.breakdown.excise) }}</strong></div>
            <div class="kv"><span>{{ $t('Stake after tax') }}</span><strong>{{ formatKES(slip.breakdown.netStake) }}</strong></div>
          </template>
          <div class="kv"><span>Withholding tax ({{ ui.config.tax.wht * 100 }}%)</span><strong>{{ formatKES(slip.breakdown.wht) }}</strong></div>
          <div class="kv payout"><span>{{ $t('Possible payout') }}</span><strong>{{ formatKES(slip.breakdown.payout) }}</strong></div>
        </div>

        <label class="check">
          <input v-model="slip.acceptAny" type="checkbox" />
          <span>{{ $t('Accept any odds changes') }}</span>
        </label>

        <div v-if="slip.error" class="alert alert-error" role="alert">{{ slip.error }}</div>

        <button
          class="btn btn-block place"
          :class="action.kind === 'place' ? 'btn-primary' : action.kind === 'accept' ? 'btn-primary' : 'btn-primary'"
          :aria-busy="slip.placing" :disabled="slip.placing || action.kind === 'region' || (action.kind === 'place' && !!stakeError)"
          @click="primary"
        >
          {{ slip.placing ? $t('Placing…') : action.label }}
        </button>
        <ShareCode :key="slip.selections.map((s) => s.outcomeId).join('-')" :load="slip.shareCode" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.fb {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  margin-bottom: 10px;
  border-radius: var(--r);
  background: color-mix(in srgb, var(--gold) 12%, var(--surface-2));
  border: 1px solid color-mix(in srgb, var(--gold) 35%, transparent);
}
.fb label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
}
.fb p {
  margin: 0;
}
.slip {
  overflow: hidden;
}
.head,
.sub-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.sub-head {
  padding: 8px 16px;
}
.head {
  position: relative;
  padding: 16px;
  border-bottom: 0;
  color: #fff;
  background: linear-gradient(120deg, #ff7a45, #ff3d6e);
}
.head::after {
  /* ticket stub edge */
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -5px;
  height: 10px;
  background: radial-gradient(circle at 5px 0, transparent 5px, var(--surface) 5.5px) 0 0 / 14px 10px repeat-x;
}
.head h2 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.head .badge {
  background: #fff;
  color: #ff3d6e;
  animation: pop 0.3s var(--ease);
}
.head .link {
  color: rgba(255, 255, 255, 0.85);
}
.head .link:hover {
  color: #fff;
}
.link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: none;
  color: var(--muted);
  font-size: var(--fs-sm);
  font-weight: 600;
}
.link:hover {
  color: var(--danger);
}
.empty-slip {
  padding: 26px 18px;
  text-align: center;
  color: var(--muted);
}
.empty-slip p {
  margin: 6px 0;
}
.empty-slip strong {
  color: var(--text);
}
.code {
  display: flex;
  gap: 8px;
  margin-top: 16px;
}
.code .input {
  min-height: 34px;
  text-transform: uppercase;
}
.items {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 340px;
  overflow-y: auto;
}
.embedded .items {
  max-height: none;
}
.item {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) auto;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  align-items: start;
}
.item.bad {
  background: color-mix(in srgb, var(--warn) 8%, transparent);
}
.x {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 0;
  display: grid;
  place-items: center;
  background: var(--surface-2);
  color: var(--muted);
}
.pick {
  font-weight: 700;
  font-size: 13px;
}
.match {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.warn {
  color: var(--warn);
  font-weight: 600;
}
.price {
  font-weight: 800;
  text-align: right;
}
.price.up {
  color: var(--success);
}
.price.down {
  color: var(--danger);
}
.was {
  display: block;
  font-size: var(--fs-xs);
  color: var(--muted);
  text-decoration: line-through;
  font-weight: 500;
}
.foot {
  padding: 12px 14px 14px;
}
.stake-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.stake {
  max-width: 150px;
  text-align: right;
  font-weight: 700;
  min-height: 40px;
}
.quick {
  display: flex;
  gap: 6px;
  margin: 10px 0 6px;
}
.quick .chip {
  flex: 1;
  justify-content: center;
  cursor: pointer;
}
.summary {
  position: relative;
  margin: 14px -14px 12px;
  padding: 14px 24px 10px;
  border-top: 2px dashed var(--border);
}
.summary::before,
.summary::after {
  /* perforation notches */
  content: '';
  position: absolute;
  top: -9px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--bg);
  border: 1px solid var(--border);
}
.summary::before {
  left: -8px;
}
.summary::after {
  right: -8px;
}
.embedded .summary::before,
.embedded .summary::after {
  display: none;
}
.payout {
  align-items: baseline;
  font-size: var(--fs-md);
  font-weight: 700;
  margin-top: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.payout strong {
  color: var(--coral);
  font-size: 22px;
}
.place {
  min-height: 48px;
}
/* In the phone sheet the bet button stays in reach at the bottom while the slip scrolls. */
.slip.embedded {
  overflow: visible;
}
.embedded .place {
  position: sticky;
  bottom: 10px;
  z-index: 2;
  min-height: 54px;
  font-size: 16px;
  box-shadow: 0 -10px 18px var(--surface), 0 8px 20px rgba(255, 61, 110, 0.3);
}
.share {
  margin-top: 8px;
}
.success {
  padding: 22px 16px;
  text-align: center;
}
.tick {
  width: 54px;
  height: 54px;
  margin: 0 auto 10px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--success) 20%, transparent);
  color: var(--success);
  animation: pop 0.4s var(--ease);
}
.success .kv {
  text-align: left;
}
.row-btns {
  display: flex;
  gap: 8px;
  justify-content: center;
  margin-top: 14px;
}
</style>
