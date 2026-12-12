<script setup lang="ts">
// Price check: EchoStake prices a bettor could beat - better than the sharp book's fair price, stale, or a market
// adding up to under 100%. Read-only; suspend a match from here while you fix its odds (Fixtures).
import { onMounted, onUnmounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { get, post } from '@/api/client';
import { useUi } from '@/stores/ui';
import { dateTime, formatKES, kickoff, odds, timeAgo } from '@/utils/format';

interface Beatable { outcomeId: number; matchId: number; match: string; league: string; startTime: number; live: boolean; market: string; outcome: string; odds: number; fair: number; edge: number; pricedAt: number | null; openBets: number; openStake: number }
interface Stale { matchId: number; match: string; league: string; startTime: number; pricedAt: number | null; openBets: number; openStake: number }
interface Under { marketId: number; matchId: number; match: string; league: string; startTime: number; live: boolean; source: string; market: string; book: number; sureProfit: number }
interface Check { at: number; checked: number; sharpBook: string; settings: { staleHours: number; staleWindowHours: number }; beatable: Beatable[]; stale: Stale[]; underround: Under[] }

const ui = useUi();
const c = ref<Check | null>(null);
const error = ref<string | null>(null);
const busy = ref<number | null>(null);
const suspended = ref(new Set<number>());
let timer: ReturnType<typeof setInterval> | undefined;

async function load() {
  try {
    c.value = await get<Check>('/admin/risk/price-check');
    error.value = null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
async function suspend(matchId: number) {
  busy.value = matchId;
  try {
    await post(`/admin/matches/${matchId}/suspend`, { suspended: true });
    suspended.value.add(matchId);
    ui.toast('Match suspended - resume it from Fixtures once its odds are right', 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : 'Could not suspend', 'error');
  } finally {
    busy.value = null;
  }
}
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const SOURCE: Record<string, string> = { oddsapi: 'feed', local: 'Kenyan league', sim: 'simulated' };
onMounted(() => {
  void load();
  timer = setInterval(load, 60_000);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <div class="pc">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <section class="card card-pad">
      <h2><AppIcon name="shield" :size="18" /> Price check</h2>
      <p class="muted small">Prices a sharp bettor - or a betting bot - could beat. Suspend the match, then fix or refresh its odds under Fixtures. Nothing here changes a price by itself.</p>
    </section>

    <template v-if="c">
      <section class="stats">
        <div class="stat"><div class="stat-label">Better than {{ c.sharpBook }}</div><div class="stat-value" :class="{ bad: c.beatable.length }">{{ c.beatable.length }}</div></div>
        <div class="stat"><div class="stat-label">Stale odds</div><div class="stat-value" :class="{ warn: c.stale.length }">{{ c.stale.length }}</div></div>
        <div class="stat"><div class="stat-label">Under 100%</div><div class="stat-value" :class="{ bad: c.underround.length }">{{ c.underround.length }}</div></div>
        <div class="stat"><div class="stat-label">Matches with a sharp price</div><div class="stat-value">{{ c.checked }}</div></div>
      </section>

      <section class="card">
        <h3 class="th"><AppIcon name="fire" :size="16" /> Better than the sharp price <span class="muted small">our odds above {{ c.sharpBook }}'s fair (margin-free) price at the last feed fetch</span></h3>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Match</th><th>Market</th><th>Pick</th><th class="r">Ours</th><th class="r">Fair</th><th class="r">Bettor's edge</th><th class="r">Open bets</th><th>Priced</th><th></th></tr></thead>
            <tbody>
              <tr v-for="b in c.beatable" :key="b.outcomeId" :class="{ hot: b.edge >= 0.03 }">
                <td>{{ b.match }} <span class="small muted">{{ b.league }} · {{ b.live ? 'Live' : kickoff(b.startTime) }}</span></td>
                <td class="small">{{ b.market }}</td>
                <td><strong>{{ b.outcome }}</strong></td>
                <td class="r num">{{ odds(b.odds) }}</td>
                <td class="r num">{{ odds(b.fair) }}</td>
                <td class="r num"><strong>+{{ pct(b.edge) }}</strong></td>
                <td class="r num">{{ b.openBets ? `${b.openBets} · ${formatKES(b.openStake)}` : '—' }}</td>
                <td class="small muted">{{ b.pricedAt ? timeAgo(b.pricedAt) : '—' }}</td>
                <td><button class="btn btn-ghost btn-sm" :disabled="busy === b.matchId || suspended.has(b.matchId)" @click="suspend(b.matchId)">Suspend</button></td>
              </tr>
            </tbody>
          </table>
          <p v-if="!c.beatable.length" class="empty muted small">None - every price is at or below the sharp fair price.</p>
        </div>
      </section>

      <section class="card">
        <h3 class="th"><AppIcon name="clock" :size="16" /> Stale odds <span class="muted small">feed matches kicking off within {{ c.settings.staleWindowHours }} h, odds not refreshed for {{ c.settings.staleHours }} h</span></h3>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Match</th><th>Kick-off</th><th>Last priced</th><th class="r">Open bets</th><th></th></tr></thead>
            <tbody>
              <tr v-for="s in c.stale" :key="s.matchId">
                <td>{{ s.match }} <span class="small muted">{{ s.league }}</span></td>
                <td class="small">{{ kickoff(s.startTime) }}</td>
                <td class="small">{{ s.pricedAt ? timeAgo(s.pricedAt) : 'never' }}</td>
                <td class="r num">{{ s.openBets ? `${s.openBets} · ${formatKES(s.openStake)}` : '—' }}</td>
                <td><button class="btn btn-ghost btn-sm" :disabled="busy === s.matchId || suspended.has(s.matchId)" @click="suspend(s.matchId)">Suspend</button></td>
              </tr>
            </tbody>
          </table>
          <p v-if="!c.stale.length" class="empty muted small">None - every feed match kicking off soon was priced recently.</p>
        </div>
      </section>

      <section class="card">
        <h3 class="th"><AppIcon name="layers" :size="16" /> Markets under 100% <span class="muted small">backing every outcome is a sure profit against us</span></h3>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Match</th><th>Market</th><th>Priced by</th><th class="r">Adds up to</th><th class="r">Sure profit</th><th></th></tr></thead>
            <tbody>
              <tr v-for="u in c.underround" :key="u.marketId" class="hot">
                <td>{{ u.match }} <span class="small muted">{{ u.league }} · {{ u.live ? 'Live' : kickoff(u.startTime) }}</span></td>
                <td class="small">{{ u.market }}</td>
                <td class="small">{{ SOURCE[u.source] ?? u.source }}</td>
                <td class="r num">{{ pct(u.book) }}</td>
                <td class="r num"><strong>+{{ pct(u.sureProfit) }}</strong></td>
                <td><button class="btn btn-ghost btn-sm" :disabled="busy === u.matchId || suspended.has(u.matchId)" @click="suspend(u.matchId)">Suspend</button></td>
              </tr>
            </tbody>
          </table>
          <p v-if="!c.underround.length" class="empty muted small">None - every market on offer adds up to 100% or more.</p>
        </div>
      </section>
      <p class="muted small">Checked {{ dateTime(c.at) }} · refreshes every minute.</p>
    </template>
  </div>
</template>

<style scoped>
.pc {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 4px;
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.stat-value.bad {
  color: var(--danger);
}
.stat-value.warn {
  color: var(--warn);
}
.th {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  padding: 14px 16px 6px;
  margin: 0;
}
tr.hot td {
  background: color-mix(in srgb, var(--coral) 12%, transparent);
}
.empty {
  padding: 12px 16px;
}
@media (max-width: 700px) {
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
