<script setup lang="ts">
// Risk: what we stand to pay on each outcome, big bets, and the exposure limit.
import { onMounted, onUnmounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { get, post } from '@/api/client';
import { dateTime, formatKES, kickoff, odds, timeAgo } from '@/utils/format';

interface Outcome { outcomeId: number; outcome: string; odds: number; suspended: boolean; market: string; matchId: number; match: string; live: boolean; startTime: number; bets: number; staked: number; liability: number; share: number | null }
interface Big { id: number; userId: number; phone: string; stake: number; totalOdds: number; potentialWin: number; status: string; createdAt: number; seenBy: string | null; legs: string[] }
interface Summary {
  openBets: number; openStakes: number; totalLiability: number; limitPerOutcome: number; bigBetThreshold: number;
  outcomes: Outcome[]; matches: { matchId: number; match: string; worst: number; open: number }[];
  big: { threshold: number; unseen: number; bets: Big[] };
}
const s = ref<Summary | null>(null);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

async function load() {
  try {
    s.value = await get<Summary>('/admin/risk');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
async function seen(b: Big) {
  await post(`/admin/risk/bets/${b.id}/seen`).catch(() => undefined);
  await load();
}
onMounted(() => {
  void load();
  timer = setInterval(load, 15_000);
});
onUnmounted(() => clearInterval(timer));
const level = (share: number | null) => (share == null ? '' : share >= 0.9 ? 'hot' : share >= 0.6 ? 'warm' : '');
</script>

<template>
  <div class="risk">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <template v-if="s">
      <section class="stats">
        <div class="stat"><div class="stat-label">Open bets</div><div class="stat-value">{{ s.openBets }}</div></div>
        <div class="stat"><div class="stat-label">Open stakes</div><div class="stat-value">{{ formatKES(s.openStakes) }}</div></div>
        <div class="stat"><div class="stat-label">If every open bet won</div><div class="stat-value">{{ formatKES(s.totalLiability) }}</div></div>
        <div class="stat"><div class="stat-label">Limit per outcome</div><div class="stat-value">{{ s.limitPerOutcome ? formatKES(s.limitPerOutcome) : 'Off' }}</div></div>
      </section>
      <p class="muted small">Bets that would take an outcome past its limit are refused, and the player is told the most they can still win. Change the limit and the big-bet level in Settings.</p>

      <section class="card">
        <h2 class="th"><AppIcon name="fire" :size="18" /> Big bets <span v-if="s.big.unseen" class="count">{{ s.big.unseen }} new</span> <span class="muted small">stake {{ formatKES(s.big.threshold) }} or more, last 3 days</span></h2>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>When</th><th>Player</th><th class="r">Stake</th><th class="r">Odds</th><th class="r">Could win</th><th>Selections</th><th>Status</th><th></th></tr></thead>
            <tbody>
              <tr v-for="b in s.big.bets" :key="b.id" :class="{ fresh: !b.seenBy }">
                <td class="muted">{{ timeAgo(b.createdAt) }}</td>
                <td><RouterLink :to="`/admin/users/${b.userId}`" class="section-link num">{{ b.phone }}</RouterLink></td>
                <td class="r num">{{ formatKES(b.stake) }}</td>
                <td class="r num">{{ odds(b.totalOdds) }}</td>
                <td class="r num">{{ formatKES(b.potentialWin) }}</td>
                <td class="small">{{ b.legs.join(' · ') }}</td>
                <td><span class="status-pill" :class="b.status">{{ b.status.replace('_', ' ') }}</span></td>
                <td>
                  <button v-if="!b.seenBy" class="btn btn-ghost btn-sm" @click="seen(b)">Seen</button>
                  <span v-else class="small muted">{{ b.seenBy }}</span>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!s.big.bets.length" class="empty muted small">No big bets.</p>
        </div>
      </section>

      <section class="card">
        <h2 class="th">Most at stake, by outcome</h2>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Match</th><th>Market</th><th>Outcome</th><th class="r">Odds</th><th class="r">Bets</th><th class="r">Staked</th><th class="r">We'd pay</th><th>Of limit</th></tr></thead>
            <tbody>
              <tr v-for="o in s.outcomes" :key="o.outcomeId" :class="level(o.share)">
                <td>{{ o.match }} <span class="small muted">{{ o.live ? 'Live' : kickoff(o.startTime) }}</span></td>
                <td class="small">{{ o.market }}</td>
                <td><strong>{{ o.outcome }}</strong><span v-if="o.suspended" class="small muted"> (suspended)</span></td>
                <td class="r num">{{ odds(o.odds) }}</td>
                <td class="r num">{{ o.bets }}</td>
                <td class="r num">{{ formatKES(o.staked) }}</td>
                <td class="r num"><strong>{{ formatKES(o.liability) }}</strong></td>
                <td>
                  <div v-if="o.share != null" class="bar" :title="`${Math.round(o.share * 100)}% of the limit`"><span :style="{ width: `${Math.min(100, o.share * 100)}%` }" /></div>
                  <span v-else class="muted small">—</span>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!s.outcomes.length" class="empty muted small">No open bets.</p>
        </div>
      </section>
      <p class="muted small">Updated {{ dateTime(Date.now()) }} · refreshes every 15 seconds.</p>
    </template>
  </div>
</template>

<style scoped>
.risk {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.th {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 14px 16px 6px;
  margin: 0;
}
.count {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--coral);
  color: #fff;
  font-size: var(--fs-sm);
}
tr.fresh td {
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}
tr.warm td {
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}
tr.hot td {
  background: color-mix(in srgb, var(--coral) 14%, transparent);
}
.bar {
  width: 90px;
  height: 8px;
  border-radius: 4px;
  background: var(--border);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: var(--violet);
}
tr.hot .bar span {
  background: var(--coral);
}
.empty {
  padding: 14px 16px;
}
@media (max-width: 700px) {
  .stats {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
