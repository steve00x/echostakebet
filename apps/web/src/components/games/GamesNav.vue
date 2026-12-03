<script setup lang="ts">
// One-tap switching between games, shown at the top of every game page.
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';

const route = useRoute();
const items = [
  { to: '/games', label: 'All games', icon: 'gamepad', on: () => route.path === '/games' },
  { to: '/crash', label: 'Crash', icon: 'rocket', on: () => route.path.startsWith('/crash') },
  { to: '/virtuals', label: 'Virtual football', icon: 'soccer', on: () => route.path.startsWith('/virtuals') },
  { to: '/pool', label: 'Pool', icon: 'pool', on: () => route.path.startsWith('/pool') },
  { to: '/ludo', label: 'Ludo', icon: 'gamepad', on: () => route.path.startsWith('/ludo') },
  { to: '/casino?game=dice', label: 'Dice', icon: 'dice', on: () => route.path === '/casino' && (!route.query.game || route.query.game === 'dice') },
  { to: '/casino?game=roll', label: 'Number Roll', icon: 'chart', on: () => route.path === '/casino' && route.query.game === 'roll' },
  { to: '/casino?game=mines', label: 'Mines', icon: 'gem', on: () => route.path === '/casino' && route.query.game === 'mines' },
  { to: '/casino?game=wheel', label: 'Spin & Win', icon: 'refresh', on: () => route.path === '/casino' && route.query.game === 'wheel' },
  { to: '/jackpots', label: 'Jackpot', icon: 'trophy', on: () => route.path.startsWith('/jackpots') },
];
const list = computed(() => items.map((i) => ({ ...i, active: i.on() })));
</script>

<template>
  <nav class="gnav" :aria-label="$t('Games')">
    <RouterLink v-for="i in list" :key="i.to" :to="i.to" class="gi" :class="{ on: i.active }" :aria-current="i.active ? 'page' : undefined">
      <AppIcon :name="i.icon" :size="16" /> {{ $t(i.label) }}
    </RouterLink>
  </nav>
</template>

<style scoped>
.gnav {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 2px 0 4px;
  margin-bottom: 4px;
}
.gnav::-webkit-scrollbar {
  display: none;
}
.gi {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: var(--pill);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  font-weight: 700;
  font-size: var(--fs-sm);
  white-space: nowrap;
  transition: color 0.2s, border-color 0.2s, background 0.2s;
}
.gi:hover {
  color: var(--text);
}
.gi.on {
  color: var(--coral-ink);
  background: var(--coral);
  border-color: var(--coral);
}
</style>
