<script setup lang="ts">
import AppIcon from '../AppIcon.vue';
import { useUi } from '@/stores/ui';

withDefaults(defineProps<{ large?: boolean }>(), { large: false });
const ui = useUi();
const HUES: Record<string, number> = { soccer: 14, basketball: 32, tennis: 78, 'ice-hockey': 200, rugby: 330 };
</script>

<template>
  <div class="tiles" :class="{ large }">
    <template v-if="!ui.sports.length">
      <div v-for="i in 5" :key="i" class="skeleton" :style="{ height: large ? '150px' : '92px' }" />
    </template>
    <RouterLink v-for="s in ui.sports" :key="s.slug" :to="`/s/${s.slug}`" class="tile" :style="{ '--h': HUES[s.slug] ?? 260 }">
      <span class="ico"><AppIcon :name="s.slug" :size="large ? 26 : 22" /></span>
      <span class="name">{{ $t(s.name) }}</span>
      <span class="meta">
        <span v-if="s.liveCount" class="live"><span class="pulse" /> {{ $t('{n} live', { n: s.liveCount }) }}</span>
        <span class="muted">{{ $t('{n} upcoming', { n: s.upcomingCount }) }}</span>
      </span>
      <span v-if="large" class="leagues">{{ s.topCompetitions.map((c) => c.name).join(' · ') }}</span>
    </RouterLink>
  </div>
</template>

<style scoped>
.tiles {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}
.tile {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background:
    radial-gradient(90% 90% at 100% 0%, hsl(calc(var(--h) * 1deg) 90% 60% / 0.16), transparent 60%),
    var(--surface);
  overflow: hidden;
  transition: transform 0.2s var(--ease), border-color 0.2s;
}
.tile:hover {
  transform: translateY(-2px);
  border-color: hsl(calc(var(--h) * 1deg) 80% 60% / 0.6);
}
.ico {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 13px;
  color: #fff;
  background: linear-gradient(140deg, hsl(calc(var(--h) * 1deg) 85% 58%), hsl(calc((var(--h) + 25) * 1deg) 75% 42%));
}
.name {
  font-family: var(--display);
  font-weight: 700;
  font-size: 16px;
  margin-top: 4px;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: var(--fs-xs);
  font-weight: 700;
}
.live {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--violet);
}
.leagues {
  font-size: var(--fs-xs);
  color: var(--faint);
  margin-top: 4px;
}
.large .tile {
  padding: 18px;
  min-height: 150px;
}
.large .ico {
  width: 48px;
  height: 48px;
}
@media (max-width: 900px) {
  .tiles {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 560px) {
  .tiles:not(.large) {
    display: flex;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tiles:not(.large) .tile {
    flex: 0 0 132px;
  }
  .tiles.large {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
