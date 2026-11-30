<script setup lang="ts">
// The flight stage. EchoStake's own "Echo" comet rides the multiplier curve,
// pulsing sonar rings as it climbs and bursting when the round crashes.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { CrashStateDTO } from '@/api/types';
import { CRASH_GROWTH, msForMultiplier, multiplierAt } from '@shared/crash';
import { formatKES } from '@/utils/format';

const props = defineProps<{ state: CrashStateDTO | null; now: () => number; bettingMs: number; players: number; staked: number }>();
const emit = defineEmits<{ multiplier: [number] }>();

const canvas = ref<HTMLCanvasElement | null>(null);
const multiplier = ref(1);
const remaining = ref(0);
let raf = 0;
let crashSeenAt = 0;
const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

watch(
  () => props.state?.phase,
  (p) => {
    if (p === 'crashed') crashSeenAt = performance.now();
  },
);

// Theme colours, re-read at most once a second (theme can change at runtime).
let palette = { coral: '#ff5a4e', gold: '#ffc542', danger: '#ef4444', grid: '#333', faint: '#888' };
let paletteAt = -Infinity;
function colours(t: number) {
  if (t - paletteAt > 1000) {
    const s = getComputedStyle(document.documentElement);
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
      // Echo rings: the brand's signal pulse.
      if (!reduced) {
        const period = s.phase === 'betting' ? 1800 : 1200;
        for (let k = 0; k < 3; k++) {
          const p = ((t / period) + k / 3) % 1;
          ctx.globalAlpha = (1 - p) * 0.55;
          ctx.strokeStyle = col.coral;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(ox, oy, 9 + p * 42, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      // The comet: glow + bright core.
      const glow = ctx.createRadialGradient(ox, oy, 0, ox, oy, 22);
      glow.addColorStop(0, col.gold);
      glow.addColorStop(0.45, col.coral);
      glow.addColorStop(1, 'transparent');
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(ox, oy, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(ox, oy, 4.5, 0, Math.PI * 2);
      ctx.fill();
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
  <section class="stage card" :class="state?.phase">
    <canvas ref="canvas" class="canvas" aria-hidden="true" />
    <div class="meta small">
      <span v-if="state" class="pill">Round #{{ state.roundId }}</span>
      <span class="pill">{{ players }} {{ players === 1 ? 'bet' : 'bets' }} · {{ formatKES(staked) }}</span>
    </div>
    <div class="overlay" aria-live="polite">
      <template v-if="state?.phase === 'betting'">
        <div class="label">{{ $t('Next round in') }}</div>
        <div class="big num">{{ (remaining / 1000).toFixed(1) }}s</div>
        <div class="progress"><span :style="{ width: `${Math.min(100, (remaining / bettingMs) * 100)}%` }" /></div>
        <div class="label small">{{ $t('Place your bets') }}</div>
      </template>
      <template v-else-if="state?.phase === 'running'">
        <div class="big num running" :class="tone">{{ multiplier.toFixed(2) }}x</div>
      </template>
      <template v-else-if="state?.phase === 'crashed'">
        <div class="label crashed">{{ $t('Crashed at') }}</div>
        <div class="big num crashed">{{ multiplier.toFixed(2) }}x</div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.stage {
  position: relative;
  height: 360px;
  overflow: hidden;
  background:
    radial-gradient(120% 90% at 0% 100%, color-mix(in srgb, var(--coral) 16%, transparent), transparent 60%),
    radial-gradient(80% 60% at 100% 0%, color-mix(in srgb, var(--violet) 12%, transparent), transparent 70%),
    var(--surface);
}
.stage.crashed {
  background:
    radial-gradient(120% 90% at 0% 100%, color-mix(in srgb, var(--danger) 14%, transparent), transparent 60%),
    var(--surface);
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
}
.pill {
  padding: 3px 10px;
  border-radius: var(--pill);
  background: color-mix(in srgb, var(--surface-2) 85%, transparent);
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
  text-shadow: 0 2px 24px color-mix(in srgb, var(--bg) 70%, transparent);
}
.running.low {
  color: var(--text);
}
.running.mid {
  color: var(--coral);
}
.running.high {
  color: var(--gold);
}
.crashed {
  color: var(--danger);
}
.progress {
  width: 200px;
  height: 5px;
  border-radius: 5px;
  background: var(--surface-3);
  overflow: hidden;
  margin: 8px 0 4px;
}
.progress span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--gold), var(--coral));
}
@media (max-width: 760px) {
  .stage {
    height: 270px;
  }
  .big {
    font-size: 46px;
  }
}
</style>
