<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue';
// Home games row: category tabs with counts and a scrollable row of game tiles.
import { computed, ref } from 'vue';
import GameArt, { type ArtKey } from './GameArt.vue';

type Cat = 'all' | 'crash' | 'originals' | 'virtuals';
interface Tile { to: string; name: string; sub: string; cat: Exclude<Cat, 'all'>; art: ArtKey; badge?: 'NEW' | 'HOT'; featured?: boolean }
const TILES: Tile[] = [
  { to: '/pool', name: 'Pool', sub: '3D 8-ball, free', cat: 'originals', art: 'pool', badge: 'NEW', featured: true },
  { to: '/crash', name: 'Crash', sub: 'Ride the rocket', cat: 'crash', art: 'crash', badge: 'HOT' },
  { to: '/ludo', name: 'Ludo', sub: 'Beat the computer', cat: 'originals', art: 'ludo', badge: 'NEW' },
  { to: '/casino?game=wheel', name: 'Spin & Win', sub: 'Spin the wheel', cat: 'originals', art: 'wheel', badge: 'HOT' },
  { to: '/casino?game=dice', name: 'Dice', sub: 'Two dice, pick a total', cat: 'originals', art: 'dice' },
  { to: '/casino?game=mines', name: 'Mines', sub: 'Find the gems', cat: 'originals', art: 'mines' },
  { to: '/casino?game=roll', name: 'Number Roll', sub: 'Roll under or over', cat: 'originals', art: 'roll' },
  { to: '/virtuals', name: 'Virtual football', sub: 'Every 3 minutes', cat: 'virtuals', art: 'virtuals' },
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
      <RouterLink v-for="g in shown" :key="g.to" :to="g.to" class="tile" :class="{ featured: g.featured }">
        <span class="art">
          <GameArt :game="g.art" />
          <span class="sheen" aria-hidden="true" />
          <span v-if="g.badge" class="badge" :class="g.badge.toLowerCase()"><AppIcon v-if="g.badge === 'HOT'" name="fire" :size="11" class="ei" />{{ $t(g.badge) }}</span>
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
  background: var(--gold-grad);
  color: #15110a;
  border-color: transparent;
}
.tab.on .n {
  background: rgba(0, 0, 0, 0.18);
  color: #15110a;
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
  flex: 0 0 148px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: var(--text);
  text-decoration: none;
  scroll-snap-align: start;
}
/* Premium card: same size for every game, gold hairline frame, lit artwork. */
.art {
  position: relative;
  height: 148px;
  border-radius: 18px;
  overflow: hidden;
  margin-bottom: 6px;
  background: #050706;
  border: 1px solid rgba(214, 180, 106, 0.28);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.04), 0 10px 24px rgba(0, 0, 0, 0.45);
  transition: transform 0.25s var(--ease), box-shadow 0.25s, border-color 0.25s;
}
.art :deep(.ga) {
  transition: transform 0.5s var(--ease);
}
/* A soft light sweeping across the card on hover. */
.sheen {
  position: absolute;
  inset: 0;
  background: linear-gradient(115deg, transparent 30%, rgba(255, 244, 210, 0.16) 48%, transparent 62%);
  transform: translateX(-110%);
  transition: transform 0.7s var(--ease);
  pointer-events: none;
}
.tile:hover .art,
.tile:focus-visible .art {
  transform: translateY(-4px);
  border-color: rgba(214, 180, 106, 0.6);
  box-shadow: 0 0 0 1px rgba(214, 180, 106, 0.25), 0 16px 32px rgba(0, 0, 0, 0.5), 0 0 26px rgba(214, 180, 106, 0.16);
}
.tile:hover .art :deep(.ga) {
  transform: scale(1.06);
}
.tile:hover .sheen {
  transform: translateX(110%);
}
.tile.featured .art {
  border-color: rgba(214, 180, 106, 0.55);
  box-shadow: 0 0 0 1px rgba(214, 180, 106, 0.18), 0 12px 28px rgba(0, 0, 0, 0.5), 0 0 22px rgba(57, 221, 160, 0.12);
}
.badge {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 3px 9px;
  border-radius: var(--pill);
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.08em;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.4);
}
.badge.new {
  background: var(--gold-grad);
  color: #15110a;
}
.badge.hot {
  background: linear-gradient(135deg, #ff8a3d, #e5402f);
  color: #fff;
}
@media (prefers-reduced-motion: reduce) {
  .art,
  .art :deep(.ga),
  .sheen {
    transition: none;
  }
}
.tile strong {
  font-size: var(--fs-md);
}
</style>
