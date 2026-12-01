<script setup lang="ts">
// Grouped vertical bars (one axis, shared unit). Follows the dataviz spec:
// thin bars with 4px rounded data-ends anchored to the baseline, 2px gaps,
// recessive grid, legend for >=2 series, hover tooltip per group, table view.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    title: string;
    series: { name: string; color: string }[];
    data: { label: string; values: number[] }[];
    format: (v: number) => string;
    axisFormat?: (v: number) => string;
    height?: number;
  }>(),
  { height: 220, axisFormat: undefined },
);

const plot = ref<HTMLElement | null>(null);
const width = ref(600);
const hover = ref<number | null>(null);
const showTable = ref(false);
let ro: ResizeObserver | null = null;

// The plot box is sized by CSS only (the SVG fills it via viewBox), so measuring
// it can never feed back into its own size.
onMounted(() => {
  ro = new ResizeObserver((e) => {
    const w = Math.round(e[0]!.contentRect.width);
    if (w > 0 && w !== width.value) width.value = w;
  });
  if (plot.value) ro.observe(plot.value);
});
onBeforeUnmount(() => ro?.disconnect());

const PAD = { top: 10, right: 8, bottom: 26, left: 52 };
const innerW = computed(() => width.value - PAD.left - PAD.right);
const innerH = computed(() => props.height - PAD.top - PAD.bottom);

function niceMax(v: number) {
  if (v <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / exp;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return step * exp;
}
// Domain always includes 0. Negative values (e.g. a day the house lost) hang below the baseline.
const lo = computed(() => {
  const m = Math.min(0, ...props.data.flatMap((d) => d.values));
  return m < 0 ? -niceMax(-m) : 0;
});
const max = computed(() => {
  const m = Math.max(0, ...props.data.flatMap((d) => d.values));
  return m > 0 || lo.value === 0 ? niceMax(m) : 0;
});
const ticks = computed(() => {
  // No data yet: just the baseline, not a column of identical labels.
  if (props.data.every((d) => d.values.every((v) => v === 0))) return [0];
  if (lo.value === 0) return [0, 0.25, 0.5, 0.75, 1].map((f) => f * max.value);
  const t = [lo.value, lo.value / 2, 0];
  if (max.value > 0) t.push(max.value / 2, max.value);
  return t;
});
const y = (v: number) => PAD.top + ((max.value - v) / (max.value - lo.value)) * innerH.value;

const groupW = computed(() => innerW.value / Math.max(1, props.data.length));
const barW = computed(() => Math.max(3, Math.min(16, (groupW.value * 0.72 - 2 * (props.series.length - 1)) / props.series.length)));
const barX = (gi: number, si: number) => {
  const total = props.series.length * barW.value + (props.series.length - 1) * 2;
  return PAD.left + gi * groupW.value + (groupW.value - total) / 2 + si * (barW.value + 2);
};

/** Bar with 4px rounded top, square base on the axis. */
function barPath(x: number, v: number) {
  const end = y(v);
  const base = y(0);
  const h = Math.abs(base - end);
  if (h <= 0.5) return '';
  const r = Math.min(4, barW.value / 2, h);
  const w = barW.value;
  // Rounded at the data end; negative bars hang down from the baseline.
  if (v >= 0) return `M${x},${base}V${end + r}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end + r}V${base}Z`;
  return `M${x},${base}V${end - r}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end - r}V${base}Z`;
}

const labelEvery = computed(() => Math.max(1, Math.ceil(props.data.length / (innerW.value / 56))));
const axisFmt = (v: number) => (props.axisFormat ?? props.format)(v);

const tip = computed(() => {
  if (hover.value == null) return null;
  const d = props.data[hover.value]!;
  const left = PAD.left + (hover.value + 0.5) * groupW.value;
  return { d, left: Math.min(Math.max(left, 90), width.value - 90) };
});
</script>

<template>
  <figure class="chart">
    <figcaption class="head">
      <!-- A single series needs no legend: the card title names it. -->
      <span class="legend">
        <template v-if="series.length > 1">
          <span v-for="s in series" :key="s.name" class="key"><i :style="{ background: s.color }" />{{ s.name }}</span>
        </template>
      </span>
      <button class="toggle" :aria-pressed="showTable" @click="showTable = !showTable">{{ showTable ? 'Chart' : 'Table' }}</button>
    </figcaption>

    <div v-show="!showTable" ref="plot" class="plot" :style="{ height: `${height}px` }" @mouseleave="hover = null">
      <svg :viewBox="`0 0 ${width} ${height}`" preserveAspectRatio="none" role="img" :aria-label="title">
        <g class="grid">
          <g v-for="t in ticks" :key="t">
            <line :x1="PAD.left" :x2="width - PAD.right" :y1="y(t)" :y2="y(t)" :class="{ base: t === 0 }" />
            <text :x="PAD.left - 8" :y="y(t) + 4" text-anchor="end">{{ axisFmt(t) }}</text>
          </g>
        </g>
        <rect
          v-if="hover != null"
          :x="PAD.left + hover * groupW"
          :y="PAD.top"
          :width="groupW"
          :height="innerH"
          class="hover-band"
        />
        <g v-for="(d, gi) in data" :key="d.label">
          <path v-for="(v, si) in d.values" :key="si" :d="barPath(barX(gi, si), v)" :fill="series[si]!.color" />
          <text v-if="gi % labelEvery === 0" class="xlab" :x="PAD.left + (gi + 0.5) * groupW" :y="height - 8" text-anchor="middle">{{ d.label }}</text>
          <rect :x="PAD.left + gi * groupW" :y="PAD.top" :width="groupW" :height="innerH + PAD.bottom" fill="transparent" @mouseenter="hover = gi" @focus="hover = gi" />
        </g>
      </svg>
      <div v-if="tip" class="tip" :style="{ left: `${tip.left}px` }">
        <strong>{{ tip.d.label }}</strong>
        <span v-for="(s, i) in series" :key="s.name" class="row"><i :style="{ background: s.color }" />{{ s.name }}<b class="num">{{ format(tip.d.values[i]!) }}</b></span>
      </div>
    </div>

    <div v-if="showTable" class="table-wrap">
      <table class="table">
        <thead><tr><th>Day</th><th v-for="s in series" :key="s.name" class="r">{{ s.name }}</th></tr></thead>
        <tbody>
          <tr v-for="d in data" :key="d.label"><td>{{ d.label }}</td><td v-for="(v, i) in d.values" :key="i" class="r num">{{ format(v) }}</td></tr>
        </tbody>
      </table>
    </div>
  </figure>
</template>

<style scoped>
.chart {
  margin: 0;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  font-size: var(--fs-sm);
  font-weight: 700;
  color: var(--text);
}
.key {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.key i,
.row i {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  display: inline-block;
}
.toggle {
  border: 1px solid var(--border);
  background: none;
  border-radius: var(--pill);
  padding: 4px 10px;
  font-size: var(--fs-xs);
  font-weight: 700;
  color: var(--muted);
}
.plot {
  position: relative;
  width: 100%;
  overflow: hidden;
}
svg {
  display: block;
  width: 100%;
  height: 100%;
}
.grid line {
  stroke: var(--border);
  stroke-width: 1;
  stroke-dasharray: 2 4;
}
.grid line.base {
  stroke-dasharray: none;
  stroke: var(--surface-3);
}
.grid text,
.xlab {
  fill: var(--muted);
  font-size: 10.5px;
  font-family: var(--font);
}
.hover-band {
  fill: var(--surface-2);
  opacity: 0.7;
}
.tip {
  position: absolute;
  top: 4px;
  transform: translateX(-50%);
  min-width: 160px;
  padding: 8px 10px;
  border-radius: var(--r);
  background: var(--surface-3);
  box-shadow: var(--shadow);
  font-size: var(--fs-sm);
  pointer-events: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.row b {
  margin-left: auto;
  padding-left: 10px;
}
</style>
