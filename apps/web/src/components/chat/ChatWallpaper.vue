<script setup lang="ts">
// Chat wallpapers, drawn in code. Free: EchoStake, Plain, Emerald Waves, Midnight,
// Pitch. VIP: Gold Royale, Gold Marble, Champion.
import { useId } from 'vue';

defineProps<{ kind: string }>();
const u = `cw${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
const STARS = Array.from({ length: 70 }, (_, i) => ({ x: (i * 97) % 400, y: (i * 151) % 700, r: 0.6 + ((i * 7) % 10) / 10 }));
</script>

<template>
  <div class="cw" aria-hidden="true">
    <template v-if="kind === 'plain'">
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
        <defs><radialGradient :id="`${u}-g`" cx="50%" cy="30%" r="80%"><stop offset="0" stop-color="#0f3a28" /><stop offset="1" stop-color="#040605" /></radialGradient></defs>
        <rect width="400" height="700" :fill="`url(#${u}-g)`" />
      </svg>
    </template>
    <template v-else-if="kind === 'emerald'">
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
        <rect width="400" height="700" fill="#04110b" />
        <path v-for="k in 7" :key="k" :d="`M-20 ${60 + k * 90} C 100 ${10 + k * 90}, 260 ${130 + k * 90}, 420 ${50 + k * 90} L420 760 L-20 760 Z`" :fill="['#06291c', '#083322', '#0a3d28', '#0b4630', '#0d5037', '#0e5a3e', '#106446'][k - 1]" opacity=".55" />
        <path d="M-20 300 C 100 250, 260 370, 420 290" fill="none" stroke="#d6b46a" stroke-width="1.2" opacity=".35" />
      </svg>
    </template>
    <template v-else-if="kind === 'midnight'">
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
        <defs><linearGradient :id="`${u}-n`" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#020306" /><stop offset="1" stop-color="#0a1a2e" /></linearGradient></defs>
        <rect width="400" height="700" :fill="`url(#${u}-n)`" />
        <circle v-for="(s, k) in STARS" :key="k" :cx="s.x" :cy="s.y" :r="s.r" fill="#f5f1e7" :opacity="0.25 + (k % 5) * 0.12" />
        <path d="M300 120 a46 46 0 1 0 30 80 a38 38 0 1 1 -30 -80 z" fill="#e6c987" opacity=".8" />
      </svg>
    </template>
    <template v-else-if="kind === 'pitch'">
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
        <rect width="400" height="700" fill="#06301f" />
        <rect v-for="k in 10" :key="k" x="0" :y="(k - 1) * 70" width="400" height="35" fill="#0a3a26" opacity=".7" />
        <g fill="none" stroke="#e9fff5" stroke-width="2" opacity=".22">
          <rect x="30" y="30" width="340" height="640" />
          <line x1="30" y1="350" x2="370" y2="350" />
          <circle cx="200" cy="350" r="60" />
          <rect x="110" y="30" width="180" height="90" /><rect x="110" y="580" width="180" height="90" />
        </g>
      </svg>
    </template>
    <template v-else-if="kind === 'gold-royale'">
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient :id="`${u}-gr`" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbeec6" /><stop offset=".5" stop-color="#d6b46a" /><stop offset="1" stop-color="#8a6a2c" /></linearGradient>
          <pattern :id="`${u}-lat`" width="50" height="50" patternUnits="userSpaceOnUse">
            <path d="M25 0 L50 25 L25 50 L0 25 Z" fill="none" :stroke="`url(#${u}-gr)`" stroke-width="1" />
            <circle cx="25" cy="25" r="2" :fill="`url(#${u}-gr)`" />
          </pattern>
          <radialGradient :id="`${u}-v`" cx="50%" cy="40%" r="75%"><stop offset="0" stop-color="#000" stop-opacity="0" /><stop offset="1" stop-color="#000" stop-opacity=".85" /></radialGradient>
        </defs>
        <rect width="400" height="700" fill="#0a0806" />
        <rect width="400" height="700" :fill="`url(#${u}-lat)`" opacity=".5" />
        <rect width="400" height="700" :fill="`url(#${u}-v)`" />
        <path d="M150 300 L170 260 L200 285 L230 260 L250 300 Z" :fill="`url(#${u}-gr)`" opacity=".55" />
      </svg>
    </template>
    <template v-else-if="kind === 'gold-marble'">
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient :id="`${u}-gm`" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbeec6" /><stop offset=".6" stop-color="#d6b46a" /><stop offset="1" stop-color="#8a6a2c" /></linearGradient>
          <filter :id="`${u}-b`"><feGaussianBlur stdDeviation="2" /></filter>
        </defs>
        <rect width="400" height="700" fill="#0b0b0a" />
        <path d="M-10 80 C 80 140, 120 60, 220 150 S 360 220, 420 180" fill="none" stroke="#2b2b28" stroke-width="18" opacity=".7" />
        <path d="M-10 420 C 90 380, 160 470, 260 430 S 360 520, 420 480" fill="none" stroke="#252522" stroke-width="24" opacity=".7" />
        <g fill="none" :stroke="`url(#${u}-gm)`">
          <path d="M-10 120 C 60 180, 140 90, 210 200 S 330 260, 420 230" stroke-width="2.4" />
          <path d="M40 -10 C 70 120, 30 240, 120 330 S 190 520, 150 710" stroke-width="1.2" opacity=".7" />
          <path d="M-10 520 C 100 470, 180 560, 280 500 S 380 600, 420 580" stroke-width="2" />
          <path d="M300 -10 C 280 140, 350 250, 310 380 S 330 560, 380 710" stroke-width="1" opacity=".6" />
        </g>
        <path d="M-10 120 C 60 180, 140 90, 210 200 S 330 260, 420 230" fill="none" stroke="#d6b46a" stroke-width="7" opacity=".18" :filter="`url(#${u}-b)`" />
      </svg>
    </template>
    <template v-else-if="kind === 'champion'">
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient :id="`${u}-ch`" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbeec6" /><stop offset=".5" stop-color="#d6b46a" /><stop offset="1" stop-color="#8a6a2c" /></linearGradient>
          <radialGradient :id="`${u}-cg`" cx="50%" cy="45%" r="60%"><stop offset="0" stop-color="#0f3d2b" /><stop offset="1" stop-color="#030504" /></radialGradient>
        </defs>
        <rect width="400" height="700" :fill="`url(#${u}-cg)`" />
        <g opacity=".55">
          <!-- trophy -->
          <path d="M160 260 H240 V295 A40 40 0 0 1 160 295 Z" :fill="`url(#${u}-ch)`" />
          <path d="M160 268 H144 A18 18 0 0 0 164 306 M240 268 H256 A18 18 0 0 1 236 306" fill="none" :stroke="`url(#${u}-ch)`" stroke-width="6" />
          <rect x="190" y="334" width="20" height="26" :fill="`url(#${u}-ch)`" />
          <rect x="170" y="360" width="60" height="14" rx="3" :fill="`url(#${u}-ch)`" />
          <!-- laurel -->
          <g :fill="`url(#${u}-ch)`">
            <ellipse v-for="k in 7" :key="`l${k}`" :cx="120 - k * 2" :cy="250 + k * 22" rx="9" ry="4.5" :transform="`rotate(-50 ${120 - k * 2} ${250 + k * 22})`" />
            <ellipse v-for="k in 7" :key="`r${k}`" :cx="280 + k * 2" :cy="250 + k * 22" rx="9" ry="4.5" :transform="`rotate(50 ${280 + k * 2} ${250 + k * 22})`" />
          </g>
        </g>
        <circle v-for="(s, k) in STARS.slice(0, 26)" :key="k" :cx="s.x" :cy="s.y" r="1.4" fill="#e6c987" :opacity="0.2 + (k % 4) * 0.15" />
      </svg>
    </template>
    <template v-else>
      <svg viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice">
          <defs>
            <linearGradient :id="`${u}-e`" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="#1a6b4a" />
              <stop offset=".55" stop-color="#0d3a28" />
              <stop offset="1" stop-color="#06180f" />
            </linearGradient>
            <linearGradient :id="`${u}-side`" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stop-color="#04110b" />
              <stop offset="1" stop-color="#0a2a1d" />
            </linearGradient>
            <linearGradient :id="`${u}-gold`" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="#fbeec6" />
              <stop offset=".5" stop-color="#d6b46a" />
              <stop offset="1" stop-color="#8a6a2c" />
            </linearGradient>
            <linearGradient :id="`${u}-streak`" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0" stop-color="#d6b46a" stop-opacity="0" />
              <stop offset=".55" stop-color="#f3dfa6" stop-opacity=".9" />
              <stop offset="1" stop-color="#d6b46a" stop-opacity="0" />
            </linearGradient>
            <filter :id="`${u}-blur`"><feGaussianBlur stdDeviation="2.5" /></filter>
          </defs>
          <!-- soft emerald sweeps -->
          <path d="M-40 420 C80 300 220 260 460 140" fill="none" stroke="#0d3a28" stroke-width="90" opacity=".35" />
          <path d="M-40 760 C120 600 260 560 460 420" fill="none" stroke="#0b2f21" stroke-width="70" opacity=".35" />
          <!-- the "E": a bevelled side for depth, then the face -->
          <g transform="translate(118 300) skewX(-10)">
            <path d="M14 14 H134 V52 H58 V84 H118 V120 H58 V152 H134 V190 H14 Z" :fill="`url(#${u}-side)`" />
            <path d="M0 0 H120 V38 H44 V70 H104 V106 H44 V138 H120 V176 H0 Z" :fill="`url(#${u}-e)`" />
            <path d="M0 0 H120 V6 H6 V176 H0 Z" fill="#5ff0b8" opacity=".12" />
          </g>
          <!-- a gold crown over it -->
          <g transform="translate(112 250)">
            <path d="M0 40 L8 6 L28 28 L44 0 L60 28 L80 6 L88 40 Z" :fill="`url(#${u}-gold)`" />
            <rect x="0" y="40" width="88" height="9" rx="2" :fill="`url(#${u}-gold)`" />
            <circle cx="44" cy="0" r="4" fill="#fbeec6" /><circle cx="8" cy="6" r="3" fill="#fbeec6" /><circle cx="80" cy="6" r="3" fill="#fbeec6" />
          </g>
          <!-- sweeping gold light -->
          <path d="M60 690 C220 600 330 470 420 300" fill="none" :stroke="`url(#${u}-streak)`" stroke-width="6" :filter="`url(#${u}-blur)`" />
          <path d="M60 690 C220 600 330 470 420 300" fill="none" :stroke="`url(#${u}-streak)`" stroke-width="1.6" />
          <path d="M-20 300 C90 220 200 190 300 60" fill="none" :stroke="`url(#${u}-streak)`" stroke-width="1" opacity=".5" />
        </svg>
    </template>
  </div>
</template>

<style scoped>
.cw {
  overflow: hidden;
}
.cw svg {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
