<script setup lang="ts">
// The flight stage. EchoStake's own "Echo" comet rides the multiplier curve,
// pulsing sonar rings as it climbs and bursting when the round crashes.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { CrashStateDTO } from '@/api/types';
import { CRASH_GROWTH, msForMultiplier, multiplierAt } from '@shared/crash';
import { formatKES } from '@/utils/format';

const props = defineProps<{
  state: CrashStateDTO | null; now: () => number; bettingMs: number; players: number; staked: number;
  /** A cash-out to celebrate on the stage (changes id each time). */
  celebrate?: { id: number; text: string } | null;
}>();
const emit = defineEmits<{ multiplier: [number]; countdown: [number] }>();
let lastSec = -1;

const canvas = ref<HTMLCanvasElement | null>(null);
const multiplier = ref(1);
const remaining = ref(0);
let raf = 0;
let crashSeenAt = 0;
const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

watch(
  () => props.state?.phase,
  (p) => {
    if (p === 'crashed') {
      crashSeenAt = performance.now();
      if (!reduced) {
        shaking.value = true;
        setTimeout(() => (shaking.value = false), 520);
      }
    }
  },
);

// Shake on crash; a floating badge when the player cashes out.
const shaking = ref(false);
const badge = ref<{ id: number; text: string } | null>(null);
let badgeTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => props.celebrate?.id,
  () => {
    if (!props.celebrate) return;
    badge.value = { ...props.celebrate };
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => (badge.value = null), 1800);
  },
);
const secLeft = computed(() => Math.ceil(remaining.value / 1000));
const RING = 2 * Math.PI * 54;

// Theme colours, re-read at most once a second (theme can change at runtime).
let palette = { coral: '#ff5a4e', gold: '#ffc542', danger: '#ef4444', grid: '#333', faint: '#888' };
let paletteAt = -Infinity;
function colours(t: number) {
  if (t - paletteAt > 1000) {
    // Read from the stage itself: it keeps a dark palette in both themes.
    const s = getComputedStyle(canvas.value ?? document.documentElement);
    const v = (n: string, f: string) => s.getPropertyValue(n).trim() || f;
    palette = { coral: v('--coral', palette.coral), gold: v('--gold', palette.gold), danger: v('--danger', palette.danger), grid: v('--border', palette.grid), faint: v('--faint', palette.faint) };
    paletteAt = t;
  }
  return palette;
}

const niceStep = (span: number, steps: number[], maxTicks: number) => steps.find((s) => span / s <= maxTicks) ?? steps[steps.length - 1]!;
const hash = (n: number) => {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
};

/** EchoStake's own rocket, drawn in code: hull, coral nose and fins, porthole and a flickering flame. */
function drawRocket(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, t: number, col: typeof palette, scale: number, burning: boolean) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  // Flame (longer and brighter while flying).
  const flick = reduced ? 0.5 : hash(Math.floor(t / 45));
  const len = (burning ? 16 : 6) + flick * (burning ? 9 : 3);
  const flame = ctx.createLinearGradient(-7, 0, -7 - len, 0);
  flame.addColorStop(0, '#fff6d6');
  flame.addColorStop(0.3, col.gold);
  flame.addColorStop(0.75, col.coral);
  flame.addColorStop(1, 'transparent');
  ctx.fillStyle = flame;
  ctx.beginPath();
  ctx.moveTo(-7, -4.2);
  ctx.quadraticCurveTo(-7 - len * 0.55, -3 - flick * 2, -7 - len, 0);
  ctx.quadraticCurveTo(-7 - len * 0.55, 3 + flick * 2, -7, 4.2);
  ctx.closePath();
  ctx.fill();
  // Fins.
  ctx.fillStyle = col.coral;
  ctx.beginPath();
  ctx.moveTo(-1, -4.5);
  ctx.lineTo(-9, -10.5);
  ctx.lineTo(-6.5, -4);
  ctx.closePath();
  ctx.moveTo(-1, 4.5);
  ctx.lineTo(-9, 10.5);
  ctx.lineTo(-6.5, 4);
  ctx.closePath();
  ctx.fill();
  // Hull.
  const hull = ctx.createLinearGradient(0, -6, 0, 6);
  hull.addColorStop(0, '#ffffff');
  hull.addColorStop(1, '#bdb4cf');
  ctx.fillStyle = hull;
  ctx.beginPath();
  ctx.moveTo(15, 0);
  ctx.quadraticCurveTo(9, -6.2, -5, -5.2);
  ctx.lineTo(-7.5, -4.2);
  ctx.lineTo(-7.5, 4.2);
  ctx.lineTo(-5, 5.2);
  ctx.quadraticCurveTo(9, 6.2, 15, 0);
  ctx.fill();
  // Nose cone.
  ctx.fillStyle = col.coral;
  ctx.beginPath();
  ctx.moveTo(15, 0);
  ctx.quadraticCurveTo(12.5, -3.9, 9, -4.9);
  ctx.lineTo(9, 4.9);
  ctx.quadraticCurveTo(12.5, 3.9, 15, 0);
  ctx.fill();
  // Porthole.
  ctx.fillStyle = '#1b1530';
  ctx.beginPath();
  ctx.arc(3.2, 0, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#4fd8ff';
  ctx.beginPath();
  ctx.arc(3.2, 0, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function draw() {
  const s = props.state;
  const c = canvas.value;
  const t = performance.now();
  if (s && c) {
    const now = props.now();
    let m = 1;
    if (s.phase === 'running' && s.startedAt) m = multiplierAt(now - s.startedAt);
    else if (s.phase === 'crashed' && s.crashPoint != null) m = s.crashPoint;
    if (m !== multiplier.value) {
      multiplier.value = m;
      emit('multiplier', m);
    }
    remaining.value = s.phase === 'betting' ? Math.max(0, s.bettingEndsAt - now) : 0;
    // Countdown beeps for the last three seconds before take-off.
    const sec = s.phase === 'betting' ? Math.ceil(remaining.value / 1000) : -1;
    if (sec !== lastSec) {
      lastSec = sec;
      if (sec >= 1 && sec <= 3) emit('countdown', sec);
    }

    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const col = colours(t);

    const elapsed = s.phase === 'running' && s.startedAt ? now - s.startedAt : s.phase === 'crashed' && s.crashPoint ? msForMultiplier(s.crashPoint) : 0;
    const maxT = Math.max(10_000, elapsed * 1.15);
    const maxM = Math.max(2, m * 1.25);
    const L = 44, R = 18, T = 18, B = 26;
    const pw = w - L - R, ph = h - T - B;
    const x = (ms: number) => L + (ms / maxT) * pw;
    const y = (mm: number) => T + ph - ((mm - 1) / (maxM - 1)) * ph;

    // Drifting dot field gives a sense of speed while in flight.
    if (!reduced && s.phase !== 'betting') {
      const drift = s.phase === 'running' ? elapsed * 0.03 : msForMultiplier(s.crashPoint ?? 1) * 0.03;
      ctx.fillStyle = col.faint;
      ctx.globalAlpha = 0.18;
      const gap = 30;
      for (let gx = L - (drift % gap); gx < w; gx += gap) for (let gy = T + ((drift * 0.5) % gap); gy < h - B; gy += gap) ctx.fillRect(gx, gy, 1.5, 1.5);
      ctx.globalAlpha = 1;
    }

    // Axes: recessive grid with multiplier and time labels.
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.lineWidth = 1;
    const mStep = niceStep(maxM - 1, [0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500], 4);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let v = 1; v <= maxM; v += mStep) {
      const gy = y(v);
      ctx.strokeStyle = col.grid;
      ctx.beginPath();
      ctx.moveTo(L, gy);
      ctx.lineTo(w - R, gy);
      ctx.stroke();
      ctx.fillStyle = col.faint;
      ctx.fillText(`${+v.toFixed(2)}x`, L - 8, gy);
    }
    const sStep = niceStep(maxT / 1000, [2, 5, 10, 15, 30, 60, 120], 5);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let sec = 0; sec <= maxT / 1000; sec += sStep) ctx.fillText(`${sec}s`, x(sec * 1000), h - B + 8);

    const crashed = s.phase === 'crashed';
    const tipX = x(elapsed);
    const tipY = y(Math.exp(CRASH_GROWTH * elapsed));

    if (elapsed > 0) {
      // Area under the curve, then the curve itself.
      const path = new Path2D();
      path.moveTo(x(0), y(1));
      const steps = 90;
      for (let i = 1; i <= steps; i++) {
        const ti = (elapsed * i) / steps;
        path.lineTo(x(ti), y(Math.exp(CRASH_GROWTH * ti)));
      }
      const area = new Path2D(path);
      area.lineTo(tipX, y(1));
      area.closePath();
      const fill = ctx.createLinearGradient(0, tipY, 0, y(1));
      fill.addColorStop(0, crashed ? col.danger : col.coral);
      fill.addColorStop(1, 'transparent');
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = fill;
      ctx.fill(area);
      ctx.globalAlpha = crashed ? 0.7 : 1;
      const stroke = ctx.createLinearGradient(x(0), 0, tipX, 0);
      stroke.addColorStop(0, crashed ? col.danger : col.gold);
      stroke.addColorStop(1, crashed ? col.danger : col.coral);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(path);
      ctx.globalAlpha = 1;
    }

    const ox = elapsed > 0 ? tipX : x(0);
    const oy = elapsed > 0 ? tipY : y(1);

    if (!crashed) {
      // Sparks trailing the comet.
      if (!reduced && elapsed > 0) {
        for (let i = 1; i <= 12; i++) {
          const ti = Math.max(0, elapsed - i * 110);
          const k = 1 - i / 13;
          const jx = (hash(i + Math.floor(t / 90)) - 0.5) * 6;
          const jy = (hash(i * 3.7 + Math.floor(t / 90)) - 0.5) * 6;
          ctx.globalAlpha = 0.55 * k;
          ctx.fillStyle = i % 3 ? col.gold : col.coral;
          ctx.beginPath();
          ctx.arc(x(ti) + jx, y(Math.exp(CRASH_GROWTH * ti)) + jy, 3 * k + 0.6, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      // Echo rings: the brand's signal pulse, softer behind the rocket.
      if (!reduced) {
        const period = s.phase === 'betting' ? 1800 : 1200;
        for (let k = 0; k < 2; k++) {
          const p = ((t / period) + k / 2) % 1;
          ctx.globalAlpha = (1 - p) * 0.35;
          ctx.strokeStyle = col.coral;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(ox, oy, 14 + p * 46, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      // The rocket points along the curve; parked and gently bobbing before take-off.
      let angle = -0.55;
      if (elapsed > 150) {
        const back = elapsed - 150;
        angle = Math.atan2(tipY - y(Math.exp(CRASH_GROWTH * back)), tipX - x(back));
      }
      const bob = s.phase === 'betting' && !reduced ? Math.sin(t / 380) * 2 : 0;
      drawRocket(ctx, ox, oy + bob, angle, t, col, w < 520 ? 1.25 : 1.6, s.phase === 'running');
    } else {
      // Burst: shards fly out and fade; a shock ring expands.
      const dt = crashSeenAt ? t - crashSeenAt : 2000;
      if (!reduced && dt < 1400) {
        const fade = Math.max(0, 1 - dt / 1100);
        for (let k = 0; k < 28; k++) {
          const a = (k / 28) * Math.PI * 2 + hash(k) * 0.4;
          const sp = 0.06 + hash(k + 50) * 0.16;
          const d = sp * dt * (1 - dt / 2800);
          ctx.globalAlpha = fade;
          ctx.fillStyle = [col.coral, col.gold, col.danger][k % 3]!;
          ctx.beginPath();
          ctx.arc(ox + Math.cos(a) * d, oy + Math.sin(a) * d, 2.6 * fade + 0.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = Math.max(0, 0.6 - dt / 900);
        ctx.strokeStyle = col.danger;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ox, oy, 10 + dt * 0.22, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = col.danger;
      ctx.beginPath();
      ctx.arc(ox, oy, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  raf = requestAnimationFrame(draw);
}

onMounted(() => {
  raf = requestAnimationFrame(draw);
});
onBeforeUnmount(() => cancelAnimationFrame(raf));

const tone = computed(() => (multiplier.value >= 10 ? 'high' : multiplier.value >= 2 ? 'mid' : 'low'));
</script>

<template>
  <section class="stage card" :class="[state?.phase, { shake: shaking }]">
    <div class="art" aria-hidden="true" />
    <canvas ref="canvas" class="canvas" aria-hidden="true" />
    <div class="meta small">
      <span v-if="state" class="pill">Round #{{ state.roundId }}</span>
      <span class="pill">{{ players }} {{ players === 1 ? 'bet' : 'bets' }} · {{ formatKES(staked) }}</span>
    </div>
    <div class="overlay" aria-live="polite">
      <!-- A dark plate behind the numbers keeps them readable over the artwork and the curve. -->
      <div class="plate" aria-hidden="true" />
      <template v-if="state?.phase === 'betting'">
        <div class="ring-wrap">
          <svg class="ring" viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r="54" class="track" />
            <circle cx="60" cy="60" r="54" class="bar" :stroke-dasharray="RING" :stroke-dashoffset="RING * (1 - Math.min(1, remaining / bettingMs))" />
          </svg>
          <div :key="secLeft <= 3 ? secLeft : 'n'" class="big num count" :class="{ final: secLeft <= 3 }">{{ secLeft <= 3 ? secLeft : (remaining / 1000).toFixed(1) }}</div>
        </div>
        <div class="label">{{ secLeft <= 3 ? $t('Get ready…') : $t('Place your bets') }}</div>
      </template>
      <template v-else-if="state?.phase === 'running'">
        <div class="big num running" :class="tone">{{ multiplier.toFixed(2) }}x</div>
      </template>
      <template v-else-if="state?.phase === 'crashed'">
        <div class="label crashed">{{ $t('Crashed at') }}</div>
        <div class="big num crashed boom">{{ multiplier.toFixed(2) }}x</div>
      </template>
    </div>
    <Transition name="badge">
      <div v-if="badge" :key="badge.id" class="badge" role="status">{{ badge.text }}</div>
    </Transition>
    <div v-if="shaking" class="flash" aria-hidden="true" />
  </section>
</template>

<style scoped>
/* The stage keeps a dark look in both themes, so the artwork, curve and
   multiplier always have strong contrast. */
.stage {
  --text: #ffffff;
  --muted: #c3bcd4;
  --faint: #9a93ad;
  --border: rgb(255 255 255 / 0.09);
  --surface-2: #221b33;
  --surface-3: #2c2442;
  position: relative;
  height: 360px;
  overflow: hidden;
  color: var(--text);
  background: #0d0a16;
  border-color: rgb(255 255 255 / 0.08);
}
.art {
  position: absolute;
  inset: -12px;
  background:
    linear-gradient(180deg, rgb(10 7 20 / 0.8) 0%, rgb(10 7 20 / 0.86) 60%, rgb(10 7 20 / 0.94) 100%),
    url(/crash-hero.jpg) center 40% / cover no-repeat;
  transition: filter 0.4s;
}
.stage.running .art {
  animation: drift 24s linear infinite alternate;
}
.stage.crashed .art {
  filter: saturate(0.4) hue-rotate(-20deg) brightness(0.8);
}
@keyframes drift {
  from { transform: translate3d(0, 0, 0) scale(1.04); }
  to { transform: translate3d(-10px, 6px, 0) scale(1.08); }
}
.canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.meta {
  position: absolute;
  top: 10px;
  left: 10px;
  right: 10px;
  display: flex;
  justify-content: space-between;
  gap: 8px;
  pointer-events: none;
  z-index: 2;
}
.pill {
  padding: 3px 10px;
  border-radius: var(--pill);
  background: rgb(13 10 22 / 0.72);
  border: 1px solid var(--border);
  color: var(--muted);
  font-weight: 700;
}
.overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  pointer-events: none;
  z-index: 1;
}
.plate {
  position: absolute;
  left: 50%;
  top: 50%;
  width: min(440px, 92%);
  height: 190px;
  transform: translate(-50%, -50%);
  background: radial-gradient(closest-side, rgb(8 5 16 / 0.78), rgb(8 5 16 / 0.45) 60%, transparent);
  z-index: -1;
}
.label {
  font-weight: 700;
  color: var(--muted);
}
.big {
  font-size: 64px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.05;
  color: #fff;
  -webkit-text-stroke: 1px rgb(0 0 0 / 0.25);
  text-shadow: 0 2px 0 rgb(0 0 0 / 0.45), 0 0 28px rgb(0 0 0 / 0.85);
}
.running.mid {
  color: #ffb08a;
}
.running.high {
  color: #ffd66b;
}
.crashed {
  color: #ff6b7d;
}
.boom {
  animation: boom 0.5s var(--ease);
}
@keyframes boom {
  0% { transform: scale(1.35); }
  60% { transform: scale(0.94); }
  100% { transform: scale(1); }
}
.ring-wrap {
  position: relative;
  width: 132px;
  height: 132px;
  display: grid;
  place-items: center;
}
.ring {
  position: absolute;
  inset: 0;
  transform: rotate(-90deg);
}
.ring .track {
  fill: rgb(8 5 16 / 0.55);
  stroke: rgb(255 255 255 / 0.12);
  stroke-width: 6;
}
.ring .bar {
  fill: none;
  stroke: var(--coral);
  stroke-width: 6;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.1s linear;
}
.count {
  position: relative; /* above the ring's dark disc */
  z-index: 1;
  font-size: 40px;
}
.count.final {
  font-size: 58px;
  color: #ffd66b;
  animation: pop 0.6s var(--ease);
}
@keyframes pop {
  0% { transform: scale(1.6); opacity: 0.2; }
  100% { transform: scale(1); opacity: 1; }
}
.badge {
  position: absolute;
  left: 50%;
  top: 22%;
  transform: translateX(-50%);
  z-index: 3;
  padding: 8px 16px;
  border-radius: var(--pill);
  background: linear-gradient(135deg, #1fbf75, #13995c);
  color: #fff;
  font-weight: 800;
  box-shadow: 0 8px 26px rgb(19 153 92 / 0.45);
  white-space: nowrap;
}
.badge-enter-active {
  transition: transform 0.45s var(--ease), opacity 0.3s;
}
.badge-leave-active {
  transition: transform 0.6s ease-in, opacity 0.6s;
}
.badge-enter-from {
  transform: translate(-50%, 24px) scale(0.7);
  opacity: 0;
}
.badge-leave-to {
  transform: translate(-50%, -30px);
  opacity: 0;
}
.flash {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  background: radial-gradient(circle at 60% 40%, rgb(255 80 90 / 0.35), transparent 70%);
  animation: flash 0.5s ease-out forwards;
}
@keyframes flash {
  from { opacity: 1; }
  to { opacity: 0; }
}
.shake {
  animation: shake 0.5s cubic-bezier(0.36, 0.07, 0.19, 0.97);
}
@keyframes shake {
  10%, 90% { transform: translate3d(-1px, 0, 0); }
  20%, 80% { transform: translate3d(3px, 0, 0); }
  30%, 50%, 70% { transform: translate3d(-5px, 2px, 0); }
  40%, 60% { transform: translate3d(5px, -2px, 0); }
}
@media (prefers-reduced-motion: reduce) {
  .stage.running .art,
  .boom,
  .count.final,
  .shake {
    animation: none;
  }
}
@media (max-width: 760px) {
  .stage {
    height: 270px;
  }
  .big {
    font-size: 46px;
  }
  .ring-wrap {
    width: 110px;
    height: 110px;
  }
  .count {
    font-size: 32px;
  }
  .count.final {
    font-size: 46px;
  }
  .plate {
    height: 150px;
  }
}
</style>
