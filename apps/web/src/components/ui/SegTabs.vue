<script setup lang="ts" generic="T extends string">
import { nextTick } from 'vue';
import AppIcon from '../AppIcon.vue';

defineProps<{ options: { value: T; label: string; icon?: string; count?: number | null; live?: boolean }[]; label: string }>();
const model = defineModel<T>({ required: true });

/** Arrow keys move between tabs (WAI-ARIA tabs pattern). */
async function onKey(e: KeyboardEvent, values: T[]) {
  const root = e.currentTarget as HTMLElement;
  const i = values.indexOf(model.value);
  if (e.key === 'ArrowRight') model.value = values[(i + 1) % values.length]!;
  else if (e.key === 'ArrowLeft') model.value = values[(i - 1 + values.length) % values.length]!;
  else return;
  e.preventDefault();
  await nextTick();
  root.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
}
</script>

<template>
  <div class="seg" role="tablist" :aria-label="label" @keydown="onKey($event, options.map((o) => o.value))">
    <button
      v-for="o in options"
      :key="o.value"
      role="tab"
      class="seg-btn"
      :class="{ active: model === o.value }"
      :aria-selected="model === o.value"
      :tabindex="model === o.value ? 0 : -1"
      @click="model = o.value"
    >
      <span v-if="o.live" class="pulse" />
      <AppIcon v-else-if="o.icon" :name="o.icon" :size="15" />
      {{ $t(o.label) }}
      <span v-if="o.count != null" class="cnt num">{{ o.count }}</span>
    </button>
  </div>
</template>

<style scoped>
.cnt {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 8px;
  background: var(--surface-3);
  color: var(--muted);
}
.seg-btn.active .cnt {
  background: var(--coral-soft);
  color: var(--coral);
}
</style>
