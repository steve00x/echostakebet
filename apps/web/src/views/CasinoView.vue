<script setup lang="ts">
// Original casino games: Dice, Number Roll, Mines and Spin & Win, provably fair.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import CasinoFairness from '@/components/casino/CasinoFairness.vue';
import { ApiError, get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';
import { computePayout } from '@shared/money';
import { CASINO_LIMITS, WHEEL_SEGMENTS, diceMultiplier, minesMultiplier, twoDiceMultiplier, wheelSegments, type TwoDiceBet, type WheelRisk } from '@shared/casino';
import SpinWheel from '@/components/games/SpinWheel.vue';
import WinBurst from '@/components/games/WinBurst.vue';
import DiceCube from '@/components/games/DiceCube.vue';
import { t } from '@/i18n';
import { sfx } from '@/utils/gameAudio';
import GamesNav from '@/components/games/GamesNav.vue';
import SoundToggles from '@/components/games/SoundToggles.vue';

interface Fair { serverHash: string; clientSeed: string; nonce: number; serverSeed: string | null }
interface Round {
  id: number; game: 'dice' | 'mines' | 'twodice' | 'wheel'; stake: number; status: string; multiplier: number; payout: number; createdAt: number; fairness: Fair;
  dice?: { target: number; over: boolean; roll: number; chance: number; payoutMultiplier: number };
  twoDice?: { bet: TwoDiceBet; sum: number | null; dice: [number, number]; payoutMultiplier: number };
  mines?: { count: number; revealed: number[]; hit: number | null; mines: number[] | null; current: number; next: number | null };
  wheel?: { risk: WheelRisk; segment: number; segments: number[] };
}

const auth = useAuth();
const ui = useUi();
const route = useRoute();
const router = useRouter();
// 'dice' = two real dice; 'roll' = the 0-100 number game; 'mines'; 'wheel' = Spin & Win.
type GameKey = 'dice' | 'roll' | 'mines' | 'wheel';
const pick = (g: unknown): GameKey => (g === 'mines' || g === 'roll' || g === 'wheel' ? g : 'dice');
const game = ref<GameKey>(pick(route.query.game));
watch(() => route.query.game, (g) => (game.value = pick(g)));
watch(game, (g) => router.replace({ query: { game: g } }));
const edge = 0.03; // shown estimate; the server applies the configured edge
const stake = ref(20);
const busy = ref(false);
const error = ref<string | null>(null);
const history = ref<Round[]>([]);
const fairOpen = ref(false);
/** The win celebration over the board. */
const celebrate = ref<{ amount: number; mult: number } | null>(null);
function cheer(r: Round) {
  if (r.status === 'won' && r.payout > 0) celebrate.value = { amount: r.payout, mult: r.multiplier };
}

const tax = computed(() => ui.config.tax);
const net = (mult: number) => computePayout(Math.round((stake.value || 0) * 100), mult, tax.value, ui.config.stake.maxPayout).payout;

function fail(e: unknown) {
  error.value = e instanceof ApiError || e instanceof Error ? e.message : t('Something went wrong');
}
async function loadHistory() {
  if (!auth.loggedIn) return;
  try {
    history.value = (await get<{ items: Round[] }>('/casino/history')).items;
  } catch {
    /* ignore */
  }
}

// ---- Dice ----
const target = ref(50);
const over = ref(false);
const chance = computed(() => (over.value ? 100 - target.value : target.value));
const diceMult = computed(() => diceMultiplier(target.value, over.value, edge));
const chanceOk = computed(() => chance.value >= CASINO_LIMITS.minChance && chance.value <= CASINO_LIMITS.maxChance);
const lastDice = ref<Round | null>(null);
const rolling = ref(false);
// While rolling, the display spins through random numbers.
const spin = ref('50.00');
let spinTimer: ReturnType<typeof setInterval> | undefined;

async function roll() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: '/casino' } });
  busy.value = true;
  error.value = null;
  rolling.value = true;
  sfx.roll();
  clearInterval(spinTimer);
  spinTimer = setInterval(() => (spin.value = (Math.random() * 100).toFixed(2)), 45);
  try {
    const r = await post<{ round: Round; balance: number }>('/casino/dice', { stake: stake.value, target: target.value, over: over.value });
    await new Promise((res) => setTimeout(res, 420)); // a short roll so the result can be seen landing
    lastDice.value = r.round;
    cheer(r.round);
    if (r.round.status === 'won') (r.round.multiplier >= 5 ? sfx.bigWin : sfx.win)();
    else sfx.lose();
    auth.setBalance(r.balance);
    history.value = [r.round, ...history.value].slice(0, 30);
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
    rolling.value = false;
    clearInterval(spinTimer);
  }
}

// ---- Two dice ----
const tdBet = ref<TwoDiceBet>('over');
const tdSum = ref(7);
const tdOptions = computed(() => [
  { bet: 'under' as const, label: t('Under 7'), hint: '2 – 6' },
  { bet: 'seven' as const, label: t('Exactly 7'), hint: '7' },
  { bet: 'over' as const, label: t('Over 7'), hint: '8 – 12' },
  { bet: 'doubles' as const, label: t('Doubles'), hint: '1-1 … 6-6' },
].map((o) => ({ ...o, mult: twoDiceMultiplier(o.bet, edge) })));
const tdMult = computed(() => twoDiceMultiplier(tdBet.value, edge, tdSum.value));
const lastTwo = ref<Round | null>(null);
const tdRolling = ref(false);
const tdFaces = ref<[number, number]>([5, 2]);
async function rollTwo() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: '/casino?game=dice' } });
  busy.value = true;
  error.value = null;
  tdRolling.value = true;
  sfx.roll();
  try {
    const r = await post<{ round: Round; balance: number }>('/casino/twodice', { stake: stake.value, bet: tdBet.value, ...(tdBet.value === 'sum' ? { sum: tdSum.value } : {}) });
    await new Promise((res) => setTimeout(res, 650)); // let the dice tumble
    tdFaces.value = r.round.twoDice!.dice;
    tdRolling.value = false;
    await new Promise((res) => setTimeout(res, 700)); // and land before the result shows
    lastTwo.value = r.round;
    cheer(r.round);
    auth.setBalance(r.balance);
    history.value = [r.round, ...history.value].slice(0, 30);
    if (r.round.status === 'won') (r.round.multiplier >= 5 ? sfx.bigWin : sfx.win)();
    else sfx.lose();
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
    tdRolling.value = false;
  }
}
const gameName = (g: Round['game']) => (g === 'twodice' ? t('Dice') : g === 'dice' ? t('Number Roll') : g === 'wheel' ? t('Spin & Win') : t('Mines'));
const riskName = (r: WheelRisk) => (r === 'low' ? t('Low risk') : r === 'medium' ? t('Medium risk') : t('High risk'));

// ---- Spin & Win ----
const risk = ref<WheelRisk>('medium');
const wheelSegs = computed(() => wheelSegments(risk.value, edge));
/** Each prize on the wheel and its chance (segments are equally likely). */
const prizes = computed(() => {
  const counts = new Map<number, number>();
  for (const m of wheelSegs.value) counts.set(m, (counts.get(m) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[0] - a[0]).map(([m, n]) => ({ m, chance: (n / WHEEL_SEGMENTS) * 100 }));
});
const winChance = computed(() => prizes.value.filter((p) => p.m > 0).reduce((a, p) => a + p.chance, 0));
const wheelRef = ref<InstanceType<typeof SpinWheel> | null>(null);
const lastWheel = ref<Round | null>(null);
const wheelSpinning = ref(false);
async function spinWheel() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: '/casino?game=wheel' } });
  busy.value = true;
  error.value = null;
  celebrate.value = null;
  lastWheel.value = null;
  try {
    const r = await post<{ round: Round; balance: number }>('/casino/wheel', { stake: stake.value, risk: risk.value });
    sfx.bet();
    // The stake leaves now; a win lands when the wheel stops.
    auth.setBalance(r.balance - (r.round.status === 'won' ? r.round.payout : 0));
    wheelSpinning.value = true;
    await wheelRef.value?.spinTo(r.round.wheel!.segment);
    wheelSpinning.value = false;
    lastWheel.value = r.round;
    auth.setBalance(r.balance);
    history.value = [r.round, ...history.value].slice(0, 30);
    if (r.round.status === 'won') {
      cheer(r.round);
      sfx.coins();
      (r.round.multiplier >= 4 ? sfx.bigWin : sfx.win)();
    } else sfx.lose();
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
    wheelSpinning.value = false;
  }
}
const betName = (r: Round) => {
  const b = r.twoDice!;
  const name = b.bet === 'sum' ? t('Total {n}', { n: b.sum ?? 0 }) : (tdOptions.value.find((o) => o.bet === b.bet)?.label ?? b.bet);
  return `${name} · ${b.dice[0]} + ${b.dice[1]} = ${b.dice[0] + b.dice[1]}`;
};

// ---- Mines ----
const mineCount = ref(3);
const mines = ref<Round | null>(null);
const active = computed(() => mines.value?.status === 'active');
const boardShake = ref(false);

async function loadMines() {
  if (!auth.loggedIn) return;
  try {
    const r = (await get<{ round: Round | null }>('/casino/mines')).round;
    if (r) mines.value = r;
  } catch {
    /* ignore */
  }
}
async function startMines() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: '/casino?game=mines' } });
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ round: Round; balance: number }>('/casino/mines/start', { stake: stake.value, mines: mineCount.value });
    mines.value = r.round;
    sfx.bet();
    auth.setBalance(r.balance);
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
async function reveal(tile: number) {
  if (!active.value || busy.value || tileState(tile) !== 'hidden') return;
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ round: Round; balance: number }>('/casino/mines/reveal', { tile });
    mines.value = r.round;
    if (r.round.status === 'lost') {
      sfx.bomb();
      boardShake.value = true;
      setTimeout(() => (boardShake.value = false), 520);
    } else if (r.round.status === 'won') {
      cheer(r.round);
      sfx.coins();
      sfx.bigWin();
    } else sfx.gem(r.round.mines!.revealed.length);
    auth.setBalance(r.balance);
    if (r.round.status !== 'active') history.value = [r.round, ...history.value].slice(0, 30);
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
async function cashout() {
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ round: Round; balance: number }>('/casino/mines/cashout');
    mines.value = r.round;
    cheer(r.round);
    sfx.coins();
    sfx.win();
    auth.setBalance(r.balance);
    history.value = [r.round, ...history.value].slice(0, 30);
    ui.toast(t('Cashed out {amount}', { amount: formatKES(r.round.payout) }), 'success');
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
type Tile = 'hidden' | 'gem' | 'mine' | 'hit' | 'gem-dim';
function tileState(i: number): Tile {
  const m = mines.value?.mines;
  if (!m) return 'hidden';
  if (m.revealed.includes(i)) return 'gem';
  if (m.hit === i) return 'hit';
  if (m.mines?.includes(i)) return 'mine';
  return m.mines ? 'gem-dim' : 'hidden';
}
const nextMult = computed(() => (active.value ? mines.value!.mines!.next : minesMultiplier(1, mineCount.value, edge)));

onMounted(() => {
  loadHistory();
  loadMines();
});
watch(() => auth.loggedIn, () => {
  loadHistory();
  loadMines();
});
const timeOf = (ts: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
</script>

<template>
  <div class="page casino">
    <GamesNav />
    <header class="ch">
      <div>
        <span class="eyebrow">{{ $t('EchoStake originals') }}</span>
        <h1><AppIcon name="cards" :size="26" /> {{ $t('Casino') }}</h1>
        <p class="muted small">{{ $t('Simple, provably fair games. Every result can be checked.') }}</p>
      </div>
      <div class="tools">
        <SoundToggles theme="casino" />
        <button class="btn btn-ghost btn-sm" type="button" @click="fairOpen = true"><AppIcon name="shield" :size="16" /> {{ $t('Fairness') }}</button>
      </div>
    </header>

    <div v-if="ui.config.features.casino === false" class="alert alert-warn">{{ $t('Casino games are paused right now. Please check back soon.') }}</div>

    <div class="seg" role="tablist" :aria-label="$t('Casino games')">
      <button class="seg-btn" :class="{ active: game === 'dice' }" role="tab" :aria-selected="game === 'dice'" @click="game = 'dice'"><AppIcon name="dice" :size="16" /> {{ $t('Dice') }}</button>
      <button class="seg-btn" :class="{ active: game === 'roll' }" role="tab" :aria-selected="game === 'roll'" @click="game = 'roll'"><AppIcon name="chart" :size="16" /> {{ $t('Number Roll') }}</button>
      <button class="seg-btn" :class="{ active: game === 'mines' }" role="tab" :aria-selected="game === 'mines'" @click="game = 'mines'"><AppIcon name="gem" :size="16" /> {{ $t('Mines') }}</button>
      <button class="seg-btn" :class="{ active: game === 'wheel' }" role="tab" :aria-selected="game === 'wheel'" @click="game = 'wheel'"><AppIcon name="refresh" :size="16" /> {{ $t('Spin & Win') }}</button>
    </div>

    <div class="board-grid">
      <!-- Controls -->
      <section class="card card-pad ctl">
        <div class="field">
          <label for="c-stake">{{ $t('Stake (KES)') }}</label>
          <input id="c-stake" v-model.number="stake" class="input" type="number" inputmode="numeric" :min="CASINO_LIMITS.minStakeKes" :max="CASINO_LIMITS.maxStakeKes" step="1" :disabled="active" />
          <div class="quick">
            <button v-for="q in [10, 20, 50, 100]" :key="q" type="button" class="chip" :disabled="active" @click="stake = q">{{ q }}</button>
            <button type="button" class="chip" :disabled="active" @click="stake = Math.max(CASINO_LIMITS.minStakeKes, Math.floor((stake || 0) / 2))">½</button>
            <button type="button" class="chip" :disabled="active" @click="stake = Math.min(CASINO_LIMITS.maxStakeKes, (stake || 0) * 2)">2×</button>
          </div>
        </div>

        <template v-if="game === 'dice'">
          <div class="bets" role="radiogroup" :aria-label="$t('Your bet')">
            <button v-for="o in tdOptions" :key="o.bet" type="button" class="bet" :class="{ on: tdBet === o.bet }" role="radio" :aria-checked="tdBet === o.bet" @click="tdBet = o.bet">
              <strong>{{ o.label }}</strong><span class="small muted">{{ o.hint }}</span><span class="num mult">{{ o.mult.toFixed(2) }}x</span>
            </button>
            <button type="button" class="bet wide" :class="{ on: tdBet === 'sum' }" role="radio" :aria-checked="tdBet === 'sum'" @click="tdBet = 'sum'">
              <strong>{{ $t('Exact total') }}</strong>
              <span class="sums">
                <span v-for="n in 11" :key="n" class="sum num" :class="{ on: tdBet === 'sum' && tdSum === n + 1 }" @click.stop="tdBet = 'sum'; tdSum = n + 1">{{ n + 1 }}</span>
              </span>
              <span class="num mult">{{ twoDiceMultiplier('sum', edge, tdSum).toFixed(2) }}x</span>
            </button>
          </div>
          <div class="facts">
            <div><span class="small muted">{{ $t('Your bet') }}</span><strong>{{ tdBet === 'sum' ? $t('Total {n}', { n: tdSum }) : tdOptions.find((o) => o.bet === tdBet)?.label }}</strong></div>
            <div><span class="small muted">{{ $t('Multiplier') }}</span><strong class="num">{{ tdMult.toFixed(2) }}x</strong></div>
            <div><span class="small muted">{{ $t('Win after tax') }}</span><strong class="num up">{{ formatKES(net(tdMult)) }}</strong></div>
          </div>
          <div v-if="error" class="alert alert-error small">{{ error }}</div>
          <button class="btn btn-primary btn-block big" :aria-busy="busy" :disabled="busy || !stake" @click="rollTwo">{{ auth.loggedIn ? $t('Roll the dice') : $t('Log in to play') }}</button>
        </template>

        <template v-else-if="game === 'roll'">
          <div class="seg small-seg" role="group" :aria-label="$t('Roll direction')">
            <button class="seg-btn" :class="{ active: !over }" :aria-pressed="!over" @click="over = false">{{ $t('Roll under') }}</button>
            <button class="seg-btn" :class="{ active: over }" :aria-pressed="over" @click="over = true">{{ $t('Roll over') }}</button>
          </div>
          <div class="field">
            <label for="c-target">{{ over ? $t('Win if the roll is over {n}', { n: target.toFixed(2) }) : $t('Win if the roll is under {n}', { n: target.toFixed(2) }) }}</label>
            <input id="c-target" v-model.number="target" class="range" type="range" min="1" max="99" step="0.5" />
          </div>
          <div class="facts">
            <div><span class="small muted">{{ $t('Win chance') }}</span><strong class="num" :class="{ bad: !chanceOk }">{{ chance.toFixed(2) }}%</strong></div>
            <div><span class="small muted">{{ $t('Multiplier') }}</span><strong class="num">{{ diceMult.toFixed(4) }}x</strong></div>
            <div><span class="small muted">{{ $t('Win after tax') }}</span><strong class="num up">{{ formatKES(net(diceMult)) }}</strong></div>
          </div>
          <p v-if="!chanceOk" class="field-error">{{ $t('Win chance must be between {a}% and {b}%.', { a: CASINO_LIMITS.minChance, b: CASINO_LIMITS.maxChance }) }}</p>
          <div v-if="error" class="alert alert-error small">{{ error }}</div>
          <button class="btn btn-primary btn-block big" :aria-busy="busy" :disabled="busy || !stake || !chanceOk" @click="roll">{{ auth.loggedIn ? $t('Roll') : $t('Log in to play') }}</button>
        </template>

        <template v-else-if="game === 'wheel'">
          <div class="seg small-seg" role="radiogroup" :aria-label="$t('Risk')">
            <button v-for="k in (['low', 'medium', 'high'] as const)" :key="k" class="seg-btn" :class="{ active: risk === k }" role="radio" :aria-checked="risk === k" :disabled="busy" @click="risk = k">{{ riskName(k) }}</button>
          </div>
          <ul class="prizes">
            <li v-for="p in prizes" :key="p.m" :class="{ zero: p.m <= 0 }">
              <strong class="num">{{ p.m > 0 ? `${p.m.toFixed(2)}x` : $t('No win') }}</strong>
              <span class="bar"><span :style="{ width: `${p.chance}%` }" /></span>
              <span class="num small muted">{{ p.chance }}%</span>
            </li>
          </ul>
          <div class="facts">
            <div><span class="small muted">{{ $t('Top prize') }}</span><strong class="num">{{ prizes[0]!.m.toFixed(2) }}x</strong></div>
            <div><span class="small muted">{{ $t('Win chance') }}</span><strong class="num">{{ winChance }}%</strong></div>
            <div><span class="small muted">{{ $t('Top win after tax') }}</span><strong class="num up">{{ formatKES(net(prizes[0]!.m)) }}</strong></div>
          </div>
          <div v-if="error" class="alert alert-error small">{{ error }}</div>
          <button class="btn btn-primary btn-block big" :aria-busy="busy" :disabled="busy || !stake" @click="spinWheel">{{ auth.loggedIn ? (wheelSpinning ? $t('Spinning…') : $t('Spin')) : $t('Log in to play') }}</button>
          <p class="small muted">{{ $t('Every segment is equally likely. The wheel shows exactly what you can win and how often.') }}</p>
        </template>

        <template v-else>
          <div class="field">
            <label for="c-mines">{{ $t('Mines: {n}', { n: mineCount }) }}</label>
            <input id="c-mines" v-model.number="mineCount" class="range" type="range" :min="CASINO_LIMITS.minMines" :max="CASINO_LIMITS.maxMines" step="1" :disabled="active" />
          </div>
          <div class="facts">
            <div><span class="small muted">{{ $t('Now') }}</span><strong class="num">{{ active ? `${mines!.mines!.current.toFixed(4)}x` : '—' }}</strong></div>
            <div><span class="small muted">{{ $t('Next tile') }}</span><strong class="num">{{ nextMult ? `${nextMult.toFixed(4)}x` : '—' }}</strong></div>
            <div><span class="small muted">{{ $t('Cash out now') }}</span><strong class="num up">{{ active && mines!.mines!.revealed.length ? formatKES(computePayout(mines!.stake, mines!.mines!.current, tax, ui.config.stake.maxPayout).payout) : '—' }}</strong></div>
          </div>
          <div v-if="error" class="alert alert-error small">{{ error }}</div>
          <button v-if="!active" class="btn btn-primary btn-block big" :aria-busy="busy" :disabled="busy || !stake" @click="startMines">{{ auth.loggedIn ? $t('Start game') : $t('Log in to play') }}</button>
          <button v-else class="btn btn-primary btn-block big" :aria-busy="busy" :disabled="busy || !mines!.mines!.revealed.length" @click="cashout">{{ $t('Cash out') }}</button>
          <p class="small muted">{{ $t('Open tiles to raise the multiplier. Hit a mine and the stake is lost. Cash out any time after the first tile.') }}</p>
        </template>
      </section>

      <!-- Game board -->
      <section class="card stage" :class="{ busy: busy || tdRolling || rolling || wheelSpinning }">
        <WinBurst :show="!!celebrate" :amount="celebrate?.amount ?? 0" :multiplier="celebrate?.mult" @done="celebrate = null" />
        <template v-if="game === 'dice'">
          <div class="two-stage">
            <div class="table" :class="{ shaking: tdRolling }">
              <DiceCube :value="tdFaces[0]" :rolling="tdRolling" :size="96" />
              <DiceCube :value="tdFaces[1]" :rolling="tdRolling" :size="96" tone="red" />
            </div>
            <div class="total" :class="lastTwo && !tdRolling ? lastTwo.status : ''">
              <span class="small muted">{{ $t('Total') }}</span>
              <strong class="num">{{ tdRolling ? '…' : tdFaces[0] + tdFaces[1] }}</strong>
            </div>
            <p v-if="lastTwo && !tdRolling && !busy" class="result" :class="lastTwo.status" role="status">
              {{ lastTwo.status === 'won' ? $t('You won {amount}', { amount: formatKES(lastTwo.payout) }) : $t('No win this time') }}
            </p>
          </div>
        </template>
        <template v-else-if="game === 'roll'">
          <div class="dice-stage">
            <div class="roll num" :class="{ win: lastDice?.status === 'won', lose: lastDice?.status === 'lost', rolling }">{{ rolling ? spin : lastDice ? lastDice.dice!.roll.toFixed(2) : '50.00' }}</div>
            <div class="track" aria-hidden="true">
              <span class="zone" :style="over ? { left: `${target}%`, right: '0' } : { left: '0', width: `${target}%` }" />
              <span class="tgt" :style="{ left: `${target}%` }" />
              <span v-if="lastDice && !rolling" class="mark" :class="lastDice.status" :style="{ left: `${lastDice.dice!.roll}%` }" />
            </div>
            <div class="scale small muted"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
            <p v-if="lastDice && !rolling" class="result" :class="lastDice.status" role="status">
              {{ lastDice.status === 'won' ? $t('You won {amount}', { amount: formatKES(lastDice.payout) }) : $t('No win this time') }}
            </p>
          </div>
        </template>
        <template v-else-if="game === 'wheel'">
          <div class="wheel-stage">
            <SpinWheel ref="wheelRef" :segments="wheelSegs" />
            <p v-if="lastWheel && !wheelSpinning" class="result" :class="lastWheel.status" role="status">
              {{ lastWheel.status === 'won' ? $t('You won {amount}', { amount: formatKES(lastWheel.payout) }) : $t('No win this time') }}
            </p>
          </div>
        </template>
        <template v-else>
          <div class="mines-grid" :class="{ shake: boardShake }" role="grid" :aria-label="$t('Mines board')">
            <button
              v-for="i in 25"
              :key="i - 1"
              class="tile"
              :class="tileState(i - 1)"
              :disabled="!active || busy || tileState(i - 1) !== 'hidden'"
              :aria-label="tileState(i - 1) === 'hidden' ? $t('Tile {n}', { n: i }) : tileState(i - 1)"
              @click="reveal(i - 1)"
            >
              <AppIcon v-if="tileState(i - 1).startsWith('gem')" name="gem" :size="26" />
              <AppIcon v-else-if="tileState(i - 1) === 'mine' || tileState(i - 1) === 'hit'" name="bomb" :size="26" />
            </button>
          </div>
          <p v-if="mines && !active" class="result" :class="mines.status" role="status">
            {{ mines.status === 'won' ? $t('Cashed out at {m}x: {amount}', { m: mines.multiplier.toFixed(4), amount: formatKES(mines.payout) }) : $t('Boom! That was a mine.') }}
          </p>
        </template>
      </section>
    </div>

    <section class="card">
      <div class="hh"><h2>{{ $t('My recent games') }}</h2></div>
      <div v-if="!auth.loggedIn" class="empty small">{{ $t('Log in to see your games.') }}</div>
      <div v-else-if="!history.length" class="empty small">{{ $t('No games yet.') }}</div>
      <div v-for="h in history" :key="h.id" class="hrow">
        <span class="muted small">{{ timeOf(h.createdAt) }}</span>
        <span><AppIcon :name="h.game === 'mines' ? 'gem' : h.game === 'dice' ? 'chart' : h.game === 'wheel' ? 'refresh' : 'dice'" :size="14" /> {{ gameName(h.game) }} #{{ h.id }}</span>
        <span class="small muted">{{ h.game === 'wheel' ? `${riskName(h.wheel!.risk)} · ${h.multiplier.toFixed(2)}x` : h.game === 'twodice' ? betName(h) : h.game === 'dice' ? `${h.dice!.over ? '>' : '<'} ${h.dice!.target} · ${h.dice!.roll.toFixed(2)}` : $t('{n} mines · {k} tiles', { n: h.mines!.count, k: h.mines!.revealed.length }) }}</span>
        <span class="num">{{ formatKES(h.stake) }}</span>
        <strong class="num" :class="h.status === 'won' ? 'up' : 'down'">{{ h.status === 'won' ? `+${formatKES(h.payout)}` : $t('Lost') }}</strong>
      </div>
    </section>

    <p class="small muted foot">{{ $t('18+ only. Games of chance: only play with money you can afford to lose. Taxes apply as on all bets.') }}</p>

    <CasinoFairness v-model:open="fairOpen" :history="history" @rotated="loadHistory" />
  </div>
</template>

<style scoped>
.casino {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ch {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.ch h1 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 4px;
}
.ch h1 :deep(svg) {
  color: var(--coral);
}
.ch p {
  margin: 0;
}
.seg-btn :deep(svg) {
  vertical-align: -3px;
  margin-right: 4px;
}
.board-grid {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.ctl {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ctl .field {
  margin: 0;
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
.small-seg {
  align-self: stretch;
}
.small-seg .seg-btn {
  flex: 1;
}
.range {
  width: 100%;
  accent-color: var(--coral);
  height: 28px;
}
.facts {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.facts > div {
  display: flex;
  flex-direction: column;
  padding: 8px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
}
.facts strong {
  font-size: var(--fs-md);
}
.facts .bad {
  color: var(--danger);
}
.big {
  min-height: 50px;
  font-size: var(--fs-lg);
}
.stage {
  position: relative;
  padding: 20px;
  overflow: hidden; /* win and shake animations stay inside the board */
  min-height: 360px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.dice-stage {
  display: flex;
  flex-direction: column;
  gap: 14px;
  align-items: stretch;
}
.roll {
  /* Only as wide as the number, so the win zoom can't push the page wider. */
  align-self: center;
  width: fit-content;
  min-width: 4.6ch;
  font-family: var(--display);
  font-size: 64px;
  font-weight: 700;
  text-align: center;
  line-height: 1;
  transition: color 0.2s, transform 0.2s;
}
.roll.rolling {
  color: var(--muted);
  transform: scale(0.96);
}
.roll.win {
  color: var(--success);
}
.roll.lose {
  color: var(--danger);
}
.track {
  position: relative;
  height: 16px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--danger) 30%, var(--surface-3));
}
.zone {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 8px;
  background: color-mix(in srgb, var(--success) 70%, var(--surface-3));
}
.tgt {
  position: absolute;
  top: -6px;
  bottom: -6px;
  width: 4px;
  margin-left: -2px;
  border-radius: 2px;
  background: var(--text);
}
.mark {
  position: absolute;
  top: 50%;
  width: 22px;
  height: 22px;
  margin: -11px 0 0 -11px;
  border-radius: 50%;
  border: 3px solid var(--surface);
  background: var(--danger);
  transition: left 0.3s var(--ease);
}
.mark.won {
  background: var(--success);
}
.mark {
  animation: markdrop 0.5s cubic-bezier(0.2, 1.5, 0.4, 1);
}
.mark.won {
  box-shadow: 0 0 0 6px color-mix(in srgb, var(--success) 30%, transparent);
}
@keyframes markdrop {
  0% { transform: translateY(-34px) scale(0.6); opacity: 0; }
  100% { transform: none; opacity: 1; }
}
/* A soft light that drifts over the board while a game is running. */
.stage::before {
  content: '';
  position: absolute;
  inset: -40%;
  background: radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--violet) 18%, transparent), transparent 45%);
  opacity: 0;
  transition: opacity 0.4s;
  pointer-events: none;
  z-index: 0;
}
.stage > :not(.winburst) {
  position: relative;
  z-index: 1;
}
.stage.busy::before {
  opacity: 1;
  animation: drift 2.4s ease-in-out infinite alternate;
}
@keyframes drift {
  from { transform: translate(-8%, -6%); }
  to { transform: translate(8%, 6%); }
}
.table.shaking {
  animation: tshake 0.3s ease-in-out infinite;
}
@keyframes tshake {
  25% { transform: translate(1px, -1px) rotate(-0.4deg); }
  75% { transform: translate(-1px, 1px) rotate(0.4deg); }
}
.scale {
  display: flex;
  justify-content: space-between;
}
.result {
  margin: 8px 0 0;
  text-align: center;
  font-weight: 800;
  font-size: var(--fs-lg);
}
.result.won {
  color: var(--success);
}
.result.lost {
  color: var(--danger);
}
.mines-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
  max-width: 420px;
  width: 100%;
  margin: 0 auto;
}
.tile {
  aspect-ratio: 1;
  border-radius: 12px;
  border: 0;
  background: var(--surface-3);
  color: var(--text);
  display: grid;
  place-items: center;
  box-shadow: inset 0 -4px 0 rgba(0, 0, 0, 0.25);
  transition: transform 0.15s, background 0.2s;
}
.tile.hidden:not(:disabled):hover {
  transform: translateY(-2px);
  background: color-mix(in srgb, var(--coral) 18%, var(--surface-3));
}
.tile:disabled {
  cursor: default;
}
.tile.gem {
  background: color-mix(in srgb, var(--success) 22%, var(--surface-2));
  color: var(--success);
  box-shadow: none;
}
.tile.gem-dim {
  background: var(--surface-2);
  color: color-mix(in srgb, var(--success) 50%, transparent);
  box-shadow: none;
}
.tile.mine {
  background: var(--surface-2);
  color: var(--danger);
  box-shadow: none;
}
.tile.hit {
  background: var(--danger);
  color: #fff;
  box-shadow: none;
}
.hh {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.hh h2 {
  margin: 0;
}
.hrow {
  display: grid;
  grid-template-columns: 48px 1fr 1.2fr auto auto;
  gap: 10px;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.hrow :deep(svg) {
  vertical-align: -2px;
}
.foot {
  text-align: center;
  margin: 0;
}
@media (max-width: 900px) {
  .board-grid {
    grid-template-columns: 1fr;
  }
  .stage {
    order: -1;
    min-height: 0;
    padding: 14px;
  }
  .roll {
    font-size: 48px;
  }
  .hrow {
    grid-template-columns: 1fr auto;
  }
  .hrow > :nth-child(1),
  .hrow > :nth-child(3) {
    display: none;
  }
}
/* ---- Spin & Win ---- */
.wheel-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.prizes {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.prizes li {
  display: grid;
  grid-template-columns: 70px 1fr 40px;
  gap: 10px;
  align-items: center;
}
.prizes .bar {
  height: 8px;
  border-radius: 4px;
  background: var(--surface-2);
  overflow: hidden;
}
.prizes .bar span {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: linear-gradient(90deg, #8b5cf6, #f2b42a);
  transition: width 0.4s var(--ease);
}
.prizes .zero strong {
  color: var(--muted);
  font-weight: 600;
}
.prizes .zero .bar span {
  background: var(--surface-3);
}
.prizes li:first-child strong {
  color: #f2b42a;
}
.prizes span:last-child {
  text-align: right;
}
/* ---- Motion ---- */
.tools {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.roll.win {
  animation: glow 0.9s var(--ease);
}
.roll.lose {
  animation: nudge 0.4s ease-out;
}
@keyframes glow {
  0% { transform: scale(1.25); text-shadow: 0 0 0 transparent; }
  40% { text-shadow: 0 0 34px color-mix(in srgb, var(--success) 70%, transparent); }
  100% { transform: scale(1); }
}
@keyframes nudge {
  25% { transform: translateX(-6px); }
  75% { transform: translateX(6px); }
}
.tile.gem,
.tile.mine,
.tile.hit {
  animation: flip 0.38s var(--ease);
}
.tile.gem :deep(svg) {
  animation: gempop 0.5s var(--ease);
}
@keyframes flip {
  0% { transform: rotateY(90deg) scale(0.9); }
  100% { transform: rotateY(0) scale(1); }
}
@keyframes gempop {
  0% { transform: scale(0.3); }
  60% { transform: scale(1.3); }
  100% { transform: scale(1); }
}
.tile.hit {
  animation: flip 0.3s var(--ease), boomglow 0.8s ease-out;
}
@keyframes boomglow {
  0% { box-shadow: 0 0 0 0 rgb(217 45 80 / 0.9); }
  100% { box-shadow: 0 0 0 22px rgb(217 45 80 / 0); }
}
.mines-grid.shake {
  animation: bshake 0.5s cubic-bezier(0.36, 0.07, 0.19, 0.97);
}
@keyframes bshake {
  20%, 80% { transform: translate3d(3px, 0, 0); }
  40%, 60% { transform: translate3d(-5px, 2px, 0); }
  50% { transform: translate3d(5px, -2px, 0); }
}
.result {
  animation: rise 0.4s var(--ease);
}
@keyframes rise {
  from { transform: translateY(8px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .mark,
  .stage.busy::before,
  .table.shaking,
  .roll.win,
  .roll.lose,
  .tile.gem,
  .tile.mine,
  .tile.hit,
  .tile.gem :deep(svg),
  .mines-grid.shake,
  .result {
    animation: none;
  }
}
/* ---- Two dice ---- */
.bets {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.bet {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 12px;
  border-radius: var(--r);
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  text-align: left;
  transition: border-color 0.2s, background 0.2s;
}
.bet.on {
  border-color: var(--coral);
  background: var(--coral-soft);
}
.bet .mult {
  font-weight: 800;
  color: var(--coral);
}
.bet.wide {
  grid-column: 1 / -1;
}
.sums {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 4px 0;
}
.sum {
  min-width: 30px;
  padding: 4px 0;
  border-radius: 8px;
  text-align: center;
  font-weight: 700;
  font-size: var(--fs-sm);
  background: var(--surface-3);
  cursor: pointer;
}
.sum.on {
  background: var(--coral);
  color: var(--coral-ink);
}
.two-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}
.table {
  display: flex;
  gap: 34px;
  justify-content: center;
  padding: 34px 40px;
  border-radius: 22px;
  background: radial-gradient(circle at 50% 40%, #1c7a48, #0f4a2c 75%);
  box-shadow: inset 0 0 0 6px #6b3e1f, inset 0 0 0 9px #3b220f, 0 12px 30px rgb(0 0 0 / 0.35);
}
.total {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.total strong {
  font-family: var(--display);
  font-size: 44px;
  line-height: 1;
}
.total.won strong {
  color: var(--success);
}
.total.lost strong {
  color: var(--danger);
}
@media (max-width: 480px) {
  .table {
    gap: 22px;
    padding: 26px 24px;
  }
}
</style>
