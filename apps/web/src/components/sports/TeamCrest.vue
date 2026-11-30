<script setup lang="ts">
import { computed, useId } from 'vue';

// Generated badge: a deterministic shield, kit pattern, colours and monogram
// from the team name, so every team has a consistent identity without
// needing licensed club logos. Individual players get a round badge.
const props = withDefaults(defineProps<{ name: string; size?: number }>(), { size: 26 });
const uid = useId();

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const SKIP = new Set(['FC', 'AFC', 'CF', 'SC', 'AC', 'HC', 'BC', 'CD', 'SV', 'FK', 'City', 'United', 'Town', 'Club', 'The', 'de', 'of']);

const isPerson = computed(() => /^\p{Lu}\.\s?\p{L}/u.test(props.name) || /^[\p{L}'-]+\s\p{Lu}\.$/u.test(props.name));

const initials = computed(() => {
  const words = props.name.replace(/[^\p{L}\s.]/gu, '').split(/[\s.]+/).filter(Boolean);
  const meaningful = words.filter((w) => !SKIP.has(w));
  const pick = meaningful.length ? meaningful : words;
  return (pick.length > 1 ? pick[0]![0]! + pick[pick.length - 1]![0]! : pick[0]?.slice(0, 2) ?? '?').toUpperCase();
});

// Shapes are drawn in a 40×44 box.
const SHAPES = [
  'M20 2 L37 7 V21 C37 32 29.5 39 20 42.5 C10.5 39 3 32 3 21 V7 Z', // classic shield
  'M6 3 H34 Q37 3 37 6 V22 C37 33 28 39.5 20 42.5 C12 39.5 3 33 3 22 V6 Q3 3 6 3 Z', // rounded top
  'M20 2 C26 5 32 5 37 4 V20 C37 31 30 38.5 20 42.5 C10 38.5 3 31 3 20 V4 C8 5 14 5 20 2 Z', // swept top
];
const ROUND = 'M20 2.5 A19.5 19.5 0 1 1 19.99 2.5 Z';

const badge = computed(() => {
  const h = hash(props.name);
  const hue = h % 360;
  const alt = (h >>> 9) % 4; // secondary colour scheme
  const secondary =
    alt === 0 ? 'hsl(40 30% 94%)' : alt === 1 ? `hsl(${(hue + 180) % 360} 55% 48%)` : alt === 2 ? `hsl(${hue} 45% 18%)` : 'hsl(45 80% 58%)';
  return {
    shape: isPerson.value ? ROUND : SHAPES[(h >>> 3) % SHAPES.length]!,
    pattern: isPerson.value ? 0 : (h >>> 5) % 6,
    primary: `hsl(${hue} 60% 40%)`,
    primaryDeep: `hsl(${(hue + 20) % 360} 62% 26%)`,
    secondary,
    rim: alt === 3 ? 'hsl(45 80% 62%)' : 'hsl(0 0% 100% / 0.55)',
  };
});

const fontSize = computed(() => (initials.value.length > 1 ? 14 : 17));
</script>

<template>
  <svg class="crest" :width="size" :height="Math.round(size * 1.1)" viewBox="0 0 40 44" aria-hidden="true">
    <defs>
      <clipPath :id="`${uid}-c`"><path :d="badge.shape" /></clipPath>
      <linearGradient :id="`${uid}-g`" x1="0" y1="0" x2="0.4" y2="1">
        <stop offset="0" :stop-color="badge.primary" />
        <stop offset="1" :stop-color="badge.primaryDeep" />
      </linearGradient>
      <linearGradient :id="`${uid}-s`" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity="0.28" />
        <stop offset="0.5" stop-color="#fff" stop-opacity="0" />
      </linearGradient>
    </defs>
    <g :clip-path="`url(#${uid}-c)`">
      <rect width="40" height="44" :fill="`url(#${uid}-g)`" />
      <!-- 1 stripes, 2 sash, 3 chevron, 4 halves, 5 hoop -->
      <g v-if="badge.pattern === 1" :fill="badge.secondary" opacity="0.9">
        <rect x="8" width="5" height="44" /><rect x="18" width="5" height="44" /><rect x="28" width="5" height="44" />
      </g>
      <path v-else-if="badge.pattern === 2" d="M-4 8 L8 -4 L44 32 L32 44 Z" :fill="badge.secondary" opacity="0.9" />
      <path v-else-if="badge.pattern === 3" d="M0 14 L20 26 L40 14 V22 L20 34 L0 22 Z" :fill="badge.secondary" opacity="0.9" />
      <rect v-else-if="badge.pattern === 4" x="20" width="20" height="44" :fill="badge.secondary" opacity="0.9" />
      <rect v-else-if="badge.pattern === 5" y="17" width="40" height="10" :fill="badge.secondary" opacity="0.9" />
      <rect width="40" height="44" :fill="`url(#${uid}-s)`" />
    </g>
    <path :d="badge.shape" fill="none" :stroke="badge.rim" stroke-width="1.6" />
    <text
      x="20"
      y="23.5"
      text-anchor="middle"
      dominant-baseline="middle"
      :font-size="fontSize"
      class="mono"
      paint-order="stroke"
      stroke="rgba(0,0,0,0.55)"
      stroke-width="2.6"
      stroke-linejoin="round"
    >
      {{ initials }}
    </text>
  </svg>
</template>

<style scoped>
.crest {
  flex: none;
  display: inline-block;
  vertical-align: middle;
  filter: drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.35));
}
.mono {
  font-family: var(--display);
  font-weight: 800;
  letter-spacing: -0.04em;
  fill: #fff;
}
</style>
