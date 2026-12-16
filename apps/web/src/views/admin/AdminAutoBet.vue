<script setup lang="ts">
// Players' Auto Bet: who has it on and how it is going today; switch one player off, or everyone (the house switch).
import { onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { get, post } from '@/api/client';
import { useUi } from '@/stores/ui';
import { dateTime, formatKES } from '@/utils/format';

interface Rule { pick: string; line: number | null; sport: string | null; competitions: string[]; minOdds: number; maxOdds: number; stakeKes: number; maxBetsPerDay: number; dailyLossLimitKes: number; minutesBefore: number }
interface Player {
  userId: number; username: string | null; phone: string; rule: Rule; active: boolean; expiresAt: number; stoppedReason: string | null;
  today: { bets: number; openStake: number; net: number; atRisk: number };
}
interface Period { days: number; bets: number; players: number; staked: number; openStake: number; won: number; lost: number; houseResult: number; margin: number | null }
interface Report { week: Period; month: Period; active: number; picks: { pick: string; n: number }[]; matchCapKes: number }
const ui = useUi();
const report = ref<Report | null>(null);
const enabled = ref(true);
const players = ref<Player[]>([]);
const busy = ref(false);
const error = ref<string | null>(null);

const PICK: Record<string, string> = {
  home: 'Home win', away: 'Away win', draw: 'Draw', favourite: 'Favourite', home_or_draw: 'Home or draw', away_or_draw: 'Away or draw', over: 'Over', under: 'Under',
};
const REASON: Record<string, string> = { expired: '7 days up', balance: 'Low balance', break: 'On a break', account: 'Account inactive', admin: 'Switched off by admin', player: 'Player switched off' };
const describe = (r: Rule) => `${PICK[r.pick] ?? r.pick}${r.line != null ? ` ${r.line}` : ''} · ${r.sport ?? 'every sport'}${r.competitions.length ? ` (${r.competitions.length} league${r.competitions.length > 1 ? 's' : ''})` : ''} · odds ${r.minOdds}–${r.maxOdds}`;

const capKes = ref(0);
const apply = (r: { enabled: boolean; players: Player[]; report: Report }) => {
  enabled.value = r.enabled; players.value = r.players; report.value = r.report; capKes.value = r.report.matchCapKes;
};
const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 1000) / 10}%`);
async function load() {
  try {
    apply(await get('/admin/risk/auto-bet'));
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
async function act(path: string, body: unknown = {}) {
  busy.value = true;
  try {
    apply(await post(path, body));
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : 'Failed', 'error');
  } finally {
    busy.value = false;
  }
}
const switchAll = () => act('/admin/risk/auto-bet/switch', { enabled: !enabled.value });
const offFor = (p: Player) => act(`/admin/risk/auto-bet/${p.userId}/off`);
const saveCap = () => act('/admin/risk/auto-bet/cap', { capKes: Math.max(0, Math.round(Number(capKes.value) || 0)) });
onMounted(load);
</script>

<template>
  <div class="ab">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <section class="card card-pad head">
      <div>
        <h2><AppIcon name="bolt" :size="18" /> Players' Auto Bet</h2>
        <p class="muted small">Players' own rules placing single bets for them: fixed stake, a daily bet count, a daily loss limit, off after 7 days. Switching it off stops every rule at once and players can't turn it on.</p>
      </div>
      <button class="btn btn-sm" :class="enabled ? 'btn-danger' : 'btn-primary'" :disabled="busy" :aria-busy="busy" @click="switchAll">
        {{ enabled ? 'Switch off for everyone' : 'Switch on' }}
      </button>
    </section>
    <div v-if="!enabled" class="alert alert-warn">Auto Bet is switched off for every player.</div>

    <form v-if="report" class="card card-pad cap" @submit.prevent="saveCap">
      <div>
        <label for="ab-cap"><strong>Most Auto Bet money on one match</strong></label>
        <p class="muted small">All players' auto bets on one match together. When a match reaches it, rules skip that match. 0 = no cap. Now: {{ report.matchCapKes ? `KES ${report.matchCapKes.toLocaleString()}` : 'no cap' }}.</p>
      </div>
      <div class="cap-in">
        <span class="muted small">KES</span>
        <input id="ab-cap" v-model.number="capKes" class="input" type="number" min="0" step="100" />
        <button class="btn btn-primary btn-sm" :disabled="busy || capKes === report.matchCapKes" :aria-busy="busy">Save</button>
      </div>
    </form>

    <section v-if="report" class="card">
      <h3 class="card-pad th">For the house <span class="muted small">{{ report.active }} rule{{ report.active === 1 ? '' : 's' }} on now<template v-if="report.picks.length"> · {{ report.picks.map((p) => `${PICK[p.pick] ?? p.pick} ${p.n}`).join(', ') }}</template></span></h3>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Period</th><th class="r">Players</th><th class="r">Bets</th><th class="r">Won / lost</th><th class="r">Staked</th><th class="r">Still open</th><th class="r">House result</th><th class="r">Margin</th></tr></thead>
          <tbody>
            <tr v-for="p in [report.week, report.month]" :key="p.days">
              <td>Last {{ p.days }} days</td>
              <td class="r num">{{ p.players }}</td>
              <td class="r num">{{ p.bets }}</td>
              <td class="r num">{{ p.won }} / {{ p.lost }}</td>
              <td class="r num">{{ formatKES(p.staked) }}</td>
              <td class="r num">{{ formatKES(p.openStake) }}</td>
              <td class="r num" :class="p.houseResult >= 0 ? 'good' : 'bad'"><strong>{{ p.houseResult >= 0 ? '+' : '−' }}{{ formatKES(Math.abs(p.houseResult)) }}</strong></td>
              <td class="r num">{{ pct(p.margin) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="card-pad muted small note">House result: stakes kept minus winnings paid on settled auto bets. Over many bets it should sit near the odds margin; a run of negative weeks means the rules players pick are finding soft prices - check the Price check page.</p>
    </section>

    <section class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Player</th><th>Rule</th><th class="r">Stake</th><th class="r">Today</th><th class="r">Open</th><th class="r">Settled</th><th>Status</th><th></th></tr></thead>
          <tbody>
            <tr v-for="p in players" :key="p.userId">
              <td><RouterLink :to="`/admin/users/${p.userId}`" class="section-link num">{{ p.username ?? p.phone }}</RouterLink></td>
              <td class="small">{{ describe(p.rule) }}</td>
              <td class="r num">KES {{ p.rule.stakeKes }}</td>
              <td class="r num">{{ p.today.bets }} / {{ p.rule.maxBetsPerDay }}</td>
              <td class="r num">{{ formatKES(p.today.openStake) }}</td>
              <td class="r num">{{ p.today.net >= 0 ? '+' : '−' }}{{ formatKES(Math.abs(p.today.net)) }}</td>
              <td class="small">
                <span v-if="p.active">On until {{ dateTime(p.expiresAt) }}</span>
                <span v-else class="muted">Off<template v-if="p.stoppedReason"> · {{ REASON[p.stoppedReason] ?? p.stoppedReason }}</template></span>
              </td>
              <td><button v-if="p.active" class="btn btn-ghost btn-sm" :disabled="busy" @click="offFor(p)">Switch off</button></td>
            </tr>
          </tbody>
        </table>
        <p v-if="!players.length" class="empty muted small">No player has used Auto Bet yet.</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cap {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.cap p {
  margin: 4px 0 0;
}
.cap-in {
  display: flex;
  align-items: center;
  gap: 6px;
}
.cap-in .input {
  width: 120px;
}
.ab {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.head > div {
  flex: 1;
  min-width: 240px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 4px;
}
.empty {
  padding: 14px 16px;
}
.th {
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
  margin: 0;
  padding-bottom: 6px;
}
.note {
  margin: 0;
  padding-top: 8px;
}
.good {
  color: var(--success);
}
.bad {
  color: var(--danger);
}
</style>
