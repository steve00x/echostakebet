<script setup lang="ts">
// A small ball icon (solid or striped, with its number) for scores and groups.
import { computed } from 'vue';

const props = withDefaults(defineProps<{ n: number; size?: number; dim?: boolean }>(), { size: 20, dim: false });
const COLORS: Record<number, string> = { 1: '#f2b705', 2: '#1d4ed8', 3: '#d4202a', 4: '#5b2a86', 5: '#ef7514', 6: '#0b7a3b', 7: '#7a1c1c', 8: '#111111' };
const color = computed(() => (props.n === 0 ? '#fbf8ef' : COLORS[props.n > 8 ? props.n - 8 : props.n] ?? '#111'));
const stripe = computed(() => props.n > 8);
</script>

<template>
  <span
    class="pb"
    :class="{ stripe, dim }"
    :style="{ width: `${size}px`, height: `${size}px`, '--c': color, fontSize: `${Math.round(size * 0.42)}px` }"
    :aria-label="n === 0 ? 'cue ball' : `${n} ball`"
  >
    <span v-if="n" class="num">{{ n }}</span>
  </span>
</template>

<style scoped>
.pb {
  position: relative;
  display: inline-grid;
  place-items: center;
  flex: none;
  border-radius: 50%;
  background: radial-gradient(circle at 34% 30%, rgba(255, 255, 255, 0.55), transparent 38%), var(--c);
  box-shadow: inset 0 -2px 4px rgba(0, 0, 0, 0.35), 0 1px 3px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}
.pb.stripe {
  background:
    radial-gradient(circle at 34% 30%, rgba(255, 255, 255, 0.55), transparent 38%),
    linear-gradient(180deg, #fbf8ef 0 24%, var(--c) 24% 76%, #fbf8ef 76%);
}
.num {
  display: grid;
  place-items: center;
  width: 58%;
  height: 58%;
  border-radius: 50%;
  background: #fbf8ef;
  color: #141414;
  font-weight: 800;
  line-height: 1;
}
.pb.dim {
  opacity: 0.22;
  filter: grayscale(0.7);
}
</style>
