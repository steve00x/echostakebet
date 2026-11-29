<script setup lang="ts">
// Single-series horizontal bars with direct labels (no legend needed).
import { computed } from 'vue';

const props = defineProps<{ items: { label: string; value: number }[]; format: (v: number) => string; title: string }>();
const max = computed(() => Math.max(1, ...props.items.map((i) => i.value)));
const total = computed(() => props.items.reduce((n, i) => n + i.value, 0));
</script>

<template>
  <div class="bars" role="list" :aria-label="title">
    <div v-for="i in items" :key="i.label" class="item" role="listitem" :title="`${i.label}: ${format(i.value)}`">
      <div class="top">
        <span class="lbl">{{ i.label }}</span>
        <span class="val num">{{ format(i.value) }} <span class="muted">· {{ total ? Math.round((i.value / total) * 100) : 0 }}%</span></span>
      </div>
      <div class="track"><span :style="{ width: `${(i.value / max) * 100}%` }" /></div>
    </div>
    <p v-if="!items.length" class="muted small">No data yet.</p>
  </div>
</template>

<style scoped>
.bars {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.top {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: var(--fs-sm);
  margin-bottom: 5px;
}
.lbl {
  font-weight: 700;
}
.track {
  height: 10px;
  border-radius: 0 4px 4px 0;
  background: var(--surface-2);
  overflow: hidden;
}
.track span {
  display: block;
  height: 100%;
  border-radius: 0 4px 4px 0;
  background: var(--series-1);
  transition: width 0.6s var(--ease);
}
</style>
