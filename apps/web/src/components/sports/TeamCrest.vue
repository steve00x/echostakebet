<script setup lang="ts">
import { computed } from 'vue';

// Generated crest: deterministic colour + monogram from the team name,
// so every fictional team gets a consistent identity without image assets.
const props = withDefaults(defineProps<{ name: string; size?: number }>(), { size: 26 });

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const initials = computed(() => {
  const words = props.name.replace(/[^\p{L}\s.]/gu, '').split(/[\s.]+/).filter(Boolean);
  const meaningful = words.filter((w) => !['FC', 'HC', 'City', 'United', 'Town', 'Club'].includes(w));
  const pick = meaningful.length ? meaningful : words;
  return (pick.length > 1 ? pick[0]![0]! + pick[pick.length - 1]![0]! : pick[0]?.slice(0, 2) ?? '?').toUpperCase();
});

const style = computed(() => {
  const h = hash(props.name);
  const hue = h % 360;
  const shape = (h >> 9) % 3;
  return {
    '--h': hue,
    width: `${props.size}px`,
    height: `${props.size}px`,
    fontSize: `${Math.round(props.size * 0.38)}px`,
    borderRadius: shape === 0 ? '50%' : shape === 1 ? '30%' : '50% 50% 46% 46% / 40% 40% 60% 60%',
  };
});
</script>

<template>
  <span class="crest" :style="style" aria-hidden="true">{{ initials }}</span>
</template>

<style scoped>
.crest {
  display: inline-grid;
  place-items: center;
  flex: none;
  font-family: var(--display);
  font-weight: 700;
  letter-spacing: -0.03em;
  color: hsl(calc(var(--h) * 1deg) 85% 88%);
  background: linear-gradient(150deg, hsl(calc(var(--h) * 1deg) 55% 42%), hsl(calc((var(--h) + 30) * 1deg) 60% 26%));
  box-shadow: inset 0 0 0 1.5px hsl(calc(var(--h) * 1deg) 70% 60% / 0.45);
}
</style>
