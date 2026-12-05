<script setup lang="ts">
import { askPrompt } from '@/utils/dialog';
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import GroupedBarChart from '@/components/charts/GroupedBarChart.vue';
import { ApiError, get, post } from '@/api/client';
import type { UserStats } from '@/api/types';
import { useUi } from '@/stores/ui';
import { useAuth } from '@/stores/auth';
import PlayerProfile from './PlayerProfile.vue';
import { compactKES, dateTime, dayLabel, formatKES, formatKESExact, odds, percent } from '@/utils/format';

interface Detail {
  user: { id: number; phone: string; username: string | null; role: string; verified: boolean; createdAt: number; suspended: boolean; suspendedReason: string | null; excludedUntil: number | null; dailyDepositLimit: number | null; balance: number };
  stats: UserStats;
  bets: { id: number; kind: string; stake: number; totalOdds: number; potentialWin: number; payout: number; status: string; createdAt: number }[];
  payments: { id: number; direction: string; amount: number; status: string; receipt: string | null; createdAt: number }[];
  audit: { action: string; detail: string | null; ip: string | null; createdAt: number }[];
}

const route = useRoute();
const ui = useUi();
const auth = useAuth();
// Suspend, adjust and free bets need the "manage players" permission (CEO, Director, Support).
const canManage = computed(() => auth.user?.permissions?.includes('players.manage') ?? true);
const d = ref<Detail | null>(null);
const error = ref<string | null>(null);
const adjAmount = ref<number | null>(null);
const adjReason = ref('');
const susReason = ref('');
const fbAmount = ref<number | null>(null);
const fbReason = ref('');
const busy = ref(false);

async function load() {
  try {
    d.value = await get<Detail>(`/admin/users/${route.params.id}`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
onMounted(load);

async function adjust() {
  busy.value = true;
  try {
    await post(`/admin/users/${route.params.id}/adjust`, { amount: adjAmount.value, reason: adjReason.value });
    ui.toast('Balance adjusted', 'success');
    adjAmount.value = null;
    adjReason.value = '';
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed', 'error');
  } finally {
    busy.value = false;
  }
}

async function grantFreeBet() {
  busy.value = true;
  try {
    await post(`/admin/users/${route.params.id}/free-bets`, { amountKes: fbAmount.value, reason: fbReason.value });
    ui.toast('Free bet sent. The player has been notified.', 'success');
    fbAmount.value = null;
    fbReason.value = '';
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed', 'error');
  } finally {
    busy.value = false;
  }
}

async function resetUsername() {
  const reason = await askPrompt('Why remove this username? The player sees this reason.', 'Offensive or misleading name');
  if (!reason || reason.trim().length < 3) return;
  busy.value = true;
  try {
    await post(`/admin/users/${route.params.id}/username/reset`, { reason: reason.trim() });
    ui.toast('Username removed. The player has been asked to choose a new one.', 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed', 'error');
  } finally {
    busy.value = false;
  }
}

async function setSuspended(suspended: boolean) {
  busy.value = true;
  try {
    await post(`/admin/users/${route.params.id}/suspend`, { suspended, reason: susReason.value || (suspended ? '' : 'Reinstated') });
    ui.toast(suspended ? 'Account suspended' : 'Account reinstated', 'success');
    susReason.value = '';
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed', 'error');
  } finally {
    busy.value = false;
  }
}

const chart = computed(() => (d.value?.stats.daily ?? []).map((x) => ({ label: dayLabel(x.day), values: [x.staked, x.returned] })));
</script>

<template>
  <div class="ud">
    <RouterLink to="/admin/users" class="section-link">← All users</RouterLink>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <div v-else-if="!d" class="skeleton" style="height: 300px" />
    <template v-else>
      <section class="card card-pad head">
        <div>
          <h2 class="num">{{ d.user.phone }} <span class="muted small">#{{ d.user.id }}</span></h2>
          <p class="small uname">
            Username: <strong>{{ d.user.username ?? 'not set' }}</strong>
            <button v-if="d.user.username && canManage" class="btn btn-ghost btn-sm" :disabled="busy" @click="resetUsername">Remove</button>
          </p>
          <p class="muted small">Joined {{ dateTime(d.user.createdAt) }} · {{ d.user.verified ? 'Verified' : 'Unverified' }}
            <template v-if="d.user.dailyDepositLimit"> · Deposit limit {{ formatKES(d.user.dailyDepositLimit) }}/day</template>
            <template v-if="d.user.excludedUntil && d.user.excludedUntil > Date.now()"> · Self-excluded until {{ dateTime(d.user.excludedUntil) }}</template>
          </p>
          <span v-if="d.user.suspended" class="status-pill suspended">Suspended: {{ d.user.suspendedReason }}</span>
          <span v-else-if="d.user.role === 'admin'" class="status-pill admin">Admin</span>
          <span v-else class="status-pill completed">Active</span>
        </div>
        <div class="bal">
          <span class="stat-label">Balance</span>
          <span class="stat-value">{{ formatKESExact(d.user.balance) }}</span>
        </div>
      </section>

      <section class="stats">
        <div class="stat"><div class="stat-label">Staked</div><div class="stat-value">{{ formatKES(d.stats.totals.staked) }}</div></div>
        <div class="stat"><div class="stat-label">Returned</div><div class="stat-value">{{ formatKES(d.stats.totals.returned) }}</div></div>
        <div class="stat"><div class="stat-label">Player net</div><div class="stat-value" :class="d.stats.totals.net >= 0 ? 'up' : 'down'">{{ formatKES(d.stats.totals.net) }}</div></div>
        <div class="stat"><div class="stat-label">Win rate</div><div class="stat-value">{{ percent(d.stats.totals.winRate) }}</div></div>
      </section>

      <div class="grid2">
        <section class="card card-pad">
          <div class="section-head"><h2>Activity · 14 days</h2></div>
          <GroupedBarChart
            title="Player stake and returns per day"
            :series="[{ name: 'Staked', color: 'var(--series-1)' }, { name: 'Returned', color: 'var(--series-2)' }]"
            :data="chart"
            :format="formatKES"
            :axis-format="compactKES"
            :height="190"
          />
        </section>
        <section v-if="canManage" class="card card-pad actions">
          <h2>Actions</h2>
          <form @submit.prevent="adjust">
            <label class="small muted" for="adj">Balance adjustment (KES, negative to debit)</label>
            <div class="row">
              <input id="adj" v-model.number="adjAmount" class="input" type="number" step="1" placeholder="e.g. 500 or -200" />
              <input v-model="adjReason" class="input" placeholder="Reason" aria-label="Adjustment reason" />
              <button class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy || !adjAmount || adjReason.trim().length < 3">Apply</button>
            </div>
          </form>
          <form @submit.prevent="grantFreeBet">
            <label class="small muted" for="fb">Give a free bet (KES, valid 7 days)</label>
            <div class="row">
              <input id="fb" v-model.number="fbAmount" class="input" type="number" min="1" max="100000" step="1" placeholder="e.g. 100" />
              <input v-model="fbReason" class="input" placeholder="Reason the player will see" aria-label="Free bet reason" />
              <button class="btn btn-sm" :aria-busy="busy" :disabled="busy || !fbAmount || fbReason.trim().length < 3">Send</button>
            </div>
          </form>
          <div v-if="d.user.role !== 'admin' || d.user.suspended">
            <label class="small muted" for="sus">{{ d.user.suspended ? 'Reinstate account' : 'Suspend account (logs the user out everywhere)' }}</label>
            <div class="row">
              <input id="sus" v-model="susReason" class="input" placeholder="Reason" />
              <button v-if="!d.user.suspended" class="btn btn-danger btn-sm" :aria-busy="busy" :disabled="busy || susReason.trim().length < 3" @click="setSuspended(true)">Suspend</button>
              <button v-else class="btn btn-sm" :disabled="busy" @click="setSuspended(false)">Reinstate</button>
            </div>
          </div>
        </section>
      </div>

      <PlayerProfile :user-id="d.user.id" />

      <div class="grid2">
        <section class="card">
          <h2 class="th">Recent bets</h2>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>ID</th><th>Type</th><th class="r">Stake</th><th class="r">Odds</th><th class="r">Payout</th><th>Status</th></tr></thead>
              <tbody>
                <tr v-for="b in d.bets" :key="b.id">
                  <td class="num">#{{ b.id }}</td><td>{{ b.kind }}</td><td class="r num">{{ formatKES(b.stake) }}</td>
                  <td class="r num">{{ b.kind === 'sports' ? odds(b.totalOdds) : '—' }}</td>
                  <td class="r num">{{ formatKES(b.status === 'open' ? b.potentialWin : b.payout) }}</td>
                  <td><span class="status-pill" :class="b.status">{{ b.status.replace('_', ' ') }}</span></td>
                </tr>
              </tbody>
            </table>
            <p v-if="!d.bets.length" class="empty small">No bets.</p>
          </div>
        </section>
        <section class="card">
          <h2 class="th">Audit trail</h2>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>When</th><th>Action</th><th>IP</th></tr></thead>
              <tbody>
                <tr v-for="(a, i) in d.audit" :key="i"><td class="muted">{{ dateTime(a.createdAt) }}</td><td>{{ a.action.replace(/_/g, ' ') }}</td><td class="muted">{{ a.ip ?? '—' }}</td></tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.uname {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 6px;
}
.ud {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.head {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.head p {
  margin: 4px 0 8px;
}
.bal {
  text-align: right;
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.actions {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.row {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  flex-wrap: wrap;
}
.row .input {
  flex: 1;
  min-width: 120px;
  min-height: 36px;
}
.th {
  padding: 14px 14px 6px;
  font-size: var(--fs-md);
}
@media (max-width: 1100px) {
  .grid2 {
    grid-template-columns: 1fr;
  }
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
