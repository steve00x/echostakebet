<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import SegTabs from '@/components/ui/SegTabs.vue';
import CrashStage from '@/components/crash/CrashStage.vue';
import CrashBetPanel from '@/components/crash/CrashBetPanel.vue';
import CrashFairness from '@/components/crash/CrashFairness.vue';
import CrashTournament from '@/components/crash/CrashTournament.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import { band, type HistoryItem, type MyBet, type MyHistoryItem, type Player, type Slot, type TopItem } from '@/components/crash/types';
import { get } from '@/api/client';
import type { CrashStateDTO } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useLive } from '@/stores/live';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';
import { load, save } from '@/utils/storage';
import { music, sfx } from '@/utils/gameAudio';
import SoundToggles from '@/components/games/SoundToggles.vue';
import GamesNav from '@/components/games/GamesNav.vue';

const auth = useAuth();
const live = useLive();
const ui = useUi();

const BETTING_MS = 7000;
const state = ref<CrashStateDTO | null>(null);
const history = ref<HistoryItem[]>([]);
const players = ref<Player[]>([]);
const bets = reactive<Record<Slot, MyBet | null>>({ 0: null, 1: null });
const multiplier = ref(1);
const twoBets = ref(load('es.crash.two', true));
watch(twoBets, (v) => save('es.crash.two', v));
let offset = 0; // serverNow - clientNow
const serverNow = () => Date.now() + offset;

function applyState(s: CrashStateDTO) {
  offset = s.serverNow - Date.now();
  state.value = s;
  if (s.phase === 'crashed' && s.crashPoint != null) {
    if (!history.value.some((h) => h.roundId === s.roundId)) {
      history.value = [{ roundId: s.roundId, crashPoint: s.crashPoint, serverSeed: s.serverSeed ?? '', seedHash: s.seedHash }, ...history.value].slice(0, 40);
    }
    for (const slot of [0, 1] as Slot[]) {
      const b = bets[slot];
      if (b?.roundId === s.roundId && b.status === 'active') bets[slot] = { ...b, status: 'lost' };
    }
  }
}

async function loadMine() {
  if (!auth.loggedIn) {
    bets[0] = bets[1] = null;
    return;
  }
  try {
    const r = await get<{ bets: MyBet[]; balance: number }>('/crash/me');
    // Keep a settled bet from the previous round so its result stays visible.
    const keep = (slot: Slot) => (bets[slot] && bets[slot]!.status !== 'active' ? bets[slot] : null);
    bets[0] = r.bets.find((b) => b.slot === 0) ?? keep(0);
    bets[1] = r.bets.find((b) => b.slot === 1) ?? keep(1);
    if (bets[1]) twoBets.value = true;
    auth.setBalance(r.balance);
  } catch {
    /* ignore: the socket keeps the game going */
  }
}

// ---- Lists: this round, my bets, top ----
type Tab = 'all' | 'mine' | 'top' | 'tour';
const tab = ref<Tab>('all');
const topBy = ref<'wins' | 'multiplier'>('wins');
const mine = ref<MyHistoryItem[]>([]);
const top = ref<TopItem[]>([]);

async function loadList() {
  try {
    if (tab.value === 'mine' && auth.loggedIn) mine.value = (await get<{ items: MyHistoryItem[] }>('/crash/history')).items;
    if (tab.value === 'top') top.value = (await get<{ items: TopItem[] }>(`/crash/top?by=${topBy.value}`)).items;
  } catch {
    /* ignore */
  }
}
watch([tab, topBy, () => auth.loggedIn], loadList);
// A cash-out mid-round shows up in "My bets" straight away.
watch(
  () => [bets[0]?.status, bets[1]?.status],
  () => tab.value === 'mine' && loadList(),
);

const roundStats = computed(() => ({
  count: players.value.length,
  staked: players.value.reduce((a, p) => a + p.stake, 0),
  won: players.value.reduce((a, p) => a + (p.status === 'cashed_out' ? p.payout : 0), 0),
}));

// ---- Fairness ----
const fairOpen = ref(false);
const fairRound = ref<number | null>(null);
function openFair(roundId: number | null) {
  fairRound.value = roundId;
  fairOpen.value = true;
}

let socketOff: (() => void) | null = null;
onMounted(async () => {
  try {
    const r = await get<{ state: CrashStateDTO; history: HistoryItem[]; players: Player[] }>('/crash/state');
    applyState(r.state);
    history.value = r.history;
    players.value = r.players;
  } catch {
    ui.toast('Could not load the game', 'error');
  }
  loadMine();
  const sock = live.connect();
  const onState = (s: CrashStateDTO) => {
    const prev = state.value;
    applyState(s);
    if (prev && prev.phase !== s.phase) {
      if (s.phase === 'running') {
        sfx.go();
        sfx.engineStart();
      } else if (s.phase === 'crashed') {
        sfx.crash();
        music.intensity(0);
      }
    }
    if (s.phase === 'betting' && prev?.roundId !== s.roundId) players.value = [];
    if (s.phase === 'crashed') {
      loadMine();
      if (tab.value !== 'all') loadList();
    }
  };
  const onPlayers = (p: Player[]) => {
    players.value = p;
    // An auto cash-out is settled on the server; fetch it straight away so the result shows instantly.
    const due = ([0, 1] as Slot[]).some((sl) => {
      const b = bets[sl];
      return state.value?.phase === 'running' && b?.status === 'active' && b.autoCashout != null && multiplier.value >= b.autoCashout;
    });
    if (due) loadMine();
  };
  sock.on('crash:state', onState);
  sock.on('crash:players', onPlayers);
  socketOff = () => {
    sock.off('crash:state', onState);
    sock.off('crash:players', onPlayers);
  };
});

watch(() => auth.loggedIn, loadMine);
watch(
  () => [bets[0]?.status, bets[1]?.status] as const,
  (now, before) => {
    const won = ([0, 1] as const).find((i) => now[i] === 'cashed_out' && before[i] === 'active');
    if (won != null) {
      sfx.cashout();
      const b = bets[won]!;
      celebrate.value = { id: Date.now(), text: `+${formatKES(b.payout)} at ${(b.cashoutAt ?? multiplier.value).toFixed(2)}x` };
    }
  },
);
onBeforeUnmount(() => socketOff?.());

// Engine pitch and music energy follow the multiplier.
const celebrate = ref<{ id: number; text: string } | null>(null);
watch(multiplier, (m) => {
  if (state.value?.phase !== 'running') return;
  sfx.engineSet(m);
  music.intensity(Math.min(1, Math.log(m) / Math.log(10)));
});

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
</script>

<template>
  <div class="page crash">
    <GamesNav />
    <div class="page-title">
      <h1><AppIcon name="rocket" /> {{ $t('Crash') }}</h1>
      <span class="small muted">{{ $t('Original EchoStake game · provably fair') }}</span>
      <SoundToggles theme="crash" class="snd" />
      <button class="btn btn-ghost btn-sm fair-btn" @click="openFair(history[0]?.roundId ?? null)"><AppIcon name="shield" :size="15" /> {{ $t('Fairness') }}</button>
    </div>

    <div class="layout">
      <div class="main">
        <div class="history" :aria-label="$t('Recent crash points')">
          <button
            v-for="h in history"
            :key="h.roundId"
            class="hchip num"
            :class="band(h.crashPoint)"
            :title="`Round #${h.roundId}: check fairness`"
            @click="openFair(h.roundId)"
          >
            {{ h.crashPoint.toFixed(2) }}x
          </button>
        </div>

        <CrashStage :state="state" :now="serverNow" :betting-ms="BETTING_MS" :players="roundStats.count" :staked="roundStats.staked" @multiplier="multiplier = $event" @countdown="sfx.tick($event)" :celebrate="celebrate" />

        <div class="panels" :class="{ two: twoBets }">
          <CrashBetPanel :slot="0" :phase="state?.phase" :round-id="state?.roundId" :bet="bets[0]" :multiplier="multiplier" @change="bets[0] = $event" />
          <CrashBetPanel
            v-if="twoBets"
            :slot="1"
            :phase="state?.phase"
            :round-id="state?.roundId"
            :bet="bets[1]"
            :multiplier="multiplier"
            removable
            @change="bets[1] = $event"
            @remove="twoBets = false"
          />
          <button v-else class="add card" type="button" @click="twoBets = true"><AppIcon name="plus" :size="16" /> {{ $t('Add a second bet') }}</button>
        </div>
      </div>

      <aside class="side card">
        <div class="side-head">
          <SegTabs
            v-model="tab"
            label="Crash bets"
            :options="[
              { value: 'all', label: 'This round', count: roundStats.count || null },
              { value: 'mine', label: 'My bets' },
              { value: 'top', label: 'Top' },
              { value: 'tour', label: 'Tournament' },
            ]"
          />
        </div>

        <template v-if="tab === 'all'">
          <div class="sum small">
            <span><span class="muted">{{ $t('Staked') }}</span> <strong class="num">{{ formatKES(roundStats.staked) }}</strong></span>
            <span><span class="muted">{{ $t('Won') }}</span> <strong class="num up">{{ formatKES(roundStats.won) }}</strong></span>
          </div>
          <div class="th small muted"><span>{{ $t('Player') }}</span><span>{{ $t('Stake') }}</span><span>x</span><span>{{ $t('Win') }}</span></div>
          <div v-if="!players.length" class="empty small">{{ $t('No bets yet this round.') }}</div>
          <div v-for="(p, i) in players" :key="i" class="tr" :class="{ won: p.status === 'cashed_out', lost: p.status === 'lost' }">
            <span class="pl"><PlayerAvatar :avatar="p.avatar" :size="24" /><span class="pn">{{ p.player }}</span></span>
            <span class="num">{{ formatKES(p.stake) }}</span>
            <span class="num">{{ p.status === 'cashed_out' ? `${p.cashoutAt?.toFixed(2)}x` : p.status === 'lost' ? '—' : '…' }}</span>
            <span class="num">{{ p.status === 'cashed_out' ? formatKES(p.payout) : '' }}</span>
          </div>
        </template>

        <template v-else-if="tab === 'mine'">
          <div v-if="!auth.loggedIn" class="empty small">{{ $t('Log in to see your bets.') }}</div>
          <div v-else-if="!mine.length" class="empty small">{{ $t('No finished bets yet.') }}</div>
          <template v-else>
            <div class="th small muted"><span>{{ $t('Round') }}</span><span>{{ $t('Stake') }}</span><span>x</span><span>{{ $t('Win') }}</span></div>
            <button v-for="b in mine" :key="`${b.roundId}-${b.slot}`" class="tr link" :class="{ won: b.status === 'cashed_out', lost: b.status === 'lost' }" @click="openFair(b.roundId)">
              <span><span class="muted">{{ timeOf(b.at) }}</span> #{{ b.roundId }}<span v-if="b.slot" class="muted"> · 2</span></span>
              <span class="num">{{ formatKES(b.stake) }}</span>
              <span class="num">{{ b.status === 'cashed_out' ? `${b.cashoutAt?.toFixed(2)}x` : `${b.crashPoint?.toFixed(2) ?? '—'}x` }}</span>
              <span class="num">{{ b.status === 'cashed_out' ? formatKES(b.payout) : $t('Lost') }}</span>
            </button>
          </template>
        </template>

        <CrashTournament v-else-if="tab === 'tour'" />

        <template v-else>
          <div class="sub-tabs">
            <button :class="{ on: topBy === 'wins' }" @click="topBy = 'wins'">{{ $t('Biggest wins') }}</button>
            <button :class="{ on: topBy === 'multiplier' }" @click="topBy = 'multiplier'">{{ $t('Highest cash-outs') }}</button>
            <span class="small muted">{{ $t('Last 24 h') }}</span>
          </div>
          <div v-if="!top.length" class="empty small">{{ $t('No cash-outs in the last 24 hours.') }}</div>
          <button v-for="(b, i) in top" :key="`${b.roundId}-${i}`" class="top-row link" @click="openFair(b.roundId)">
            <span class="rank num">{{ i + 1 }}</span>
            <PlayerAvatar :avatar="b.avatar" :size="36" :ring="i === 0" />
            <span class="who">
              <strong>{{ b.player }}</strong>
              <span class="small muted">Bet {{ formatKES(b.stake) }} · {{ b.crashPoint != null ? `round crashed at ${b.crashPoint.toFixed(2)}x` : 'round in progress' }}</span>
            </span>
            <span class="amt">
              <strong class="num up">{{ formatKES(b.payout) }}</strong>
              <span class="hchip num" :class="band(b.cashoutAt)">{{ b.cashoutAt.toFixed(2) }}x</span>
            </span>
          </button>
        </template>
      </aside>
    </div>

    <section class="card card-pad how">
      <h2 class="small">{{ $t('How it works') }}</h2>
      <ol class="small muted">
        <li>{{ $t('Place one or two bets before take-off. You can cancel a bet until the round starts.') }}</li>
        <li>The multiplier climbs from 1.00x. Cash out any time to win stake × multiplier (taxes apply), or set an auto cash-out.</li>
        <li>{{ $t('If the round crashes before you cash out, that bet is lost. Auto mode repeats your bet for the number of rounds you choose and stops on any error.') }}</li>
        <li v-if="state?.maxWin || state?.maxRoundPayout">
          <template v-if="state?.maxWin">{{ $t('The most one bet can win is {amount}: it cashes out by itself when it gets there.', { amount: formatKES(state.maxWin) }) }}</template>
          <template v-if="state?.maxRoundPayout"> {{ $t('A round pays out at most {amount} in total: if that is reached, every bet still flying cashes out at that moment.', { amount: formatKES(state.maxRoundPayout) }) }}</template>
        </li>
        <li>{{ $t('Every crash point is fixed before betting opens and can be checked with') }} <button class="linkish" @click="openFair(history[0]?.roundId ?? null)">{{ $t('the fairness check') }}</button>.</li>
      </ol>
    </section>

    <CrashFairness v-model:open="fairOpen" :round-id="fairRound" :current-hash="state?.seedHash" />
  </div>
</template>

<style scoped>
.page-title {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
h1 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.snd {
  margin-left: auto;
}
.snd + .fair-btn {
  margin-left: 0;
}
.fair-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.crash {
  container-type: inline-size;
}
.layout {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
  align-items: start;
}
/* Side-by-side only when the page itself (not the window) has room. */
@container (min-width: 1040px) {
  .layout {
    grid-template-columns: minmax(0, 1fr) 340px;
  }
}
.main {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.history {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  min-height: 26px;
}
.hchip {
  flex: none;
  padding: 3px 10px;
  border-radius: var(--pill);
  border: 0;
  font: inherit;
  font-size: var(--fs-xs);
  font-weight: 800;
  background: var(--surface-2);
  cursor: pointer;
}
.hchip.low {
  color: var(--muted);
}
.hchip.mid {
  color: var(--coral);
  background: var(--coral-soft);
}
.hchip.high {
  color: var(--gold-ink);
  background: var(--gold);
}
.panels {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;
}
.panels.two {
  grid-template-columns: 1fr 1fr;
}
.panels:not(.two) {
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
}
.add {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-style: dashed;
  color: var(--muted);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
  min-height: 80px;
}
.add:hover {
  color: var(--text);
}
.side {
  overflow: hidden;
  max-height: calc(360px + 26px + 10px + 200px);
  display: flex;
  flex-direction: column;
}
.side > * {
  flex: none;
}
.side-head {
  padding: 10px;
  border-bottom: 1px solid var(--border);
}
.side :deep(.seg) {
  width: 100%;
}
.sum {
  display: flex;
  justify-content: space-between;
  padding: 8px 14px;
  background: var(--surface-2);
}
.th,
.tr {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) 1fr 56px 1fr;
  gap: 8px;
  padding: 7px 14px;
  font-size: var(--fs-sm);
  align-items: center;
}
.th span:not(:first-child),
.tr span:not(:first-child) {
  text-align: right;
}
.tr {
  border-bottom: 1px solid var(--border);
}
.tr.won {
  background: color-mix(in srgb, var(--success) 9%, transparent);
}
.tr.won span:nth-child(3),
.tr.won span:nth-child(4) {
  color: var(--success);
  font-weight: 700;
}
.tr.lost {
  color: var(--muted);
}
.pl {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.pn {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tr.lost .pl :deep(.pa) {
  filter: grayscale(0.7);
  opacity: 0.7;
}
.tr.won .pl :deep(.pa) {
  box-shadow: 0 0 0 2px var(--success);
}
.link {
  width: 100%;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.link:hover {
  background: var(--surface-2);
}
.side {
  overflow-y: auto;
}
.sub-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
}
.sub-tabs button {
  border: 1px solid var(--border);
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: var(--fs-xs);
  font-weight: 700;
  padding: 4px 10px;
  border-radius: var(--pill);
  cursor: pointer;
}
.sub-tabs button.on {
  color: var(--text);
  background: var(--surface-2);
}
.sub-tabs span {
  margin-left: auto;
}
.top-row {
  display: grid;
  grid-template-columns: 22px 36px minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  padding: 9px 14px;
}
.rank {
  font-weight: 800;
  color: var(--muted);
}
.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.who .small {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.amt {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
}
.amt .hchip {
  cursor: inherit;
}
.up {
  color: var(--success);
}
.empty {
  padding: 18px 14px;
  color: var(--muted);
}
.how h2 {
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  margin-bottom: 6px;
}
.how ol {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
}
.linkish {
  border: 0;
  background: none;
  padding: 0;
  color: var(--coral);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
@container (max-width: 1039px) {
  .side {
    max-height: 520px;
  }
}
@container (max-width: 640px) {
  .panels.two,
  .panels:not(.two) {
    grid-template-columns: 1fr;
  }
  .add {
    min-height: 48px;
  }
}
</style>
