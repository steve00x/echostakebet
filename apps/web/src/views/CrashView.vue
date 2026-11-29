<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import type { CrashStateDTO } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useLive } from '@/stores/live';
import { useUi } from '@/stores/ui';
import { multiplierAt } from '@shared/crash';
import { computePayout } from '@shared/money';
import { formatKES } from '@/utils/format';

interface MyBet { roundId: number; stake: number; autoCashout: number | null; cashoutAt: number | null; payout: number; status: 'active' | 'cashed_out' | 'lost' }
interface Player { player: string; stake: number; cashoutAt: number | null; payout: number; status: string }
interface HistoryItem { roundId: number; crashPoint: number; serverSeed: string; seedHash: string }

const auth = useAuth();
const live = useLive();
const ui = useUi();
const router = useRouter();
const route = useRoute();

const state = ref<CrashStateDTO | null>(null);
const history = ref<HistoryItem[]>([]);
const players = ref<Player[]>([]);
const myBet = ref<MyBet | null>(null);
const stake = ref(100);
const useAuto = ref(false);
const auto = ref(2);
const busy = ref(false);
const multiplier = ref(1);
const remaining = ref(0);
const canvas = ref<HTMLCanvasElement | null>(null);
let offset = 0; // serverNow - clientNow
let raf = 0;

const serverNow = () => Date.now() + offset;

function applyState(s: CrashStateDTO) {
  offset = s.serverNow - Date.now();
  const prev = state.value;
  state.value = s;
  if (s.phase === 'crashed' && s.crashPoint != null) {
    multiplier.value = s.crashPoint;
    if (!history.value.some((h) => h.roundId === s.roundId)) {
      history.value = [{ roundId: s.roundId, crashPoint: s.crashPoint, serverSeed: s.serverSeed ?? '', seedHash: s.seedHash }, ...history.value].slice(0, 20);
    }
    if (myBet.value?.roundId === s.roundId && myBet.value.status === 'active') myBet.value = { ...myBet.value, status: 'lost' };
  }
  if (s.phase === 'betting' && prev?.roundId !== s.roundId) {
    if (myBet.value && myBet.value.roundId !== s.roundId) myBet.value = null;
    players.value = [];
  }
}

async function loadMine() {
  if (!auth.loggedIn) return;
  try {
    const r = await get<{ bet: MyBet | null; balance: number }>('/crash/me');
    myBet.value = r.bet;
    auth.setBalance(r.balance);
  } catch {
    /* ignore */
  }
}

const potential = computed(() => {
  if (!myBet.value || myBet.value.status !== 'active') return 0;
  return computePayout(myBet.value.stake, multiplier.value, ui.config.tax).payout;
});

async function placeBet() {
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: route.fullPath } });
  busy.value = true;
  try {
    const r = await post<{ bet: MyBet; balance: number }>('/crash/bets', { stake: stake.value, autoCashout: useAuto.value ? auto.value : null });
    myBet.value = r.bet;
    auth.setBalance(r.balance);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Bet failed', 'error');
  } finally {
    busy.value = false;
  }
}

async function cashOut() {
  busy.value = true;
  try {
    const r = await post<{ bet: MyBet; balance: number }>('/crash/cashout');
    myBet.value = r.bet;
    auth.setBalance(r.balance);
    ui.toast(`Cashed out at ${r.bet.cashoutAt?.toFixed(2)}x: ${formatKES(r.bet.payout)}`, 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Cash out failed', 'error');
    loadMine();
  } finally {
    busy.value = false;
  }
}

function draw() {
  const s = state.value;
  const c = canvas.value;
  if (s && c) {
    const now = serverNow();
    if (s.phase === 'running' && s.startedAt) multiplier.value = multiplierAt(now - s.startedAt);
    if (s.phase === 'betting') {
      multiplier.value = 1;
      remaining.value = Math.max(0, s.bettingEndsAt - now);
    }
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== w * dpr) {
      c.width = w * dpr;
      c.height = h * dpr;
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const styles = getComputedStyle(document.documentElement);
    const accent = styles.getPropertyValue('--coral').trim();
    const grid = styles.getPropertyValue('--border').trim();
    const danger = styles.getPropertyValue('--danger').trim();
    const elapsed = s.startedAt ? (s.phase === 'running' ? now - s.startedAt : Math.log(s.crashPoint ?? 1) / 0.00006) : 0;
    const maxT = Math.max(8000, elapsed * 1.15);
    const maxM = Math.max(2, multiplier.value * 1.2);
    const pad = 24;
    const x = (t: number) => pad + (t / maxT) * (w - pad * 2);
    const y = (m: number) => h - pad - ((m - 1) / (maxM - 1)) * (h - pad * 2);
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const gy = pad + ((h - pad * 2) / 4) * i;
      ctx.beginPath();
      ctx.moveTo(pad, gy);
      ctx.lineTo(w - pad, gy);
      ctx.stroke();
    }
    if (s.phase !== 'betting' && elapsed > 0) {
      const color = s.phase === 'crashed' ? danger : accent;
      ctx.beginPath();
      ctx.moveTo(x(0), y(1));
      const steps = 80;
      for (let i = 1; i <= steps; i++) {
        const t = (elapsed * i) / steps;
        ctx.lineTo(x(t), y(Math.exp(0.00006 * t)));
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.lineTo(x(elapsed), y(1));
      ctx.closePath();
      ctx.fillStyle = color + '22';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x(elapsed), y(Math.exp(0.00006 * elapsed)), 7, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
  raf = requestAnimationFrame(draw);
}

const chipClass = (m: number) => (m >= 10 ? 'gold' : m >= 2 ? 'good' : 'bad');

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
    applyState(s);
    if (s.phase === 'crashed' || s.phase === 'betting') loadMine();
  };
  const onPlayers = (p: Player[]) => {
    players.value = p;
  };
  sock.on('crash:state', onState);
  sock.on('crash:players', onPlayers);
  socketOff = () => {
    sock.off('crash:state', onState);
    sock.off('crash:players', onPlayers);
  };
  raf = requestAnimationFrame(draw);
});

watch(() => auth.loggedIn, loadMine);

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  socketOff?.();
});
</script>

<template>
  <div class="page">
    <div class="page-title">
      <h1><AppIcon name="rocket" /> Crash</h1>
      <span class="small muted">Original game · provably fair</span>
    </div>

    <div class="history" aria-label="Recent crash points">
      <span v-for="h in history" :key="h.roundId" class="hchip" :class="chipClass(h.crashPoint)" :title="`Round #${h.roundId}`">{{ h.crashPoint.toFixed(2) }}x</span>
    </div>

    <div class="game">
      <section class="stage card">
        <canvas ref="canvas" class="canvas" aria-hidden="true" />
        <div class="overlay">
          <template v-if="state?.phase === 'betting'">
            <div class="label">Next round in</div>
            <div class="big num">{{ (remaining / 1000).toFixed(1) }}s</div>
            <div class="progress"><span :style="{ width: `${Math.min(100, (remaining / 7000) * 100)}%` }" /></div>
          </template>
          <template v-else-if="state?.phase === 'running'">
            <div class="big num running">{{ multiplier.toFixed(2) }}x</div>
          </template>
          <template v-else-if="state?.phase === 'crashed'">
            <div class="label crashed">Flew away!</div>
            <div class="big num crashed">{{ multiplier.toFixed(2) }}x</div>
          </template>
        </div>
      </section>

      <section class="panel card card-pad">
        <template v-if="myBet && myBet.status === 'active' && state?.phase === 'running'">
          <button class="btn btn-primary btn-block cash" :disabled="busy" @click="cashOut">
            Cash out {{ formatKES(potential) }}
          </button>
          <p v-if="myBet.autoCashout" class="small muted center">Auto cash-out at {{ myBet.autoCashout.toFixed(2) }}x</p>
        </template>
        <template v-else-if="myBet && myBet.status === 'active'">
          <div class="alert">Bet of {{ formatKES(myBet.stake) }} placed. Waiting for take-off…</div>
        </template>
        <template v-else>
          <div v-if="myBet?.status === 'cashed_out'" class="alert alert-success">Cashed out at {{ myBet.cashoutAt?.toFixed(2) }}x: +{{ formatKES(myBet.payout) }}</div>
          <div v-else-if="myBet?.status === 'lost'" class="alert alert-error">Lost {{ formatKES(myBet.stake) }} this round.</div>
          <div class="field">
            <label for="cstake">Stake (KES)</label>
            <div class="stake-row">
              <button class="btn btn-sm" type="button" @click="stake = Math.max(ui.config.crash.minStakeKes, Math.round(stake / 2))">½</button>
              <input id="cstake" v-model.number="stake" class="input" type="number" :min="ui.config.crash.minStakeKes" :max="ui.config.crash.maxStakeKes" />
              <button class="btn btn-sm" type="button" @click="stake = Math.min(ui.config.crash.maxStakeKes, stake * 2)">2×</button>
            </div>
          </div>
          <label class="check"><input v-model="useAuto" type="checkbox" /> <span>Auto cash-out</span></label>
          <div v-if="useAuto" class="field">
            <input v-model.number="auto" class="input" type="number" step="0.01" :min="ui.config.crash.minAuto" :max="ui.config.crash.maxAuto" aria-label="Auto cash-out multiplier" />
          </div>
          <button class="btn btn-primary btn-block" :disabled="busy || (auth.loggedIn && state?.phase !== 'betting')" @click="placeBet">
            {{ !auth.loggedIn ? 'Log in to play' : state?.phase === 'betting' ? `Bet ${formatKES(stake * 100)}` : 'Wait for next round' }}
          </button>
        </template>
      </section>
    </div>

    <div class="lower">
      <section class="card">
        <h2 class="sec">Players this round</h2>
        <div v-if="!players.length" class="empty small">No bets yet this round.</div>
        <div v-for="(p, i) in players" :key="i" class="pl">
          <span>{{ p.player }}</span>
          <span class="num">{{ formatKES(p.stake) }}</span>
          <span class="num" :class="p.status === 'cashed_out' ? 'up' : p.status === 'lost' ? 'down' : 'muted'">
            {{ p.status === 'cashed_out' ? `${p.cashoutAt?.toFixed(2)}x` : p.status === 'lost' ? 'Lost' : '…' }}
          </span>
        </div>
      </section>
      <section class="card card-pad">
        <h2 class="sec flat">How it works</h2>
        <p class="small muted">Place a bet before take-off. The multiplier climbs from 1.00x; cash out any time before it flies away to win stake × multiplier (taxes apply). If it crashes first, the stake is lost.</p>
        <details class="small">
          <summary><strong>Provably fair</strong></summary>
          <p class="muted">Before each round we publish <code>sha256(seed)</code>. After the round, the seed is revealed. The crash point is <code>max(1, floor(97 / (1 − r)) / 100)</code> where <code>r</code> comes from <code>HMAC-SHA256(seed, "echostake-crash")</code>.</p>
          <p class="mono">Current hash: {{ state?.seedHash }}</p>
          <p v-if="history[0]" class="mono">Last seed (#{{ history[0].roundId }}): {{ history[0].serverSeed }}</p>
        </details>
      </section>
    </div>
  </div>
</template>

<style scoped>
h1 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.history {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  min-height: 26px;
}
.hchip {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: var(--fs-xs);
  font-weight: 800;
  background: var(--surface-2);
}
.hchip.bad {
  color: var(--danger);
}
.hchip.good {
  color: var(--success);
}
.hchip.gold {
  color: var(--gold);
}
.game {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 12px;
}
.stage {
  position: relative;
  height: 340px;
  overflow: hidden;
  background:
    radial-gradient(circle at 20% 110%, color-mix(in srgb, var(--coral) 18%, transparent), transparent 60%),
    var(--surface);
}
.canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.label {
  font-weight: 600;
  color: var(--muted);
}
.big {
  font-size: 56px;
  font-weight: 800;
  letter-spacing: -0.02em;
}
.running {
  color: var(--coral);
}
.crashed {
  color: var(--danger);
}
.progress {
  width: 180px;
  height: 4px;
  border-radius: 4px;
  background: var(--surface-3);
  overflow: hidden;
  margin-top: 8px;
}
.progress span {
  display: block;
  height: 100%;
  background: var(--gold);
}
.panel {
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.cash {
  min-height: 64px;
  font-size: var(--fs-lg);
  animation: pulse-btn 1s ease-in-out infinite;
}
@keyframes pulse-btn {
  50% {
    filter: brightness(1.15);
  }
}
.stake-row {
  display: grid;
  grid-template-columns: 44px 1fr 44px;
  gap: 6px;
}
.stake-row .input {
  text-align: center;
  font-weight: 700;
}
.center {
  text-align: center;
  margin-top: 8px;
}
.lower {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.sec {
  font-size: var(--fs-sm);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.sec.flat {
  padding: 0 0 8px;
  border: 0;
}
.pl {
  display: grid;
  grid-template-columns: 1fr auto 70px;
  gap: 10px;
  padding: 8px 14px;
  font-size: var(--fs-sm);
  border-bottom: 1px solid var(--border);
}
.pl span:last-child {
  text-align: right;
  font-weight: 700;
}
.mono {
  font-family: ui-monospace, monospace;
  font-size: 10px;
  word-break: break-all;
}
code {
  font-size: 11px;
}
@media (max-width: 760px) {
  .game,
  .lower {
    grid-template-columns: 1fr;
  }
  .stage {
    height: 260px;
  }
  .big {
    font-size: 44px;
  }
}
</style>
