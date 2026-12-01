<script setup lang="ts">
// A 3D six-sided die drawn with CSS. It tumbles while `rolling` and settles on `value`.
import { computed, ref, watch } from 'vue';

const props = withDefaults(defineProps<{ value: number; rolling?: boolean; size?: number; tone?: 'white' | 'red' }>(), { rolling: false, size: 76, tone: 'white' });

// Cube rotation that brings each face to the front.
const FACE: Record<number, [number, number]> = { 1: [0, 0], 2: [0, -90], 3: [-90, 0], 4: [90, 0], 5: [0, 90], 6: [0, 180] };
// Extra whole turns each roll so it visibly tumbles into place.
const spins = ref(0);
watch(
  () => props.rolling,
  (r, was) => {
    if (was && !r) spins.value++;
  },
);
const transform = computed(() => {
  const [x, y] = FACE[props.value] ?? FACE[1]!;
  const t = spins.value * 360;
  return `rotateX(${x + t}deg) rotateY(${y + t}deg)`;
});
// Pip positions on a 3 x 3 grid for each face.
const PIPS: Record<number, number[]> = { 1: [5], 2: [3, 7], 3: [3, 5, 7], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
</script>

<template>
  <div class="die" :class="[tone, { rolling }]" :style="{ '--s': `${size}px` }" role="img" :aria-label="rolling ? $t('Rolling') : $t('Die showing {n}', { n: value })">
    <div class="cube" :style="rolling ? undefined : { transform }">
      <div v-for="f in 6" :key="f" class="face" :class="`f${f}`">
        <i v-for="p in PIPS[f]" :key="p" :style="{ gridArea: `${Math.ceil(p / 3)} / ${((p - 1) % 3) + 1}` }" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.die {
  width: var(--s);
  height: var(--s);
  perspective: calc(var(--s) * 6);
}
.cube {
  position: relative;
  width: 100%;
  height: 100%;
  transform-style: preserve-3d;
  transition: transform 0.9s cubic-bezier(0.2, 0.9, 0.25, 1.15);
}
.rolling .cube {
  animation: tumble 0.55s linear infinite;
}
@keyframes tumble {
  from { transform: rotateX(0) rotateY(0) rotateZ(0); }
  to { transform: rotateX(360deg) rotateY(720deg) rotateZ(180deg); }
}
.face {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template: repeat(3, 1fr) / repeat(3, 1fr);
  padding: calc(var(--s) * 0.14);
  border-radius: calc(var(--s) * 0.18);
  background: radial-gradient(circle at 30% 25%, #ffffff, #e6e1ee 70%, #cfc8dc);
  box-shadow: inset 0 0 calc(var(--s) * 0.1) rgb(0 0 0 / 0.18);
  backface-visibility: hidden;
}
.red .face {
  background: radial-gradient(circle at 30% 25%, #ff8a7a, #e5502a 70%, #b8361b);
}
.face i {
  width: calc(var(--s) * 0.16);
  height: calc(var(--s) * 0.16);
  border-radius: 50%;
  align-self: center;
  justify-self: center;
  background: radial-gradient(circle at 35% 30%, #4a3f63, #15101f);
}
.red .face i {
  background: radial-gradient(circle at 35% 30%, #fff, #f1e8ff);
}
.f1 { transform: translateZ(calc(var(--s) / 2)); }
.f6 { transform: rotateY(180deg) translateZ(calc(var(--s) / 2)); }
.f2 { transform: rotateY(90deg) translateZ(calc(var(--s) / 2)); }
.f5 { transform: rotateY(-90deg) translateZ(calc(var(--s) / 2)); }
.f3 { transform: rotateX(90deg) translateZ(calc(var(--s) / 2)); }
.f4 { transform: rotateX(-90deg) translateZ(calc(var(--s) / 2)); }
@media (prefers-reduced-motion: reduce) {
  .rolling .cube {
    animation: none;
  }
  .cube {
    transition: none;
  }
}
</style>
