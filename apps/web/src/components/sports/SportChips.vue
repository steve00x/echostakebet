<script setup lang="ts">
import AppIcon from '../AppIcon.vue';
import { useUi } from '@/stores/ui';

withDefaults(defineProps<{ base?: string; active?: string | null; showAll?: boolean; allTo?: string }>(), {
  base: '/s',
  active: null,
  showAll: false,
  allTo: '/sports',
});
const ui = useUi();
</script>

<template>
  <nav class="chips" aria-label="Sports">
    <RouterLink v-if="showAll" :to="allTo" class="chip" :class="{ active: !active }">All</RouterLink>
    <RouterLink v-for="s in ui.sports" :key="s.slug" :to="`${base}/${s.slug}`" class="chip" :class="{ active: active === s.slug }">
      <AppIcon :name="s.slug" :size="16" />
      {{ s.name }}
      <span v-if="base === '/live'" class="n num">{{ s.liveCount }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.chips {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 2px;
}
.chips::-webkit-scrollbar {
  display: none;
}
.n {
  font-size: 11px;
  opacity: 0.7;
}
</style>
