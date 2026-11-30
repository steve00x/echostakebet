<script setup lang="ts">
// Live match tracker. Everything shown comes from real match data: the score,
// the latest event, pressure from shots/corners, and win probability from the
// live odds. There is no simulated ball, so nothing here pretends to be data
// we do not have.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import TeamCrest from './TeamCrest.vue';
import type { MatchEvent, MatchStats, OutcomeDTO } from '@/api/types';

const props = defineProps<{
  sport: string;
  home: string;
  away: string;
  homeScore: number;
  awayScore: number;
  minute: number;
  duration: number;
  real: boolean;
  events: MatchEvent[];
  stats: MatchStats | null;
  winOdds: OutcomeDTO[];
}>();

// ---- Score flash ----
const flash = ref<{ side: 'home' | 'away'; text: string } | null>(null);
let flashTimer: ReturnType<typeof setTimeout> | undefined;
const SCORE_WORD: Record<string, string> = { soccer: 'GOAL!', icehockey: 'GOAL!', basketball: 'SCORE', rugby: 'TRY!', tennis: 'GAME' };
watch(
  () => [props.homeScore, props.awayScore] as const,
  ([h, a], [ph, pa]) => {
    if (ph === undefined) return;
    const side = h > ph ? 'home' : a > pa ? 'away' : null;
    if (!side) return;
    flash.value = { side, text: SCORE_WORD[props.sport] ?? 'SCORE' };
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => (flash.value = null), 4500);
  },
);
onBeforeUnmount(() => clearTimeout(flashTimer));

// ---- Pressure (who is on top) from match stats ----
const pressure = computed(() => {
  const s = props.stats;
  if (!s) return null;
  const h = s.shots[0] + s.onTarget[0] * 2 + s.corners[0] * 0.7;
  const a = s.shots[1] + s.onTarget[1] * 2 + s.corners[1] * 0.7;
  if (h + a < 2) return null;
  return h / (h + a);
});
const attacking = computed(() => (pressure.value == null ? null : pressure.value > 0.58 ? 'home' : pressure.value < 0.42 ? 'away' : null));

// ---- Win probability from the live price ----
const winProb = computed(() => {
  const o = props.winOdds.filter((x) => x.status === 'active' && x.odds > 1);
  if (o.length < 2) return null;
  const inv = o.map((x) => 1 / x.odds);
  const sum = inv.reduce((a, b) => a + b, 0);
  const by = (code: string) => {
    const i = o.findIndex((x) => x.code === code);
    return i < 0 ? 0 : inv[i]! / sum;
  };
  return { home: by('1'), draw: by('X'), away: by('2') };
});
const pct = (v: number) => `${Math.round(v * 100)}%`;

const last = computed(() => [...props.events].reverse().find((e) => e.type !== 'period') ?? null);
const lastText = computed(() => {
  const e = last.value;
  if (!e) return null;
  const team = e.side === 'home' ? props.home : e.side === 'away' ? props.away : '';
  const what = e.type === 'goal' ? 'Goal' : e.type === 'yellow' ? 'Yellow card' : e.type === 'red' ? 'Red card' : e.detail ?? 'Update';
  return `${e.minute}' ${what}${e.player ? ` · ${e.player}` : ''}${team ? ` (${team})` : ''}`;
});
const lastIcon = computed(() => (last.value?.type === 'goal' ? 'soccer' : last.value?.type === 'red' || last.value?.type === 'yellow' ? 'card' : 'info'));
const clock = computed(() => (props.real ? 'Live' : `${Math.min(props.minute, props.duration)}'`));
</script>

<template>
  <section class="tracker card" :class="[sport, attacking && `atk-${attacking}`]" :aria-label="$t('Live match tracker')">
    <div class="field">
      <!-- Playing surface by sport -->
      <svg v-if="sport === 'soccer' || sport === 'rugby'" viewBox="0 0 400 200" preserveAspectRatio="none" class="lines" aria-hidden="true">
        <rect x="6" y="6" width="388" height="188" rx="4" />
        <line x1="200" y1="6" x2="200" y2="194" />
        <circle cx="200" cy="100" r="30" />
        <template v-if="sport === 'soccer'">
          <rect x="6" y="50" width="56" height="100" /><rect x="338" y="50" width="56" height="100" />
          <rect x="6" y="78" width="20" height="44" /><rect x="374" y="78" width="20" height="44" />
          <path d="M62 78 A30 30 0 0 1 62 122" /><path d="M338 78 A30 30 0 0 0 338 122" />
        </template>
        <template v-else>
          <line x1="50" y1="6" x2="50" y2="194" /><line x1="350" y1="6" x2="350" y2="194" />
          <line x1="120" y1="6" x2="120" y2="194" stroke-dasharray="6 6" /><line x1="280" y1="6" x2="280" y2="194" stroke-dasharray="6 6" />
        </template>
      </svg>
      <svg v-else-if="sport === 'basketball'" viewBox="0 0 400 200" preserveAspectRatio="none" class="lines" aria-hidden="true">
        <rect x="6" y="6" width="388" height="188" rx="4" />
        <line x1="200" y1="6" x2="200" y2="194" /><circle cx="200" cy="100" r="24" />
        <rect x="6" y="70" width="70" height="60" /><rect x="324" y="70" width="70" height="60" />
        <path d="M6 22 H40 A86 86 0 0 1 40 178 H6" /><path d="M394 22 H360 A86 86 0 0 0 360 178 H394" />
      </svg>
      <svg v-else-if="sport === 'icehockey'" viewBox="0 0 400 200" preserveAspectRatio="none" class="lines" aria-hidden="true">
        <rect x="6" y="6" width="388" height="188" rx="40" />
        <line x1="200" y1="6" x2="200" y2="194" class="red" /><line x1="140" y1="6" x2="140" y2="194" class="blue" /><line x1="260" y1="6" x2="260" y2="194" class="blue" />
        <circle cx="200" cy="100" r="22" /><circle cx="80" cy="60" r="16" /><circle cx="80" cy="140" r="16" /><circle cx="320" cy="60" r="16" /><circle cx="320" cy="140" r="16" />
        <line x1="30" y1="6" x2="30" y2="194" class="red" /><line x1="370" y1="6" x2="370" y2="194" class="red" />
      </svg>
      <svg v-else viewBox="0 0 400 200" preserveAspectRatio="none" class="lines" aria-hidden="true">
        <rect x="40" y="16" width="320" height="168" /><line x1="200" y1="16" x2="200" y2="184" />
        <line x1="40" y1="40" x2="360" y2="40" /><line x1="40" y1="160" x2="360" y2="160" />
        <line x1="120" y1="40" x2="120" y2="160" /><line x1="280" y1="40" x2="280" y2="160" /><line x1="120" y1="100" x2="280" y2="100" />
      </svg>

      <!-- Pressure glow on the side that is attacking -->
      <div class="glow home" aria-hidden="true" />
      <div class="glow away" aria-hidden="true" />

      <div class="over">
        <div class="team"><TeamCrest :name="home" :size="34" /><span class="nm">{{ home }}</span></div>
        <div class="mid">
          <span class="clock"><span class="dot" />{{ clock }}</span>
          <span class="sc num">{{ homeScore }}<i>:</i>{{ awayScore }}</span>
          <span v-if="attacking" class="atk small">{{ attacking === 'home' ? home : away }} on the attack</span>
        </div>
        <div class="team r"><span class="nm">{{ away }}</span><TeamCrest :name="away" :size="34" /></div>
      </div>

      <Transition name="pop">
        <div v-if="flash" class="flash" :class="flash.side" role="status">
          <strong>{{ $t(flash.text) }}</strong><span>{{ flash.side === 'home' ? home : away }}</span>
        </div>
      </Transition>
    </div>

    <div v-if="lastText" class="last small"><AppIcon :name="lastIcon" :size="14" /> {{ lastText }}</div>

    <div v-if="pressure != null || winProb" class="legend small">
      <span><i class="sw home" />{{ home }}</span><span v-if="winProb?.draw"><i class="sw draw" />{{ $t('Draw') }}</span><span><i class="sw away" />{{ away }}</span>
    </div>
    <div v-if="pressure != null" class="bar-row">
      <span class="lbl small muted">{{ $t('Pressure') }}</span>
      <div class="bar" role="img" :aria-label="`Pressure: ${home} ${pct(pressure)}, ${away} ${pct(1 - pressure)}`">
        <span class="b-home" :style="{ width: pct(pressure) }" /><span class="b-away" :style="{ width: pct(1 - pressure) }" />
      </div>
      <span class="vals small num">{{ pct(pressure) }} · {{ pct(1 - pressure) }}</span>
    </div>
    <div v-if="winProb" class="bar-row">
      <span class="lbl small muted">{{ $t('Win chance') }}</span>
      <div class="bar" role="img" :aria-label="`Win probability from live odds: ${home} ${pct(winProb.home)}${winProb.draw ? `, draw ${pct(winProb.draw)}` : ''}, ${away} ${pct(winProb.away)}`">
        <span class="b-home" :style="{ width: pct(winProb.home) }" />
        <span v-if="winProb.draw" class="b-draw" :style="{ width: pct(winProb.draw) }" />
        <span class="b-away" :style="{ width: pct(winProb.away) }" />
      </div>
      <span class="vals small num">{{ pct(winProb.home) }}<template v-if="winProb.draw"> · {{ pct(winProb.draw) }}</template> · {{ pct(winProb.away) }}</span>
    </div>
    <p v-if="winProb" class="note small muted">{{ $t('Win chance is worked out from the current live odds.') }}</p>
  </section>
</template>

<style scoped>
.tracker {
  overflow: hidden;
  padding-bottom: 10px;
}
.field {
  position: relative;
  aspect-ratio: 2 / 1;
  max-height: 260px;
  width: 100%;
  overflow: hidden;
  background: linear-gradient(90deg, #1d6b3a 0 12.5%, #1a6234 12.5% 25%, #1d6b3a 25% 37.5%, #1a6234 37.5% 50%, #1d6b3a 50% 62.5%, #1a6234 62.5% 75%, #1d6b3a 75% 87.5%, #1a6234 87.5%);
}
.basketball .field {
  background: linear-gradient(180deg, #b9773d, #a8682f);
}
.icehockey .field {
  background: linear-gradient(180deg, #e8eef5, #d6e0ea);
}
.tennis .field {
  background: #2e6fa8;
}
.lines {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: rgb(255 255 255 / 0.55);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}
.lines * {
  vector-effect: non-scaling-stroke;
}
.basketball .lines {
  stroke: rgb(255 255 255 / 0.7);
}
.icehockey .lines {
  stroke: rgb(30 60 110 / 0.35);
}
.icehockey .lines .red {
  stroke: rgb(210 40 50 / 0.55);
}
.icehockey .lines .blue {
  stroke: rgb(40 80 200 / 0.5);
}
.glow {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 45%;
  opacity: 0;
  transition: opacity 0.8s var(--ease);
  pointer-events: none;
}
/* Home attacks to the right, away to the left. */
.glow.home {
  right: 0;
  background: linear-gradient(270deg, color-mix(in srgb, var(--series-1) 60%, transparent), transparent);
}
.glow.away {
  left: 0;
  background: linear-gradient(90deg, color-mix(in srgb, var(--series-2) 60%, transparent), transparent);
}
.atk-home .glow.home,
.atk-away .glow.away {
  opacity: 0.75;
  animation: breathe 2.4s ease-in-out infinite;
}
@keyframes breathe {
  50% {
    opacity: 0.4;
  }
}
.over {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 12px;
  background: radial-gradient(60% 70% at 50% 50%, rgb(0 0 0 / 0.42), transparent 75%);
}
.team {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: #fff;
  text-shadow: 0 1px 4px rgb(0 0 0 / 0.6);
}
.team.r {
  justify-content: flex-end;
}
.team .nm {
  font-weight: 800;
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mid {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  color: #fff;
  text-shadow: 0 2px 8px rgb(0 0 0 / 0.6);
}
.clock {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border-radius: var(--pill);
  background: rgb(0 0 0 / 0.45);
  font-size: var(--fs-xs);
  font-weight: 800;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ff4d4d;
  animation: blink 1.2s ease-in-out infinite;
}
@keyframes blink {
  50% {
    opacity: 0.25;
  }
}
.sc {
  font-family: var(--display);
  font-size: 42px;
  font-weight: 700;
  line-height: 1;
}
.sc i {
  font-style: normal;
  opacity: 0.6;
  margin: 0 4px;
}
.atk {
  padding: 2px 8px;
  border-radius: var(--pill);
  background: rgb(0 0 0 / 0.4);
  font-weight: 700;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.flash {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px 22px;
  border-radius: var(--r-lg);
  color: #fff;
  box-shadow: 0 10px 40px rgb(0 0 0 / 0.4);
}
.flash.home {
  right: 8%;
  background: var(--series-1);
}
.flash.away {
  left: 8%;
  background: var(--series-2);
}
.flash strong {
  font-family: var(--display);
  font-size: 30px;
  letter-spacing: 0.02em;
}
.pop-enter-active {
  transition: transform 0.35s cubic-bezier(0.2, 1.6, 0.4, 1), opacity 0.2s;
}
.pop-leave-active {
  transition: opacity 0.4s;
}
.pop-enter-from {
  transform: translateY(-50%) scale(0.4);
  opacity: 0;
}
.pop-leave-to {
  opacity: 0;
}
.last {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px 2px;
  font-weight: 700;
}
.bar-row {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 8px 14px 0;
}
.bar {
  display: flex;
  gap: 2px;
  height: 8px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface-2);
}
.bar span {
  height: 100%;
  border-radius: 4px;
  transition: width 0.8s var(--ease);
}
.b-home {
  background: var(--series-1);
}
.b-draw {
  background: var(--faint);
}
.b-away {
  background: var(--series-2);
}
.vals {
  font-weight: 700;
  color: var(--muted);
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  padding: 10px 14px 0;
  color: var(--muted);
  font-weight: 700;
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sw {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
.sw.home {
  background: var(--series-1);
}
.sw.draw {
  background: var(--faint);
}
.sw.away {
  background: var(--series-2);
}
.note {
  margin: 6px 14px 0;
}
@media (max-width: 560px) {
  .sc {
    font-size: 32px;
  }
  .team .nm {
    display: none;
  }
  .atk {
    max-width: 140px;
  }
  .bar-row {
    grid-template-columns: 70px minmax(0, 1fr);
  }
  .vals {
    grid-column: 2;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dot,
  .atk-home .glow.home,
  .atk-away .glow.away {
    animation: none;
  }
}
</style>
