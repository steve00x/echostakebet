<script setup lang="ts">
import { computed } from 'vue';

// Seven days around today in East Africa Time; value is "YYYY-MM-DD".
const props = withDefaults(defineProps<{ before?: number; after?: number }>(), { before: 3, after: 3 });
const model = defineModel<string>({ required: true });

const EAT = 3 * 3600_000;
const iso = (ts: number) => new Date(ts + EAT).toISOString().slice(0, 10);

const wd = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const dm = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const days = computed(() => {
  const today = iso(Date.now());
  return Array.from({ length: props.before + props.after + 1 }, (_, i) => {
    const d = iso(Date.now() + (i - props.before) * 86_400_000);
    const date = new Date(`${d}T00:00:00Z`);
    const offset = i - props.before;
    return { iso: d, top: offset === 0 ? 'Today' : offset === -1 ? 'Yesterday' : offset === 1 ? 'Tomorrow' : wd.format(date), bottom: dm.format(date), today: d === today };
  });
});
</script>

<template>
  <div class="strip" role="tablist" aria-label="Choose a day">
    <button
      v-for="d in days"
      :key="d.iso"
      role="tab"
      class="day"
      :class="{ on: model === d.iso, today: d.today }"
      :aria-selected="model === d.iso"
      @click="model = d.iso"
    >
      <span class="top">{{ d.top }}</span>
      <span class="bottom num">{{ d.bottom }}</span>
    </button>
  </div>
</template>

<style scoped>
.strip {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 2px;
}
.strip::-webkit-scrollbar {
  display: none;
}
.day {
  flex: 1 0 86px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 9px 8px;
  border-radius: var(--r);
  border: 1px solid var(--border);
  background: var(--surface);
  transition: background 0.2s, border-color 0.2s, color 0.2s;
}
.day:hover {
  border-color: var(--coral);
}
.top {
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
}
.bottom {
  font-weight: 700;
  font-size: 14px;
}
.day.on {
  background: var(--coral);
  border-color: var(--coral);
  color: var(--coral-ink);
}
.day.on .top {
  color: inherit;
  opacity: 0.85;
}
</style>
