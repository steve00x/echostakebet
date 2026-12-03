<script setup lang="ts">
// The Spin & Win wheel. The server decides the segment; this only animates the
// wheel onto it: a long eased spin, a tick at every segment edge, then the
// winning segment lights up.
import { computed, onBeforeUnmount, ref } from 'vue';
import { sfx } from '@/utils/gameAudio';

const props = defineProps<{ segments: number[] }>();
const emit = defineEmits<{ landed: [number] }>();

const N = computed(() => props.segments.length);
const step = computed(() => 360 / N.value);
const rotation = ref(0);
const spinning = ref(false);
const landed = ref<number | null>(null);
const SPIN_MS = 4600;
const wheelEl = ref<SVGGElement | null>(null);

const R = 150; // wheel radius in the 340 x 340 view box
const C = 170;
const top = computed(() => Math.max(0, ...props.segments));
function color(m: number) {
  if (m <= 0) return 'var(--wheel-zero)';
  if (m >= top.value && top.value >= 4) return 'var(--wheel-top)';
  if (m >= 2) return 'var(--wheel-high)';
  if (m >= 1.3) return 'var(--wheel-mid)';
  return 'var(--wheel-low)';
}
const pt = (deg: number, r: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return `${(C + r * Math.cos(a)).toFixed(2)} ${(C + r * Math.sin(a)).toFixed(2)}`;
};
const slices = computed(() =>
  props.segments.map((m, i) => {
    const a0 = i * step.value;
    const a1 = a0 + step.value;
    return {
      i,
      m,
      d: `M ${C} ${C} L ${pt(a0, R)} A ${R} ${R} 0 0 1 ${pt(a1, R)} Z`,
      fill: color(m),
      mid: a0 + step.value / 2,
      label: m > 0 ? `${m % 1 ? m.toFixed(2).replace(/0$/, '') : m}x` : '0',
    };
  }),
);
const bulbs = computed(() => Array.from({ length: N.value }, (_, i) => ({ i, at: pt(i * step.value, R + 9).split(' ').map(Number) })));

// Ticks: follow the real on-screen angle and click at each segment edge.
let raf = 0;
let lastEdge = 0;
function angleNow(): number {
  if (!wheelEl.value) return rotation.value;
  const m = new DOMMatrix(getComputedStyle(wheelEl.value).transform);
  return (Math.atan2(m.b, m.a) * 180) / Math.PI;
}
function follow() {
  const a = (angleNow() + 360) % 360;
  const edge = Math.floor(a / step.value);
  if (edge !== lastEdge) {
    lastEdge = edge;
    sfx.click();
  }
  if (spinning.value) raf = requestAnimationFrame(follow);
}

/** Spins onto `segment` and resolves when the wheel has stopped. */
function spinTo(segment: number): Promise<void> {
  landed.value = null;
  spinning.value = true;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  // Segment centre must end under the pointer at the top. A little jitter so it
  // doesn't always stop dead centre, but never across a segment edge.
  const jitter = (Math.random() - 0.5) * step.value * 0.6;
  const want = (((-(segment * step.value + step.value / 2) + jitter) % 360) + 360) % 360;
  const cur = ((rotation.value % 360) + 360) % 360;
  const turns = reduce ? 0 : 6;
  rotation.value += turns * 360 + ((want - cur + 360) % 360);
  cancelAnimationFrame(raf);
  if (!reduce) raf = requestAnimationFrame(follow);
  return new Promise((done) =>
    setTimeout(() => {
      spinning.value = false;
      cancelAnimationFrame(raf);
      landed.value = segment;
      emit('landed', segment);
      done();
    }, reduce ? 300 : SPIN_MS),
  );
}
onBeforeUnmount(() => cancelAnimationFrame(raf));
defineExpose({ spinTo });
</script>

<template>
  <div class="wheel-wrap" :class="{ spinning, done: landed !== null }">
    <svg viewBox="0 0 340 360" class="wheel" role="img" :aria-label="$t('Spin & Win wheel')">
      <defs>
        <radialGradient id="hub" cx="50%" cy="40%" r="60%">
          <stop offset="0%" stop-color="#fff6d8" />
          <stop offset="100%" stop-color="#e8a317" />
        </radialGradient>
        <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="6" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <circle :cx="C" :cy="C" :r="R + 16" class="rim" />
      <g ref="wheelEl" class="disc" :style="{ transform: `rotate(${rotation}deg)`, transitionDuration: spinning ? `${SPIN_MS}ms` : '0ms' }">
        <g v-for="s in slices" :key="s.i">
          <path :d="s.d" :fill="s.fill" class="slice" :class="{ win: landed === s.i && s.m > 0, lose: landed === s.i && s.m <= 0 }" />
          <text
            :transform="`rotate(${s.mid} ${C} ${C})`"
            :x="C"
            :y="C - R + 26"
            class="lbl"
            :class="{ zero: s.m <= 0 }"
            text-anchor="middle"
          >{{ s.label }}</text>
        </g>
      </g>
      <circle v-for="b in bulbs" :key="b.i" :cx="b.at[0]" :cy="b.at[1]" r="3.4" class="bulb" :style="{ animationDelay: `${(b.i % 2) * 0.35}s` }" />
      <circle :cx="C" :cy="C" r="30" fill="url(#hub)" class="hub" />
      <text :x="C" :y="C + 5" text-anchor="middle" class="hub-t">SPIN</text>
      <path :d="`M ${C - 15} 2 L ${C + 15} 2 L ${C} 36 Z`" class="pointer" filter="url(#glow)" />
    </svg>
  </div>
</template>

<style scoped>
.wheel-wrap {
  --wheel-zero: color-mix(in srgb, var(--surface-3) 85%, #000);
  --wheel-low: #6d5bd0;
  --wheel-mid: #8b5cf6;
  --wheel-high: #ff6a3d;
  --wheel-top: #f2b42a;
  width: min(100%, 380px);
  margin: 0 auto;
  position: relative;
}
.wheel {
  width: 100%;
  height: auto;
  display: block;
  overflow: visible;
}
.rim {
  fill: #1b1430;
  stroke: #f2b42a;
  stroke-width: 3;
  filter: drop-shadow(0 10px 26px rgba(0, 0, 0, 0.45));
}
.disc {
  transform-origin: 170px 170px;
  transform-box: view-box;
  transition-property: transform;
  transition-timing-function: cubic-bezier(0.12, 0.72, 0.08, 1);
}
.slice {
  stroke: #1b1430;
  stroke-width: 1.5;
  transition: filter 0.3s, opacity 0.3s;
}
.done .slice:not(.win):not(.lose) {
  opacity: 0.55;
}
.slice.win {
  animation: segwin 0.9s ease-in-out 3;
}
@keyframes segwin {
  50% {
    filter: brightness(1.6) drop-shadow(0 0 10px #fff3c4);
  }
}
.lbl {
  font: 800 13px var(--display, sans-serif);
  fill: #fff;
  paint-order: stroke;
  stroke: rgba(0, 0, 0, 0.35);
  stroke-width: 2px;
}
.lbl.zero {
  fill: rgba(255, 255, 255, 0.45);
  font-size: 12px;
}
.bulb {
  fill: #fff3c4;
  animation: blink 0.7s steps(1) infinite;
}
.spinning .bulb {
  animation-duration: 0.18s;
}
@keyframes blink {
  50% {
    fill: #f2b42a;
    opacity: 0.45;
  }
}
.hub {
  stroke: #1b1430;
  stroke-width: 3;
}
.hub-t {
  font: 900 12px var(--display, sans-serif);
  fill: #5a3a00;
  letter-spacing: 0.06em;
}
.pointer {
  fill: #fff;
  stroke: #f2b42a;
  stroke-width: 2;
  transform-origin: 170px 4px;
}
.spinning .pointer {
  animation: flick 0.12s ease-in-out infinite alternate;
}
@keyframes flick {
  to {
    transform: rotate(-9deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .bulb,
  .spinning .pointer,
  .slice.win {
    animation: none;
  }
}
</style>
