<script setup lang="ts">
import FormPills from './FormPills.vue';
import TeamCrest from '../sports/TeamCrest.vue';
import type { StandingRow } from '@/api/types';

withDefaults(defineProps<{ rows: StandingRow[]; highlight?: string[]; compact?: boolean; threeWay?: boolean }>(), {
  highlight: () => [],
  compact: false,
  threeWay: true,
});
</script>

<template>
  <div class="table-wrap">
    <table class="table standings" :class="{ compact }">
      <thead>
        <tr>
          <th class="pos">#</th>
          <th>Team</th>
          <th class="r" title="Played">P</th>
          <th v-if="!compact" class="r" title="Won">W</th>
          <th v-if="!compact && threeWay" class="r" title="Drawn">D</th>
          <th v-if="!compact" class="r" title="Lost">L</th>
          <th v-if="!compact" class="r hide-sm" title="Scored">{{ threeWay ? 'GF' : 'PF' }}</th>
          <th v-if="!compact" class="r hide-sm" title="Conceded">{{ threeWay ? 'GA' : 'PA' }}</th>
          <th class="r" title="Difference">{{ threeWay ? 'GD' : '+/−' }}</th>
          <th class="r" title="Points">Pts</th>
          <th v-if="!compact" class="hide-sm">Form</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.team" :class="{ hl: highlight.includes(r.team), top: r.pos <= 1, rel: r.pos > rows.length - 2 && rows.length > 6 }">
          <td class="pos num"><span class="bar" />{{ r.pos }}</td>
          <td class="team">
            <RouterLink v-if="r.slug" :to="`/centre/team/${r.slug}`"><TeamCrest :name="r.team" :size="20" /> {{ r.team }}</RouterLink>
            <span v-else><TeamCrest :name="r.team" :size="20" /> {{ r.team }}</span>
          </td>
          <td class="r num">{{ r.played }}</td>
          <td v-if="!compact" class="r num">{{ r.won }}</td>
          <td v-if="!compact && threeWay" class="r num">{{ r.drawn }}</td>
          <td v-if="!compact" class="r num">{{ r.lost }}</td>
          <td v-if="!compact" class="r num hide-sm">{{ r.gf }}</td>
          <td v-if="!compact" class="r num hide-sm">{{ r.ga }}</td>
          <td class="r num" :class="r.gd > 0 ? 'up' : r.gd < 0 ? 'down' : ''">{{ r.gd > 0 ? '+' : '' }}{{ r.gd }}</td>
          <td class="r num pts">{{ r.pts }}</td>
          <td v-if="!compact" class="hide-sm"><FormPills :form="r.form" size="sm" /></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.standings td,
.standings th {
  padding: 9px 10px;
}
.pos {
  position: relative;
  width: 36px;
  color: var(--muted);
}
.bar {
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 0 3px 3px 0;
}
.top .bar {
  background: var(--success);
}
.rel .bar {
  background: var(--danger);
}
.team a,
.team span {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
}
.team a:hover {
  color: var(--coral);
}
.pts {
  font-weight: 700;
  color: var(--text);
}
.hl {
  background: var(--coral-soft);
}
.hl td:first-child {
  box-shadow: inset 3px 0 0 var(--coral);
}
@media (max-width: 640px) {
  .hide-sm {
    display: none;
  }
}
</style>
