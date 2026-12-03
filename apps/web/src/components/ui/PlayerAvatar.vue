<script setup lang="ts">
// Player avatars: 24 original illustrations drawn here as SVG (16 people and
// 8 mascots). The server only stores the key. A player's own uploaded photo
// can be passed in `photo`; it is only ever shown to that player.
import { computed, useId } from 'vue';

const props = withDefaults(defineProps<{ avatar?: string | null; size?: number; photo?: string | null; ring?: boolean }>(), {
  avatar: 'a01',
  size: 40,
  photo: null,
  ring: false,
});
const uid = `av-${useId()}`;

type Hair = 'short' | 'afro' | 'braids' | 'cap' | 'bun' | 'bald' | 'headband' | 'beanie' | 'fade' | 'long';
interface Person { kind: 'person'; bg: [string, string]; skin: string; hair: Hair; hairC: string; shirt: string; extra?: string; glasses?: boolean; num?: number }
interface Mascot { kind: 'rocket' | 'ball' | 'lion' | 'robot' | 'owl' | 'cat' | 'die' | 'star'; bg: [string, string] }
type Look = Person | Mascot;

const SKIN = ['#f6d3b3', '#e7b38a', '#c98d5e', '#a0683f', '#7a4b2c', '#55331f'];
const LOOKS: Record<string, Look> = {
  a01: { kind: 'person', bg: ['#ff7a45', '#ff3d6e'], skin: SKIN[4]!, hair: 'fade', hairC: '#1d140f', shirt: '#1b1430', num: 10 },
  a02: { kind: 'person', bg: ['#8b5cf6', '#5b3fd6'], skin: SKIN[3]!, hair: 'braids', hairC: '#24170f', shirt: '#f2b42a' },
  a03: { kind: 'rocket', bg: ['#1b1430', '#3b2a8f'] },
  a04: { kind: 'person', bg: ['#22c55e', '#0f7a45'], skin: SKIN[5]!, hair: 'cap', hairC: '#1d140f', extra: '#ff3d6e', shirt: '#ffffff' },
  a05: { kind: 'person', bg: ['#38bdf8', '#2563eb'], skin: SKIN[1]!, hair: 'bun', hairC: '#3a2315', shirt: '#ff6a3d', glasses: true },
  a06: { kind: 'ball', bg: ['#16a34a', '#14532d'] },
  a07: { kind: 'person', bg: ['#f2b42a', '#e07a10'], skin: SKIN[4]!, hair: 'afro', hairC: '#1a110b', shirt: '#5b3fd6' },
  a08: { kind: 'person', bg: ['#ff3d6e', '#9d174d'], skin: SKIN[2]!, hair: 'headband', hairC: '#24170f', extra: '#22c55e', shirt: '#1b1430', num: 7 },
  a09: { kind: 'lion', bg: ['#f59e0b', '#b45309'] },
  a10: { kind: 'person', bg: ['#0ea5e9', '#0f766e'], skin: SKIN[5]!, hair: 'bald', hairC: '#000', shirt: '#f2b42a', glasses: true },
  a11: { kind: 'person', bg: ['#a855f7', '#ff3d6e'], skin: SKIN[3]!, hair: 'long', hairC: '#1d140f', shirt: '#ffffff' },
  a12: { kind: 'robot', bg: ['#64748b', '#1e293b'] },
  a13: { kind: 'person', bg: ['#14b8a6', '#0e7490'], skin: SKIN[0]!, hair: 'short', hairC: '#7c4a1e', shirt: '#ff3d6e' },
  a14: { kind: 'person', bg: ['#ef4444', '#7f1d1d'], skin: SKIN[4]!, hair: 'beanie', hairC: '#1d140f', extra: '#f2b42a', shirt: '#1b1430' },
  a15: { kind: 'owl', bg: ['#6366f1', '#312e81'] },
  a16: { kind: 'person', bg: ['#84cc16', '#3f6212'], skin: SKIN[2]!, hair: 'afro', hairC: '#3a2315', shirt: '#ffffff', glasses: true },
  a17: { kind: 'person', bg: ['#fb923c', '#c2410c'], skin: SKIN[5]!, hair: 'braids', hairC: '#120c08', shirt: '#2563eb', num: 9 },
  a18: { kind: 'cat', bg: ['#f472b6', '#be185d'] },
  a19: { kind: 'person', bg: ['#8b5cf6', '#1b1430'], skin: SKIN[1]!, hair: 'cap', hairC: '#3a2315', extra: '#f2b42a', shirt: '#22c55e' },
  a20: { kind: 'person', bg: ['#facc15', '#ca8a04'], skin: SKIN[3]!, hair: 'fade', hairC: '#1d140f', shirt: '#be185d', glasses: true },
  a21: { kind: 'die', bg: ['#ff3d6e', '#5b3fd6'] },
  a22: { kind: 'person', bg: ['#06b6d4', '#4338ca'], skin: SKIN[4]!, hair: 'bun', hairC: '#120c08', shirt: '#f2b42a' },
  a23: { kind: 'person', bg: ['#10b981', '#064e3b'], skin: SKIN[2]!, hair: 'headband', hairC: '#1d140f', extra: '#ffffff', shirt: '#ef4444', num: 4 },
  a24: { kind: 'star', bg: ['#f2b42a', '#ff6a3d'] },
};

const look = computed<Look>(() => LOOKS[props.avatar ?? ''] ?? LOOKS.a01!);
const person = computed(() => (look.value.kind === 'person' ? (look.value as Person) : null));
</script>

<template>
  <span class="pa" :class="{ ring }" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true">
    <img v-if="photo" :src="photo" alt="" class="photo" />
    <svg v-else viewBox="0 0 64 64">
      <defs>
        <linearGradient :id="`${uid}-bg`" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" :stop-color="look.bg[0]" />
          <stop offset="1" :stop-color="look.bg[1]" />
        </linearGradient>
        <clipPath :id="`${uid}-c`"><circle cx="32" cy="32" r="32" /></clipPath>
      </defs>
      <g :clip-path="`url(#${uid}-c)`">
        <rect width="64" height="64" :fill="`url(#${uid}-bg)`" />
        <circle cx="50" cy="12" r="16" fill="#fff" opacity="0.08" />

        <!-- People -->
        <template v-if="person">
          <!-- hair that sits behind the head -->
          <circle v-if="person.hair === 'afro'" cx="32" cy="23" r="16.5" :fill="person.hairC" />
          <path v-if="person.hair === 'long'" d="M17 28 C15 12 49 12 47 28 L49 50 L15 50 Z" :fill="person.hairC" />
          <template v-if="person.hair === 'braids'">
            <path d="M19 26 L16 50" :stroke="person.hairC" stroke-width="4.5" stroke-linecap="round" />
            <path d="M45 26 L48 50" :stroke="person.hairC" stroke-width="4.5" stroke-linecap="round" />
          </template>
          <circle v-if="person.hair === 'bun'" cx="32" cy="11" r="6" :fill="person.hairC" />
          <!-- body -->
          <path d="M8 66 C9 49 55 49 56 66 Z" :fill="person.shirt" />
          <path d="M26 49 Q32 55 38 49" fill="none" stroke="rgba(0,0,0,.18)" stroke-width="2" />
          <text v-if="person.num" x="32" y="62" text-anchor="middle" class="jn" :fill="person.shirt === '#ffffff' ? '#1b1430' : '#ffffff'">{{ person.num }}</text>
          <rect x="28" y="38" width="8" height="9" rx="3" :fill="person.skin" />
          <!-- head -->
          <circle cx="19.5" cy="29" r="3" :fill="person.skin" />
          <circle cx="44.5" cy="29" r="3" :fill="person.skin" />
          <ellipse cx="32" cy="28" rx="12.5" ry="13.5" :fill="person.skin" />
          <!-- hair on top -->
          <path v-if="person.hair === 'short' || person.hair === 'bun' || person.hair === 'braids' || person.hair === 'headband'" d="M19.3 26 C19 11 45 11 44.7 26 C42 19 23 19 19.3 26 Z" :fill="person.hairC" />
          <path v-if="person.hair === 'long'" d="M19.3 27 C19 11 45 11 44.7 27 C40 18 25 18 19.3 27 Z" :fill="person.hairC" />
          <path v-if="person.hair === 'fade'" d="M19.6 24 C20 13 44 13 44.4 24 C41 19.5 23 19.5 19.6 24 Z" :fill="person.hairC" opacity="0.92" />
          <path v-if="person.hair === 'afro'" d="M19.5 25 C21 16 43 16 44.5 25 C41 21 23 21 19.5 25 Z" :fill="person.hairC" />
          <rect v-if="person.hair === 'headband'" x="19.4" y="19.5" width="25.2" height="4" rx="2" :fill="person.extra" />
          <template v-if="person.hair === 'cap'">
            <path d="M19 24 C19 10 45 10 45 24 Z" :fill="person.extra" />
            <path d="M33 22.5 C40 20.5 50 21 53 24 C47 25.5 39 25 33 24.5 Z" :fill="person.extra" />
            <circle cx="32" cy="12" r="1.6" fill="rgba(255,255,255,.6)" />
          </template>
          <template v-if="person.hair === 'beanie'">
            <path d="M19 25 C19 9 45 9 45 25 Z" :fill="person.extra" />
            <rect x="18.5" y="21.5" width="27" height="5" rx="2.5" :fill="person.extra" />
            <rect x="18.5" y="21.5" width="27" height="5" rx="2.5" fill="rgba(0,0,0,.15)" />
            <circle cx="32" cy="8.5" r="3.4" :fill="person.extra" />
          </template>
          <path v-if="person.hair === 'bald'" d="M25 18 Q29 15.5 33 16.5" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1.6" stroke-linecap="round" />
          <!-- face -->
          <circle cx="27" cy="29" r="1.7" fill="#1b1530" />
          <circle cx="37" cy="29" r="1.7" fill="#1b1530" />
          <circle cx="27.6" cy="28.4" r="0.55" fill="#fff" />
          <circle cx="37.6" cy="28.4" r="0.55" fill="#fff" />
          <path d="M24.6 25.2 Q27 24 29.2 25" fill="none" :stroke="person.hairC === '#000' ? '#1b1530' : person.hairC" stroke-width="1.3" stroke-linecap="round" />
          <path d="M34.8 25 Q37 24 39.4 25.2" fill="none" :stroke="person.hairC === '#000' ? '#1b1530' : person.hairC" stroke-width="1.3" stroke-linecap="round" />
          <path d="M27.5 34 Q32 38.5 36.5 34" fill="none" stroke="#7a2e1e" stroke-width="1.7" stroke-linecap="round" />
          <circle cx="23.5" cy="33" r="2" fill="#ff6a6a" opacity="0.22" />
          <circle cx="40.5" cy="33" r="2" fill="#ff6a6a" opacity="0.22" />
          <template v-if="person.glasses">
            <circle cx="27" cy="29" r="4.3" fill="rgba(255,255,255,.12)" stroke="#1b1530" stroke-width="1.4" />
            <circle cx="37" cy="29" r="4.3" fill="rgba(255,255,255,.12)" stroke="#1b1530" stroke-width="1.4" />
            <path d="M31.3 29 H32.7" stroke="#1b1530" stroke-width="1.4" />
          </template>
        </template>

        <!-- Mascots -->
        <g v-else-if="look.kind === 'rocket'">
          <path d="M26 46 Q32 62 38 46 Z" fill="#ffb02e" />
          <path d="M28.5 46 Q32 56 35.5 46 Z" fill="#fff3c4" />
          <path d="M32 8 C42 16 43 32 39 46 H25 C21 32 22 16 32 8 Z" fill="#f4f4fb" />
          <path d="M25 46 L18 50 L22 38 Z M39 46 L46 50 L42 38 Z" fill="#ff3d6e" />
          <circle cx="32" cy="27" r="5.5" fill="#38bdf8" stroke="#1b1430" stroke-width="2" />
          <circle cx="30.5" cy="25.5" r="1.6" fill="#fff" opacity="0.8" />
          <circle cx="14" cy="16" r="1.2" fill="#fff" /><circle cx="50" cy="40" r="1" fill="#fff" /><circle cx="48" cy="12" r="1.4" fill="#fff" />
        </g>
        <g v-else-if="look.kind === 'ball'">
          <circle cx="32" cy="32" r="20" fill="#fff" stroke="#14532d" stroke-width="1.5" />
          <path d="M32 24 L39.6 29.5 L36.7 38.5 H27.3 L24.4 29.5 Z" fill="#1b1430" />
          <path d="M32 24 V13 M39.6 29.5 L50 26 M36.7 38.5 L43 47 M27.3 38.5 L21 47 M24.4 29.5 L14 26" stroke="#1b1430" stroke-width="1.6" />
          <path d="M28 12.6 L32 13 L36 12.6 L33.5 15.6 H30.5 Z M50.5 22 L51.5 30 L48 27 Z M13.5 22 L12.5 30 L16 27 Z" fill="#1b1430" />
          <ellipse cx="25" cy="20" rx="5" ry="2.5" fill="#fff" opacity="0.6" transform="rotate(-30 25 20)" />
        </g>
        <g v-else-if="look.kind === 'lion'">
          <path d="M32 6 L37 12 L45 9 L45.5 17 L53 19 L49.5 26 L55 32 L49.5 38 L53 45 L45.5 47 L45 55 L37 52 L32 58 L27 52 L19 55 L18.5 47 L11 45 L14.5 38 L9 32 L14.5 26 L11 19 L18.5 17 L19 9 L27 12 Z" fill="#7c2d12" />
          <circle cx="32" cy="32" r="15" fill="#fbbf24" />
          <circle cx="21" cy="21" r="4" fill="#fbbf24" /><circle cx="43" cy="21" r="4" fill="#fbbf24" />
          <circle cx="27" cy="29" r="1.9" fill="#1b1530" /><circle cx="37" cy="29" r="1.9" fill="#1b1530" />
          <ellipse cx="32" cy="37" rx="6.5" ry="5" fill="#fde68a" />
          <path d="M29.5 34 H34.5 L32 37 Z" fill="#7c2d12" />
          <path d="M32 37 V39 M29 40 Q32 42 35 40" stroke="#7c2d12" stroke-width="1.3" fill="none" stroke-linecap="round" />
        </g>
        <g v-else-if="look.kind === 'robot'">
          <path d="M32 9 V15" stroke="#cbd5e1" stroke-width="2" /><circle cx="32" cy="8" r="2.6" fill="#ff3d6e" />
          <rect x="15" y="15" width="34" height="28" rx="9" fill="#e2e8f0" />
          <rect x="11" y="24" width="4" height="10" rx="2" fill="#94a3b8" /><rect x="49" y="24" width="4" height="10" rx="2" fill="#94a3b8" />
          <rect x="20" y="21" width="24" height="13" rx="6" fill="#1b1430" />
          <circle cx="27" cy="27.5" r="2.6" fill="#38bdf8" /><circle cx="37" cy="27.5" r="2.6" fill="#38bdf8" />
          <path d="M26 38.5 H38" stroke="#64748b" stroke-width="2" stroke-linecap="round" />
          <path d="M14 66 C15 50 49 50 50 66 Z" fill="#94a3b8" /><circle cx="32" cy="56" r="3" fill="#22c55e" />
        </g>
        <g v-else-if="look.kind === 'owl'">
          <path d="M14 18 L22 24 M50 18 L42 24" stroke="#a16207" stroke-width="4" stroke-linecap="round" />
          <ellipse cx="32" cy="38" rx="19" ry="21" fill="#a16207" />
          <ellipse cx="32" cy="44" rx="11" ry="12" fill="#fde68a" opacity="0.85" />
          <circle cx="24.5" cy="30" r="7" fill="#fff" /><circle cx="39.5" cy="30" r="7" fill="#fff" />
          <circle cx="25" cy="30.5" r="3.6" fill="#1b1430" /><circle cx="39" cy="30.5" r="3.6" fill="#1b1430" />
          <circle cx="26" cy="29.3" r="1.1" fill="#fff" /><circle cx="40" cy="29.3" r="1.1" fill="#fff" />
          <path d="M29.5 35 L32 40 L34.5 35 Z" fill="#f59e0b" />
        </g>
        <g v-else-if="look.kind === 'cat'">
          <path d="M15 26 L17 9 L28 19 Z M49 26 L47 9 L36 19 Z" fill="#fff7ed" />
          <path d="M18 22 L19 13 L25 19 Z M46 22 L45 13 L39 19 Z" fill="#fda4af" />
          <ellipse cx="32" cy="34" rx="18" ry="16" fill="#fff7ed" />
          <ellipse cx="26" cy="32" rx="2.4" ry="3.2" fill="#1b1430" /><ellipse cx="38" cy="32" rx="2.4" ry="3.2" fill="#1b1430" />
          <path d="M30.5 37.5 H33.5 L32 39.3 Z" fill="#fb7185" />
          <path d="M32 39.3 Q30 42 27.5 40.5 M32 39.3 Q34 42 36.5 40.5" stroke="#1b1430" stroke-width="1.2" fill="none" stroke-linecap="round" />
          <path d="M14 36 H22 M14 40 L22 38.5 M50 36 H42 M50 40 L42 38.5" stroke="#d6d3d1" stroke-width="1.1" />
        </g>
        <g v-else-if="look.kind === 'die'">
          <g transform="rotate(-12 32 32)">
            <rect x="14" y="14" width="36" height="36" rx="9" fill="#fff" />
            <rect x="14" y="44" width="36" height="6" rx="3" fill="rgba(0,0,0,.08)" />
            <circle cx="23" cy="23" r="3.3" fill="#ff3d6e" /><circle cx="41" cy="23" r="3.3" fill="#1b1430" />
            <circle cx="32" cy="32" r="3.3" fill="#1b1430" />
            <circle cx="23" cy="41" r="3.3" fill="#1b1430" /><circle cx="41" cy="41" r="3.3" fill="#ff3d6e" />
          </g>
        </g>
        <g v-else-if="look.kind === 'star'">
          <path d="M32 9 L38.6 23 L54 24.6 L42.5 35 L45.8 50.2 L32 42.4 L18.2 50.2 L21.5 35 L10 24.6 L25.4 23 Z" fill="#fff3c4" stroke="#b45309" stroke-width="1.5" stroke-linejoin="round" />
          <circle cx="27.5" cy="30" r="1.9" fill="#1b1530" /><circle cx="36.5" cy="30" r="1.9" fill="#1b1530" />
          <path d="M28 35 Q32 38.5 36 35" stroke="#b45309" stroke-width="1.6" fill="none" stroke-linecap="round" />
          <circle cx="24" cy="34" r="1.8" fill="#ff6a6a" opacity="0.35" /><circle cx="40" cy="34" r="1.8" fill="#ff6a6a" opacity="0.35" />
        </g>
      </g>
    </svg>
  </span>
</template>

<style scoped>
.pa {
  display: inline-grid;
  place-items: center;
  flex: none;
  border-radius: 50%;
  overflow: hidden;
  background: var(--surface-2);
  box-shadow: 0 2px 6px rgb(0 0 0 / 0.2);
}
.pa.ring {
  box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--coral), 0 4px 12px rgb(0 0 0 / 0.25);
}
.pa svg,
.photo {
  width: 100%;
  height: 100%;
  display: block;
}
.photo {
  object-fit: cover;
}
.jn {
  font: 800 8px var(--display, sans-serif);
}
</style>
