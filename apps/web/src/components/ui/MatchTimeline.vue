<script setup lang="ts">
import AppIcon from '../AppIcon.vue';
import type { MatchEvent } from '@/api/types';

defineProps<{ events: MatchEvent[]; home: string; away: string }>();
const label = (e: MatchEvent) => (e.type === 'goal' ? 'Goal' : e.type === 'yellow' ? 'Yellow card' : 'Red card');
</script>

<template>
  <ol class="tl" aria-label="Match timeline, latest first">
    <li v-for="(e, i) in [...events].reverse()" :key="e.id" class="ev" :class="[e.type, e.side ?? 'mid']" :style="{ animationDelay: `${Math.min(i, 12) * 30}ms` }">
      <span v-if="e.type === 'period'" class="period">
        <AppIcon name="whistle" :size="14" /> {{ e.detail }}<span v-if="e.minute" class="num">&nbsp;· {{ e.minute }}'</span>
      </span>
      <template v-else>
        <span class="side">
          <span class="min num">{{ e.minute }}'</span>
          <span class="who">
            <strong>{{ e.player ?? (e.type === 'goal' ? 'Goal' : 'Booking') }}</strong>
            <span class="muted small">{{ e.type === 'goal' ? (e.assist ? `Assist: ${e.assist}` : e.side === 'home' ? home : away) : label(e) }}</span>
          </span>
        </span>
        <span class="dot" :title="label(e)">
          <AppIcon v-if="e.type === 'goal'" name="soccer" :size="14" />
          <span v-else class="card-ico" />
        </span>
      </template>
    </li>
  </ol>
</template>

<style scoped>
.tl {
  list-style: none;
  margin: 0;
  padding: 0;
  position: relative;
}
.tl::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--border);
  transform: translateX(-50%);
}
.ev {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 32px 1fr;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
  animation: rise 0.35s var(--ease) both;
}
.dot {
  grid-column: 2;
  grid-row: 1;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--surface-2);
  border: 3px solid var(--surface);
}
.goal .dot {
  background: var(--coral);
  color: #fff;
}
.card-ico {
  width: 9px;
  height: 12px;
  border-radius: 2px;
}
.yellow .card-ico {
  background: #f7c948;
}
.red .card-ico {
  background: var(--danger);
}
.side {
  grid-row: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.home .side {
  grid-column: 1;
  flex-direction: row-reverse;
  text-align: right;
}
.away .side {
  grid-column: 3;
}
.min {
  font-weight: 700;
  color: var(--muted);
  flex: none;
}
.who {
  min-width: 0;
}
.who strong {
  display: block;
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.goal .who strong {
  color: var(--coral);
}
.period {
  grid-column: 1 / -1;
  justify-self: center;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  border-radius: var(--pill);
  background: var(--surface-2);
  border: 1px solid var(--border);
  font-size: var(--fs-xs);
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
</style>
