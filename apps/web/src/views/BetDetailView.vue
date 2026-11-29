<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import type { Bet } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { dateTime, formatKES, kickoff, odds } from '@/utils/format';

const route = useRoute();
const auth = useAuth();
const ui = useUi();
const bet = ref<Bet | null>(null);
const error = ref<string | null>(null);
const cashing = ref(false);
const confirmCash = ref(false);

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
    const r = await post<{ bet: Bet; balance: number }>(`/bets/${bet.value.id}/cashout`, { expectedPayout: bet.value.cashout.payout });
    bet.value = r.bet;
    auth.setBalance(r.balance);
    ui.toast(`Cashed out ${formatKES(r.bet.payout)}`, 'success');
    confirmCash.value = false;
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
    <RouterLink to="/mybets" class="back muted small"><AppIcon name="chevron-left" :size="16" /> My bets</RouterLink>
    <div v-if="error" class="card empty">{{ error }}</div>
    <div v-else-if="!bet" class="skeleton" style="height: 260px" />
    <template v-else>
      <section class="card card-pad">
        <div class="top">
          <div>
            <h1>{{ bet.kind === 'jackpot' ? bet.jackpot?.name : (bet.selections?.length ?? 0) > 1 ? 'Multi bet' : 'Single bet' }}</h1>
            <p class="muted small">#{{ bet.id }} · {{ dateTime(bet.createdAt) }}</p>
          </div>
          <span class="status-pill" :class="bet.status">{{ label(bet.status) }}</span>
        </div>
        <div class="grid">
          <div class="kv"><span>Stake</span><strong>{{ formatKES(bet.stake) }}</strong></div>
          <div class="kv"><span>Excise duty</span><strong>{{ formatKES(bet.excise) }}</strong></div>
          <div v-if="bet.kind === 'sports'" class="kv"><span>Total odds</span><strong>{{ odds(bet.totalOdds) }}</strong></div>
          <div class="kv"><span>{{ bet.status === 'open' ? 'Potential payout' : 'Payout' }}</span><strong>{{ formatKES(bet.status === 'open' ? bet.potentialWin : bet.payout) }}</strong></div>
          <div v-if="bet.wht" class="kv"><span>Withholding tax</span><strong>{{ formatKES(bet.wht) }}</strong></div>
        </div>

        <div v-if="bet.status === 'open' && bet.kind === 'sports'" class="cashout">
          <template v-if="bet.cashout">
            <div v-if="!confirmCash" class="row">
              <span>Cash out now for <strong class="num">{{ formatKES(bet.cashout.payout) }}</strong></span>
              <button class="btn btn-primary btn-sm" @click="confirmCash = true">Cash out</button>
            </div>
            <div v-else class="row">
              <span>Confirm cash out of <strong class="num">{{ formatKES(bet.cashout.payout) }}</strong>?</span>
              <div class="btns">
                <button class="btn btn-ghost btn-sm" @click="confirmCash = false">Cancel</button>
                <button class="btn btn-primary btn-sm" :disabled="cashing" @click="cashout">{{ cashing ? '…' : 'Confirm' }}</button>
              </div>
            </div>
          </template>
          <p v-else class="muted small">Cash out is unavailable while a selection is suspended or settled.</p>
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
.sel {
  display: grid;
  grid-template-columns: 28px 1fr auto;
  gap: 10px;
  align-items: center;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.mark {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--surface-3);
  color: var(--muted);
  font-size: var(--fs-xs);
  font-weight: 700;
}
.mark.won {
  background: color-mix(in srgb, var(--success) 22%, transparent);
  color: var(--success);
}
.mark.lost {
  background: color-mix(in srgb, var(--danger) 22%, transparent);
  color: var(--danger);
}
.teams {
  font-weight: 700;
}
.odds,
.pick {
  font-weight: 800;
}
.pick {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: var(--r);
  background: var(--coral);
  color: var(--coral-ink);
}
@media (max-width: 480px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
