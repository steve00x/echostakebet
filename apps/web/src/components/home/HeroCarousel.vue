<script setup lang="ts">
// Home hero: rotating banners for the jackpot, live betting, crash and the
// current offers (offers come from the promotions table, so they are managed
// without a code change). Auto-advances; pauses on hover, focus and when the
// tab is hidden; respects reduced motion.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { get } from '@/api/client';
import type { JackpotView, Promotion } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';

interface Slide { key: string; eyebrow: string; title: string; text: string; cta: string; to: string; theme: string; hue?: number; art: 'jackpot' | 'live' | 'crash' | 'offer'; image?: string | null }

const auth = useAuth();
const ui = useUi();
const jackpot = ref<JackpotView | null>(null);
const promos = ref<Promotion[]>([]);
const index = ref(0);
const paused = ref(false);
const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const liveCount = computed(() => ui.sports.reduce((n, s) => n + (s.liveCount ?? 0), 0));

const slides = computed<Slide[]>(() => {
  const list: Slide[] = [];
  if (!auth.loggedIn) {
    list.push({ key: 'join', eyebrow: 'Welcome to EchoStake', title: 'Every match has a pulse.', text: 'Live odds on hundreds of matches, deep markets and instant M-Pesa.', cta: 'Join in a minute', to: '/register', theme: 'brand', art: 'live' });
  }
  if (jackpot.value) {
    list.push({ key: 'jackpot', eyebrow: jackpot.value.name, title: `${formatKES(jackpot.value.prize)} Jackpot`, text: `Predict every result. Entry ${formatKES(jackpot.value.stake)}.`, cta: 'Play the jackpot', to: '/jackpots', theme: 'gold', art: 'jackpot' });
  }
  list.push({
    key: 'live', eyebrow: liveCount.value ? `${liveCount.value} matches live now` : 'Live betting',
    title: 'Bet as it happens.', text: 'Prices move with every attack. Cash out whenever you like.', cta: 'Go to live', to: '/live', theme: 'violet', art: 'live',
  });
  list.push({ key: 'crash', eyebrow: 'Crash', title: 'Cash out before it crashes.', text: 'Two bets a round, auto cash-out and provably fair results.', cta: 'Play Crash', to: '/crash', theme: 'coral', art: 'crash', image: '/crash-hero.jpg' });
  for (const p of promos.value.slice(0, 3)) {
    list.push({ key: `p-${p.slug}`, eyebrow: 'Offer', title: p.title, text: p.summary, cta: p.ctaLabel || 'See offer', to: p.ctaLink || `/promotions/${p.slug}`, theme: 'offer', hue: p.hue, art: 'offer', image: p.image });
  }
  return list;
});

const go = (i: number) => {
  const n = slides.value.length;
  index.value = ((i % n) + n) % n;
};

let timer: ReturnType<typeof setInterval> | undefined;
const onVisibility = () => (paused.value = document.hidden);
onMounted(() => {
  get<{ current: JackpotView | null }>('/jackpots').then((r) => (jackpot.value = r.current)).catch(() => undefined);
  get<{ promotions: Promotion[] }>('/promotions').then((r) => (promos.value = r.promotions)).catch(() => undefined);
  if (!reduced) timer = setInterval(() => !paused.value && go(index.value + 1), 6500);
  document.addEventListener('visibilitychange', onVisibility);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  document.removeEventListener('visibilitychange', onVisibility);
});

// Touch swipe.
let startX = 0;
const onTouchStart = (e: TouchEvent) => (startX = e.touches[0]!.clientX);
const onTouchEnd = (e: TouchEvent) => {
  const dx = e.changedTouches[0]!.clientX - startX;
  if (Math.abs(dx) > 40) go(index.value + (dx < 0 ? 1 : -1));
};
</script>

<template>
  <section
    class="hero"
    aria-roledescription="carousel"
    :aria-label="$t('Highlights')"
    @mouseenter="paused = true"
    @mouseleave="paused = false"
    @focusin="paused = true"
    @focusout="paused = false"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
  >
    <div class="track" :style="{ transform: `translateX(-${index * 100}%)` }">
      <article
        v-for="(s, i) in slides"
        :key="s.key"
        class="slide"
        :class="[`t-${s.theme}`, { pic: s.image }]"
        :style="{ ...(s.hue != null ? { '--h': s.hue } : {}), ...(s.image ? { '--img': `url(${s.image})` } : {}) }"
        role="group"
        aria-roledescription="slide"
        :aria-label="`${i + 1} of ${slides.length}`"
        :aria-hidden="i !== index"
        :inert="i !== index"
      >
        <div class="copy">
          <span class="eyebrow">{{ $t(s.eyebrow) }}</span>
          <h2>{{ $t(s.title) }}</h2>
          <p>{{ $t(s.text) }}</p>
          <RouterLink :to="s.to" class="btn cta">{{ $t(s.cta) }} <AppIcon name="chevron-right" :size="16" /></RouterLink>
        </div>
        <!-- Decorative artwork, drawn in code so there are no image assets to license. -->
        <svg v-if="!s.image" class="art" viewBox="0 0 300 220" aria-hidden="true">
          <template v-if="s.art === 'jackpot'">
            <circle cx="190" cy="110" r="92" class="ring r1" /><circle cx="190" cy="110" r="66" class="ring r2" /><circle cx="190" cy="110" r="40" class="ring r3" />
            <path d="M160 92h60v14a30 30 0 0 1-60 0zM172 140h36v10h-36zM182 128h16v12h-16z" class="solid" />
            <path d="M160 96h-12a14 14 0 0 0 14 18M220 96h12a14 14 0 0 1-14 18" class="stroke" />
          </template>
          <template v-else-if="s.art === 'crash'">
            <path d="M20 200 C110 196 170 160 260 40" class="curve" />
            <circle cx="260" cy="40" r="12" class="solid" /><circle cx="260" cy="40" r="26" class="ring r2" /><circle cx="260" cy="40" r="42" class="ring r3" />
          </template>
          <template v-else-if="s.art === 'live'">
            <rect x="60" y="40" width="220" height="140" rx="10" class="ring r2" />
            <line x1="170" y1="40" x2="170" y2="180" class="ring r2" /><circle cx="170" cy="110" r="26" class="ring r2" />
            <circle cx="214" cy="88" r="9" class="solid pulse-dot" />
          </template>
          <template v-else>
            <rect x="120" y="50" width="130" height="120" rx="14" class="solid" opacity="0.9" />
            <path d="M120 92h130M185 50v120" class="stroke dark" />
            <path d="M185 50c-12-26-48-26-40 0M185 50c12-26 48-26 40 0" class="stroke" />
          </template>
        </svg>
      </article>
    </div>

    <div class="controls">
      <button class="nav" :aria-label="$t('Previous highlight')" @click="go(index - 1)"><AppIcon name="chevron-left" :size="18" /></button>
      <div class="dots" role="tablist" :aria-label="$t('Choose highlight')">
        <button
          v-for="(s, i) in slides"
          :key="s.key"
          role="tab"
          class="dot"
          :class="{ on: i === index, run: i === index && !paused && !reduced }"
          :aria-selected="i === index"
          :aria-label="s.title"
          @click="go(i)"
        />
      </div>
      <button class="nav" :aria-label="$t('Next highlight')" @click="go(index + 1)"><AppIcon name="chevron-right" :size="18" /></button>
    </div>
  </section>
</template>

<style scoped>
.hero {
  position: relative;
  overflow: hidden;
  border-radius: var(--r-lg);
  isolation: isolate;
}
.track {
  display: flex;
  transition: transform 0.6s cubic-bezier(0.22, 1, 0.36, 1);
}
.slide {
  position: relative;
  flex: 0 0 100%;
  min-height: 230px;
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  align-items: center;
  padding: 28px 32px 48px;
  color: #fff;
  overflow: hidden;
}
.t-brand {
  background: radial-gradient(120% 140% at 100% 0%, #7a4dff 0%, transparent 55%), linear-gradient(120deg, #ff6a3d, #ff3d6e 60%, #b03ac9);
}
.t-gold {
  background: radial-gradient(100% 120% at 90% 10%, #ffe08a 0%, transparent 55%), linear-gradient(120deg, #b07a12, #e0a526 55%, #8a5a06);
  color: #1d1300;
}
.t-violet {
  background: radial-gradient(110% 130% at 100% 100%, #2fd3c6 0%, transparent 50%), linear-gradient(120deg, #3b2a8f, #6d4ae0 60%, #4a2fb5);
}
.t-coral {
  background: radial-gradient(110% 130% at 100% 0%, #ffb03b 0%, transparent 50%), linear-gradient(120deg, #c2322f, #ff6a3d 60%, #e2364f);
}
.t-offer {
  background: radial-gradient(110% 130% at 100% 0%, hsl(calc((var(--h) + 40) * 1deg) 85% 62%) 0%, transparent 55%), linear-gradient(120deg, hsl(calc(var(--h) * 1deg) 60% 32%), hsl(calc((var(--h) + 20) * 1deg) 70% 48%));
}
/* Artwork slides: the picture fills the slide; a dark fade behind the copy keeps it readable. */
.slide.pic {
  color: #fff;
  background:
    linear-gradient(90deg, rgb(10 6 20 / 0.92) 0%, rgb(10 6 20 / 0.72) 38%, rgb(10 6 20 / 0.1) 75%),
    var(--img) right center / cover no-repeat,
    #0f0c17;
}
.slide.pic h2 {
  text-shadow: 0 2px 18px rgb(0 0 0 / 0.5);
}
@media (max-width: 640px) {
  .slide.pic {
    background:
      linear-gradient(0deg, rgb(10 6 20 / 0.94) 0%, rgb(10 6 20 / 0.7) 55%, rgb(10 6 20 / 0.25) 100%),
      var(--img) 70% center / cover no-repeat,
      #0f0c17;
  }
}
.copy {
  position: relative;
  z-index: 1;
  max-width: 460px;
}
.eyebrow {
  display: inline-block;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  opacity: 0.85;
  color: inherit;
}
h2 {
  font-family: var(--display);
  font-size: clamp(26px, 4vw, 40px);
  line-height: 1.05;
  letter-spacing: -0.02em;
  margin: 6px 0 8px;
}
p {
  margin: 0 0 16px;
  opacity: 0.88;
  font-weight: 600;
}
.cta {
  background: #fff;
  color: #17121f;
  gap: 4px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.2);
}
.cta:hover {
  background: #fff !important;
  transform: translateY(-1px);
}
.t-gold .cta {
  background: #1d1300;
  color: #ffe08a;
}
.t-gold .cta:hover {
  background: #1d1300 !important;
}
.art {
  justify-self: end;
  width: 100%;
  max-width: 300px;
  height: auto;
  opacity: 0.95;
}
.ring {
  fill: none;
  stroke: currentColor;
  stroke-opacity: 0.35;
  stroke-width: 3;
}
.r1 {
  stroke-opacity: 0.18;
}
.r3 {
  stroke-opacity: 0.5;
}
.solid {
  fill: currentColor;
  fill-opacity: 0.9;
}
.stroke {
  fill: none;
  stroke: currentColor;
  stroke-width: 6;
  stroke-linecap: round;
}
.stroke.dark {
  stroke: rgb(0 0 0 / 0.25);
}
.curve {
  fill: none;
  stroke: currentColor;
  stroke-width: 6;
  stroke-linecap: round;
  stroke-dasharray: 420;
  stroke-dashoffset: 0;
}
.pulse-dot {
  animation: pd 1.4s ease-in-out infinite;
  transform-origin: 214px 88px;
}
@keyframes pd {
  50% {
    transform: scale(1.5);
    fill-opacity: 0.5;
  }
}
.controls {
  position: absolute;
  left: 32px;
  bottom: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  z-index: 2;
}
.nav {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 0;
  background: rgb(0 0 0 / 0.25);
  color: #fff;
  cursor: pointer;
}
.dots {
  display: flex;
  gap: 6px;
}
.dot {
  position: relative;
  width: 8px;
  height: 8px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: rgb(255 255 255 / 0.45);
  cursor: pointer;
  overflow: hidden;
  transition: width 0.3s var(--ease);
}
.dot.on {
  width: 28px;
  background: rgb(255 255 255 / 0.4);
}
.dot.on::after {
  content: '';
  position: absolute;
  inset: 0;
  background: #fff;
}
.dot.run::after {
  transform-origin: left;
  animation: fill 6.5s linear;
}
@keyframes fill {
  from {
    transform: scaleX(0);
  }
}
@media (max-width: 640px) {
  .slide {
    grid-template-columns: 1fr;
    padding: 22px 20px 50px;
    min-height: 250px;
  }
  .art {
    position: absolute;
    right: -30px;
    bottom: -10px;
    width: 200px;
    opacity: 0.35;
  }
  .controls {
    left: 20px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .track {
    transition: none;
  }
  .pulse-dot {
    animation: none;
  }
}
</style>
