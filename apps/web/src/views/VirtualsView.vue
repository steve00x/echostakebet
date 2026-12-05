<script setup lang="ts">
// Virtual football: a new round of 8 matches every few minutes. Results are
// sealed (hash shown) before betting and revealed with the seed afterwards.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import OddsButton from '@/components/sports/OddsButton.vue';
import { get, newIdempotencyKey, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';
import { computePayout } from '@shared/money';
import { t } from '@/i18n';
import { sfx } from '@/utils/gameAudio';
import GamesNav from '@/components/games/GamesNav.vue';
import SoundToggles from '@/components/games/SoundToggles.vue';
import WinBurst from '@/components/games/WinBurst.vue';

type Market = '1X2' | 'OU' | 'GG';
interface VMatch {
  id: number; idx: number; home: string; away: string; homeShort: string; awayShort: string;
  odds: { '1X2': Record<'1' | 'X' | '2', number>; OU: Record<'O' | 'U', number>; GG: Record<'Y' | 'N', number> };
  goals: { minute: number; side: 'home' | 'away' }[] | null; homeScore: number | null; awayScore: number | null;
}
interface VRound { id: number; kickoffAt: number; endsAt: number; status: 'open' | 'playing' | 'done'; seedHash: string; serverSeed: string | null; matches: VMatch[] }
interface Overview { enabled: boolean; serverNow: number; roundMs: number; playMs: number; league: string; rounds: VRound[] }
interface VBet {
  id: number; roundId: number; kickoffAt: number; status: string; stake: number; totalOdds: number; potentialWin: number; payout: number;
  selections: { matchId: number; market: Market; pick: string; odds: number; home: string; away: string; score: string | null; won: boolean | null }[];
}

const auth = useAuth();
const ui = useUi();
const data = ref<Overview | null>(null);
const skew = ref(0);
const now = ref(Date.now());
const view = ref<'bet' | 'live' | 'results' | 'mine'>('bet');
const roundId = ref<number | null>(null);
const picks = reactive(new Map<number, { market: Market; pick: string; odds: number; label: string }>());
const stake = ref(50);
const busy = ref(false);
const error = ref<string | null>(null);
const myBets = ref<VBet[]>([]);
const slipOpen = ref(false);

const serverNow = computed(() => now.value + skew.value);
const openRounds = computed(() => (data.value?.rounds ?? []).filter((r) => r.status === 'open' && r.kickoffAt > serverNow.value));
const liveRound = computed(() => (data.value?.rounds ?? []).find((r) => r.status === 'playing' || (r.status === 'open' && r.kickoffAt <= serverNow.value && r.endsAt > serverNow.value)) ?? null);
const results = computed(() => (data.value?.rounds ?? []).filter((r) => r.status === 'done' || (r.endsAt <= serverNow.value && r.matches[0]?.homeScore != null)).reverse());
const round = computed(() => openRounds.value.find((r) => r.id === roundId.value) ?? openRounds.value[0] ?? null);

async function load() {
  try {
    const d = await get<Overview>('/virtuals');
    skew.value = d.serverNow - Date.now();
    data.value = d;
  } catch {
    /* keep showing the last data */
  }
}
/** A bet of yours that just won, celebrated once. */
const celebrate = ref<{ amount: number; mult: number } | null>(null);
let seenMine = false;
async function loadMine() {
  if (!auth.loggedIn) return;
  try {
    const items = (await get<{ items: VBet[] }>('/virtuals/bets')).items;
    const wasOpen = new Set(myBets.value.filter((b) => b.status === 'open').map((b) => b.id));
    const justWon = seenMine ? items.filter((b) => b.status === 'won' && wasOpen.has(b.id)) : [];
    myBets.value = items;
    seenMine = true;
    if (justWon.length) {
      const amount = justWon.reduce((a, b) => a + b.payout, 0);
      celebrate.value = { amount, mult: justWon.length === 1 ? justWon[0]!.totalOdds : 0 };
      sfx.coins();
      sfx.bigWin();
    }
  } catch {
    /* ignore */
  }
}

// Picks belong to one round; when it kicks off, clear them.
watch(round, (r, old) => {
  if (r?.id !== old?.id && old && roundId.value === old.id) {
    if (picks.size) ui.toast(t('That round kicked off. Your picks were cleared; choose from the next round.'));
    picks.clear();
    roundId.value = r?.id ?? null;
  }
});

function toggle(m: VMatch, market: Market, pick: string, odds: number, label: string) {
  if (round.value && roundId.value !== round.value.id) {
    picks.clear();
    roundId.value = round.value.id;
  }
  const cur = picks.get(m.id);
  if (cur && cur.market === market && cur.pick === pick) picks.delete(m.id);
  else picks.set(m.id, { market, pick, odds, label });
}
const isPicked = (m: VMatch, market: Market, pick: string) => picks.get(m.id)?.market === market && picks.get(m.id)?.pick === pick;
function chooseRound(id: number) {
  if (id !== roundId.value) picks.clear();
  roundId.value = id;
}

const totalOdds = computed(() => Math.round([...picks.values()].reduce((a, p) => a * p.odds, 1) * 100) / 100);
const breakdown = computed(() => computePayout(Math.round((stake.value || 0) * 100), totalOdds.value, ui.config.tax, ui.config.stake.maxPayout));

async function place() {
  if (!round.value || !picks.size) return;
  if (!auth.loggedIn) {
    error.value = t('Log in to place a bet.');
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ bet: VBet; balance: number }>('/virtuals/bets', {
      roundId: round.value.id,
      selections: [...picks.entries()].map(([matchId, p]) => ({ matchId, market: p.market, pick: p.pick })),
      stake: stake.value,
      idempotencyKey: newIdempotencyKey(),
    });
    auth.setBalance(r.balance);
    ui.toast(t('Virtual bet #{id} placed', { id: r.bet.id }), 'success');
    sfx.bet();
    picks.clear();
    slipOpen.value = false;
    loadMine();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Could not place the bet');
  } finally {
    busy.value = false;
  }
}

// ---- Live match clock ----
const minute = computed(() => {
  const r = liveRound.value;
  if (!r || !data.value) return 0;
  return Math.max(0, Math.min(90, Math.floor(((serverNow.value - r.kickoffAt) / data.value.playMs) * 90)));
});
const scoreAt = (m: VMatch, min: number) => ({
  h: (m.goals ?? []).filter((g) => g.side === 'home' && g.minute <= min).length,
  a: (m.goals ?? []).filter((g) => g.side === 'away' && g.minute <= min).length,
});
const recentGoal = (m: VMatch, min: number) => (m.goals ?? []).some((g) => g.minute <= min && g.minute > min - 6);
const ticker = computed(() => {
  const r = liveRound.value;
  if (!r) return [];
  return r.matches
    .flatMap((m) => (m.goals ?? []).filter((g) => g.minute <= minute.value).map((g) => ({ minute: g.minute, team: g.side === 'home' ? m.home : m.away, m })))
    .sort((a, b) => b.minute - a.minute)
    .slice(0, 6);
});

// ---- Match sounds and the goal banner ----
const goalFlash = ref<{ id: number; team: string } | null>(null);
let goalTimer: ReturnType<typeof setTimeout> | undefined;
let heardGoals = -1;
let whistledFor = 0;
let fullTimeFor = 0;
watch(
  () => [liveRound.value?.id ?? 0, ticker.value.length, minute.value] as const,
  ([id, goals, min]) => {
    if (!id) return;
    if (whistledFor !== id) {
      whistledFor = id;
      heardGoals = goals;
      if (min < 3) sfx.whistle();
      return;
    }
    if (goals > heardGoals) {
      heardGoals = goals;
      sfx.goal();
      goalFlash.value = { id: Date.now(), team: ticker.value[0]?.team ?? '' };
      clearTimeout(goalTimer);
      goalTimer = setTimeout(() => (goalFlash.value = null), 1800);
    }
    if (min >= 90 && fullTimeFor !== id) {
      fullTimeFor = id;
      sfx.whistle(true);
    }
  },
);

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const kickTime = (ts: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
const PICK_LABEL: Record<Market, Record<string, string>> = {
  '1X2': { '1': 'Home', X: 'Draw', '2': 'Away' },
  OU: { O: 'Over 2.5', U: 'Under 2.5' },
  GG: { Y: 'Both score', N: 'Not both' },
};
const pickName = (market: Market, pick: string) => t(PICK_LABEL[market][pick] ?? pick);

let poll: ReturnType<typeof setInterval>;
let tick: ReturnType<typeof setInterval>;
let lastPhase = '';
onMounted(() => {
  load();
  loadMine();
  poll = setInterval(load, 5000);
  tick = setInterval(() => {
    now.value = Date.now();
    // Refresh straight away when a round kicks off or finishes.
    const phase = `${openRounds.value[0]?.id}:${liveRound.value?.id}`;
    if (lastPhase && phase !== lastPhase) {
      load();
      loadMine();
    }
    lastPhase = phase;
  }, 1000);
});
onBeforeUnmount(() => {
  clearInterval(poll);
  clearInterval(tick);
});
watch(() => auth.loggedIn, loadMine);
watch(view, (v) => v === 'mine' && loadMine());
</script>

<template>
  <div class="page vf">
    <GamesNav />
    <WinBurst fixed :show="!!celebrate" :amount="celebrate?.amount ?? 0" :multiplier="celebrate?.mult || null" :title="$t('Your bet won!')" @done="celebrate = null" />
    <header class="vh">
      <div>
        <span class="eyebrow">{{ data?.league ?? 'EchoStake Virtual League' }}</span>
        <h1><AppIcon name="soccer" :size="26" /> {{ $t('Virtual football') }}</h1>
        <p class="muted small">{{ $t('A new round of 8 matches every 3 minutes, 24/7. Each match plays out in about a minute.') }}</p>
      </div>
      <SoundToggles theme="virtuals" />
      <div v-if="openRounds[0]" class="next card">
        <span class="small muted">{{ $t('Next kick-off') }}</span>
        <strong class="num">{{ clock(openRounds[0].kickoffAt - serverNow) }}</strong>
      </div>
    </header>

    <div v-if="data && !data.enabled" class="alert alert-warn">{{ $t('Virtual football is paused right now. Please check back soon.') }}</div>

    <div class="seg" role="tablist" :aria-label="$t('Virtual football')">
      <button class="seg-btn" :class="{ active: view === 'bet' }" role="tab" :aria-selected="view === 'bet'" @click="view = 'bet'">{{ $t('Bet') }}</button>
      <button class="seg-btn" :class="{ active: view === 'live' }" role="tab" :aria-selected="view === 'live'" @click="view = 'live'">
        <span v-if="liveRound" class="dot" aria-hidden="true" />{{ $t('Live') }}
      </button>
      <button class="seg-btn" :class="{ active: view === 'results' }" role="tab" :aria-selected="view === 'results'" @click="view = 'results'">{{ $t('Results') }}</button>
      <button class="seg-btn" :class="{ active: view === 'mine' }" role="tab" :aria-selected="view === 'mine'" @click="view = 'mine'">{{ $t('My bets') }}</button>
    </div>

    <!-- ---- Betting ---- -->
    <div v-if="view === 'bet'" class="bet-grid">
      <section class="card">
        <div class="rounds">
          <button v-for="r in openRounds" :key="r.id" class="rchip" :class="{ on: round?.id === r.id }" @click="chooseRound(r.id)">
            <strong class="num">{{ kickTime(r.kickoffAt) }}</strong>
            <span class="small num">{{ clock(r.kickoffAt - serverNow) }}</span>
          </button>
        </div>
        <div v-if="!round" class="empty small">{{ $t('Loading the next round…') }}</div>
        <template v-else>
          <div class="mhead small muted"><span>{{ $t('Match') }}</span><span>1 · X · 2</span><span>{{ $t('Goals 2.5') }}</span><span>{{ $t('Both score') }}</span></div>
          <article v-for="m in round.matches" :key="m.id" class="mrow">
            <div class="teams"><strong>{{ m.home }}</strong><span class="muted">{{ m.away }}</span></div>
            <div class="mk three">
              <OddsButton v-for="p in (['1', 'X', '2'] as const)" :key="p" :label="p" :odds="m.odds['1X2'][p]" status="active" :selected="isPicked(m, '1X2', p)" @select="toggle(m, '1X2', p, m.odds['1X2'][p], `${m.home} v ${m.away}`)" />
            </div>
            <div class="mk two">
              <OddsButton :label="$t('Over')" :odds="m.odds.OU.O" status="active" :selected="isPicked(m, 'OU', 'O')" @select="toggle(m, 'OU', 'O', m.odds.OU.O, `${m.home} v ${m.away}`)" />
              <OddsButton :label="$t('Under')" :odds="m.odds.OU.U" status="active" :selected="isPicked(m, 'OU', 'U')" @select="toggle(m, 'OU', 'U', m.odds.OU.U, `${m.home} v ${m.away}`)" />
            </div>
            <div class="mk two">
              <OddsButton :label="$t('Yes')" :odds="m.odds.GG.Y" status="active" :selected="isPicked(m, 'GG', 'Y')" @select="toggle(m, 'GG', 'Y', m.odds.GG.Y, `${m.home} v ${m.away}`)" />
              <OddsButton :label="$t('No')" :odds="m.odds.GG.N" status="active" :selected="isPicked(m, 'GG', 'N')" @select="toggle(m, 'GG', 'N', m.odds.GG.N, `${m.home} v ${m.away}`)" />
            </div>
          </article>
          <p class="fair small muted"><AppIcon name="lock" :size="13" /> {{ $t('Results sealed before betting. Fingerprint:') }} <code>{{ round.seedHash.slice(0, 16) }}…</code></p>
        </template>
      </section>

      <aside class="slip card" :class="{ open: slipOpen }" :aria-label="$t('Virtual betslip')">
        <button class="slip-head" type="button" @click="slipOpen = !slipOpen">
          <strong>{{ $t('Betslip') }}</strong>
          <span v-if="picks.size" class="cnt">{{ picks.size }}</span>
          <span v-if="picks.size" class="num muted small">{{ totalOdds.toFixed(2) }}</span>
          <AppIcon class="chev" name="chevron-down" :size="16" />
        </button>
        <div class="slip-body">
          <div v-if="!picks.size" class="empty small">{{ $t('Tap the odds to add picks. One pick per match; combine up to 8.') }}</div>
          <template v-else>
            <div v-for="[id, p] in picks" :key="id" class="pick">
              <div><strong>{{ pickName(p.market, p.pick) }}</strong><span class="small muted">{{ p.label }}</span></div>
              <span class="num">{{ p.odds.toFixed(2) }}</span>
              <button class="x" type="button" :aria-label="$t('Remove')" @click="picks.delete(id)"><AppIcon name="close" :size="14" /></button>
            </div>
            <div class="field stake">
              <label for="v-stake">{{ $t('Stake (KES)') }}</label>
              <input id="v-stake" v-model.number="stake" class="input" type="number" inputmode="numeric" :min="ui.config.stake.min" :max="ui.config.stake.max" step="1" />
              <div class="quick"><button v-for="q in [20, 50, 100, 500]" :key="q" type="button" class="chip" @click="stake = q">{{ q }}</button></div>
            </div>
            <div class="kv small"><span>{{ $t('Total odds') }}</span><strong class="num">{{ totalOdds.toFixed(2) }}</strong></div>
            <div class="kv small"><span>{{ $t('Excise duty') }}</span><span class="num">{{ formatKES(breakdown.excise) }}</span></div>
            <div class="kv small"><span>{{ $t('Withholding tax if it wins') }}</span><span class="num">{{ formatKES(breakdown.wht) }}</span></div>
            <div class="kv win"><span>{{ $t('Possible win') }}</span><strong class="num up">{{ formatKES(breakdown.payout) }}</strong></div>
            <div v-if="error" class="alert alert-error small">{{ error }}</div>
            <RouterLink v-if="!auth.loggedIn" :to="{ name: 'login', query: { redirect: '/virtuals' } }" class="btn btn-primary btn-block">{{ $t('Log in to bet') }}</RouterLink>
            <button v-else class="btn btn-primary btn-block" :aria-busy="busy" :disabled="busy || !stake || (data ? !data.enabled : true)" @click="place">{{ $t('Place bet {amount}', { amount: formatKES((stake || 0) * 100) }) }}</button>
            <button class="btn btn-ghost btn-sm" type="button" @click="picks.clear()">{{ $t('Clear') }}</button>
          </template>
        </div>
      </aside>
    </div>

    <!-- ---- Live ---- -->
    <section v-else-if="view === 'live'" class="card live">
      <div v-if="!liveRound" class="empty">
        {{ $t('No round is playing right now.') }}
        <span v-if="openRounds[0]">{{ $t('Next kick-off in {t}.', { t: clock(openRounds[0].kickoffAt - serverNow) }) }}</span>
      </div>
      <template v-else>
        <div class="clock">
          <span class="dot" aria-hidden="true" />
          <strong class="num">{{ minute }}'</strong>
          <div class="bar" role="progressbar" :aria-valuenow="minute" aria-valuemin="0" aria-valuemax="90" :aria-label="$t('Match time')"><span :style="{ width: `${(minute / 90) * 100}%` }" /></div>
          <span class="small muted">{{ minute >= 90 ? $t('Full time') : $t('Round at {time}', { time: kickTime(liveRound.kickoffAt) }) }}</span>
        </div>
        <Transition name="goal">
          <div v-if="goalFlash" :key="goalFlash.id" class="goal-banner" role="status">{{ $t('GOAL!') }} <span>{{ goalFlash.team }}</span></div>
        </Transition>
        <div class="lgrid">
          <div v-for="m in liveRound.matches" :key="m.id" class="lm" :class="{ goal: recentGoal(m, minute) }">
            <span class="t">{{ m.home }}</span>
            <strong :key="`${scoreAt(m, minute).h}-${scoreAt(m, minute).a}`" class="sc num bump">{{ scoreAt(m, minute).h }} - {{ scoreAt(m, minute).a }}</strong>
            <span class="t r">{{ m.away }}</span>
          </div>
        </div>
        <div v-if="ticker.length" class="ticker" aria-live="polite">
          <span v-for="(g, i) in ticker" :key="i" class="small"><strong class="num">{{ g.minute }}'</strong> <AppIcon name="soccer" :size="13" class="ei" /> {{ $t('Goal: {team}', { team: g.team }) }}</span>
        </div>
      </template>
    </section>

    <!-- ---- Results ---- -->
    <section v-else-if="view === 'results'" class="res">
      <div v-if="!results.length" class="card empty">{{ $t('No results yet.') }}</div>
      <article v-for="r in results" :key="r.id" class="card">
        <div class="rh"><strong>{{ $t('Round at {time}', { time: kickTime(r.kickoffAt) }) }}</strong><span class="small muted">#{{ r.id }}</span></div>
        <div v-for="m in r.matches" :key="m.id" class="rr">
          <span class="t">{{ m.home }}</span><strong class="sc num">{{ m.homeScore }} - {{ m.awayScore }}</strong><span class="t r">{{ m.away }}</span>
        </div>
        <details v-if="r.serverSeed" class="small fairbox">
          <summary>{{ $t('Check this round') }}</summary>
          <p class="muted">{{ $t('Before betting we showed this fingerprint (SHA-256 of the seed):') }}</p>
          <code>{{ r.seedHash }}</code>
          <p class="muted">{{ $t('The seed, revealed now. Its SHA-256 must equal the fingerprint, and every score is calculated from it:') }}</p>
          <code>{{ r.serverSeed }}</code>
        </details>
      </article>
    </section>

    <!-- ---- My bets ---- -->
    <section v-else class="res">
      <div v-if="!auth.loggedIn" class="card empty">{{ $t('Log in to see your bets.') }}</div>
      <div v-else-if="!myBets.length" class="card empty">{{ $t('No virtual bets yet.') }}</div>
      <article v-for="b in myBets" :key="b.id" class="card mybet">
        <div class="rh">
          <strong>#{{ b.id }} · {{ $t('Round at {time}', { time: kickTime(b.kickoffAt) }) }}</strong>
          <span class="status-pill" :class="b.status === 'won' ? 'completed' : b.status === 'lost' ? 'failed' : 'pending'">{{ b.status === 'open' ? $t('Open') : b.status === 'won' ? $t('Won') : $t('Lost') }}</span>
        </div>
        <div v-for="s in b.selections" :key="s.matchId" class="rr sel" :class="{ w: s.won === true, l: s.won === false }">
          <span class="t">{{ s.home }} v {{ s.away }}<span class="small muted"> · {{ pickName(s.market, s.pick) }} @ {{ s.odds.toFixed(2) }}</span></span>
          <strong class="num">{{ s.score ?? '–' }}</strong>
        </div>
        <div class="kv small"><span>{{ $t('Stake {s} · odds {o}', { s: formatKES(b.stake), o: b.totalOdds.toFixed(2) }) }}</span><strong class="num" :class="{ up: b.status === 'won' }">{{ b.status === 'won' ? formatKES(b.payout) : formatKES(b.potentialWin) }}</strong></div>
      </article>
    </section>

    <p class="small muted foot">{{ $t('Virtual football is a game of chance with fictional teams. 18+ only. Taxes apply as on all bets.') }}</p>
  </div>
</template>

<style scoped>
.vf {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.vh {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.vh h1 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 4px;
}
.vh h1 :deep(svg) {
  color: var(--coral);
}
.vh p {
  margin: 0;
}
.next {
  padding: 10px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.next strong {
  font-size: var(--fs-xl);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
  display: inline-block;
  margin-right: 6px;
  animation: pulse 1.4s infinite;
}
@keyframes pulse {
  50% { opacity: 0.35; }
}
.bet-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 14px;
  align-items: start;
}
.rounds {
  display: flex;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
}
.rchip {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 8px 16px;
  border-radius: var(--r);
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  min-width: 84px;
}
.rchip.on {
  border-color: var(--coral);
  background: var(--coral-soft);
}
.mhead,
.mrow {
  display: grid;
  grid-template-columns: minmax(130px, 1.2fr) minmax(150px, 1.4fr) minmax(100px, 1fr) minmax(100px, 1fr);
  gap: 8px;
  align-items: center;
  padding: 8px 12px;
}
.mhead {
  border-bottom: 1px solid var(--border);
}
.mrow {
  border-bottom: 1px solid var(--border);
}
.teams {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}
.teams > * {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mk {
  display: grid;
  gap: 4px;
}
.mk.three {
  grid-template-columns: repeat(3, 1fr);
}
.mk.two {
  grid-template-columns: repeat(2, 1fr);
}
.fair {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  margin: 0;
  flex-wrap: wrap;
}
.slip {
  position: sticky;
  top: calc(var(--topbar-h) + 12px);
}
.slip-head {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border: 0;
  background: none;
  color: var(--text);
  border-bottom: 1px solid var(--border);
  text-align: left;
}
.slip-head .chev {
  margin-left: auto;
  display: none;
}
.cnt {
  min-width: 22px;
  height: 22px;
  padding: 0 6px;
  border-radius: var(--pill);
  background: var(--coral);
  color: var(--coral-ink);
  font-size: var(--fs-xs);
  font-weight: 800;
  display: inline-grid;
  place-items: center;
}
.slip-body {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pick {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
}
.pick > div {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.pick .small {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.x {
  border: 0;
  background: none;
  color: var(--muted);
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
}
.stake {
  margin: 4px 0 0;
}
.quick {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}
.chip {
  flex: 1;
  justify-content: center;
  text-align: center;
  border: 1px solid var(--border);
  background: none;
  color: var(--text);
  border-radius: var(--pill);
  padding: 5px 0;
  font-weight: 700;
  font-size: var(--fs-sm);
}
.kv {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.kv.win {
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.live {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.clock {
  display: flex;
  align-items: center;
  gap: 10px;
}
.clock strong {
  font-size: var(--fs-xl);
  min-width: 44px;
}
.bar {
  flex: 1;
  height: 6px;
  border-radius: 3px;
  background: var(--surface-3);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--coral);
  transition: width 1s linear;
}
.lgrid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.lm,
.rr {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 10px;
  align-items: center;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
}
.lm.goal {
  outline: 2px solid var(--coral);
  background: var(--coral-soft);
}
.t {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
}
.t.r {
  text-align: right;
}
.sc {
  font-size: var(--fs-lg);
}
.ticker {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
}
.res {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.res > .card:not(.empty) {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rh {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.rr {
  background: transparent;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  padding: 6px 2px;
}
.rr.sel {
  grid-template-columns: 1fr auto;
}
.rr.sel.w strong {
  color: var(--success);
}
.rr.sel.l strong {
  color: var(--danger);
}
.fairbox code {
  display: block;
  word-break: break-all;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
}
.foot {
  text-align: center;
  margin: 0;
}
@media (max-width: 1100px) {
  .bet-grid {
    grid-template-columns: 1fr;
  }
  /* Phones: the slip docks to the bottom above the nav and opens upwards. */
  .slip {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(var(--bottom-nav-h) + env(safe-area-inset-bottom, 0px));
    top: auto;
    z-index: 30;
    border-radius: var(--r-lg) var(--r-lg) 0 0;
    max-height: 70vh;
    display: flex;
    flex-direction: column;
    box-shadow: var(--shadow);
  }
  .slip-head .chev {
    display: block;
    transform: rotate(180deg);
    transition: transform 0.2s;
  }
  .slip.open .slip-head .chev {
    transform: none;
  }
  .slip-body {
    display: none;
    overflow-y: auto;
  }
  .slip.open .slip-body {
    display: flex;
  }
  .vf {
    padding-bottom: 64px;
  }
}
@media (max-width: 700px) {
  .mhead {
    display: none;
  }
  .mrow {
    grid-template-columns: 1fr 1fr;
  }
  .teams {
    grid-column: 1 / -1;
    flex-direction: row;
    gap: 6px;
  }
  .teams .muted::before {
    content: 'v ';
  }
  .mk.three {
    grid-column: 1 / -1;
  }
  .lgrid {
    grid-template-columns: 1fr;
  }
}
.live {
  position: relative;
}
.goal-banner {
  position: absolute;
  left: 50%;
  top: 46px;
  z-index: 3;
  transform: translateX(-50%);
  padding: 10px 22px;
  border-radius: var(--pill);
  background: linear-gradient(135deg, #ff7a45, #ff3d6e);
  color: #fff;
  font-family: var(--display);
  font-size: 26px;
  font-weight: 800;
  letter-spacing: 0.04em;
  box-shadow: 0 10px 30px rgb(255 61 110 / 0.45);
  white-space: nowrap;
  pointer-events: none;
}
.goal-banner span {
  font-family: var(--font);
  font-size: var(--fs-md);
  font-weight: 700;
  letter-spacing: 0;
  margin-left: 6px;
  opacity: 0.9;
}
.goal-enter-active {
  transition: transform 0.4s var(--ease), opacity 0.3s;
}
.goal-leave-active {
  transition: opacity 0.5s;
}
.goal-enter-from {
  transform: translateX(-50%) scale(0.4);
  opacity: 0;
}
.goal-leave-to {
  opacity: 0;
}
.bump {
  animation: bump 0.5s var(--ease);
}
@keyframes bump {
  0% { transform: scale(1.5); color: var(--coral); }
  100% { transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .bump {
    animation: none;
  }
}
</style>
