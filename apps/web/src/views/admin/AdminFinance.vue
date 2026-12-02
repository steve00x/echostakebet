<script setup lang="ts">
// Money dashboard: income by product, taxes owed, bonus cost and cash flow.
import { computed, onMounted, ref, watch } from 'vue';
import GroupedBarChart from '@/components/charts/GroupedBarChart.vue';
import { get } from '@/api/client';
import { compactKES, dayLabel, formatKES, percent } from '@/utils/format';
import Reconciliation from './Reconciliation.vue';

type Product = 'sports' | 'crash' | 'virtuals' | 'casino';
interface Finance {
  days: number;
  totals: { stakes: number; returns: number; ggr: number; margin: number | null; excise: number; wht: number; netRevenue: number; bonusCost: number; bonusWins: number; freeBetsIssued: number; freeBetsIssuedCount: number; adjustments: number };
  byProduct: { product: Product; stakes: number; returns: number; ggr: number; margin: number | null; players: number }[];
  cash: { deposits: number; depositCount: number; withdrawals: number; withdrawalCount: number; net: number; pendingWithdrawals: number; pendingWithdrawalCount: number; heldWithdrawalCount: number; playerBalances: number; openBets: number; openBetLiability: number };
  players: { active: number; signups: number; firstDeposits: number };
  daily: { day: string; stakes: number; ggr: number; players: number; deposits: number; withdrawals: number }[];
}

const NAMES: Record<Product, string> = { sports: 'Sports & jackpot', crash: 'Crash', virtuals: 'Virtual football', casino: 'Casino (dice, mines)' };
const days = ref(30);
const f = ref<Finance | null>(null);
const error = ref<string | null>(null);

async function load() {
  error.value = null;
  try {
    f.value = await get<Finance>(`/admin/finance?days=${days.value}`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
onMounted(load);
watch(days, load);

const ggrDaily = computed(() => (f.value?.daily ?? []).map((d) => ({ label: dayLabel(d.day), values: [d.ggr] })));
const cashDaily = computed(() => (f.value?.daily ?? []).map((d) => ({ label: dayLabel(d.day), values: [d.deposits, d.withdrawals] })));
const playersDaily = computed(() => (f.value?.daily ?? []).map((d) => ({ label: dayLabel(d.day), values: [d.players] })));
const maxAbsGgr = computed(() => Math.max(1, ...(f.value?.byProduct ?? []).map((p) => Math.abs(p.ggr))));
const count = (n: number) => n.toLocaleString();
const signed = (c: number) => (c < 0 ? `−${formatKES(-c)}` : formatKES(c));
</script>

<template>
  <div class="fin">
    <div class="top">
      <p class="muted small">Cash basis: stakes taken minus winnings and refunds paid. Nairobi days.</p>
      <div class="seg" role="group" aria-label="Period">
        <button v-for="d in [7, 30, 90]" :key="d" class="seg-btn" :class="{ active: days === d }" :aria-pressed="days === d" @click="days = d">{{ d }} days</button>
      </div>
    </div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <Reconciliation />

    <section class="kpis">
      <template v-if="!f"><div v-for="i in 8" :key="i" class="skeleton" style="height: 96px; border-radius: var(--r-lg)" /></template>
      <template v-else>
        <div class="stat hero-stat">
          <div class="stat-label">Gross gaming revenue</div>
          <div class="stat-value" :class="f.totals.ggr >= 0 ? 'up' : 'down'">{{ signed(f.totals.ggr) }}</div>
          <div class="stat-sub">Hold {{ percent(f.totals.margin) }} of {{ formatKES(f.totals.stakes) }} staked</div>
        </div>
        <div class="stat">
          <div class="stat-label">Net after taxes</div>
          <div class="stat-value" :class="f.totals.netRevenue >= 0 ? 'up' : 'down'">{{ signed(f.totals.netRevenue) }}</div>
          <div class="stat-sub">GGR minus excise and withholding tax</div>
        </div>
        <div class="stat">
          <div class="stat-label">Taxes owed to KRA</div>
          <div class="stat-value">{{ formatKES(f.totals.excise + f.totals.wht) }}</div>
          <div class="stat-sub">Excise {{ formatKES(f.totals.excise) }} · WHT {{ formatKES(f.totals.wht) }}</div>
        </div>
        <div class="stat">
          <div class="stat-label">Bonus cost</div>
          <div class="stat-value">{{ formatKES(f.totals.bonusCost) }}</div>
          <div class="stat-sub">{{ f.totals.bonusWins }} free bets won · {{ formatKES(f.totals.freeBetsIssued) }} issued</div>
        </div>
        <div class="stat">
          <div class="stat-label">Deposits</div>
          <div class="stat-value">{{ formatKES(f.cash.deposits) }}</div>
          <div class="stat-sub">{{ count(f.cash.depositCount) }} payments</div>
        </div>
        <div class="stat">
          <div class="stat-label">Withdrawals</div>
          <div class="stat-value">{{ formatKES(f.cash.withdrawals) }}</div>
          <div class="stat-sub">{{ count(f.cash.withdrawalCount) }} paid · net cash {{ signed(f.cash.net) }}</div>
        </div>
        <div class="stat">
          <div class="stat-label">Owed to players now</div>
          <div class="stat-value">{{ formatKES(f.cash.playerBalances) }}</div>
          <div class="stat-sub">Wallets · open bets could pay {{ formatKES(f.cash.openBetLiability) }}</div>
        </div>
        <div class="stat">
          <div class="stat-label">Players</div>
          <div class="stat-value">{{ count(f.players.active) }} <span class="muted small">active</span></div>
          <div class="stat-sub">{{ count(f.players.signups) }} joined · {{ count(f.players.firstDeposits) }} first deposits</div>
        </div>
      </template>
    </section>

    <div v-if="f && f.cash.pendingWithdrawalCount" class="alert alert-warn">
      {{ f.cash.pendingWithdrawalCount }} withdrawal{{ f.cash.pendingWithdrawalCount === 1 ? '' : 's' }} pending ({{ formatKES(f.cash.pendingWithdrawals) }}).
      <RouterLink v-if="f.cash.heldWithdrawalCount" to="/admin/payments" class="section-link">{{ f.cash.heldWithdrawalCount }} waiting for your review →</RouterLink>
    </div>

    <section class="card card-pad">
      <div class="section-head"><h2>Revenue by product</h2><span class="muted small">{{ days }} days</span></div>
      <div class="table-wrap">
        <table v-if="f" class="table">
          <thead><tr><th>Product</th><th class="r">Staked</th><th class="r">Paid out</th><th class="r">GGR</th><th class="r">Hold</th><th class="r">Players</th><th class="bar-col" aria-label="GGR bar"></th></tr></thead>
          <tbody>
            <tr v-for="p in f.byProduct" :key="p.product">
              <td><strong>{{ NAMES[p.product] }}</strong></td>
              <td class="r num">{{ formatKES(p.stakes) }}</td>
              <td class="r num">{{ formatKES(p.returns) }}</td>
              <td class="r num" :class="p.ggr >= 0 ? 'up' : 'down'">{{ signed(p.ggr) }}</td>
              <td class="r num">{{ percent(p.margin) }}</td>
              <td class="r num">{{ count(p.players) }}</td>
              <td class="bar-col"><span class="mini" :class="{ neg: p.ggr < 0 }" :style="{ width: `${(Math.abs(p.ggr) / maxAbsGgr) * 100}%` }" /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <div class="grid2">
      <section class="card card-pad">
        <div class="section-head"><h2>Daily GGR</h2><span class="muted small">KES · below the line = players won</span></div>
        <GroupedBarChart
          v-if="f"
          :title="`Gross gaming revenue per day, last ${days} days`"
          :series="[{ name: 'GGR', color: 'var(--series-1)' }]"
          :data="ggrDaily"
          :format="signed"
          :axis-format="compactKES"
        />
      </section>
      <section class="card card-pad">
        <div class="section-head"><h2>Deposits vs withdrawals</h2><span class="muted small">KES · completed</span></div>
        <GroupedBarChart
          v-if="f"
          :title="`Deposits and withdrawals per day, last ${days} days`"
          :series="[{ name: 'Deposits', color: 'var(--series-1)' }, { name: 'Withdrawals', color: 'var(--series-2)' }]"
          :data="cashDaily"
          :format="formatKES"
          :axis-format="compactKES"
        />
      </section>
    </div>

    <section class="card card-pad">
      <div class="section-head"><h2>Active players per day</h2><span class="muted small">Players who placed a bet</span></div>
      <GroupedBarChart
        v-if="f"
        :title="`Players who placed a bet per day, last ${days} days`"
        :series="[{ name: 'Players', color: 'var(--series-1)' }]"
        :data="playersDaily"
        :format="(v: number) => v.toLocaleString()"
        :height="180"
      />
    </section>
  </div>
</template>

<style scoped>
.fin {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
/* Sections never grow past the screen; the product table scrolls inside its card. */
.fin > *,
.grid2 > * {
  min-width: 0;
  max-width: 100%;
}
.fin .table-wrap {
  max-width: 100%;
  overflow-x: auto;
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.top p {
  margin: 0;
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
.bar-col {
  width: 22%;
  min-width: 90px;
}
.mini {
  display: block;
  height: 8px;
  border-radius: 0 4px 4px 0;
  background: var(--series-1);
  min-width: 2px;
}
.mini.neg {
  background: var(--series-2);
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
