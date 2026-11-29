<script setup lang="ts">
// Mirrored comparison bars: one row per metric, the two sides share a scale.
// Identity colours come from the validated chart series; values stay in text ink.
defineProps<{
  homeLabel: string;
  awayLabel: string;
  rows: { label: string; home: number; away: number; suffix?: string; lowerIsBetter?: boolean }[];
}>();

const share = (a: number, b: number) => (a + b > 0 ? (a / (a + b)) * 100 : 50);
const fmt = (v: number, s?: string) => `${Number.isInteger(v) ? v : v.toFixed(1)}${s ?? ''}`;
const better = (a: number, b: number, lower?: boolean) => (lower ? a < b : a > b);
</script>

<template>
  <div class="sc">
    <div class="legend">
      <span class="key"><i class="h" />{{ homeLabel }}</span>
      <span class="key"><i class="a" />{{ awayLabel }}</span>
    </div>
    <div v-for="r in rows" :key="r.label" class="row">
      <div class="vals">
        <strong class="num" :class="{ lead: better(r.home, r.away, r.lowerIsBetter) }">{{ fmt(r.home, r.suffix) }}</strong>
        <span class="lbl">{{ r.label }}</span>
        <strong class="num" :class="{ lead: better(r.away, r.home, r.lowerIsBetter) }">{{ fmt(r.away, r.suffix) }}</strong>
      </div>
      <div class="bars" :title="`${homeLabel} ${fmt(r.home, r.suffix)} · ${awayLabel} ${fmt(r.away, r.suffix)}`">
        <span class="h" :style="{ width: `${share(r.home, r.away)}%` }" />
        <span class="a" :style="{ width: `${100 - share(r.home, r.away)}%` }" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.sc {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.legend {
  display: flex;
  justify-content: space-between;
  font-size: var(--fs-sm);
  font-weight: 700;
}
.key {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.key i {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
.vals {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 6px;
}
.lbl {
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
.vals strong {
  font-size: 15px;
  color: var(--muted);
}
.vals strong.lead {
  color: var(--text);
}
.bars {
  display: flex;
  gap: 2px;
  height: 8px;
}
.bars span {
  transition: width 0.6s var(--ease);
}
.bars .h {
  border-radius: 4px 0 0 4px;
}
.bars .a {
  border-radius: 0 4px 4px 0;
}
.h {
  background: var(--series-1);
}
.a {
  background: var(--series-2);
}
</style>
