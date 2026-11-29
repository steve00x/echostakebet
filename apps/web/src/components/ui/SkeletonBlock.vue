<script setup lang="ts">
withDefaults(defineProps<{ rows?: number; height?: number; gap?: number; card?: boolean }>(), { rows: 4, height: 52, gap: 10, card: true });
</script>

<template>
  <div class="sk" :class="{ card }" aria-busy="true" aria-label="Loading">
    <div v-for="i in rows" :key="i" class="skeleton" :style="{ height: `${height}px`, marginBottom: i < rows ? `${gap}px` : 0, animationDelay: `${i * 60}ms` }" />
  </div>
</template>

<style scoped>
.sk.card {
  padding: 14px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--border);
}
</style>
