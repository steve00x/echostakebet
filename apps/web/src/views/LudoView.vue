<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// Ludo against the computer. The server rolls the dice and plays the
// computer; this page draws the board and animates each turn step by step.
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import DiceCube from '@/components/games/DiceCube.vue';
import GamesNav from '@/components/games/GamesNav.vue';
import SoundToggles from '@/components/games/SoundToggles.vue';
import WinBurst from '@/components/games/WinBurst.vue';
import { ApiError, get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';
import { computePayout } from '@shared/money';
import { cellOf, HOME, SAFE, TRACK, type LudoBoard, type Side } from '@shared/ludo';
import { sfx } from '@/utils/gameAudio';
import { t } from '@/i18n';

interface LudoEvent { side: Side; roll: number; token: number | null; from: number | null; to: number | null; captured: number[]; note?: string }
interface Game {
  id: number; mode: 'quick' | 'classic'; stake: number; multiplier: number; status: string; payout: number; createdAt: number;
  board: LudoBoard; turn: Side; phase: 'roll' | 'move' | 'done'; dice: number | null; legal: number[]; winner: Side | null; first: Side; need: number;
  events: LudoEvent[];
  fairness: { serverHash: string; clientSeed: string; serverSeed: string | null; rolls: { side: Side; value: number }[] | null };
}
interface Config { enabled: boolean; multiplier: number; minStakeKes: number; maxStakeKes: number }
interface Past { id: number; mode: string; stake: number; status: string; payout: number; createdAt: number }

const auth = useAuth();
const ui = useUi();
const router = useRouter();
const game = ref<Game | null>(null);
const config = ref<Config>({ enabled: true, multiplier: 1.9, minStakeKes: 10, maxStakeKes: 20_000 });
const history = ref<Past[]>([]);
const stake = ref(50);
const mode = ref<'quick' | 'classic'>('quick');
const busy = ref(false);
const error = ref<string | null>(null);

// What is drawn: lags behind the server state while a turn is being animated.
const view = ref<LudoBoard>({ you: [-1, -1, -1, -1], cpu: [-1, -1, -1, -1] });
const animating = ref(false);
/** Board effects: the token hopping this step (two names so every step restarts the hop), capture / home flashes, the win. */
const hop = ref<{ key: string; n: number } | null>(null);
const boardFx = ref<'capture' | 'lost' | 'home' | null>(null);
const celebrate = ref<number | null>(null);
function flash(kind: 'capture' | 'lost' | 'home') {
  boardFx.value = null;
  requestAnimationFrame(() => (boardFx.value = kind));
  setTimeout(() => (boardFx.value = null), 700);
}
const die = ref(6);
const dieRolling = ref(false);
const dieSide = ref<Side>('you');
const message = ref('');

async function load() {
  try {
    const r = await get<{ game: Game | null; config: Config }>('/ludo');
    config.value = r.config;
    if (r.game) {
      game.value = r.game;
      view.value = r.game.board;
      if (r.game.dice) die.value = r.game.dice;
      message.value = r.game.turn === 'you' ? (r.game.phase === 'move' ? t('Choose a token to move') : t('Your turn: roll the dice')) : '';
    }
  } catch {
    /* shown as empty */
  }
  if (auth.loggedIn) get<{ items: Past[] }>('/ludo/history').then((r) => (history.value = r.items)).catch(() => undefined);
}
onMounted(load);
watch(() => auth.loggedIn, load);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const who = (s: Side) => (s === 'you' ? t('You') : t('Computer'));

/** Plays back the server's events, then shows the final state. */
async function playEvents(g: Game) {
  animating.value = true;
  for (const e of g.events) {
    if (e.note === 'start') {
      message.value = e.side === 'you' ? t('You go first. Roll the dice!') : t('The computer goes first.');
      await wait(reduced ? 0 : 900);
      continue;
    }
    // Roll.
    dieSide.value = e.side;
    dieRolling.value = true;
    sfx.roll();
    await wait(reduced ? 0 : 420);
    die.value = e.roll;
    dieRolling.value = false;
    await wait(reduced ? 0 : 380);
    if (e.note === 'no-move') {
      message.value = t('{who} rolled {n}: no move', { who: who(e.side), n: e.roll });
      await wait(reduced ? 0 : 650);
      continue;
    }
    if (e.note === 'three-sixes') {
      message.value = t('{who} rolled three 6s: turn lost', { who: who(e.side), n: e.roll });
      await wait(reduced ? 0 : 800);
      continue;
    }
    // Move step by step.
    if (e.token != null && e.from != null && e.to != null) {
      message.value = t('{who} rolled {n}', { who: who(e.side), n: e.roll });
      const steps = e.from === -1 ? [0] : Array.from({ length: e.to - e.from }, (_, i) => e.from! + i + 1);
      for (const p of steps) {
        const next = { you: [...view.value.you], cpu: [...view.value.cpu] };
        next[e.side][e.token] = p;
        view.value = next;
        hop.value = { key: `${e.side}${e.token}`, n: (hop.value?.n ?? 0) + 1 };
        sfx.click();
        await wait(reduced ? 0 : 150);
      }
      if (e.captured.length) {
        const opp: Side = e.side === 'you' ? 'cpu' : 'you';
        const next = { you: [...view.value.you], cpu: [...view.value.cpu] };
        for (const c of e.captured) next[opp][c] = -1;
        view.value = next;
        flash(e.side === 'you' ? 'capture' : 'lost');
        if (e.side === 'you') sfx.win();
        else sfx.bomb();
        message.value = e.side === 'you' ? t('You captured a computer token!') : t('The computer captured your token!');
        await wait(reduced ? 0 : 700);
      } else if (e.to === HOME) {
        flash('home');
        sfx.gem(4);
        message.value = e.side === 'you' ? t('Your token reached home!') : t('A computer token reached home');
        await wait(reduced ? 0 : 600);
      }
      if (e.note === 'extra-roll') {
        message.value = t('{who} rolls again', { who: who(e.side) });
        await wait(reduced ? 0 : 400);
      }
    }
  }
  view.value = g.board;
  if (g.dice) die.value = g.dice;
  hop.value = null;
  animating.value = false;
  if (g.status !== 'active') {
    message.value = g.status === 'won' ? t('You won {amount}!', { amount: formatKES(g.payout) }) : t('The computer won this time.');
    if (g.status === 'won') {
      celebrate.value = g.payout;
      sfx.coins();
      sfx.bigWin();
    } else sfx.lose();
    get<{ items: Past[] }>('/ludo/history').then((r) => (history.value = r.items)).catch(() => undefined);
  } else if (g.turn === 'you') {
    message.value = g.phase === 'move' ? t('You rolled {n}: choose a token', { n: g.dice ?? 0 }) : t('Your turn: roll the dice');
  }
}

async function act(path: string, body?: object) {
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ game: Game; balance: number }>(path, body ?? {});
    auth.setBalance(r.balance);
    game.value = r.game;
    await playEvents(r.game);
  } catch (e) {
    error.value = e instanceof ApiError || e instanceof Error ? e.message : t('Something went wrong');
  } finally {
    busy.value = false;
  }
}

async function start() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: '/ludo' } });
  view.value = { you: [-1, -1, -1, -1], cpu: [-1, -1, -1, -1] };
  sfx.bet();
  await act('/ludo/start', { stake: stake.value, mode: mode.value });
}
const roll = () => act('/ludo/roll');
const moveToken = (i: number) => canMove(i) && act('/ludo/move', { token: i });
async function resign() {
  if (!await askConfirm(t('Resign this game? You will lose your stake.'))) return;
  await act('/ludo/resign');
}
function newGame() {
  game.value = null;
  message.value = '';
  view.value = { you: [-1, -1, -1, -1], cpu: [-1, -1, -1, -1] };
}

const active = computed(() => game.value?.status === 'active');
const canRoll = computed(() => active.value && !animating.value && !busy.value && game.value!.turn === 'you' && game.value!.phase === 'roll');
const canMove = (i: number) => active.value && !animating.value && !busy.value && game.value!.phase === 'move' && game.value!.legal.includes(i);
const winAmount = computed(() => computePayout(Math.round((stake.value || 0) * 100), config.value.multiplier, ui.config.tax, ui.config.stake.maxPayout).payout);

// ---- Board drawing ----
type Cell = { r: number; c: number; cls: string; star?: boolean };
const cells = computed<Cell[]>(() => {
  const out: Cell[] = [];
  TRACK.forEach(([r, c], i) => {
    let cls = 'track';
    if (i === 0) cls += ' red start';
    else if (i === 13) cls += ' green start';
    else if (i === 26) cls += ' yellow start';
    else if (i === 39) cls += ' blue start';
    out.push({ r, c, cls, star: SAFE.has(i) && ![0, 13, 26, 39].includes(i) });
  });
  for (let k = 1; k <= 6; k++) {
    out.push({ r: 7, c: k, cls: 'home red' }, { r: k, c: 7, cls: 'home green' }, { r: 7, c: 14 - k, cls: 'home yellow' }, { r: 14 - k, c: 7, cls: 'home blue' });
  }
  return out;
});
const pct = (n: number) => `${(n / 15) * 100}%`;

/** Token positions; tokens sharing a square fan out slightly. */
const tokens = computed(() => {
  const list: { side: Side; i: number; r: number; c: number; pos: number }[] = [];
  for (const side of ['you', 'cpu'] as Side[]) view.value[side].forEach((pos, i) => {
    const [r, c] = cellOf(side, pos, i);
    list.push({ side, i, r, c, pos });
  });
  const seen = new Map<string, number>();
  return list.map((tk) => {
    const key = tk.pos === -1 || tk.pos === HOME ? `${tk.side}-${tk.i}-${tk.pos}` : `${tk.r},${tk.c}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const off = n ? (n % 2 ? 0.22 : -0.22) * Math.ceil(n / 2) : 0;
    return { ...tk, top: `calc(${pct(tk.r + 0.5)} + ${off}%)`, left: `calc(${pct(tk.c + 0.5)} + ${off * 4}%)` };
  });
});
const doneCount = (s: Side) => view.value[s].filter((p) => p === HOME).length;
</script>

<template>
  <div class="page ludo">
    <GamesNav />
    <header class="lh">
      <div>
        <span class="eyebrow">{{ $t('EchoStake originals') }}</span>
        <h1><span class="mark" aria-hidden="true" /> {{ $t('Ludo') }}</h1>
        <p class="muted small">{{ $t('Beat the computer to win {m}x your stake. Fair dice you can check.', { m: config.multiplier.toFixed(2) }) }}</p>
      </div>
      <SoundToggles theme="casino" />
    </header>

    <div v-if="!config.enabled" class="alert alert-warn">{{ $t('Ludo is paused right now. Please check back soon.') }}</div>

    <div class="lgrid">
      <!-- Board -->
      <section class="card boardcard">
        <WinBurst :show="celebrate !== null" :amount="celebrate ?? 0" :multiplier="game?.multiplier ?? null" @done="celebrate = null" />
        <div class="board" :class="[{ dim: !game }, boardFx && `fx-${boardFx}`]" role="img" :aria-label="$t('Ludo board')">
          <div class="yard red" style="grid-area: 1 / 1 / 7 / 7"><span /></div>
          <div class="yard green off" style="grid-area: 1 / 10 / 7 / 16"><span /></div>
          <div class="yard blue off" style="grid-area: 10 / 1 / 16 / 7"><span /></div>
          <div class="yard yellow" style="grid-area: 10 / 10 / 16 / 16"><span /></div>
          <div class="center" style="grid-area: 7 / 7 / 10 / 10" />
          <div v-for="(c, k) in cells" :key="k" class="cell" :class="c.cls" :style="{ gridArea: `${c.r + 1} / ${c.c + 1}` }">
            <AppIcon v-if="c.star" name="star" :size="12" />
          </div>
          <button
            v-for="tk in tokens"
            :key="`${tk.side}${tk.i}`"
            class="token"
            :class="[tk.side, { movable: tk.side === 'you' && canMove(tk.i), home: tk.pos === HOME }, hop && hop.key === `${tk.side}${tk.i}` ? (hop.n % 2 ? 'hop-a' : 'hop-b') : '']"
            :style="{ top: tk.top, left: tk.left }"
            :disabled="tk.side !== 'you' || !canMove(tk.i)"
            :aria-label="tk.side === 'you' ? $t('Your token {n}', { n: tk.i + 1 }) : $t('Computer token {n}', { n: tk.i + 1 })"
            @click="moveToken(tk.i)"
          ><span>{{ tk.i + 1 }}</span></button>
        </div>
      </section>

      <!-- Controls -->
      <section class="card card-pad ctl">
        <template v-if="!game">
          <h2>{{ $t('New game') }}</h2>
          <div class="seg small-seg" role="group" :aria-label="$t('Game length')">
            <button class="seg-btn" :class="{ active: mode === 'quick' }" :aria-pressed="mode === 'quick'" @click="mode = 'quick'">{{ $t('Quick: 2 tokens home') }}</button>
            <button class="seg-btn" :class="{ active: mode === 'classic' }" :aria-pressed="mode === 'classic'" @click="mode = 'classic'">{{ $t('Classic: all 4') }}</button>
          </div>
          <div class="field">
            <label for="l-stake">{{ $t('Stake (KES)') }}</label>
            <input id="l-stake" v-model.number="stake" class="input" type="number" inputmode="numeric" :min="config.minStakeKes" :max="config.maxStakeKes" step="1" />
            <div class="quick"><button v-for="q in [20, 50, 100, 500]" :key="q" type="button" class="chip" @click="stake = q">{{ q }}</button></div>
          </div>
          <div class="kv"><span>{{ $t('If you win') }}</span><strong class="num up">{{ formatKES(winAmount) }}</strong></div>
          <div v-if="error" class="alert alert-error small">{{ error }}</div>
          <button class="btn btn-primary btn-block big" :aria-busy="busy" :disabled="busy || !stake || !config.enabled" @click="start">{{ auth.loggedIn ? $t('Start game') : $t('Log in to play') }}</button>
          <details class="rules small">
            <summary>{{ $t('How to play') }}</summary>
            <ul class="muted">
              <li>{{ $t('You are red, the computer is yellow. Roll a 6 to bring a token out.') }}</li>
              <li>{{ $t('Land on a computer token to send it home; star and start squares are safe.') }}</li>
              <li>{{ $t('A 6, a capture or reaching home gives another roll. Three 6s in a row lose the turn.') }}</li>
              <li>{{ $t('You need the exact number to reach home. The first to bring the required tokens home wins.') }}</li>
            </ul>
          </details>
        </template>

        <template v-else>
          <div class="score">
            <div class="side you" :class="{ on: game.turn === 'you' && active }"><span class="dot" /> {{ $t('You') }} <strong class="num">{{ doneCount('you') }}/{{ game.need }}</strong></div>
            <div class="side cpu" :class="{ on: game.turn === 'cpu' && active }"><span class="dot" /> {{ $t('Computer') }} <strong class="num">{{ doneCount('cpu') }}/{{ game.need }}</strong></div>
          </div>
          <div class="dice-row">
            <DiceCube :value="die" :rolling="dieRolling" :size="72" :tone="dieSide === 'you' ? 'red' : 'white'" />
            <p class="msg" role="status" aria-live="polite">{{ message }}</p>
          </div>
          <div v-if="error" class="alert alert-error small">{{ error }}</div>
          <template v-if="active">
            <button class="btn btn-primary btn-block big" :aria-busy="busy" :disabled="!canRoll" @click="roll">{{ game.phase === 'move' && !animating ? $t('Tap a glowing token') : $t('Roll the dice') }}</button>
            <div class="kv small"><span>{{ $t('Stake {s} · win {w}', { s: formatKES(game.stake), w: formatKES(computePayout(game.stake, game.multiplier, ui.config.tax, ui.config.stake.maxPayout).payout) }) }}</span></div>
            <button class="btn btn-ghost btn-sm" type="button" :disabled="busy || animating" @click="resign">{{ $t('Resign') }}</button>
          </template>
          <template v-else-if="!animating">
            <div class="end" :class="game.status">
              <strong>{{ game.status === 'won' ? $t('You won!') : $t('You lost') }}</strong>
              <span v-if="game.status === 'won'" class="num">{{ formatKES(game.payout) }}</span>
            </div>
            <button class="btn btn-primary btn-block" @click="newGame">{{ $t('Play again') }}</button>
            <details v-if="game.fairness.serverSeed" class="rules small">
              <summary>{{ $t('Check this game') }}</summary>
              <p class="muted">{{ $t('Before the game we showed this fingerprint (SHA-256 of the seed):') }}</p>
              <code>{{ game.fairness.serverHash }}</code>
              <p class="muted">{{ $t('Seed and client seed. Roll number n is HMAC-SHA256(seed, "client:n:0"), first 4 bytes, times 6, plus 1. Roll 0 decided who went first.') }}</p>
              <code>{{ game.fairness.serverSeed }}</code>
              <code>{{ game.fairness.clientSeed }}</code>
              <p class="muted">{{ $t('Rolls: {list}', { list: (game.fairness.rolls ?? []).map((r) => (r.side === 'you' ? 'Y' : 'C') + r.value).join(' ') }) }}</p>
            </details>
          </template>
          <p class="small muted fp">{{ $t('Dice fingerprint:') }} <code>{{ game.fairness.serverHash.slice(0, 16) }}…</code></p>
        </template>
      </section>
    </div>

    <section v-if="history.length" class="card">
      <div class="hh"><h2>{{ $t('My recent games') }}</h2></div>
      <div v-for="h in history" :key="h.id" class="hrow">
        <span>{{ $t('Ludo') }} #{{ h.id }} <span class="small muted">· {{ h.mode === 'quick' ? $t('Quick') : $t('Classic') }}</span></span>
        <span class="num">{{ formatKES(h.stake) }}</span>
        <strong class="num" :class="h.status === 'won' ? 'up' : 'down'">{{ h.status === 'won' ? `+${formatKES(h.payout)}` : $t('Lost') }}</strong>
      </div>
    </section>
    <p class="small muted foot">{{ $t('18+ only. Games of chance: only play with money you can afford to lose. Taxes apply as on all bets.') }}</p>
  </div>
</template>

<style scoped>
.ludo {
  display: flex;
  flex-direction: column;
  gap: 14px;
  --red: #e5402f;
  --green: #2fb36b;
  --yellow: #f2b42a;
  --blue: #2f7de0;
}
.lh {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.lh h1 {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 2px 0 4px;
}
.lh p {
  margin: 0;
}
.mark {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: conic-gradient(var(--red) 0 25%, var(--green) 0 50%, var(--yellow) 0 75%, var(--blue) 0);
}
.lgrid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 330px;
  gap: 14px;
  align-items: start;
}
/* ---- Motion: hops, capture / home flashes ---- */
.token.hop-a {
  animation: hop-a 0.15s ease-out;
  z-index: 4;
}
.token.hop-b {
  animation: hop-b 0.15s ease-out;
  z-index: 4;
}
@keyframes hop-a {
  50% { transform: translate(-50%, -85%) scale(1.18); box-shadow: 0 10px 12px rgb(0 0 0 / 0.3); }
}
@keyframes hop-b {
  50% { transform: translate(-50%, -85%) scale(1.18); box-shadow: 0 10px 12px rgb(0 0 0 / 0.3); }
}
.board.fx-capture {
  animation: bfx-good 0.6s ease-out;
}
.board.fx-lost {
  animation: bfx-bad 0.6s ease-out;
}
.board.fx-home {
  animation: bfx-home 0.7s ease-out;
}
@keyframes bfx-good {
  0% { box-shadow: 0 0 0 0 rgb(34 197 94 / 0.8); }
  100% { box-shadow: 0 0 0 26px rgb(34 197 94 / 0); }
}
@keyframes bfx-bad {
  0%, 100% { transform: translateX(0); box-shadow: 0 0 0 0 rgb(217 45 80 / 0.8); }
  25% { transform: translateX(-6px); }
  50% { transform: translateX(6px); box-shadow: 0 0 0 18px rgb(217 45 80 / 0); }
  75% { transform: translateX(-3px); }
}
@keyframes bfx-home {
  0% { filter: brightness(1); }
  40% { filter: brightness(1.25) saturate(1.3); }
  100% { filter: brightness(1); }
}
@media (prefers-reduced-motion: reduce) {
  .token.hop-a,
  .token.hop-b,
  .board.fx-capture,
  .board.fx-lost,
  .board.fx-home {
    animation: none;
  }
}
.boardcard {
  position: relative;
  padding: 12px;
}
.board {
  position: relative;
  width: 100%;
  max-width: 620px;
  margin: 0 auto;
  aspect-ratio: 1;
  display: grid;
  grid-template: repeat(15, 1fr) / repeat(15, 1fr);
  gap: 1px;
  padding: 1px;
  border-radius: 14px;
  background: #cfc8dc;
  overflow: hidden;
  transition: opacity 0.3s;
}
.board.dim {
  opacity: 0.85;
}
.cell {
  background: #fbfaff;
  display: grid;
  place-items: center;
  color: #8a829c;
}
.cell.red { background: var(--red); color: #fff; }
.cell.green { background: var(--green); color: #fff; }
.cell.yellow { background: var(--yellow); color: #fff; }
.cell.blue { background: var(--blue); color: #fff; }
.cell.start::after {
  content: '';
  width: 40%;
  height: 40%;
  border-radius: 50%;
  border: 2px solid rgb(255 255 255 / 0.85);
}
.yard {
  display: grid;
  place-items: center;
  padding: 12%;
}
.yard span {
  width: 100%;
  height: 100%;
  border-radius: 12%;
  background: #fbfaff;
  box-shadow: inset 0 0 0 3px rgb(0 0 0 / 0.08);
}
.yard.red { background: var(--red); }
.yard.green { background: var(--green); }
.yard.yellow { background: var(--yellow); }
.yard.blue { background: var(--blue); }
.yard.off {
  filter: saturate(0.35) brightness(1.05);
  opacity: 0.6;
}
.center {
  background: conic-gradient(from -45deg, var(--green) 0 25%, var(--yellow) 0 50%, var(--blue) 0 75%, var(--red) 0);
}
.token {
  position: absolute;
  width: 5.6%;
  height: 5.6%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  border: 2px solid #fff;
  display: grid;
  place-items: center;
  color: #fff;
  font-weight: 800;
  font-size: clamp(8px, 1.6vw, 12px);
  box-shadow: 0 3px 6px rgb(0 0 0 / 0.35), inset 0 -3px 0 rgb(0 0 0 / 0.2);
  transition: top 0.14s ease-out, left 0.14s ease-out, transform 0.2s;
  z-index: 2;
  padding: 0;
}
.token.you { background: radial-gradient(circle at 35% 30%, #ff8b7c, var(--red)); }
.token.cpu { background: radial-gradient(circle at 35% 30%, #ffe08a, var(--yellow)); color: #3b2a00; }
.token.home {
  width: 4.2%;
  height: 4.2%;
  font-size: 0;
}
.token:disabled {
  cursor: default;
}
.token.movable {
  cursor: pointer;
  z-index: 3;
  animation: glowpulse 0.9s ease-in-out infinite;
}
@keyframes glowpulse {
  0%, 100% { box-shadow: 0 0 0 0 rgb(255 255 255 / 0.9), 0 3px 6px rgb(0 0 0 / 0.35); transform: translate(-50%, -50%) scale(1); }
  50% { box-shadow: 0 0 0 6px rgb(255 90 78 / 0.5), 0 3px 6px rgb(0 0 0 / 0.35); transform: translate(-50%, -50%) scale(1.15); }
}
.ctl {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ctl h2 {
  margin: 0;
}
.ctl .field {
  margin: 0;
}
.small-seg .seg-btn {
  flex: 1;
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
.big {
  min-height: 50px;
  font-size: var(--fs-lg);
}
.rules ul {
  margin: 8px 0 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.rules code {
  display: block;
  word-break: break-all;
  padding: 6px 8px;
  margin: 4px 0;
  border-radius: var(--r-sm);
  background: var(--surface-2);
}
.score {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.side {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px;
  border-radius: var(--r);
  background: var(--surface-2);
  border: 2px solid transparent;
  font-weight: 700;
}
.side strong {
  margin-left: auto;
}
.side.on.you {
  border-color: var(--red);
}
.side.on.cpu {
  border-color: var(--yellow);
}
.side .dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}
.side.you .dot { background: var(--red); }
.side.cpu .dot { background: var(--yellow); }
.dice-row {
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 90px;
}
.msg {
  margin: 0;
  font-weight: 700;
  font-size: var(--fs-md);
}
.end {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  border-radius: var(--r);
  font-size: var(--fs-lg);
}
.end.won {
  background: color-mix(in srgb, var(--success) 18%, transparent);
  color: var(--success);
}
.end.lost {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  color: var(--danger);
}
.fp {
  margin: 0;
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
  grid-template-columns: 1fr auto auto;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.foot {
  text-align: center;
  margin: 0;
}
@media (prefers-reduced-motion: reduce) {
  .token {
    transition: none;
  }
  .token.movable {
    animation: none;
    outline: 3px solid #fff;
  }
}
@media (max-width: 1000px) {
  .lgrid {
    grid-template-columns: 1fr;
  }
  .boardcard {
    padding: 6px;
  }
  /* Phones: dice and Roll button above the board, within thumb reach. */
  .ctl {
    order: -1;
  }
}
</style>
