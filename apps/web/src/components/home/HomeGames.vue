<script setup lang="ts">
// Home games row: category tabs with counts and a scrollable row of game tiles.
import { computed, ref } from 'vue';
import AppIcon from '../AppIcon.vue';

type Cat = 'all' | 'crash' | 'originals' | 'virtuals';
interface Tile { to: string; name: string; sub: string; cat: Exclude<Cat, 'all'>; art: string; icon?: string; isNew?: boolean }
const TILES: Tile[] = [
  { to: '/crash', name: 'Crash', sub: 'Ride the rocket', cat: 'crash', art: 'url(/crash-hero.jpg) 60% center / cover' },
  { to: '/pool', name: 'Pool', sub: '3D 8-ball, free', cat: 'originals', art: 'radial-gradient(circle at 50% 45%, #0a7a50, #075b3c 55%, #101412)', icon: 'pool', isNew: true },
  { to: '/ludo', name: 'Ludo', sub: 'Beat the computer', cat: 'originals', art: 'conic-gradient(from 45deg, #e5402f 0 25%, #2fb36b 0 50%, #f2b42a 0 75%, #2f7de0 0)', icon: 'gamepad', isNew: true },
  { to: '/casino?game=wheel', name: 'Spin & Win', sub: 'Spin the wheel', cat: 'originals', art: 'repeating-conic-gradient(from 9deg, #8b5cf6 0 18deg, #2c2442 18deg 36deg, #ff6a3d 36deg 54deg, #2c2442 54deg 72deg)', icon: 'refresh', isNew: true },
  { to: '/casino?game=dice', name: 'Dice', sub: 'Two dice, pick a total', cat: 'originals', art: 'linear-gradient(135deg, #6d4ae0, #3b2a8f)', icon: 'dice' },
  { to: '/casino?game=mines', name: 'Mines', sub: 'Find the gems', cat: 'originals', art: 'linear-gradient(135deg, #1a1430, #3a3157)', icon: 'gem' },
  { to: '/casino?game=roll', name: 'Number Roll', sub: 'Roll under or over', cat: 'originals', art: 'linear-gradient(135deg, #2c2442, #5b3fd6)', icon: 'chart' },
  { to: '/virtuals', name: 'Virtual football', sub: 'Every 3 minutes', cat: 'virtuals', art: 'linear-gradient(135deg, #1c7a48, #0f4a2c)', icon: 'soccer' },
];
const cat = ref<Cat>('all');
const tabs = computed(() => [
  { key: 'all' as Cat, label: 'All games', n: TILES.length },
  { key: 'crash' as Cat, label: 'Crash', n: TILES.filter((t) => t.cat === 'crash').length },
  { key: 'originals' as Cat, label: 'Originals', n: TILES.filter((t) => t.cat === 'originals').length },
  { key: 'virtuals' as Cat, label: 'Virtuals', n: TILES.filter((t) => t.cat === 'virtuals').length },
]);
const shown = computed(() => (cat.value === 'all' ? TILES : TILES.filter((t) => t.cat === cat.value)));
</script>

<template>
  <section class="hg">
    <div class="section-head">
      <h2>{{ $t('Games') }}</h2>
      <RouterLink to="/games" class="section-link">{{ $t('All games →') }}</RouterLink>
    </div>
    <div class="tabs" role="tablist" :aria-label="$t('Game categories')">
      <button v-for="t in tabs" :key="t.key" class="tab" :class="{ on: cat === t.key }" role="tab" :aria-selected="cat === t.key" @click="cat = t.key">
        {{ $t(t.label) }} <span class="n num">{{ t.n }}</span>
      </button>
    </div>
    <div class="row">
      <RouterLink v-for="g in shown" :key="g.to" :to="g.to" class="tile">
        <span class="art" :style="{ background: g.art }">
          <AppIcon v-if="g.icon" :name="g.icon" :size="34" />
          <span v-if="g.isNew" class="new">{{ $t('NEW') }}</span>
        </span>
        <strong>{{ $t(g.name) }}</strong>
        <span class="small muted">{{ $t(g.sub) }}</span>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.hg {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tabs {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
}
.tabs::-webkit-scrollbar,
.row::-webkit-scrollbar {
  display: none;
}
.tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: var(--pill);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  font-weight: 700;
  font-size: var(--fs-sm);
}
.tab.on {
  background: var(--surface-3);
  color: var(--text);
  border-color: color-mix(in srgb, var(--text) 30%, transparent);
}
.n {
  min-width: 22px;
  padding: 1px 7px;
  border-radius: var(--pill);
  background: var(--surface-2);
  font-size: var(--fs-xs);
}
.row {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  scrollbar-width: none;
  padding-bottom: 4px;
  scroll-snap-type: x proximity;
}
.tile {
  flex: 0 0 132px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: var(--text);
  text-decoration: none;
  scroll-snap-align: start;
}
.art {
  position: relative;
  height: 132px;
  border-radius: 16px;
  display: grid;
  place-items: center;
  color: #fff;
  margin-bottom: 4px;
  box-shadow: 0 8px 18px rgb(0 0 0 / 0.25);
  transition: transform 0.2s var(--ease);
}
.art :deep(svg) {
  filter: drop-shadow(0 2px 4px rgb(0 0 0 / 0.5));
}
.tile:hover .art {
  transform: translateY(-3px);
}
.new {
  position: absolute;
  top: 8px;
  right: 8px;
  padding: 2px 8px;
  border-radius: var(--pill);
  background: #ff7a1a;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.04em;
}
.tile strong {
  font-size: var(--fs-md);
}
</style>
