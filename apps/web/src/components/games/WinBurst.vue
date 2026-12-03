<script setup lang="ts">
// A win celebration laid over a game board: a burst of coins and confetti, the
// multiplier popping in and the amount counting up. Bigger wins get more.
// Pure CSS particles (no canvas, no images); nothing moves with reduced motion.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatKES } from '@/utils/format';

const props = withDefaults(defineProps<{ show: boolean; amount: number; multiplier?: number | null; title?: string; fixed?: boolean }>(), { multiplier: null, title: '', fixed: false });
const emit = defineEmits<{ done: [] }>();

const big = computed(() => (props.multiplier ?? 0) >= 5);
const shown = ref(0);
let raf = 0;
let hide: ReturnType<typeof setTimeout> | undefined;

const COLORS = ['#f2b42a', '#ff6a3d', '#8b5cf6', '#22c55e', '#38bdf8', '#ff3d6e'];
const parts = ref<{ id: number; x: number; y: number; r: number; d: number; c: string; coin: boolean; s: number }[]>([]);
let seq = 0;

function burst() {
  const n = big.value ? 70 : 36;
  parts.value = Array.from({ length: n }, (_, i) => {
    const ang = (i / n) * Math.PI * 2 + Math.random() * 0.4;
    const dist = 90 + Math.random() * (big.value ? 190 : 120);
    return {
      id: ++seq,
      x: Math.cos(ang) * dist,
      y: Math.sin(ang) * dist - 40,
      r: Math.random() * 720 - 360,
      d: Math.random() * 0.25,
      c: COLORS[i % COLORS.length]!,
      coin: i % 3 === 0,
      s: 0.7 + Math.random() * 0.7,
    };
  });
}

function countUp() {
  const start = performance.now();
  const dur = big.value ? 1400 : 800;
  cancelAnimationFrame(raf);
  const stepFn = (t: number) => {
    const k = Math.min(1, (t - start) / dur);
    shown.value = Math.round(props.amount * (1 - Math.pow(1 - k, 3)));
    if (k < 1) raf = requestAnimationFrame(stepFn);
  };
  raf = requestAnimationFrame(stepFn);
}

watch(
  () => props.show,
  (s) => {
    clearTimeout(hide);
    if (!s) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) shown.value = props.amount;
    else {
      burst();
      countUp();
    }
    hide = setTimeout(() => emit('done'), big.value ? 3200 : 2200);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  clearTimeout(hide);
});
</script>

<template>
  <Transition name="wb">
    <div v-if="show" class="winburst" :class="{ big, fixed }" role="status" aria-live="polite" @click="emit('done')">
      <div class="rays" aria-hidden="true" />
      <div class="parts" aria-hidden="true">
        <span
          v-for="p in parts"
          :key="p.id"
          class="p"
          :class="{ coin: p.coin }"
          :style="{ '--x': `${p.x}px`, '--y': `${p.y}px`, '--r': `${p.r}deg`, '--s': p.s, background: p.coin ? undefined : p.c, animationDelay: `${p.d}s` }"
        />
      </div>
      <div class="card">
        <span class="t">{{ title || (big ? $t('Big win!') : $t('You won!')) }}</span>
        <strong v-if="multiplier" class="m num">{{ multiplier.toFixed(2) }}x</strong>
        <span class="a num">{{ formatKES(shown) }}</span>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.winburst {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: grid;
  place-items: center;
  pointer-events: auto;
  cursor: pointer;
  overflow: hidden;
  background: radial-gradient(circle at center, rgba(242, 180, 42, 0.22), transparent 65%);
}
.winburst.fixed {
  position: fixed;
  z-index: 70;
}
.rays {
  position: absolute;
  width: 640px;
  height: 640px;
  background: repeating-conic-gradient(from 0deg, rgba(255, 220, 120, 0.16) 0deg 10deg, transparent 10deg 20deg);
  border-radius: 50%;
  mask: radial-gradient(circle, #000 20%, transparent 68%);
  animation: rays 6s linear infinite;
}
.big .rays {
  background: repeating-conic-gradient(from 0deg, rgba(255, 220, 120, 0.28) 0deg 8deg, transparent 8deg 16deg);
}
@keyframes rays {
  to {
    transform: rotate(360deg);
  }
}
.parts {
  position: absolute;
  left: 50%;
  top: 50%;
}
.p {
  position: absolute;
  width: 9px;
  height: 14px;
  border-radius: 2px;
  transform: translate(-50%, -50%) scale(0);
  animation: fly 1.5s cubic-bezier(0.15, 0.7, 0.3, 1) forwards;
}
.p.coin {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #fff3c4, #f2b42a 55%, #b07a0c);
  box-shadow: inset 0 0 0 2px rgba(120, 80, 0, 0.35);
}
@keyframes fly {
  0% {
    transform: translate(-50%, -50%) scale(0) rotate(0);
    opacity: 1;
  }
  15% {
    transform: translate(-50%, -50%) scale(var(--s)) rotate(0);
  }
  75% {
    opacity: 1;
  }
  100% {
    transform: translate(calc(-50% + var(--x)), calc(-50% + var(--y) + 120px)) scale(var(--s)) rotate(var(--r));
    opacity: 0;
  }
}
.card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 16px 28px;
  border-radius: 20px;
  background: color-mix(in srgb, var(--surface) 88%, transparent);
  border: 1px solid color-mix(in srgb, #f2b42a 55%, transparent);
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.4), 0 0 40px rgba(242, 180, 42, 0.25);
  backdrop-filter: blur(6px);
  animation: pop 0.55s cubic-bezier(0.2, 1.6, 0.4, 1);
}
.t {
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #f2b42a;
}
.m {
  font-family: var(--display);
  font-size: 40px;
  line-height: 1.05;
  background: linear-gradient(180deg, #fff6d8, #f2b42a);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.big .m {
  font-size: 54px;
  animation: throb 0.8s ease-in-out infinite alternate;
}
.a {
  font-size: 20px;
  font-weight: 800;
  color: var(--success);
}
@keyframes pop {
  0% {
    transform: scale(0.3);
    opacity: 0;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}
@keyframes throb {
  to {
    transform: scale(1.07);
  }
}
.wb-enter-active,
.wb-leave-active {
  transition: opacity 0.3s;
}
.wb-enter-from,
.wb-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .rays,
  .p,
  .card,
  .big .m {
    animation: none;
  }
  .p {
    display: none;
  }
}
</style>
