<script setup lang="ts">
import AppIcon from '../AppIcon.vue';
import TeamCrest from '../sports/TeamCrest.vue';
import { useRecent } from '@/stores/recent';
import { timeAgo } from '@/utils/format';

withDefaults(defineProps<{ limit?: number }>(), { limit: 6 });
const recent = useRecent();
</script>

<template>
  <section v-if="recent.items.length" class="rv">
    <div class="section-head">
      <h2><AppIcon name="history" :size="18" /> Recently viewed</h2>
      <button class="section-link clear" @click="recent.clear()">Clear</button>
    </div>
    <div class="track">
      <RouterLink v-for="r in recent.items.slice(0, limit)" :key="r.id" :to="`/m/${r.id}`" class="card item">
        <span class="crests"><TeamCrest :name="r.home" :size="24" /><TeamCrest :name="r.away" :size="24" /></span>
        <span class="teams"><strong>{{ r.home }}</strong><strong>{{ r.away }}</strong></span>
        <span class="muted small">{{ r.competition }} · {{ timeAgo(r.viewedAt) }}</span>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.clear {
  border: 0;
  background: none;
}
.track {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scrollbar-width: none;
}
.track::-webkit-scrollbar {
  display: none;
}
.item {
  flex: 0 0 210px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  transition: border-color 0.2s, transform 0.2s var(--ease);
}
.item:hover {
  border-color: var(--coral);
  transform: translateY(-2px);
}
.crests {
  display: flex;
}
.crests :deep(.crest + .crest) {
  margin-left: -6px;
}
.teams {
  display: flex;
  flex-direction: column;
  font-size: var(--fs-sm);
}
.teams strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
