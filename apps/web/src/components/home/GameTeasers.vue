<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '../AppIcon.vue';
import { get } from '@/api/client';
import type { JackpotView } from '@/api/types';
import { countdown, formatKES } from '@/utils/format';

const jackpot = ref<JackpotView | null>(null);
const crashHistory = ref<number[]>([]);
const now = ref(Date.now());

onMounted(async () => {
  get<{ current: JackpotView | null }>('/jackpots').then((r) => (jackpot.value = r.current)).catch(() => undefined);
  get<{ history: { crashPoint: number }[] }>('/crash/state')
    .then((r) => (crashHistory.value = r.history.slice(0, 8).map((h) => h.crashPoint)))
    .catch(() => undefined);
});
const t = setInterval(() => (now.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(t));

const closesIn = computed(() => (jackpot.value ? countdown(jackpot.value.closesAt - now.value) : ''));
</script>

<template>
  <div class="teasers">
    <RouterLink to="/jackpots" class="teaser jp">
      <span class="tag"><AppIcon name="trophy" :size="15" /> {{ $t('Jackpot') }}</span>
      <span class="big num">{{ jackpot ? formatKES(jackpot.prize) : 'KES —' }}</span>
      <span class="sub">Predict {{ jackpot?.matches.length ?? 12 }} results · {{ jackpot ? formatKES(jackpot.stake) : '' }} entry</span>
      <span class="foot">
        <span v-if="jackpot" class="cd">{{ $t('Closes in') }} <b class="num">{{ closesIn }}</b></span>
        <span class="go">{{ $t('Play →') }}</span>
      </span>
      <svg class="rings" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="20" /><circle cx="60" cy="60" r="38" /><circle cx="60" cy="60" r="56" /></svg>
    </RouterLink>
    <RouterLink to="/crash" class="teaser cr">
      <span class="tag"><AppIcon name="rocket" :size="15" /> {{ $t('Crash') }}</span>
      <span class="big">{{ $t('Cash out before') }}<br />{{ $t('it crashes') }}</span>
      <span class="hist">
        <span v-for="(h, i) in crashHistory" :key="i" class="h num" :class="h >= 2 ? 'hi' : 'lo'">{{ h.toFixed(2) }}x</span>
        <span v-if="!crashHistory.length" class="sub">{{ $t('New round every few seconds') }}</span>
      </span>
      <span class="foot"><span class="sub">{{ $t('Provably fair') }}</span><span class="go">{{ $t('Play →') }}</span></span>
      <svg class="curve" viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 98 C 80 96, 140 70, 200 4" /></svg>
    </RouterLink>
  </div>
</template>

<style scoped>
.teasers {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.teaser {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 176px;
  padding: 18px;
  border-radius: var(--r-lg);
  overflow: hidden;
  color: #fff;
  isolation: isolate;
  transition: transform 0.2s var(--ease);
}
.teaser:hover {
  transform: translateY(-2px);
}
.jp {
  background: linear-gradient(135deg, #3b2300 0%, #7a4a00 55%, #c27c00 100%);
}
/* Rocket artwork, darkened on the left where the text sits. */
.cr {
  background:
    linear-gradient(100deg, rgb(14 8 26 / 0.94) 0%, rgb(14 8 26 / 0.7) 45%, rgb(14 8 26 / 0.2) 100%),
    url(/crash-hero.jpg) 65% center / cover no-repeat,
    #2a0f3d;
}
.cr .curve {
  display: none;
}
.cr .big {
  text-shadow: 0 2px 14px rgb(0 0 0 / 0.55);
}
.tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  padding: 4px 10px;
  border-radius: var(--pill);
  background: rgba(255, 255, 255, 0.16);
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.big {
  font-family: var(--display);
  font-weight: 700;
  font-size: 26px;
  letter-spacing: -0.02em;
  line-height: 1.1;
}
.sub {
  font-size: var(--fs-sm);
  opacity: 0.8;
}
.foot {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: var(--fs-sm);
}
.go {
  font-weight: 800;
  padding: 6px 12px;
  border-radius: var(--pill);
  background: #fff;
  color: #1a1526;
}
.hist {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.h {
  padding: 2px 8px;
  border-radius: var(--pill);
  font-size: 11px;
  font-weight: 700;
  background: rgba(0, 0, 0, 0.25);
}
.h.hi {
  color: #7dffc0;
}
.h.lo {
  color: #ffb3c1;
}
.rings {
  position: absolute;
  right: -30px;
  top: -20px;
  width: 190px;
  z-index: -1;
  fill: none;
  stroke: rgba(255, 210, 120, 0.25);
  stroke-width: 8;
}
.curve {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 70%;
  height: 70%;
  z-index: -1;
  fill: none;
  stroke: rgba(255, 255, 255, 0.22);
  stroke-width: 4;
}
@media (max-width: 640px) {
  .teasers {
    grid-template-columns: 1fr;
  }
}
</style>
