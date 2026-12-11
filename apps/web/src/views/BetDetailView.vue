<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { t } from '@/i18n';
import AppIcon from '@/components/AppIcon.vue';
import ShareCode from '@/components/ShareCode.vue';
import { useBetslip } from '@/stores/betslip';
import { ApiError, get, post } from '@/api/client';
import type { Bet } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { dateTime, formatKES, kickoff, odds } from '@/utils/format';

const slip = useBetslip();
const route = useRoute();
const auth = useAuth();
const ui = useUi();
const bet = ref<Bet | null>(null);
const error = ref<string | null>(null);
const cashing = ref(false);
const confirmCash = ref(false);
/** Share of the bet to cash out, in percent (partial cash out). */
const pct = ref(100);
const partValue = computed(() => (bet.value?.cashout ? Math.floor((bet.value.cashout.payout * pct.value) / 100) : 0));

async function load() {
  try {
    bet.value = (await get<{ bet: Bet }>(`/bets/${route.params.id}`)).bet;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Bet not found';
  }
}

async function cashout() {
  if (!bet.value?.cashout) return;
  cashing.value = true;
  try {
    const fraction = pct.value / 100;
    const r = await post<{ bet: Bet; balance: number }>(`/bets/${bet.value.id}/cashout`, { expectedPayout: bet.value.cashout.payout, fraction });
    const paid = partValue.value;
    bet.value = r.bet;
    auth.setBalance(r.balance);
    ui.toast(fraction < 1 ? t('Cashed out {amount}. The rest of your bet is still riding.', { amount: formatKES(paid) }) : `Cashed out ${formatKES(r.bet.payout)}`, 'success');
    confirmCash.value = false;
    pct.value = 100;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'CASHOUT_CHANGED' && bet.value) {
      // Show the new offer and let the user confirm again.
      bet.value = { ...bet.value, cashout: (e.details as { cashout: Bet['cashout'] }).cashout };
      ui.toast('The cash out offer changed. Please confirm the new amount.');
    } else {
      ui.toast(e instanceof ApiError ? e.message : 'Cashout failed', 'error');
      confirmCash.value = false;
      await load();
    }
  } finally {
    cashing.value = false;
  }
}

const label = (s: string) => ({ open: 'Open', won: 'Won', lost: 'Lost', void: 'Void', cashed_out: 'Cashed out' })[s] ?? s;

let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  timer = setInterval(() => bet.value?.status === 'open' && !confirmCash.value && load(), 5000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="page">
    <RouterLink to="/mybets" class="back muted small"><AppIcon name="chevron-left" :size="16" /> {{ $t('My bets') }}</RouterLink>
    <div v-if="error" class="card empty">{{ error }}</div>
    <div v-else-if="!bet" class="skeleton" style="height: 260px" />
    <template v-else>
      <section class="card card-pad">
        <div class="top">
          <div>
            <h1>{{ bet.kind === 'jackpot' ? bet.jackpot?.name : (bet.selections?.length ?? 0) > 1 ? $t('Multi bet') : $t('Single bet') }}</h1>
            <p class="muted small">#{{ bet.id }} · {{ dateTime(bet.createdAt) }}</p>
            <div v-if="bet.freeBet || bet.builder || bet.cashedOutPart || bet.autoBet" class="tags">
              <span v-if="bet.autoBet" class="tag"><AppIcon name="bolt" :size="13" /> {{ $t('Auto Bet') }}</span>
              <span v-if="bet.freeBet" class="tag gold"><AppIcon name="gift" :size="13" /> {{ $t('Free bet') }}</span>
              <span v-if="bet.builder" class="tag"><AppIcon name="layers" :size="13" /> {{ $t('Bet builder') }}</span>
              <span v-if="bet.cashedOutPart" class="tag green">{{ $t('Partly cashed out {amount}', { amount: formatKES(bet.cashedOutPart) }) }}</span>
            </div>
          </div>
          <span class="status-pill" :class="bet.status">{{ label(bet.status) }}</span>
        </div>
        <div class="grid">
          <div class="kv"><span>{{ $t('Stake') }}</span><strong>{{ formatKES(bet.stake) }}</strong></div>
          <div class="kv"><span>{{ $t('Excise duty') }}</span><strong>{{ formatKES(bet.excise) }}</strong></div>
          <div v-if="bet.kind === 'sports'" class="kv"><span>{{ $t('Total odds') }}</span><strong>{{ odds(bet.totalOdds) }}</strong></div>
          <div class="kv"><span>{{ bet.status === 'open' ? $t('Potential payout') : $t('Payout') }}</span><strong>{{ formatKES(bet.status === 'open' ? bet.potentialWin : bet.payout) }}</strong></div>
          <div v-if="bet.wht" class="kv"><span>{{ $t('Withholding tax') }}</span><strong>{{ formatKES(bet.wht) }}</strong></div>
        </div>
        <ShareCode v-if="bet.kind === 'sports'" class="share-box" :code="bet.shareCode" :load="() => slip.shareBet(bet!.id)" />

        <div v-if="bet.status === 'open' && bet.kind === 'sports'" class="cashout">
          <template v-if="bet.cashout">
            <div v-if="ui.config.features.partialCashout && !confirmCash" class="part">
              <label for="co-pct" class="small">{{ $t('How much to cash out') }}: <strong class="num">{{ pct }}%</strong></label>
              <input id="co-pct" v-model.number="pct" type="range" min="10" max="100" step="10" :aria-valuetext="`${pct}% · ${formatKES(partValue)}`" />
              <p v-if="pct < 100" class="small muted">{{ $t('{amount} now, and {rest}% of your bet keeps riding.', { amount: formatKES(partValue), rest: 100 - pct }) }}</p>
            </div>
            <div v-if="!confirmCash" class="row">
              <span>{{ pct < 100 ? $t('Cash out {pct}% for', { pct }) : 'Cash out now for' }} <strong class="num">{{ formatKES(partValue) }}</strong></span>
              <div class="btns">
                <button class="btn btn-primary btn-sm" @click="confirmCash = true">{{ $t('Cash out') }}</button>
              </div>
            </div>
            <div v-else class="row">
              <span>{{ $t('Confirm cash out of') }} <strong class="num">{{ formatKES(partValue) }}</strong>?</span>
              <div class="btns">
                <button class="btn btn-ghost btn-sm" @click="confirmCash = false">{{ $t('Cancel') }}</button>
                <button class="btn btn-primary btn-sm" :disabled="cashing" @click="cashout">{{ cashing ? '…' : $t('Confirm') }}</button>
              </div>
            </div>
          </template>
          <p v-else-if="bet.builder" class="muted small">{{ $t('Cash out is not available on bet builder bets.') }}</p>
          <p v-else-if="bet.freeBet" class="muted small">{{ $t('Cash out is not available on free bets.') }}</p>
          <p v-else class="muted small">{{ $t('Cash out is unavailable while a selection is suspended or settled.') }}</p>
        </div>
      </section>

      <section v-if="bet.kind === 'sports'" class="card">
        <div v-for="s in bet.selections" :key="s.id" class="sel">
          <div class="mark" :class="s.status">
            <AppIcon :name="s.status === 'won' ? 'check' : s.status === 'lost' ? 'close' : 'clock'" :size="14" />
          </div>
          <div class="body">
            <RouterLink :to="`/m/${s.matchId}`" class="teams">{{ s.home }} v {{ s.away }}</RouterLink>
            <div class="muted small">
              <template v-if="s.matchStatus === 'upcoming'">{{ kickoff(s.startTime) }}</template>
              <template v-else-if="s.matchStatus === 'live'"><span class="pulse" /> {{ s.minute }}' · {{ s.homeScore }}-{{ s.awayScore }}</template>
              <template v-else>FT {{ s.homeScore }}-{{ s.awayScore }}</template>
            </div>
            <div class="small">{{ s.market }}: <strong>{{ s.pick }}</strong></div>
          </div>
          <div class="num odds">{{ odds(s.odds) }}</div>
        </div>
      </section>

      <section v-else-if="bet.jackpot" class="card">
        <div v-for="(p, i) in bet.jackpot.picks" :key="p.matchId" class="sel">
          <div class="mark" :class="p.correct === 1 ? 'won' : p.correct === 0 ? 'lost' : ''">{{ i + 1 }}</div>
          <div class="body">
            <span class="teams">{{ p.home }} v {{ p.away }}</span>
            <div class="muted small">
              <template v-if="p.matchStatus === 'finished'">FT {{ p.homeScore }}-{{ p.awayScore }}</template>
              <template v-else-if="p.matchStatus === 'live'">Live {{ p.homeScore }}-{{ p.awayScore }}</template>
              <template v-else>{{ kickoff(p.startTime) }}</template>
            </div>
          </div>
          <div class="pick">{{ p.pick }}</div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.share-box {
  margin-top: 12px;
}
.back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 10px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  column-gap: 24px;
}
.cashout {
  margin-top: 14px;
  padding: 12px;
  border-radius: var(--r);
  background: color-mix(in srgb, var(--gold) 10%, var(--surface-2));
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.btns {
  display: flex;
  gap: 6px;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: var(--pill);
  background: var(--surface-2);
  color: var(--muted);
  font-size: var(--fs-xs);
  font-weight: 700;
}
.tag.gold {
  background: color-mix(in srgb, var(--gold) 22%, transparent);
  color: var(--text);
}
.tag.green {
  background: color-mix(in srgb, var(--success) 18%, transparent);
  color: var(--success);
}
.part {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 10px;
}
.part input {
  width: 100%;
  accent-color: var(--gold);
}
.part p {
  margin: 0;
}
</style>
