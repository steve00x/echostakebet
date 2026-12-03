<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import MatchList from '@/components/sports/MatchList.vue';
import SportChips from '@/components/sports/SportChips.vue';
import { useUi } from '@/stores/ui';
import { useLive } from '@/stores/live';

const route = useRoute();
const ui = useUi();
const live = useLive();
const sport = computed(() => (route.params.sport as string | undefined) ?? undefined);
const total = computed(() => ui.sports.reduce((n, s) => n + s.liveCount, 0));
</script>

<template>
  <div class="page">
    <header class="hero">
      <div>
        <span class="eyebrow">{{ $t('In play') }}</span>
        <h1>{{ $t('Live now') }} <span class="count num">{{ total }}</span></h1>
      </div>
      <span class="conn small" :class="{ on: live.connected }"><span class="pulse" /> {{ live.connected ? $t('Streaming odds') : $t('Connecting…') }}</span>
    </header>
    <SportChips base="/live" :active="sport ?? null" show-all all-to="/live" />
    <MatchList :sport="sport" tab="live" :limit="50" empty-text="No live matches right now. New fixtures kick off every few minutes." :empty-link="{ to: '/sports', label: 'See upcoming matches' }" />
  </div>
</template>

<style scoped>
.hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 22px;
  border-radius: var(--r-lg);
  background:
    radial-gradient(60% 160% at 100% 100%, var(--violet-soft), transparent 60%),
    repeating-radial-gradient(circle at 100% 100%, transparent 0 22px, color-mix(in srgb, var(--violet) 10%, transparent) 22px 23px),
    var(--surface);
  border: 1px solid var(--border);
}
h1 {
  font-size: var(--fs-2xl);
  display: flex;
  align-items: center;
  gap: 10px;
}
.count {
  font-size: 16px;
  padding: 2px 10px;
  border-radius: var(--pill);
  background: var(--violet);
  color: #fff;
}
.conn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  color: var(--muted);
}
.conn:not(.on) .pulse {
  background: var(--warn);
}
.conn:not(.on) .pulse::after {
  border-color: var(--warn);
}
</style>
