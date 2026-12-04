<script setup lang="ts">
// One-tap shortcuts to the most used sections, with live and NEW badges.
import { computed } from 'vue';
import AppIcon from '../AppIcon.vue';
import { useUi } from '@/stores/ui';

const ui = useUi();
const live = computed(() => ui.sports.reduce((n, s) => n + (s.liveCount ?? 0), 0));
const items = computed(() => [
  { to: '/live', label: 'Live', icon: 'live', bg: 'linear-gradient(135deg, #ff5a6e, #d92d50)', badge: live.value ? String(live.value) : '' },
  { to: '/s/soccer', label: 'Football', icon: 'soccer', bg: 'linear-gradient(135deg, #2fb36b, #13995c)' },
  { to: '/games', label: 'Games', icon: 'gamepad', bg: 'linear-gradient(135deg, #8b6cff, #5b3fd6)' },
  { to: '/crash', label: 'Crash', icon: 'rocket', bg: 'url(/crash-hero.jpg) 60% center / cover' },
  { to: '/virtuals', label: 'Virtuals', icon: 'scoreboard', bg: 'linear-gradient(135deg, #1c7a48, #0f4a2c)' },
  { to: '/ludo', label: 'Ludo', icon: 'gamepad', bg: 'conic-gradient(#e5402f 0 25%, #2fb36b 0 50%, #f2b42a 0 75%, #2f7de0 0)', badge: 'NEW' },
  { to: '/casino?game=dice', label: 'Dice', icon: 'dice', bg: 'linear-gradient(135deg, #6d4ae0, #3b2a8f)', badge: 'NEW' },
  { to: '/jackpots', label: 'Jackpot', icon: 'trophy', bg: 'linear-gradient(135deg, #e0a526, #8a5a06)' },
  { to: '/promotions', label: 'Offers', icon: 'gift', bg: 'linear-gradient(135deg, #ff7a45, #ff3d6e)' },
  { to: '/results', label: 'Results', icon: 'list', bg: 'linear-gradient(135deg, #4b5470, #2c3248)' },
]);
</script>

<template>
  <nav class="qn" :aria-label="$t('Shortcuts')">
    <RouterLink v-for="i in items" :key="i.to" :to="i.to" class="q">
      <span class="ico" :class="{ hot: i.to === '/live' }">
        <AppIcon :name="i.icon" :size="24" />
        <span v-if="i.badge" class="badge" :class="{ new: i.badge === 'NEW' }">{{ i.badge === 'NEW' ? $t('NEW') : i.badge }}</span>
      </span>
      <span class="lbl">{{ $t(i.label) }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.qn {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 6px 2px 4px;
  margin: 0 -2px;
}
.qn::-webkit-scrollbar {
  display: none;
}
.q {
  flex: 0 0 auto;
  width: 72px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  color: var(--text);
  text-decoration: none;
}
.ico {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 18px;
  display: grid;
  place-items: center;
  color: #e6c987;
  background: radial-gradient(120% 90% at 50% 0%, rgba(57, 221, 160, 0.18), transparent 60%), linear-gradient(160deg, #123326, #0a1712 70%);
  border: 1px solid rgba(214, 180, 106, 0.3);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 8px 18px rgba(0, 0, 0, 0.4);
  transition: transform 0.2s var(--ease), border-color 0.2s, box-shadow 0.2s;
}
.ico.hot {
  color: #39dda0;
  border-color: rgba(57, 221, 160, 0.4);
}
.ico :deep(svg) {
  filter: drop-shadow(0 1px 3px rgb(0 0 0 / 0.5));
}
.q:hover .ico {
  transform: translateY(-2px);
  border-color: rgba(214, 180, 106, 0.6);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 10px 22px rgba(0, 0, 0, 0.45), 0 0 16px rgba(214, 180, 106, 0.15);
}
:root[data-theme='light'] .ico {
  background: var(--emerald-grad);
}
.badge {
  position: absolute;
  top: -6px;
  right: -8px;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: var(--pill);
  background: #d92d50;
  color: #fff;
  font-size: 10px;
  font-weight: 800;
  line-height: 16px;
  border: 2px solid var(--bg);
}
.badge.new {
  background: var(--gold-grad);
  color: #15110a;
  letter-spacing: 0.04em;
}
.lbl {
  font-size: var(--fs-xs);
  font-weight: 700;
  white-space: nowrap;
}
@media (min-width: 1023px) {
  .qn {
    flex-wrap: wrap;
    overflow: visible;
  }
}
</style>
