<script setup lang="ts">
import type { FormEntry, FormResult } from '@/api/types';

// Accepts either full form entries (with links/tooltips) or bare results.
defineProps<{ form: (FormEntry | FormResult)[]; size?: 'sm' | 'md' }>();
const label = { W: 'Win', D: 'Draw', L: 'Loss' } as const;
const res = (f: FormEntry | FormResult) => (typeof f === 'string' ? f : f.result);
const tip = (f: FormEntry | FormResult) =>
  typeof f === 'string' ? label[f] : `${label[f.result]} ${f.score} ${f.home ? 'vs' : 'at'} ${f.opponent}`;
</script>

<template>
  <span class="form" :class="size ?? 'md'" role="list" aria-label="Recent form, newest first">
    <template v-for="(f, i) in form" :key="i">
      <RouterLink v-if="typeof f !== 'string'" :to="`/m/${f.matchId}`" role="listitem" class="pill" :class="res(f)" :title="tip(f)">{{ res(f) }}</RouterLink>
      <span v-else role="listitem" class="pill" :class="res(f)" :title="tip(f)">{{ res(f) }}</span>
    </template>
    <span v-if="!form.length" class="muted small">No games yet</span>
  </span>
</template>

<style scoped>
.form {
  display: inline-flex;
  gap: 4px;
}
.pill {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  font-family: var(--display);
  font-size: 11px;
  font-weight: 700;
  color: #fff;
}
.sm .pill {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  font-size: 10px;
}
.W {
  background: var(--success);
}
.D {
  background: var(--faint);
}
.L {
  background: var(--danger);
}
</style>
