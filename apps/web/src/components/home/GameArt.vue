<script setup lang="ts">
// Premium game artwork, drawn in code (no image files to license or download):
// lit 3D-style scenes in the EchoStake palette - matte black, deep emerald,
// champagne gold - with sphere shading, highlights, soft shadows and glow.
// Used by the game cards and the home banners so everything matches.
import { useId } from 'vue';

export type ArtKey = 'crash' | 'pool' | 'ludo' | 'wheel' | 'dice' | 'mines' | 'roll' | 'virtuals' | 'jackpot' | 'live' | 'offer';
defineProps<{ game: ArtKey }>();
const u = `ga${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
const id = (k: string) => `${u}-${k}`;
const url = (k: string) => `url(#${u}-${k})`;

// Pool: a racked triangle seen from the head of the table (rows shrink with distance).
const RACK = [
  { x: 100, y: 101, r: 7.6, c: '#f2b705' },
  { x: 92.5, y: 95, r: 7, c: '#1d4ed8' }, { x: 107.5, y: 95, r: 7, c: '#d4202a', s: true },
  { x: 85.5, y: 89.5, r: 6.5, c: '#5b2a86', s: true }, { x: 100, y: 89.5, r: 6.5, c: '#111111' }, { x: 114.5, y: 89.5, r: 6.5, c: '#ef7514' },
  { x: 79, y: 84.5, r: 6, c: '#0b7a3b' }, { x: 92.5, y: 84.5, r: 6, c: '#7a1c1c', s: true }, { x: 107, y: 84.5, r: 6, c: '#f2b705', s: true }, { x: 121, y: 84.5, r: 6, c: '#1d4ed8', s: true },
];
const LUDO = [
  { x: 64, y: 70, c: '#e5402f' }, { x: 136, y: 70, c: '#2fb36b' }, { x: 64, y: 132, c: '#2f7de0' }, { x: 136, y: 132, c: '#f2b42a' },
];
const WHEEL = Array.from({ length: 12 }, (_, i) => i);
const wedge = (i: number) => {
  const a0 = ((i * 30 - 90) * Math.PI) / 180;
  const a1 = (((i + 1) * 30 - 90) * Math.PI) / 180;
  const p = (a: number, r: number) => `${100 + Math.cos(a) * r} ${100 + Math.sin(a) * r}`;
  return `M100 100 L${p(a0, 62)} A62 62 0 0 1 ${p(a1, 62)} Z`;
};
const bulb = (i: number) => {
  const a = ((i * 30 - 75) * Math.PI) / 180;
  return { x: 100 + Math.cos(a) * 70, y: 100 + Math.sin(a) * 70 };
};
</script>

<template>
  <svg class="ga" :class="`ga-${game}`" viewBox="0 0 200 200" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
    <defs>
      <!-- Shared lighting -->
      <radialGradient :id="id('bg')" cx="50%" cy="28%" r="80%">
        <stop offset="0" stop-color="#173a2b" />
        <stop offset=".55" stop-color="#0a1712" />
        <stop offset="1" stop-color="#040605" />
      </radialGradient>
      <radialGradient :id="id('lamp')" cx="50%" cy="0%" r="70%">
        <stop offset="0" stop-color="#ffe9b8" stop-opacity=".55" />
        <stop offset=".5" stop-color="#d6b46a" stop-opacity=".12" />
        <stop offset="1" stop-color="#d6b46a" stop-opacity="0" />
      </radialGradient>
      <radialGradient :id="id('shine')" cx="34%" cy="28%" r="42%">
        <stop offset="0" stop-color="#fff" stop-opacity=".95" />
        <stop offset=".35" stop-color="#fff" stop-opacity=".25" />
        <stop offset="1" stop-color="#fff" stop-opacity="0" />
      </radialGradient>
      <radialGradient :id="id('shade')" cx="42%" cy="38%" r="62%">
        <stop offset=".45" stop-color="#000" stop-opacity="0" />
        <stop offset="1" stop-color="#000" stop-opacity=".6" />
      </radialGradient>
      <radialGradient :id="id('shadow')" cx="50%" cy="50%" r="50%">
        <stop offset="0" stop-color="#000" stop-opacity=".55" />
        <stop offset="1" stop-color="#000" stop-opacity="0" />
      </radialGradient>
      <linearGradient :id="id('gold')" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fbeec6" />
        <stop offset=".45" stop-color="#e2c27c" />
        <stop offset=".6" stop-color="#c9a24f" />
        <stop offset="1" stop-color="#8a6a2c" />
      </linearGradient>
      <linearGradient :id="id('goldx')" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fbeec6" />
        <stop offset=".5" stop-color="#d6b46a" />
        <stop offset="1" stop-color="#8a6a2c" />
      </linearGradient>
      <radialGradient :id="id('felt')" cx="50%" cy="40%" r="70%">
        <stop offset="0" stop-color="#14a06b" />
        <stop offset=".55" stop-color="#0a6e48" />
        <stop offset="1" stop-color="#05432b" />
      </radialGradient>
      <linearGradient :id="id('cue')" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#f5f1e7" />
        <stop offset=".08" stop-color="#e8cf98" />
        <stop offset=".62" stop-color="#c99a5b" />
        <stop offset=".64" stop-color="#d6b46a" />
        <stop offset=".67" stop-color="#2a170c" />
        <stop offset="1" stop-color="#120a05" />
      </linearGradient>
      <linearGradient :id="id('sky')" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#03110b" />
        <stop offset="1" stop-color="#0d3a28" />
      </linearGradient>
      <linearGradient :id="id('flame')" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff4c8" />
        <stop offset=".4" stop-color="#f2b42a" />
        <stop offset="1" stop-color="#e5402f" stop-opacity="0" />
      </linearGradient>
      <linearGradient :id="id('gem')" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#b9ffe2" />
        <stop offset=".45" stop-color="#2fd38a" />
        <stop offset="1" stop-color="#05432b" />
      </linearGradient>
      <linearGradient :id="id('ivory')" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fffdf6" />
        <stop offset="1" stop-color="#e9e1cc" />
      </linearGradient>
      <filter :id="id('glow')" x="-50%" y="-50%" width="200%" height="200%">
        <feGaussianBlur stdDeviation="4" result="b" />
        <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
      <filter :id="id('soft')" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.4" /></filter>
    </defs>

    <rect width="200" height="200" :fill="url('bg')" />

    <!-- ===== Pool: a lamp-lit table, a glossy rack, the cue ball and a cue ===== -->
    <g v-if="game === 'pool'">
      <rect width="200" height="200" :fill="url('lamp')" />
      <!-- the table in perspective: black rail with a gold trim, felt, pockets -->
      <ellipse cx="100" cy="168" rx="92" ry="12" :fill="url('shadow')" />
      <path d="M18 162 L182 162 L158 56 L42 56 Z" fill="#0b0d0c" />
      <path d="M18 162 L182 162 L158 56 L42 56 Z" fill="none" :stroke="url('gold')" stroke-width="1.6" />
      <!-- front face of the rail and the apron: the table has real depth -->
      <path d="M18 162 L182 162 L180 172 L20 172 Z" fill="#050606" />
      <path d="M20 172 L180 172 L176 184 L24 184 Z" fill="#0b0d0c" />
      <path d="M20 172 L180 172" :stroke="url('gold')" stroke-width="1" />
      <path d="M18 162 L182 162" stroke="#fff" stroke-width=".6" opacity=".25" />
      <path d="M30 154 L170 154 L150 63 L50 63 Z" :fill="url('felt')" />
      <path d="M30 154 L170 154 L150 63 L50 63 Z" fill="none" stroke="#043322" stroke-width="2.5" />
      <!-- cushion nose catching the lamp -->
      <path d="M52 64.5 L148 64.5 M168.5 152.5 L31.5 152.5" stroke="#5ff0b8" stroke-width=".8" opacity=".35" />
      <!-- mother-of-pearl diamonds on the rails -->
      <g fill="#fbeec6" opacity=".85">
        <circle cx="76" cy="59.5" r="1" /><circle cx="100" cy="59.5" r="1" /><circle cx="124" cy="59.5" r="1" />
        <circle cx="60" cy="158" r="1.3" /><circle cx="100" cy="158" r="1.3" /><circle cx="140" cy="158" r="1.3" />
        <circle cx="41" cy="84" r="1" /><circle cx="35" cy="131" r="1.2" /><circle cx="159" cy="84" r="1" /><circle cx="165" cy="131" r="1.2" />
      </g>
      <!-- the head string -->
      <path d="M36 128 L164 128" stroke="#fff" stroke-width=".5" opacity=".12" />
      <ellipse cx="100" cy="92" rx="52" ry="26" fill="#ffe9b8" opacity=".07" />
      <g fill="#000">
        <ellipse cx="51" cy="63.5" rx="5" ry="3" /><ellipse cx="149" cy="63.5" rx="5" ry="3" />
        <ellipse cx="38.5" cy="108" rx="4.6" ry="3.6" /><ellipse cx="161.5" cy="108" rx="4.6" ry="3.6" />
        <ellipse cx="31" cy="153.5" rx="7" ry="4" /><ellipse cx="169" cy="153.5" rx="7" ry="4" />
      </g>
      <g :stroke="url('gold')" stroke-width="1.1" fill="none">
        <path d="M45 61a6.5 4 0 0 1 12 0" /><path d="M143 61a6.5 4 0 0 1 12 0" />
        <path d="M23 156a8.5 5 0 0 0 16 2" /><path d="M161 158a8.5 5 0 0 0 16 -2" />
      </g>
      <!-- the rack -->
      <g v-for="(b, k) in RACK" :key="k">
        <ellipse :cx="b.x + 1" :cy="b.y + b.r * 0.85" :rx="b.r * 1.05" :ry="b.r * 0.4" :fill="url('shadow')" />
        <circle :cx="b.x" :cy="b.y" :r="b.r" :fill="b.s ? '#fbf8ef' : b.c" />
        <ellipse v-if="b.s" :cx="b.x" :cy="b.y" :rx="b.r * 0.97" :ry="b.r * 0.52" :fill="b.c" />
        <circle :cx="b.x" :cy="b.y" :r="b.r * 0.38" fill="#fbf8ef" opacity=".9" />
        <circle :cx="b.x" :cy="b.y" :r="b.r" :fill="url('shade')" />
        <circle :cx="b.x" :cy="b.y" :r="b.r" :fill="url('shine')" />
      </g>
      <!-- the cue ball and the cue, lined up for the break -->
      <ellipse cx="101" cy="137" rx="9" ry="3.2" :fill="url('shadow')" />
      <circle class="cueball" cx="100" cy="130" r="8.6" fill="#fbf8ef" />
      <circle cx="100" cy="130" r="8.6" :fill="url('shade')" />
      <circle cx="100" cy="130" r="8.6" :fill="url('shine')" />
      <g class="stick">
        <rect x="104" y="136" width="112" height="5.2" rx="2.6" :fill="url('cue')" transform="rotate(33 104 138)" />
      </g>
    </g>

    <!-- ===== Crash: a rocket climbing on a glowing curve ===== -->
    <g v-else-if="game === 'crash'">
      <rect width="200" height="200" :fill="url('sky')" />
      <g fill="#fff" opacity=".7">
        <circle cx="30" cy="30" r="1" /><circle cx="160" cy="22" r="1.2" /><circle cx="120" cy="50" r=".8" /><circle cx="60" cy="70" r=".9" /><circle cx="178" cy="90" r=".8" /><circle cx="90" cy="18" r=".7" />
      </g>
      <path d="M10 186 C80 182 120 150 150 70" fill="none" stroke="#d6b46a" stroke-width="7" opacity=".25" :filter="url('soft')" />
      <path d="M10 186 C80 182 120 150 150 70" fill="none" :stroke="url('gold')" stroke-width="3" stroke-linecap="round" />
      <path d="M10 186 C80 182 120 150 150 70 L150 200 L10 200 Z" fill="#d6b46a" opacity=".08" />
      <g class="rocket" transform="translate(152 62) rotate(28)">
        <path d="M-6 16 Q0 40 6 16 Z" :fill="url('flame')" :filter="url('glow')" />
        <path d="M0 -22 C10 -12 10 6 7 16 L-7 16 C-10 6 -10 -12 0 -22 Z" :fill="url('ivory')" />
        <path d="M0 -22 C10 -12 10 6 7 16 L0 16 Z" fill="#000" opacity=".12" />
        <circle cx="0" cy="-5" r="4.2" fill="#39dda0" stroke="#d6b46a" stroke-width="1.4" />
        <path d="M-7 6 L-13 18 L-7 16 Z M7 6 L13 18 L7 16 Z" :fill="url('goldx')" />
      </g>
      <text x="16" y="120" class="mult" :fill="url('gold')">5.20×</text>
    </g>

    <!-- ===== Ludo: a lacquered board with four glossy pawns ===== -->
    <g v-else-if="game === 'ludo'">
      <rect width="200" height="200" :fill="url('lamp')" />
      <ellipse cx="100" cy="176" rx="80" ry="10" :fill="url('shadow')" />
      <rect x="28" y="30" width="144" height="144" rx="14" fill="#0b0d0c" :stroke="url('gold')" stroke-width="2" />
      <rect x="38" y="40" width="56" height="56" rx="8" fill="#b8321f" /><rect x="106" y="40" width="56" height="56" rx="8" fill="#1f8a52" />
      <rect x="38" y="108" width="56" height="56" rx="8" fill="#2563b8" /><rect x="106" y="108" width="56" height="56" rx="8" fill="#c48d1c" />
      <rect x="38" y="40" width="124" height="124" rx="8" fill="#fff" opacity=".06" />
      <path d="M100 82 L118 102 L100 122 L82 102 Z" :fill="url('goldx')" />
      <g v-for="(p, k) in LUDO" :key="k">
        <ellipse :cx="p.x" :cy="p.y + 13" rx="11" ry="3.5" :fill="url('shadow')" />
        <path :d="`M${p.x - 9} ${p.y + 12} Q${p.x} ${p.y - 6} ${p.x + 9} ${p.y + 12} Z`" :fill="p.c" />
        <circle :cx="p.x" :cy="p.y - 4" r="7" :fill="p.c" />
        <circle :cx="p.x" :cy="p.y - 4" r="7" :fill="url('shade')" />
        <circle :cx="p.x" :cy="p.y - 4" r="7" :fill="url('shine')" />
        <path :d="`M${p.x - 9} ${p.y + 12} Q${p.x} ${p.y - 6} ${p.x + 9} ${p.y + 12} Z`" fill="#fff" opacity=".12" />
      </g>
    </g>

    <!-- ===== Spin & Win: a gold-rimmed wheel with lights ===== -->
    <g v-else-if="game === 'wheel'">
      <rect width="200" height="200" :fill="url('lamp')" />
      <ellipse cx="100" cy="182" rx="66" ry="8" :fill="url('shadow')" />
      <circle cx="100" cy="100" r="76" :fill="url('goldx')" />
      <circle cx="100" cy="100" r="68" fill="#0b0d0c" />
      <g class="spin">
        <path v-for="i in WHEEL" :key="i" :d="wedge(i)" :fill="i % 3 === 0 ? '#c9a24f' : i % 3 === 1 ? '#0a6e48' : '#101412'" stroke="#0b0d0c" stroke-width="1" />
      </g>
      <circle cx="100" cy="100" r="62" :fill="url('shade')" opacity=".7" />
      <circle v-for="i in WHEEL" :key="`b${i}`" :cx="bulb(i).x" :cy="bulb(i).y" r="2.4" fill="#fff4c8" class="bulb" :style="{ animationDelay: `${(i % 2) * 0.6}s` }" />
      <circle cx="100" cy="100" r="13" :fill="url('goldx')" />
      <circle cx="100" cy="100" r="13" :fill="url('shine')" />
      <path d="M100 38 L91 18 L109 18 Z" :fill="url('gold')" stroke="#5c451c" stroke-width="1" />
    </g>

    <!-- ===== Dice: two ivory dice with gold edges ===== -->
    <g v-else-if="game === 'dice'">
      <rect width="200" height="200" :fill="url('lamp')" />
      <ellipse cx="100" cy="160" rx="76" ry="10" :fill="url('shadow')" />
      <g transform="translate(40 66)">
        <path d="M0 22 L34 4 L68 22 L34 40 Z" :fill="url('ivory')" /><path d="M0 22 L34 40 L34 82 L0 64 Z" fill="#d9cfb6" /><path d="M68 22 L34 40 L34 82 L68 64 Z" fill="#bfb398" />
        <path d="M0 22 L34 4 L68 22 L34 40 Z M0 22 L0 64 L34 82 L68 64 L68 22" fill="none" :stroke="url('gold')" stroke-width="1.4" />
        <circle cx="34" cy="22" r="4" fill="#b8321f" />
        <circle cx="10" cy="40" r="3" fill="#111" /><circle cx="24" cy="60" r="3" fill="#111" />
        <circle cx="44" cy="48" r="3" fill="#111" /><circle cx="51" cy="56" r="3" fill="#111" /><circle cx="58" cy="44" r="3" fill="#111" /><circle cx="58" cy="64" r="3" fill="#111" />
      </g>
      <g transform="translate(104 44) rotate(14)">
        <path d="M0 18 L28 3 L56 18 L28 33 Z" :fill="url('ivory')" /><path d="M0 18 L28 33 L28 68 L0 53 Z" fill="#d9cfb6" /><path d="M56 18 L28 33 L28 68 L56 53 Z" fill="#bfb398" />
        <path d="M0 18 L28 3 L56 18 L28 33 Z M0 18 L0 53 L28 68 L56 53 L56 18" fill="none" :stroke="url('gold')" stroke-width="1.2" />
        <circle cx="18" cy="14" r="2.6" fill="#111" /><circle cx="38" cy="22" r="2.6" fill="#111" />
        <circle cx="14" cy="42" r="2.6" fill="#111" /><circle cx="42" cy="38" r="2.6" fill="#111" /><circle cx="42" cy="52" r="2.6" fill="#111" />
      </g>
    </g>

    <!-- ===== Mines: a cut emerald with a sparkle ===== -->
    <g v-else-if="game === 'mines'">
      <rect width="200" height="200" :fill="url('lamp')" />
      <ellipse cx="100" cy="168" rx="56" ry="9" :fill="url('shadow')" />
      <g :filter="url('glow')">
        <path d="M60 78 L80 52 L120 52 L140 78 L100 150 Z" :fill="url('gem')" />
      </g>
      <path d="M60 78 L140 78 M80 52 L92 78 L100 150 M120 52 L108 78 L100 150 M92 78 L100 52 L108 78" fill="none" stroke="#e9fff5" stroke-width="1" opacity=".55" />
      <path d="M80 52 L92 78 L60 78 Z" fill="#fff" opacity=".35" />
      <path d="M108 78 L140 78 L100 150 Z" fill="#000" opacity=".22" />
      <path d="M60 78 L80 52 L120 52 L140 78 L100 150 Z" fill="none" :stroke="url('gold')" stroke-width="1.4" />
      <path class="spark" d="M146 46 l3 9 9 3 -9 3 -3 9 -3 -9 -9 -3 9 -3 Z" fill="#fff4c8" />
    </g>

    <!-- ===== Number Roll: a glowing dial with a gold needle ===== -->
    <g v-else-if="game === 'roll'">
      <rect width="200" height="200" :fill="url('lamp')" />
      <path d="M36 132 A64 64 0 0 1 164 132" fill="none" stroke="#1c2c25" stroke-width="14" stroke-linecap="round" />
      <path d="M36 132 A64 64 0 0 1 140 82" fill="none" :stroke="url('goldx')" stroke-width="14" stroke-linecap="round" :filter="url('glow')" />
      <path d="M140 82 A64 64 0 0 1 164 132" fill="none" stroke="#39dda0" stroke-width="14" stroke-linecap="round" opacity=".7" />
      <line x1="100" y1="132" x2="138" y2="88" stroke="#fbeec6" stroke-width="4" stroke-linecap="round" />
      <circle cx="100" cy="132" r="9" :fill="url('goldx')" />
      <text x="100" y="172" class="big" text-anchor="middle" :fill="url('gold')">73</text>
    </g>

    <!-- ===== Virtual football: a ball under floodlights ===== -->
    <g v-else-if="game === 'virtuals'">
      <path d="M0 200 L60 108 L140 108 L200 200 Z" fill="#0a6e48" />
      <path d="M0 200 L60 108 L140 108 L200 200 Z" fill="none" stroke="#e9fff5" stroke-width="1" opacity=".35" />
      <path d="M30 154 L170 154 M100 108 L100 200" stroke="#e9fff5" stroke-width="1" opacity=".35" />
      <rect width="200" height="200" :fill="url('lamp')" />
      <ellipse cx="102" cy="148" rx="30" ry="7" :fill="url('shadow')" />
      <g class="float">
        <circle cx="100" cy="100" r="34" fill="#f7f5ef" />
        <path d="M100 84 L114 94 L109 111 L91 111 L86 94 Z" fill="#111" />
        <path d="M100 66 L100 84 M114 94 L132 88 M109 111 L120 128 M91 111 L80 128 M86 94 L68 88" stroke="#111" stroke-width="2" />
        <path d="M72 74 L82 70 L84 80 L76 86 Z M128 74 L118 70 L116 80 L124 86 Z M100 134 L92 130 L96 122 L104 122 L108 130 Z" fill="#111" />
        <circle cx="100" cy="100" r="34" :fill="url('shade')" />
        <circle cx="100" cy="100" r="34" :fill="url('shine')" />
      </g>
    </g>

    <!-- ===== Jackpot: a gold trophy among coins ===== -->
    <g v-else-if="game === 'jackpot'">
      <rect width="200" height="200" :fill="url('lamp')" />
      <circle cx="100" cy="92" r="70" fill="#d6b46a" opacity=".1" :filter="url('soft')" />
      <ellipse cx="100" cy="170" rx="62" ry="9" :fill="url('shadow')" />
      <path d="M66 46 H134 V74 A34 34 0 0 1 66 74 Z" :fill="url('gold')" />
      <path d="M66 52 H52 A16 16 0 0 0 70 86 M134 52 H148 A16 16 0 0 1 130 86" fill="none" :stroke="url('gold')" stroke-width="6" />
      <rect x="92" y="106" width="16" height="22" :fill="url('gold')" />
      <rect x="74" y="128" width="52" height="14" rx="3" :fill="url('gold')" />
      <rect x="68" y="142" width="64" height="14" rx="3" fill="#0b0d0c" :stroke="url('gold')" stroke-width="1.4" />
      <path d="M78 50 Q82 80 98 98" fill="none" stroke="#fff" stroke-width="4" opacity=".5" stroke-linecap="round" />
      <g v-for="(c, k) in [[40, 160], [158, 156], [150, 168], [48, 170]]" :key="k">
        <ellipse :cx="c[0]" :cy="c[1]" rx="12" ry="5" :fill="url('goldx')" stroke="#8a6a2c" stroke-width="1" />
      </g>
      <path class="spark" d="M150 40 l3 9 9 3 -9 3 -3 9 -3 -9 -9 -3 9 -3 Z" fill="#fff4c8" />
    </g>

    <!-- ===== Live: a floodlit pitch with a live score ===== -->
    <g v-else-if="game === 'live'">
      <path d="M0 200 L50 96 L150 96 L200 200 Z" fill="#0a6e48" />
      <path d="M0 200 L50 96 L150 96 L200 200 Z M100 96 V200 M25 148 H175" fill="none" stroke="#e9fff5" stroke-width="1.2" opacity=".35" />
      <ellipse cx="100" cy="148" rx="30" ry="9" fill="none" stroke="#e9fff5" stroke-width="1.2" opacity=".35" />
      <rect width="200" height="200" :fill="url('lamp')" />
      <rect x="52" y="34" width="96" height="40" rx="10" fill="#0b0d0c" :stroke="url('gold')" stroke-width="1.4" />
      <text x="100" y="62" class="score" text-anchor="middle" fill="#f7f5ef">2 – 1</text>
      <circle class="pulse" cx="140" cy="42" r="5" fill="#ff5a6e" />
      <circle cx="122" cy="150" r="9" fill="#f7f5ef" /><circle cx="122" cy="150" r="9" :fill="url('shade')" /><circle cx="122" cy="150" r="9" :fill="url('shine')" />
    </g>

    <!-- ===== Offer: a gift box with a gold ribbon ===== -->
    <g v-else>
      <rect width="200" height="200" :fill="url('lamp')" />
      <ellipse cx="100" cy="168" rx="60" ry="9" :fill="url('shadow')" />
      <rect x="52" y="86" width="96" height="76" rx="6" fill="#0a6e48" />
      <rect x="46" y="70" width="108" height="22" rx="5" fill="#0d7d52" />
      <rect x="92" y="70" width="16" height="92" :fill="url('gold')" />
      <rect x="46" y="70" width="108" height="92" rx="6" fill="#fff" opacity=".05" />
      <path d="M100 70 C84 44 60 52 72 70 M100 70 C116 44 140 52 128 70" fill="none" :stroke="url('gold')" stroke-width="7" stroke-linecap="round" />
      <path class="spark" d="M154 52 l3 9 9 3 -9 3 -3 9 -3 -9 -9 -3 9 -3 Z" fill="#fff4c8" />
    </g>
  </svg>
</template>

<style scoped>
.ga {
  display: block;
  width: 100%;
  height: 100%;
}
.mult {
  font: 800 30px/1 'Space Grotesk', Arial, sans-serif;
}
.big {
  font: 800 40px/1 'Space Grotesk', Arial, sans-serif;
}
.score {
  font: 800 24px/1 'Space Grotesk', Arial, sans-serif;
}
/* Subtle life: a floating rocket and ball, twinkling sparks and bulbs, a turning wheel. */
.rocket,
.float {
  animation: ga-float 3.2s ease-in-out infinite;
}
.spark {
  transform-box: fill-box;
  transform-origin: center;
  animation: ga-twinkle 2.4s ease-in-out infinite;
}
.bulb {
  animation: ga-blink 1.2s steps(2) infinite;
}
.pulse {
  transform-box: fill-box;
  transform-origin: center;
  animation: ga-pulse 1.4s ease-out infinite;
}
.spin {
  transform-origin: 100px 100px;
  animation: ga-spin 24s linear infinite;
}
.ga-pool .stick {
  animation: ga-cue 3.6s ease-in-out infinite;
}
@keyframes ga-float {
  50% {
    transform: translateY(-4px);
  }
}
.rocket {
  animation-name: ga-rocket;
}
@keyframes ga-rocket {
  0%,
  100% {
    transform: translate(152px, 62px) rotate(28deg);
  }
  50% {
    transform: translate(154px, 57px) rotate(28deg);
  }
}
@keyframes ga-twinkle {
  0%,
  100% {
    opacity: 0.3;
    transform: scale(0.7);
  }
  50% {
    opacity: 1;
    transform: scale(1.1);
  }
}
@keyframes ga-blink {
  50% {
    opacity: 0.35;
  }
}
@keyframes ga-pulse {
  0% {
    opacity: 1;
  }
  100% {
    opacity: 0.2;
    transform: scale(1.6);
  }
}
@keyframes ga-spin {
  to {
    transform: rotate(360deg);
  }
}
/* The cue draws back slowly, as if lining up the break. */
@keyframes ga-cue {
  0%,
  100% {
    transform: translate(0, 0);
  }
  50% {
    transform: translate(7px, 4.5px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .rocket,
  .float,
  .spark,
  .bulb,
  .pulse,
  .spin,
  .ga-pool .stick {
    animation: none;
  }
}
</style>
