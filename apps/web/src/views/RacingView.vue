<script setup lang="ts">
// EchoStake Racing: original virtual horse racing. A race every 2.5 minutes:
// the race card, a bet slip (Win, Place, Forecast), the race itself (animated
// here from the fixed result the server reveals at the off), results and your
// bets. Free credits by default; real money only when switched on by the CEO.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { formatKESExact } from '@/utils/format';
import { sfx } from '@/utils/gameAudio';
import { t } from '@/i18n';

interface Runner { no: number; name: string; silk: [string, string]; rating: number; form: string; win: number; place: number }
interface Race { id: number; offAt: number; closesAt: number; endsAt: number; status: 'open' | 'running' | 'done'; seedHash: string; serverSeed: string | null; runners: Runner[]; finish: number[] | null; times: number[] | null }
interface Overview {
  enabled: boolean; mode: 'free' | 'real'; serverNow: number; raceEvery: number; closeBefore: number; playMs: number;
  limits: { min: number; max: number };
  margin: number;
  me: { currency: 'real' | 'free'; credits: number; balance: number | null } | null;
  races: Race[];
}
interface Bet { id: number; raceId: number; type: 'win' | 'place' | 'forecast'; picks: { no: number; name: string }[]; odds: number; stake: number; currency: 'real' | 'free'; potentialWin: number; payout: number; status: string }

const auth = useAuth();
const ui = useUi();
const ov = ref<Overview | null>(null);
const bets = ref<Bet[]>([]);
const skew = ref(0); // server time - local time
const now = ref(Date.now());
const serverNow = () => now.value + skew.value;

async function load() {
  try {
    const r = await get<Overview>('/racing');
    skew.value = r.serverNow - Date.now();
    ov.value = r;
    if (auth.loggedIn) bets.value = (await get<{ bets: Bet[] }>('/racing/bets')).bets;
  } catch {
    /* keep what we have */
  }
}

// ---- Which race is where ----
const running = computed(() => ov.value?.races.find((r) => r.status === 'running' || (r.status === 'open' && r.offAt <= serverNow())) ?? null);
const lastDone = computed(() => [...(ov.value?.races ?? [])].reverse().find((r) => r.status === 'done') ?? null);
const nextRace = computed(() => ov.value?.races.find((r) => r.status === 'open' && r.closesAt > serverNow()) ?? null);
/** The race on the big screen: the one running, else the last finished. */
const shown = computed(() => running.value ?? lastDone.value);
const results = computed(() => (ov.value?.races ?? []).filter((r) => r.status === 'done').reverse());
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const closesIn = computed(() => (nextRace.value ? nextRace.value.closesAt - serverNow() : 0));

// ---- The race animation ----
// Each horse crosses the line at its own finishing time; along the way a smooth,
// seeded wobble lets the pack swap places, fading out so the result is exact at the line.
const RACE_VIEW_S = 3; // the start of the race on screen begins at the off
const elapsed = computed(() => (shown.value ? (serverNow() - shown.value.offAt) / 1000 - RACE_VIEW_S : -1));
function hashNum(s: string, k: number) {
  let h = 2166136261 ^ k;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}
const lanes = computed(() => {
  const r = shown.value;
  if (!r?.finish || !r.times) return [];
  const e = elapsed.value;
  return r.runners.map((ru) => {
    const rank = r.finish!.indexOf(ru.no);
    const T = r.times![rank]!;
    const x = Math.max(0, Math.min(1.04, e / T));
    const a = hashNum(r.seedHash, ru.no);
    const b = hashNum(r.seedHash, ru.no + 50);
    const wob = Math.sin(Math.PI * Math.min(1, x)) * 0.05 * Math.sin(e * (0.35 + a * 0.4) + b * 6.28);
    return { ...ru, rank, T, p: Math.max(0, Math.min(1.04, x + (x < 1 ? wob : 0))) };
  });
});
const finished = computed(() => !!shown.value?.times && elapsed.value >= shown.value.times[shown.value.times.length - 1]! + 0.5);
const commentary = computed(() => {
  const r = shown.value;
  if (!r || !r.finish) return '';
  const e = elapsed.value;
  if (e < 0) return t("They're under starter's orders…");
  if (finished.value) {
    const w = r.runners[r.finish[0]! - 1]!;
    const photo = r.times![1]! - r.times![0]! < 0.06;
    return photo ? t('Photo finish! {name} gets the verdict by a whisker!', { name: w.name }) : t('{name} wins it!', { name: w.name });
  }
  const order = [...lanes.value].sort((x, y) => y.p - x.p);
  const lead = order[0]!;
  const second = order[1]!;
  if (lead.p < 0.08) return t("And they're off!");
  if (lead.p > 0.8) return t('Into the final furlong: {a} from {b}!', { a: lead.name, b: second.name });
  if (lead.p - second.p < 0.012) return t('{a} and {b} neck and neck!', { a: lead.name, b: second.name });
  return t('{a} leads the field', { a: lead.name });
});
// Sounds: the off and the finish.
watch(() => elapsed.value >= 0 && elapsed.value < 1, (start) => start && sfx.tick(1));
watch(finished, (f) => {
  if (f) {
    sfx.bigWin();
    void load();
  }
});

// ---- Bet slip ----
type BType = 'win' | 'place' | 'forecast';
const bType = ref<BType>('win');
const picks = ref<number[]>([]);
const stake = ref(100);
const busy = ref(false);
watch(() => nextRace.value?.id, () => (picks.value = []));
watch(bType, () => (picks.value = []));
function pick(no: number, type: BType) {
  if (type !== bType.value) bType.value = type;
  if (type === 'forecast') {
    if (picks.value.includes(no)) picks.value = picks.value.filter((p) => p !== no);
    else if (picks.value.length < 2) picks.value = [...picks.value, no];
    else picks.value = [picks.value[0]!, no];
  } else picks.value = picks.value[0] === no ? [] : [no];
}
const runnerOf = (no: number) => nextRace.value?.runners[no - 1];
/** Forecast odds as the server prices them (same formula), for the slip preview. */
function forecastPreview(a: number, b: number) {
  const rs = nextRace.value?.runners ?? [];
  const w = rs.map((r) => Math.pow(r.rating / 60, 7));
  const W = w.reduce((x, y) => x + y, 0);
  const p = (w[a - 1]! / W) * (w[b - 1]! / (W - w[a - 1]!));
  return Math.min(500, Math.max(1.01, Math.round(((1 - (ov.value?.margin ?? 0.1)) / p) * 100) / 100));
}
const slipOdds = computed(() => {
  if (!picks.value.length) return null;
  if (bType.value === 'forecast') return picks.value.length === 2 ? forecastPreview(picks.value[0]!, picks.value[1]!) : null;
  const r = runnerOf(picks.value[0]!);
  return r ? (bType.value === 'win' ? r.win : r.place) : null;
});
const isReal = computed(() => ov.value?.me?.currency === 'real');
const fmt = (cents: number) => (isReal.value ? formatKESExact(cents) : `${(cents / 100).toLocaleString('en-KE', { maximumFractionDigits: 2 })} ${t('credits')}`);
const potential = computed(() => (slipOdds.value ? Math.round(stake.value * 100 * slipOdds.value) : 0));

async function placeBet() {
  if (!auth.loggedIn) return ui.toast(t('Log in to bet on the races'), 'info');
  if (!nextRace.value || !slipOdds.value) return;
  busy.value = true;
  try {
    await post('/racing/bets', { raceId: nextRace.value.id, type: bType.value, picks: picks.value, stake: stake.value, idempotencyKey: `rc-${nextRace.value.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` });
    sfx.bet();
    ui.toast(t('Bet placed. Good luck!'), 'success');
    picks.value = [];
    await load();
    if (isReal.value) void auth.refreshMe?.();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not place the bet'), 'error');
  } finally {
    busy.value = false;
  }
}
const typeLabel = (b: BType) => ({ win: t('Win'), place: t('Place'), forecast: t('Forecast') })[b];

// ---- Clock ----
let clock: ReturnType<typeof setInterval> | undefined;
let poll: ReturnType<typeof setInterval> | undefined;
let raf = 0;
const tickFrame = () => {
  now.value = Date.now();
  raf = requestAnimationFrame(tickFrame);
};
onMounted(() => {
  void load();
  raf = requestAnimationFrame(tickFrame);
  poll = setInterval(load, 8000);
  // Refresh as each race goes off or betting closes.
  clock = setInterval(() => {
    const r = nextRace.value;
    if (r && r.closesAt - serverNow() < 0) void load();
  }, 1000);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  clearInterval(poll);
  clearInterval(clock);
});
</script>

<template>
  <div class="page racing">
    <header class="rh">
      <div>
        <h1>{{ $t('EchoStake Racing') }}</h1>
        <p class="muted small">{{ $t('Virtual horse racing · a race every 2½ minutes · provably fair') }}</p>
      </div>
      <span v-if="ov?.me" class="wallet" :class="{ real: isReal }">
        <template v-if="isReal">💰 {{ formatKESExact(ov.me.balance ?? 0) }}</template>
        <template v-else>🎟️ {{ fmt(ov.me.credits) }}</template>
      </span>
    </header>
    <p v-if="ov && !isReal" class="free-note small">{{ $t('Free play: credits have no cash value. You get 1,000 free credits every day.') }}</p>
    <p v-if="ov && !ov.enabled" class="card card-pad muted">{{ $t('Horse racing is paused right now.') }}</p>

    <!-- The track -->
    <section class="track-card">
      <div class="track-head">
        <span v-if="running && elapsed >= 0 && !finished" class="live"><i />{{ $t('LIVE') }}</span>
        <span v-else-if="shown" class="small muted">{{ $t('Race {n}', { n: shown.id }) }} · {{ $t('Result') }}</span>
        <span class="comm">{{ commentary }}</span>
      </div>
      <svg class="track" viewBox="0 0 1000 420" aria-hidden="true">
        <defs>
          <linearGradient id="rc-turf" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#0d5a3b" /><stop offset="1" stop-color="#08402a" />
          </linearGradient>
          <radialGradient id="rc-lamp" cx="50%" cy="0%" r="80%">
            <stop offset="0" stop-color="#ffe9b8" stop-opacity=".18" /><stop offset="1" stop-color="#ffe9b8" stop-opacity="0" />
          </radialGradient>
        </defs>
        <rect width="1000" height="420" fill="url(#rc-turf)" />
        <rect v-for="k in 10" :key="k" :x="(k - 1) * 100" y="0" width="50" height="420" fill="#fff" opacity=".025" />
        <rect width="1000" height="420" fill="url(#rc-lamp)" />
        <!-- lanes -->
        <line v-for="k in 9" :key="`l${k}`" x1="0" :y1="10 + (k - 1) * 50" x2="1000" :y2="10 + (k - 1) * 50" stroke="#e9fff5" stroke-opacity=".12" />
        <!-- rails, start and finish -->
        <rect x="0" y="0" width="1000" height="6" fill="#f5f1e7" opacity=".85" />
        <rect x="0" y="414" width="1000" height="6" fill="#f5f1e7" opacity=".85" />
        <rect x="60" y="6" width="3" height="408" fill="#f5f1e7" opacity=".4" />
        <g transform="translate(930 6)">
          <rect width="8" height="408" fill="#d6b46a" />
          <rect v-for="k in 20" :key="`c${k}`" x="0" :y="(k - 1) * 20.4" width="8" height="10.2" fill="#101412" />
        </g>
        <!-- runners -->
        <g v-for="h in lanes" :key="h.no" :transform="`translate(${60 + h.p * 870} ${35 + (h.no - 1) * 50})`" class="horse">
          <ellipse cx="-6" cy="16" rx="34" ry="5" fill="#000" opacity=".3" />
          <!-- horse -->
          <path d="M-36 2 C-30 -8 -10 -10 6 -8 L18 -18 L26 -16 L22 -6 C26 -2 24 6 16 6 L-26 8 C-34 8 -38 6 -36 2 Z" fill="#3b2416" />
          <path class="legs" d="M-26 6 L-30 18 M-20 6 L-16 18 M8 6 L4 18 M14 5 L18 17" stroke="#2a180e" stroke-width="3.2" stroke-linecap="round" />
          <path d="M-36 2 L-44 6 L-40 0 Z" fill="#1d120a" />
          <!-- jockey in silks -->
          <path d="M-8 -10 L4 -24 L10 -20 L0 -8 Z" :fill="h.silk[0]" stroke="#000" stroke-opacity=".25" />
          <circle cx="7" cy="-27" r="4.5" :fill="h.silk[1]" />
          <rect x="-6" y="-14" width="8" height="4" :fill="h.silk[1]" opacity=".9" />
          <!-- saddle cloth number -->
          <rect x="-16" y="-6" width="12" height="9" rx="1.5" :fill="h.silk[0]" stroke="#f5f1e7" stroke-width=".8" />
          <text x="-10" y="1.5" class="no" text-anchor="middle">{{ h.no }}</text>
        </g>
      </svg>
      <!-- Placings after the line -->
      <ol v-if="finished && shown?.finish" class="placings">
        <li v-for="(no, k) in shown.finish.slice(0, 3)" :key="no" :class="`p${k + 1}`">
          <span class="pos">{{ k + 1 }}</span>
          <span class="silk" :style="{ background: `linear-gradient(135deg, ${shown.runners[no - 1]!.silk[0]} 50%, ${shown.runners[no - 1]!.silk[1]} 50%)` }" />
          <strong>{{ shown.runners[no - 1]!.name }}</strong>
        </li>
      </ol>
    </section>

    <div class="cols">
      <!-- Race card -->
      <section v-if="nextRace" class="card card-pad card-race">
        <div class="ch">
          <h2>{{ $t('Race {n}', { n: nextRace.id }) }}</h2>
          <span class="countdown" :class="{ soon: closesIn < 30_000 }">{{ $t('Closes in {t}', { t: mmss(closesIn) }) }}</span>
        </div>
        <div class="types" role="tablist">
          <button v-for="b in (['win', 'place', 'forecast'] as const)" :key="b" role="tab" :aria-selected="bType === b" :class="{ on: bType === b }" @click="bType = b">{{ typeLabel(b) }}</button>
        </div>
        <p v-if="bType === 'forecast'" class="small muted hint">{{ $t('Pick the winner first, then the horse to finish second.') }}</p>
        <p v-else-if="bType === 'place'" class="small muted hint">{{ $t('Your horse must finish in the first three.') }}</p>
        <ul class="runners">
          <li v-for="r in nextRace.runners" :key="r.no" class="rn" :class="{ on: picks.includes(r.no) }">
            <span class="silk big" :style="{ background: `linear-gradient(135deg, ${r.silk[0]} 50%, ${r.silk[1]} 50%)` }"><b>{{ r.no }}</b></span>
            <span class="rinfo">
              <strong>{{ r.name }}</strong>
              <span class="small muted">{{ $t('Form') }} <span class="num">{{ r.form }}</span> · {{ $t('Rating') }} <span class="num">{{ r.rating }}</span></span>
            </span>
            <button v-if="bType !== 'forecast'" class="odd" :class="{ sel: picks[0] === r.no }" @click="pick(r.no, bType)">
              <span class="num">{{ (bType === 'win' ? r.win : r.place).toFixed(2) }}</span>
            </button>
            <button v-else class="odd" :class="{ sel: picks.includes(r.no) }" @click="pick(r.no, 'forecast')">
              {{ picks[0] === r.no ? $t('1st') : picks[1] === r.no ? $t('2nd') : $t('Pick') }}
            </button>
          </li>
        </ul>
      </section>

      <!-- Bet slip, your bets, results -->
      <aside class="side">
        <section class="card card-pad slip">
          <h2>{{ $t('Bet slip') }}</h2>
          <p v-if="!picks.length" class="muted small">{{ $t('Tap the odds of a horse to add it.') }}</p>
          <template v-else>
            <p class="small">
              <strong>{{ typeLabel(bType) }}</strong> ·
              <span v-for="(p, k) in picks" :key="p">{{ k ? ' → ' : '' }}#{{ p }} {{ runnerOf(p)?.name }}</span>
            </p>
            <p v-if="slipOdds" class="small">{{ $t('Odds') }} <strong class="num">{{ slipOdds.toFixed(2) }}</strong></p>
            <div class="stakes">
              <button v-for="q in [50, 100, 200, 500]" :key="q" :class="{ on: stake === q }" @click="stake = q">{{ q }}</button>
              <input v-model.number="stake" class="input" type="number" :min="ov?.limits.min ?? 1" :max="ov?.limits.max ?? 100000" :aria-label="$t('Stake')" />
            </div>
            <p v-if="slipOdds" class="small muted">{{ $t('Possible return') }} <strong class="num ret">{{ fmt(potential) }}</strong></p>
            <button class="btn btn-primary btn-block" :disabled="busy || !slipOdds || !ov?.enabled" @click="placeBet">
              {{ isReal ? $t('Place bet') : $t('Place bet (free credits)') }}
            </button>
          </template>
          <RouterLink v-if="!auth.loggedIn" to="/login?redirect=/racing" class="small">{{ $t('Log in to bet on the races') }}</RouterLink>
        </section>

        <section v-if="bets.length" class="card card-pad">
          <h2>{{ $t('Your bets') }}</h2>
          <div v-for="b in bets.slice(0, 8)" :key="b.id" class="bet" :class="b.status">
            <span class="small">
              <strong>{{ typeLabel(b.type) }}</strong> {{ b.picks.map((p) => `#${p.no} ${p.name}`).join(' → ') }}
              <span class="muted"> · {{ $t('Race {n}', { n: b.raceId }) }}</span>
            </span>
            <span class="small num st">
              {{ b.status === 'won' ? `+${(b.currency === 'real' ? formatKESExact(b.payout) : (b.payout / 100).toLocaleString())}` : b.status === 'lost' ? $t('Lost') : `@${b.odds.toFixed(2)}` }}
            </span>
          </div>
        </section>

        <section v-if="results.length" class="card card-pad">
          <h2>{{ $t('Results') }}</h2>
          <div v-for="r in results.slice(0, 5)" :key="r.id" class="res small">
            <span class="muted">{{ $t('Race {n}', { n: r.id }) }}</span>
            <span>🥇 {{ r.runners[r.finish![0]! - 1]!.name }} <span class="muted">· 2. #{{ r.finish![1] }} · 3. #{{ r.finish![2] }}</span></span>
            <details>
              <summary class="muted">{{ $t('Check it was fair') }}</summary>
              <p class="mono">{{ $t('Fingerprint shown before the race') }}: {{ r.seedHash.slice(0, 24) }}…</p>
              <p class="mono">{{ $t('Secret code revealed after') }}: {{ r.serverSeed?.slice(0, 24) }}…</p>
            </details>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.racing {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.rh {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.rh h1 {
  margin: 0;
  font-family: var(--display);
  background: var(--gold-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.rh p {
  margin: 2px 0 0;
}
.wallet {
  padding: 8px 14px;
  border-radius: var(--pill);
  border: 1px solid var(--hairline);
  background: var(--emerald-grad);
  color: #fff;
  font-weight: 800;
  white-space: nowrap;
}
.free-note {
  margin: -6px 0 0;
  color: #39dda0;
}
.track-card {
  position: relative;
  border-radius: var(--r-lg);
  overflow: hidden;
  border: 1px solid rgba(214, 180, 106, 0.35);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
  background: #06140e;
}
.track-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 8px 14px;
  background: linear-gradient(90deg, #040605, #0b2a1d);
  border-bottom: 1px solid rgba(214, 180, 106, 0.25);
}
.comm {
  flex: 1;
  color: #f5f1e7;
  font-weight: 700;
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.live {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: var(--pill);
  background: rgba(255, 90, 110, 0.15);
  border: 1px solid rgba(255, 90, 110, 0.4);
  color: #ff8a98;
  font-weight: 900;
  font-size: 11px;
}
.live i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ff5a6e;
  animation: rc-pulse 1.2s infinite;
}
.track {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 1000 / 420;
}
.horse .legs {
  animation: rc-gallop 0.32s linear infinite;
  transform-box: fill-box;
  transform-origin: top;
}
.no {
  font: 800 8px/1 'Space Grotesk', Arial, sans-serif;
  fill: #fff;
}
.placings {
  position: absolute;
  left: 50%;
  top: 54%;
  transform: translate(-50%, -50%);
  margin: 0;
  padding: 12px 16px;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-radius: 16px;
  background: rgba(5, 8, 7, 0.88);
  border: 1px solid rgba(214, 180, 106, 0.5);
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.6);
  animation: rc-in 0.4s var(--ease);
}
.placings li {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #fff;
}
.pos {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  font-weight: 900;
  background: rgba(255, 255, 255, 0.1);
}
.p1 .pos {
  background: var(--gold-grad);
  color: #15110a;
}
.silk {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.3);
  flex: none;
}
.silk.big {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 10px;
}
.silk.big b {
  font-size: 13px;
  color: #fff;
  text-shadow: 0 1px 3px #000;
}
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.side {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.card h2 {
  margin: 0 0 10px;
  font-size: var(--fs-lg);
}
.ch {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.countdown {
  padding: 4px 10px;
  border-radius: var(--pill);
  background: rgba(214, 180, 106, 0.14);
  color: #e6c987;
  font-weight: 800;
  font-size: var(--fs-sm);
}
.countdown.soon {
  background: rgba(255, 90, 110, 0.15);
  color: #ff8a98;
}
.types {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
.types button {
  flex: 1;
  min-height: 38px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--muted);
  font-weight: 800;
}
.types button.on {
  background: var(--gold-grad);
  color: #15110a;
  border-color: transparent;
}
.hint {
  margin: 0 0 6px;
}
.runners {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rn {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  border-radius: 14px;
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.025);
}
.rn.on {
  border-color: rgba(214, 180, 106, 0.5);
  background: rgba(214, 180, 106, 0.07);
}
.rinfo {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.rinfo strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.odd {
  min-width: 70px;
  min-height: 42px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--border) 70%, #d6b46a);
  background: var(--odds-bg);
  color: var(--text);
  font-weight: 800;
}
.odd.sel {
  background: var(--gold-grad);
  color: #15110a;
  border-color: transparent;
}
.stakes {
  display: flex;
  gap: 6px;
  margin: 8px 0;
}
.stakes button {
  min-width: 46px;
  min-height: 38px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font-weight: 800;
}
.stakes button.on {
  border-color: #d6b46a;
  color: #e6c987;
}
.stakes .input {
  flex: 1;
  min-width: 0;
}
.ret {
  color: #39dda0;
}
.bet,
.res {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.res {
  flex-direction: column;
}
.bet.won .st {
  color: #39dda0;
  font-weight: 800;
}
.bet.lost .st {
  color: var(--muted);
}
.mono {
  margin: 4px 0 0;
  font-family: ui-monospace, monospace;
  font-size: 11px;
  word-break: break-all;
  color: var(--muted);
}
@keyframes rc-gallop {
  50% {
    transform: scaleY(0.75) skewX(12deg);
  }
}
@keyframes rc-pulse {
  50% {
    opacity: 0.35;
  }
}
@keyframes rc-in {
  from {
    opacity: 0;
    transform: translate(-50%, -40%);
  }
}
@media (max-width: 860px) {
  .cols {
    grid-template-columns: 1fr;
  }
}
@media (prefers-reduced-motion: reduce) {
  .horse .legs,
  .live i {
    animation: none;
  }
}
</style>
