<script setup lang="ts">
// Games lobby: every original EchoStake game in one place, with live details.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import GamesNav from '@/components/games/GamesNav.vue';
import { get } from '@/api/client';
import type { JackpotView } from '@/api/types';
import { formatKES } from '@/utils/format';

const crashPoints = ref<number[]>([]);
const nextKick = ref<number | null>(null);
const skew = ref(0);
const jackpot = ref<JackpotView | null>(null);
const now = ref(Date.now());

onMounted(() => {
  get<{ history: { crashPoint: number }[] }>('/crash/state').then((r) => (crashPoints.value = r.history.slice(0, 6).map((h) => h.crashPoint))).catch(() => undefined);
  get<{ serverNow: number; rounds: { status: string; kickoffAt: number }[] }>('/virtuals')
    .then((r) => {
      skew.value = r.serverNow - Date.now();
      nextKick.value = r.rounds.find((x) => x.status === 'open' && x.kickoffAt > r.serverNow)?.kickoffAt ?? null;
    })
    .catch(() => undefined);
  get<{ current: JackpotView | null }>('/jackpots').then((r) => (jackpot.value = r.current)).catch(() => undefined);
});
const tick = setInterval(() => (now.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(tick));

const kickIn = computed(() => {
  if (!nextKick.value) return null;
  const s = Math.max(0, Math.ceil((nextKick.value - now.value - skew.value) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
});
</script>

<template>
  <div class="page games">
    <GamesNav />
    <RouterLink to="/crash" class="hero">
      <div class="copy">
        <span class="eyebrow">{{ $t('Featured') }}</span>
        <h1>{{ $t('Ride the rocket') }}</h1>
        <p>{{ $t('Cash out before it crashes. Two bets a round, auto cash-out, provably fair.') }}</p>
        <span class="btn cta"><AppIcon name="rocket" :size="18" /> {{ $t('Play Crash') }}</span>
      </div>
      <div v-if="crashPoints.length" class="hist" aria-hidden="true">
        <span v-for="(h, i) in crashPoints" :key="i" class="h num" :class="h >= 2 ? 'hi' : 'lo'">{{ h.toFixed(2) }}x</span>
      </div>
    </RouterLink>

    <h2 class="sec">{{ $t('All games') }}</h2>
    <div class="grid">
      <RouterLink to="/crash" class="tile crash">
        <div class="art img" aria-hidden="true" />
        <div class="info"><strong>{{ $t('Crash') }}</strong><span class="small muted">{{ $t('New round every few seconds') }}</span></div>
      </RouterLink>

      <RouterLink to="/virtuals" class="tile vf">
        <div class="art pitch" aria-hidden="true">
          <svg viewBox="0 0 200 120"><rect x="6" y="6" width="188" height="108" rx="6" class="ln" /><line x1="100" y1="6" x2="100" y2="114" class="ln" /><circle cx="100" cy="60" r="18" class="ln" /><rect x="6" y="38" width="22" height="44" class="ln" /><rect x="172" y="38" width="22" height="44" class="ln" /><circle cx="100" cy="60" r="4" class="ball" /></svg>
        </div>
        <div class="info"><strong>{{ $t('Virtual football') }}</strong><span class="small muted">{{ kickIn ? $t('Next kick-off in {t}', { t: kickIn }) : $t('A new round every 3 minutes') }}</span></div>
      </RouterLink>

      <RouterLink to="/pool" class="tile pool">
        <div class="art" aria-hidden="true">
          <span class="felt"><i class="pk p1" /><i class="pk p2" /><i class="pk p3" /><i class="pk p4" /><i class="pk p5" /><i class="pk p6" /><b class="bl b8" /><b class="bl bc" /><b class="bl by" /><b class="bl bs" /></span>
        </div>
        <div class="info"><strong>{{ $t('Pool') }} <span class="new">{{ $t('New') }}</span></strong><span class="small muted">{{ $t('3D 8-ball: quick matches, friends, tournaments') }}</span></div>
      </RouterLink>

      <RouterLink to="/ludo" class="tile ludo">
        <div class="art" aria-hidden="true">
          <span class="lboard"><i class="q r" /><i class="q g" /><i class="q b" /><i class="q y" /><b class="tk tr" /><b class="tk ty" /></span>
        </div>
        <div class="info"><strong>{{ $t('Ludo') }}</strong><span class="small muted">{{ $t('Beat the computer, win 1.9x') }}</span></div>
      </RouterLink>

      <RouterLink to="/casino?game=dice" class="tile dice">
        <div class="art" aria-hidden="true">
          <span class="die d1"><i /><i /><i /><i /><i /></span>
          <span class="die d2"><i /><i /><i /></span>
        </div>
        <div class="info"><strong>{{ $t('Dice') }}</strong><span class="small muted">{{ $t('Two dice: bet on the total or doubles') }}</span></div>
      </RouterLink>

      <RouterLink to="/casino?game=wheel" class="tile wheel">
        <div class="art" aria-hidden="true">
          <span class="mini-wheel"><i /></span><span class="mini-ptr" />
        </div>
        <div class="info"><strong>{{ $t('Spin & Win') }}</strong><span class="small muted">{{ $t('Spin the wheel, win up to 9.7x') }}</span></div>
      </RouterLink>

      <RouterLink to="/casino?game=mines" class="tile mines">
        <div class="art" aria-hidden="true">
          <span v-for="i in 15" :key="i" class="cell" :class="{ g: [2, 6, 8, 12].includes(i), b: i === 10 }" :style="{ animationDelay: `${(i % 5) * 0.25}s` }"><AppIcon v-if="[2, 6, 8, 12].includes(i)" name="gem" :size="14" /><AppIcon v-else-if="i === 10" name="bomb" :size="14" /></span>
        </div>
        <div class="info"><strong>{{ $t('Mines') }}</strong><span class="small muted">{{ $t('Find gems, avoid the mines') }}</span></div>
      </RouterLink>

      <RouterLink to="/jackpots" class="tile jp">
        <div class="art" aria-hidden="true"><AppIcon name="trophy" :size="46" /></div>
        <div class="info"><strong>{{ $t('Jackpot') }}</strong><span class="small muted">{{ jackpot ? $t('Win {prize}', { prize: formatKES(jackpot.prize) }) : $t('Predict every result') }}</span></div>
      </RouterLink>
    </div>
    <p class="small muted foot">{{ $t('All games are original EchoStake games and provably fair. 18+ only. Play responsibly.') }}</p>
  </div>
</template>

<style scoped>
.games {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.hero {
  position: relative;
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  min-height: 240px;
  padding: 28px;
  border-radius: var(--r-lg);
  overflow: hidden;
  color: #fff;
  background:
    linear-gradient(90deg, rgb(10 6 20 / 0.92) 0%, rgb(10 6 20 / 0.6) 45%, rgb(10 6 20 / 0.1) 85%),
    url(/crash-hero.jpg) right center / cover no-repeat,
    #0f0c17;
  transition: transform 0.25s var(--ease);
}
.hero:hover {
  transform: translateY(-2px);
}
.copy {
  max-width: 440px;
}
.eyebrow {
  color: #ffb08a;
}
.hero h1 {
  font-family: var(--display);
  font-size: clamp(30px, 5vw, 44px);
  line-height: 1.05;
  margin: 6px 0 8px;
  text-shadow: 0 2px 18px rgb(0 0 0 / 0.5);
}
.hero p {
  margin: 0 0 16px;
  font-weight: 600;
  opacity: 0.9;
}
.cta {
  background: #fff;
  color: #17121f;
  gap: 6px;
}
.hist {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
  max-width: 260px;
}
.h {
  padding: 4px 10px;
  border-radius: var(--pill);
  font-weight: 800;
  font-size: var(--fs-xs);
  background: rgb(13 10 22 / 0.75);
}
.h.hi {
  color: #ffd66b;
}
.h.lo {
  color: #c3bcd4;
}
.sec {
  margin: 4px 0 0;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 12px;
}
.tile {
  display: flex;
  flex-direction: column;
  border-radius: var(--r-lg);
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--border);
  transition: transform 0.2s var(--ease), border-color 0.2s;
}
.tile:hover {
  transform: translateY(-3px);
  border-color: var(--coral);
}
.art {
  height: 130px;
  display: grid;
  place-items: center;
  position: relative;
  overflow: hidden;
}
.info {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.crash .art.img {
  background: url(/crash-hero.jpg) 60% center / cover no-repeat;
}
.vf .art {
  background: linear-gradient(135deg, #0f5a35, #1c7a48);
}
.pitch svg {
  width: 86%;
}
.ln {
  fill: none;
  stroke: rgb(255 255 255 / 0.55);
  stroke-width: 2;
}
.ball {
  fill: #fff;
  animation: ball 3.2s ease-in-out infinite;
}
@keyframes ball {
  0% { transform: translate(0, 0); }
  25% { transform: translate(52px, -26px); }
  50% { transform: translate(84px, 6px); }
  75% { transform: translate(-40px, 28px); }
  100% { transform: translate(0, 0); }
}
.dice .art {
  background: linear-gradient(135deg, #3b2a8f, #6d4ae0);
  gap: 14px;
  grid-auto-flow: column;
}
.die {
  width: 46px;
  height: 46px;
  border-radius: 11px;
  background: #fff;
  box-shadow: inset 0 -4px 0 rgb(0 0 0 / 0.15), 0 6px 14px rgb(0 0 0 / 0.3);
  display: grid;
  padding: 8px;
  grid-template-columns: repeat(3, 1fr);
  grid-template-rows: repeat(3, 1fr);
  animation: tumble 2.6s ease-in-out infinite;
}
.die i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #1b1530;
  align-self: center;
  justify-self: center;
}
.d1 i:nth-child(1) { grid-area: 1 / 1; }
.d1 i:nth-child(2) { grid-area: 1 / 3; }
.d1 i:nth-child(3) { grid-area: 2 / 2; }
.d1 i:nth-child(4) { grid-area: 3 / 1; }
.d1 i:nth-child(5) { grid-area: 3 / 3; }
.d2 i:nth-child(1) { grid-area: 1 / 3; }
.d2 i:nth-child(2) { grid-area: 2 / 2; }
.d2 i:nth-child(3) { grid-area: 3 / 1; }
.d2 {
  animation-delay: 0.4s;
}
@keyframes tumble {
  0%, 60%, 100% { transform: rotate(0) translateY(0); }
  70% { transform: rotate(-20deg) translateY(-14px); }
  85% { transform: rotate(12deg) translateY(0); }
}
.pool .art {
  background: radial-gradient(circle at 50% 40%, rgba(214, 180, 106, 0.25), #101412 70%);
}
.felt {
  position: relative;
  width: 82%;
  height: 64%;
  border-radius: 10px;
  background: radial-gradient(circle at 50% 50%, #0a7a50, #075b3c);
  border: 7px solid #101412;
  box-shadow: 0 0 0 1px #d6b46a, 0 10px 24px rgb(0 0 0 / 0.45);
}
.pk {
  position: absolute;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border-radius: 50%;
  background: #030404;
}
.p1 { left: 0; top: 0; }
.p2 { left: 50%; top: 0; }
.p3 { left: 100%; top: 0; }
.p4 { left: 0; top: 100%; }
.p5 { left: 50%; top: 100%; }
.p6 { left: 100%; top: 100%; }
.bl {
  position: absolute;
  width: 12px;
  height: 12px;
  margin: -6px 0 0 -6px;
  border-radius: 50%;
  box-shadow: inset -2px -2px 3px rgb(0 0 0 / 0.35);
}
.b8 { left: 66%; top: 50%; background: #111; }
.by { left: 72%; top: 38%; background: #f2b705; }
.bs { left: 72%; top: 62%; background: #d4202a; }
.bc { left: 22%; top: 50%; background: #fbf8ef; animation: cueroll 3.2s ease-in-out infinite; }
@keyframes cueroll {
  0%, 30% { left: 22%; }
  55% { left: 60%; }
  100% { left: 22%; }
}
.new {
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: 6px;
  background: #d6b46a;
  color: #101412;
  font-size: 10px;
  font-weight: 900;
  vertical-align: middle;
}
.ludo .art {
  background: linear-gradient(135deg, #2a1f45, #3b2a8f);
}
.lboard {
  position: relative;
  width: 92px;
  height: 92px;
  border-radius: 12px;
  display: grid;
  grid-template: 1fr 1fr / 1fr 1fr;
  gap: 4px;
  padding: 4px;
  background: #fbfaff;
  transform: rotate(-8deg);
  box-shadow: 0 8px 20px rgb(0 0 0 / 0.35);
}
.q {
  border-radius: 6px;
}
.q.r { background: #e5402f; }
.q.g { background: #2fb36b; }
.q.b { background: #2f7de0; }
.q.y { background: #f2b42a; }
.tk {
  position: absolute;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid #fff;
  box-shadow: 0 2px 4px rgb(0 0 0 / 0.4);
  animation: hop 2.4s ease-in-out infinite;
}
.tk.tr { background: #e5402f; left: 14px; top: 14px; }
.tk.ty { background: #f2b42a; right: 14px; bottom: 14px; animation-delay: 1.2s; }
@keyframes hop {
  0%, 100% { transform: translate(0, 0); }
  25% { transform: translate(22px, -6px); }
  50% { transform: translate(44px, 0); }
  75% { transform: translate(22px, 6px); }
}
.mines .art {
  background: linear-gradient(135deg, #1a1430, #2c2442);
  grid-template-columns: repeat(5, 26px);
  gap: 6px;
  align-content: center;
  justify-content: center;
}
.cell {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: #3a3157;
  display: grid;
  place-items: center;
}
.cell.g {
  background: color-mix(in srgb, #13995c 40%, #2c2442);
  color: #4ade80;
  animation: sparkle 2s ease-in-out infinite;
}
.cell.b {
  background: #d92d50;
  color: #fff;
}
@keyframes sparkle {
  50% { transform: scale(1.12); filter: brightness(1.4); }
}
.wheel .art {
  position: relative;
  background: radial-gradient(circle at 50% 60%, #3b2a8f, #1a1430);
}
.mini-wheel {
  width: 96px;
  height: 96px;
  border-radius: 50%;
  border: 4px solid #f2b42a;
  background: repeating-conic-gradient(#8b5cf6 0 18deg, #3a3157 18deg 36deg, #ff6a3d 36deg 54deg, #3a3157 54deg 72deg);
  box-shadow: 0 8px 22px rgb(0 0 0 / 0.4);
  display: grid;
  place-items: center;
  animation: wspin 7s cubic-bezier(0.45, 0, 0.2, 1) infinite;
}
.mini-wheel i {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: radial-gradient(circle at 40% 35%, #fff6d8, #e8a317);
}
.mini-ptr {
  position: absolute;
  top: calc(50% - 58px);
  left: calc(50% - 8px);
  border: 8px solid transparent;
  border-top: 14px solid #fff;
  filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.4));
}
@keyframes wspin {
  0% { transform: rotate(0); }
  70%, 100% { transform: rotate(1440deg); }
}
.jp .art {
  background: linear-gradient(135deg, #7a4a00, #c27c00);
  color: #ffe08a;
}
.jp .art :deep(svg) {
  animation: sparkle 2.4s ease-in-out infinite;
}
.foot {
  text-align: center;
  margin: 0;
}
@media (prefers-reduced-motion: reduce) {
  .ball,
  .tk,
  .die,
  .cell.g,
  .bc,
  .mini-wheel,
  .jp .art :deep(svg) {
    animation: none;
  }
}
@media (max-width: 640px) {
  .hero {
    flex-direction: column;
    align-items: flex-start;
    min-height: 260px;
    padding: 20px;
    background:
      linear-gradient(0deg, rgb(10 6 20 / 0.95) 0%, rgb(10 6 20 / 0.7) 55%, rgb(10 6 20 / 0.2) 100%),
      url(/crash-hero.jpg) 70% center / cover no-repeat,
      #0f0c17;
  }
  .hist {
    justify-content: flex-start;
  }
  .grid {
    grid-template-columns: 1fr 1fr;
  }
  .art {
    height: 104px;
  }
}
</style>
