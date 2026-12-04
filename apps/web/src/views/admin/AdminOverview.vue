<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import GroupedBarChart from '@/components/charts/GroupedBarChart.vue';
import BarList from '@/components/charts/BarList.vue';
import { get } from '@/api/client';
import { compactKES, dayLabel, formatKES, percent } from '@/utils/format';

interface Overview {
  activeUsers7d: number;
  dailyActivity: { day: string; bets: number; signups: number }[];
  topCompetitions: { competition: string; staked: number }[];
  engagement: { favorites: number; notifications: number; read: number };
  users: { total: number; today: number; suspended: number; admins: number };
  money: { deposits: number; withdrawals: number; pendingPayments: number; playerBalances: number };
  betting: { staked: number; paid: number; ggr: number; margin: number | null; openBets: number; liability: number };
  matches: { live: number; upcoming: number };
  daily: { day: string; staked: number; paid: number }[];
  dailyPayments: { day: string; deposits: number; withdrawals: number }[];
  bySport: { sport: string; staked: number }[];
  live: {
    online: number; active24h: number; signupsToday: number;
    vip: { members: number; revenue30d: number; verified: number };
    pool: { playing: number; waiting: number; finishedToday: number; playersToday: number };
    chat: { messagesToday: number; openFlags: number; openReports: number };
    money: { depositsToday: number; withdrawalsToday: number; withdrawalsWaiting: number };
  };
}

const o = ref<Overview | null>(null);
const error = ref<string | null>(null);
const updated = ref<Date | null>(null);

async function load() {
  try {
    o.value = await get<Overview>('/admin/overview');
    updated.value = new Date();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
let t: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  t = setInterval(load, 30_000);
});
onBeforeUnmount(() => clearInterval(t));

const betting = computed(() => (o.value?.daily ?? []).map((d) => ({ label: dayLabel(d.day), values: [d.staked, d.paid] })));
const payments = computed(() => (o.value?.dailyPayments ?? []).map((d) => ({ label: dayLabel(d.day), values: [d.deposits, d.withdrawals] })));
const sports = computed(() => (o.value?.bySport ?? []).map((s) => ({ label: s.sport, value: s.staked })));
const betsDaily = computed(() => (o.value?.dailyActivity ?? []).map((d) => ({ label: dayLabel(d.day), values: [d.bets] })));
const leagues = computed(() => (o.value?.topCompetitions ?? []).map((c) => ({ label: c.competition, value: c.staked })));
const count = (v: number) => v.toLocaleString();
</script>

<template>
  <div class="ov">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <p v-if="updated" class="muted small">Auto-refreshes every 30 s · updated {{ updated.toLocaleTimeString() }}</p>

    <!-- Right now: what the team checks through the day. -->
    <section v-if="o?.live" class="now">
      <h2 class="now-h"><span class="dot" />Right now</h2>
      <div class="now-grid">
        <div class="tile on">
          <span class="lbl">Players online</span>
          <strong class="num big">{{ count(o.live.online) }}</strong>
          <span class="sub">{{ count(o.live.active24h) }} active in 24 h · {{ count(o.live.signupsToday) }} new today</span>
        </div>
        <div class="tile gold">
          <span class="lbl">👑 VIP members</span>
          <strong class="num big">{{ count(o.live.vip.members) }}</strong>
          <span class="sub">{{ formatKES(o.live.vip.revenue30d) }} VIP income, 30 days · {{ count(o.live.vip.verified) }} blue ticks</span>
        </div>
        <div class="tile">
          <span class="lbl">🎱 Pool</span>
          <strong class="num big">{{ count(o.live.pool.playing) }} <small>playing</small></strong>
          <span class="sub">{{ count(o.live.pool.waiting) }} waiting · {{ count(o.live.pool.finishedToday) }} games today · {{ count(o.live.pool.playersToday) }} players</span>
        </div>
        <RouterLink to="/admin/chat" class="tile" :class="{ alert: o.live.chat.openFlags + o.live.chat.openReports > 0 }">
          <span class="lbl">💬 Chat</span>
          <strong class="num big">{{ count(o.live.chat.messagesToday) }} <small>messages today</small></strong>
          <span class="sub">{{ o.live.chat.openFlags }} flagged · {{ o.live.chat.openReports }} reports to review</span>
        </RouterLink>
        <div class="tile">
          <span class="lbl">Money today</span>
          <strong class="num big">{{ formatKES(o.live.money.depositsToday) }} <small>in</small></strong>
          <span class="sub">{{ formatKES(o.live.money.withdrawalsToday) }} paid out</span>
        </div>
        <RouterLink to="/admin/payments" class="tile" :class="{ alert: o.live.money.withdrawalsWaiting > 0 }">
          <span class="lbl">Withdrawals waiting</span>
          <strong class="num big">{{ count(o.live.money.withdrawalsWaiting) }}</strong>
          <span class="sub">Open the payout queue →</span>
        </RouterLink>
      </div>
    </section>

    <section class="kpis">
      <template v-if="!o"><div v-for="i in 8" :key="i" class="skeleton" style="height: 96px; border-radius: var(--r-lg)" /></template>
      <template v-else>
        <div class="stat hero-stat">
          <div class="stat-label">Gross gaming revenue</div>
          <div class="stat-value" :class="o.betting.ggr >= 0 ? 'up' : 'down'">{{ formatKES(o.betting.ggr) }}</div>
          <div class="stat-sub">Hold {{ percent(o.betting.margin) }} of {{ formatKES(o.betting.staked) }} staked</div>
        </div>
        <div class="stat"><div class="stat-label">Paid to players</div><div class="stat-value">{{ formatKES(o.betting.paid) }}</div><div class="stat-sub">Payouts, cash outs, refunds</div></div>
        <div class="stat"><div class="stat-label">Open liability</div><div class="stat-value">{{ formatKES(o.betting.liability) }}</div><div class="stat-sub">{{ o.betting.openBets }} open bets (max payout)</div></div>
        <div class="stat"><div class="stat-label">Player balances</div><div class="stat-value">{{ formatKES(o.money.playerBalances) }}</div><div class="stat-sub">Held in wallets</div></div>
        <div class="stat"><div class="stat-label">Deposits</div><div class="stat-value">{{ formatKES(o.money.deposits) }}</div><div class="stat-sub">{{ o.money.pendingPayments }} payments pending</div></div>
        <div class="stat"><div class="stat-label">Withdrawals</div><div class="stat-value">{{ formatKES(o.money.withdrawals) }}</div><div class="stat-sub">Completed</div></div>
        <div class="stat"><div class="stat-label">Players</div><div class="stat-value">{{ o.users.total }}</div><div class="stat-sub">{{ o.activeUsers7d }} active in 7 days · +{{ o.users.today }} today</div></div>
        <div class="stat"><div class="stat-label">Matches</div><div class="stat-value">{{ o.matches.live }} <span class="muted small">live</span></div><div class="stat-sub">{{ o.matches.upcoming }} upcoming</div></div>
      </template>
    </section>

    <div class="grid2">
      <section class="card card-pad">
        <div class="section-head"><h2>Staked vs paid out</h2><span class="muted small">14 days · KES</span></div>
        <GroupedBarChart
          v-if="o"
          title="Amount staked and paid out per day, last 14 days"
          :series="[{ name: 'Staked', color: 'var(--series-1)' }, { name: 'Paid out', color: 'var(--series-2)' }]"
          :data="betting"
          :format="formatKES"
          :axis-format="compactKES"
        />
      </section>
      <section class="card card-pad">
        <div class="section-head"><h2>Deposits vs withdrawals</h2><span class="muted small">14 days · KES</span></div>
        <GroupedBarChart
          v-if="o"
          title="Completed deposits and withdrawals per day, last 14 days"
          :series="[{ name: 'Deposits', color: 'var(--series-1)' }, { name: 'Withdrawals', color: 'var(--series-2)' }]"
          :data="payments"
          :format="formatKES"
          :axis-format="compactKES"
        />
      </section>
    </div>

    <div class="grid2">
      <section class="card card-pad">
        <div class="section-head"><h2>Bets placed per day</h2><span class="muted small">14 days · count</span></div>
        <GroupedBarChart v-if="o" title="Number of bets placed per day, last 14 days" :series="[{ name: 'Bets', color: 'var(--series-1)' }]" :data="betsDaily" :format="count" :height="190" />
      </section>
      <section class="card card-pad">
        <div class="section-head"><h2>Engagement</h2><span class="muted small">All time</span></div>
        <div v-if="o" class="eng">
          <div class="stat"><div class="stat-label">Follows</div><div class="stat-value">{{ count(o.engagement.favorites) }}</div><div class="stat-sub">Teams &amp; leagues followed</div></div>
          <div class="stat"><div class="stat-label">Notifications</div><div class="stat-value">{{ count(o.engagement.notifications) }}</div><div class="stat-sub">{{ percent(o.engagement.notifications ? o.engagement.read / o.engagement.notifications : null) }} opened</div></div>
          <div class="stat"><div class="stat-label">Sign-ups (14d)</div><div class="stat-value">{{ count(o.dailyActivity.reduce((n, d) => n + d.signups, 0)) }}</div></div>
          <div class="stat"><div class="stat-label">Admins</div><div class="stat-value">{{ o.users.admins }}</div><div class="stat-sub">{{ o.users.suspended }} accounts suspended</div></div>
        </div>
      </section>
    </div>

    <div class="grid2">
      <section class="card card-pad">
        <div class="section-head"><h2>Stake by sport</h2><span class="muted small">All time · multis split evenly across legs</span></div>
        <BarList v-if="o" title="Stake by sport" :items="sports" :format="formatKES" />
      </section>
      <section class="card card-pad">
        <div class="section-head"><h2>Top leagues by stake</h2><span class="muted small">All time</span></div>
        <BarList v-if="o" title="Top leagues by stake" :items="leagues" :format="formatKES" />
      </section>
    </div>
  </div>
</template>

<style scoped>
.ov {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ov > p {
  margin: -6px 0 0;
}
.now {
  margin-bottom: 16px;
}
.now-h {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: var(--fs-lg);
}
.now-h .dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #22c55e;
  box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.5);
  animation: now-pulse 2s ease-out infinite;
}
.now-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 10px;
}
.tile {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background: var(--surface);
  color: inherit;
  text-decoration: none;
}
.tile .lbl {
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
.tile .big {
  font-size: 26px;
  font-weight: 800;
}
.tile .big small {
  font-size: 12px;
  font-weight: 700;
  color: var(--muted);
}
.tile .sub {
  font-size: var(--fs-xs);
  color: var(--muted);
}
.tile.on {
  border-color: rgba(34, 197, 94, 0.45);
}
.tile.on .big {
  color: #22c55e;
}
.tile.gold {
  border-color: rgba(214, 180, 106, 0.5);
}
.tile.gold .big {
  color: #e6c987;
}
.tile.alert {
  border-color: rgba(240, 180, 76, 0.6);
  background: color-mix(in srgb, var(--warn) 8%, var(--surface));
}
.tile.alert .big {
  color: var(--warn);
}
@keyframes now-pulse {
  70% {
    box-shadow: 0 0 0 7px rgba(34, 197, 94, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(34, 197, 94, 0);
  }
}
.kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.hero-stat {
  background:
    radial-gradient(90% 120% at 100% 0%, var(--violet-soft), transparent 60%),
    var(--surface);
}
.grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.eng {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.eng .stat {
  background: var(--surface-2);
  border-color: transparent;
}
@media (max-width: 1100px) {
  .kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .grid2 {
    grid-template-columns: 1fr;
  }
}
</style>
