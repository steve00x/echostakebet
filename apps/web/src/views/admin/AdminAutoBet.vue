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
const ui = useUi();
const enabled = ref(true);
const players = ref<Player[]>([]);
const busy = ref(false);
const error = ref<string | null>(null);

const PICK: Record<string, string> = {
  home: 'Home win', away: 'Away win', draw: 'Draw', favourite: 'Favourite', home_or_draw: 'Home or draw', away_or_draw: 'Away or draw', over: 'Over', under: 'Under',
};
const REASON: Record<string, string> = { expired: '7 days up', balance: 'Low balance', break: 'On a break', account: 'Account inactive', admin: 'Switched off by admin', player: 'Player switched off' };
const describe = (r: Rule) => `${PICK[r.pick] ?? r.pick}${r.line != null ? ` ${r.line}` : ''} · ${r.sport ?? 'every sport'}${r.competitions.length ? ` (${r.competitions.length} league${r.competitions.length > 1 ? 's' : ''})` : ''} · odds ${r.minOdds}–${r.maxOdds}`;

const apply = (r: { enabled: boolean; players: Player[] }) => { enabled.value = r.enabled; players.value = r.players; };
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
onMounted(load);
</script>

<template>
  <div class="ab">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <section class="card card-pad head">
      <div>
        <h2><AppIcon name="bolt" :size="18" /> Players' Auto Bet</h2>
        <p class="muted small">Players' own rules placing single bets for them: fixed stake, at most 10 a day, a daily loss limit, off after 7 days. Switching it off stops every rule at once and players can't turn it on.</p>
      </div>
      <button class="btn btn-sm" :class="enabled ? 'btn-danger' : 'btn-primary'" :disabled="busy" :aria-busy="busy" @click="switchAll">
        {{ enabled ? 'Switch off for everyone' : 'Switch on' }}
      </button>
    </section>
    <div v-if="!enabled" class="alert alert-warn">Auto Bet is switched off for every player.</div>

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
</style>
