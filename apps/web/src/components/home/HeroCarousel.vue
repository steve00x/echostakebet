<script setup lang="ts">
// Home hero: rotating banners for the jackpot, live betting, crash and the
// current offers (offers come from the promotions table, so they are managed
// without a code change). Auto-advances; pauses on hover, focus and when the
// tab is hidden; respects reduced motion.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import GameArt from './GameArt.vue';
import { get } from '@/api/client';
import type { JackpotView, Promotion } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';

interface Slide { key: string; eyebrow: string; title: string; text: string; cta: string; to: string; theme: string; hue?: number; art: 'jackpot' | 'live' | 'crash' | 'offer' | 'pool'; image?: string | null }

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
  list.push({ key: 'pool', eyebrow: 'EchoStake Pool', title: 'Real 3D pool. Free to play.', text: 'Challenge friends online, climb the rankings and win the crown.', cta: 'Play Pool', to: '/pool', theme: 'emerald', art: 'pool' });
  list.push({ key: 'crash', eyebrow: 'Crash', title: 'Cash out before it crashes.', text: 'Two bets a round, auto cash-out and provably fair results.', cta: 'Play Crash', to: '/crash', theme: 'coral', art: 'crash' });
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
        :class="[`t-${s.theme}`, { pic: s.image, on: i === index }]"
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
        <!-- Cinematic artwork, drawn in code (no image files to license). -->
        <div v-if="!s.image" class="art" aria-hidden="true"><GameArt :game="s.art" /></div>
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

/* ---------- EchoStake 2.0: cinematic banners ---------- */
.hero {
  border: 1px solid var(--hairline);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.5);
}
.slide {
  min-height: 270px;
  color: #fff;
  transition: opacity 0.6s var(--ease);
}
.slide:not(.on) {
  opacity: 0.35;
}
.t-brand,
.t-violet,
.t-emerald {
  background: radial-gradient(120% 140% at 85% 15%, rgba(20, 160, 107, 0.42), transparent 60%), linear-gradient(120deg, #030504, #0a1f17 60%, #0d3a28);
}
.t-gold {
  background: radial-gradient(120% 140% at 85% 15%, rgba(214, 180, 106, 0.38), transparent 60%), linear-gradient(120deg, #040302, #1d1609 60%, #2b2010);
  color: #fff;
}
.t-coral {
  background: radial-gradient(120% 140% at 85% 15%, rgba(242, 160, 60, 0.3), transparent 60%), linear-gradient(120deg, #030504, #12100a 60%, #2a1a0c);
}
.t-offer {
  background: radial-gradient(120% 140% at 85% 15%, hsl(calc(var(--h) * 1deg) 70% 45% / 0.35), transparent 60%), linear-gradient(120deg, #030504, hsl(calc(var(--h) * 1deg) 45% 14%));
}
/* The artwork fills the right side and fades into the dark copy side. */
.art {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 60%;
  height: 100%;
  opacity: 1;
  -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 38%);
  mask-image: linear-gradient(90deg, transparent 0%, #000 38%);
}
.art :deep(.ga) {
  width: 100%;
  height: 100%;
  transform-origin: 60% 50%;
}
/* Slow "Ken Burns" push-in on the slide being shown. */
.slide.on .art :deep(.ga) {
  animation: hero-kb 9s ease-out forwards;
}
@keyframes hero-kb {
  from {
    transform: scale(1);
  }
  to {
    transform: scale(1.08);
  }
}
.copy {
  max-width: 440px;
}
.eyebrow {
  padding: 4px 10px;
  border-radius: var(--pill);
  background: rgba(214, 180, 106, 0.14);
  border: 1px solid rgba(214, 180, 106, 0.35);
  color: #e6c987;
  opacity: 1;
}
h2 {
  text-shadow: 0 2px 20px rgba(0, 0, 0, 0.6);
}
p {
  color: rgba(247, 245, 239, 0.82);
  opacity: 1;
}
.cta,
.t-gold .cta {
  background: var(--gold-grad);
  color: #15110a;
  border: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 8px 24px rgba(214, 180, 106, 0.28);
}
.cta:hover,
.t-gold .cta:hover {
  background: var(--gold-grad) !important;
  filter: brightness(1.06);
}
.nav {
  background: rgba(0, 0, 0, 0.45);
  border: 1px solid rgba(214, 180, 106, 0.3);
}
.dot {
  background: rgba(255, 255, 255, 0.28);
}
.dot.on::after {
  background: var(--gold-grad);
}
@media (max-width: 640px) {
  .slide {
    min-height: 280px;
  }
  /* Phones: the artwork sits behind the copy, fading towards the bottom-left. */
  .art {
    width: 100%;
    right: 0;
    bottom: 0;
    opacity: 0.6;
    -webkit-mask-image: linear-gradient(200deg, #000 20%, transparent 85%);
    mask-image: linear-gradient(200deg, #000 20%, transparent 85%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .slide.on .art :deep(.ga) {
    animation: none;
  }
}
</style>
