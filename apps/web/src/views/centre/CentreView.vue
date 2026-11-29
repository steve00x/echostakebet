<script setup lang="ts">
import { computed, ref } from 'vue';
import PageHeader from '@/components/ui/PageHeader.vue';
import SegTabs from '@/components/ui/SegTabs.vue';
import DateStrip from '@/components/ui/DateStrip.vue';
import ScoreRow from '@/components/ui/ScoreRow.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import AppIcon from '@/components/AppIcon.vue';
import { get } from '@/api/client';
import type { MatchDTO } from '@/api/types';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';
import { useLive } from '@/stores/live';
import { eatDay } from '@/utils/format';

const ui = useUi();
const live = useLive();
const view = ref<'live' | 'day'>('live');
const day = ref(eatDay(Date.now()));
const sport = ref<string>('');
const status = ref<'all' | 'upcoming' | 'finished'>('all');

const { data, loading, error, reload } = useAsync(
  async () => {
    const s = sport.value ? `&sport=${sport.value}` : '';
    return view.value === 'live'
      ? (await get<{ matches: MatchDTO[] }>(`/matches?tab=live&limit=100${s}`)).matches
      : (await get<{ matches: MatchDTO[] }>(`/centre/day?date=${day.value}${s}`)).matches;
  },
  { deps: [view, day, sport], refreshMs: 20_000 },
);

const filtered = computed(() =>
  (data.value ?? []).filter((m) => {
    const st = live.matches.get(m.id)?.status ?? m.status;
    if (view.value === 'live') return st === 'live';
    if (status.value === 'upcoming') return st !== 'finished';
    if (status.value === 'finished') return st === 'finished';
    return true;
  }),
);

const groups = computed(() => {
  const map = new Map<string, { slug: string; name: string; category: string; sport: string; matches: MatchDTO[] }>();
  for (const m of filtered.value) {
    const g = map.get(m.competition.slug) ?? { slug: m.competition.slug, name: m.competition.name, category: m.competition.category, sport: m.sport, matches: [] };
    g.matches.push(m);
    map.set(m.competition.slug, g);
  }
  return [...map.values()];
});

const liveTotal = computed(() => ui.sports.reduce((n, s) => n + s.liveCount, 0));
const sportOptions = computed(() => [{ value: '', label: 'All sports' }, ...ui.sports.map((s) => ({ value: s.slug, label: s.name, icon: s.slug }))]);
</script>

<template>
  <div class="page centre">
    <PageHeader eyebrow="Sports Centre" title="Scores & fixtures" icon="scoreboard" subtitle="Live scores, fixtures, results, tables and statistics across every league.">
      <template #actions>
        <RouterLink to="/centre/stats" class="btn btn-ghost btn-sm"><AppIcon name="chart" :size="16" /> Statistics</RouterLink>
        <RouterLink to="/centre/compare" class="btn btn-ghost btn-sm"><AppIcon name="compare" :size="16" /> Compare teams</RouterLink>
      </template>
    </PageHeader>

    <div class="layout">
      <div class="col">
        <div class="controls">
          <SegTabs v-model="view" label="Scores view" :options="[{ value: 'live', label: 'Live now', live: true, count: liveTotal }, { value: 'day', label: 'Fixtures & results', icon: 'calendar' }]" />
          <select v-model="sport" class="input select" aria-label="Sport">
            <option v-for="o in sportOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </div>
        <template v-if="view === 'day'">
          <DateStrip v-model="day" />
          <SegTabs v-model="status" label="Match status" :options="[{ value: 'all', label: 'All' }, { value: 'upcoming', label: 'Upcoming & live' }, { value: 'finished', label: 'Results' }]" />
        </template>

        <SkeletonBlock v-if="loading" :rows="6" :height="44" />
        <div v-else-if="error" class="card">
          <EmptyState icon="info" title="Couldn't load scores" :text="error"><button class="btn btn-sm" @click="reload">Try again</button></EmptyState>
        </div>
        <div v-else-if="!groups.length" class="card">
          <EmptyState
            :icon="view === 'live' ? 'live' : 'calendar'"
            :title="view === 'live' ? 'No live matches right now' : 'No matches on this day'"
            :text="view === 'live' ? 'New fixtures kick off every few minutes. Check upcoming fixtures meanwhile.' : 'Try another day or sport.'"
          >
            <button v-if="view === 'live'" class="btn btn-primary btn-sm" @click="view = 'day'">See fixtures</button>
          </EmptyState>
        </div>
        <section v-for="(g, i) in groups" :key="g.slug" class="card group rise" :style="{ '--i': Math.min(i, 8) }">
          <RouterLink :to="`/centre/league/${g.slug}`" class="ghead">
            <span class="gico"><AppIcon :name="g.sport" :size="16" /></span>
            <span class="gname"><span class="gcat">{{ g.category }}</span><strong>{{ g.name }}</strong></span>
            <span class="gtable"><AppIcon name="table" :size="15" /> Table</span>
          </RouterLink>
          <ScoreRow v-for="m in g.matches" :key="m.id" :match="m" />
        </section>
      </div>

      <aside class="side">
        <section class="card card-pad">
          <h2 class="side-title">Leagues</h2>
          <div v-for="s in ui.sports" :key="s.slug" class="lg">
            <span class="lg-sport"><AppIcon :name="s.slug" :size="14" /> {{ s.name }}</span>
            <RouterLink v-for="c in s.categories.flatMap((x) => x.competitions)" :key="c.slug" :to="`/centre/league/${c.slug}`" class="lg-link">{{ c.name }}</RouterLink>
          </div>
        </section>
        <RouterLink to="/centre/stats" class="promo card">
          <AppIcon name="chart" :size="22" />
          <span><strong>Football statistics</strong><span class="muted small">Top scorers, assists, discipline and team rankings.</span></span>
        </RouterLink>
        <RouterLink to="/centre/compare" class="promo card">
          <AppIcon name="compare" :size="22" />
          <span><strong>Team comparison</strong><span class="muted small">Form, season stats and head-to-head side by side.</span></span>
        </RouterLink>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 280px;
  gap: 16px;
  align-items: start;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.controls {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.select {
  width: auto;
  min-height: 40px;
  border-radius: var(--pill);
}
.group {
  overflow: hidden;
}
.ghead {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
}
.ghead:hover strong {
  color: var(--coral);
}
.gico {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  background: var(--coral-soft);
  color: var(--coral);
}
.gname {
  flex: 1;
  min-width: 0;
}
.gcat {
  display: block;
  font-size: var(--fs-xs);
  color: var(--muted);
  font-weight: 700;
}
.gname strong {
  font-family: var(--display);
  transition: color 0.2s;
}
.gtable {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-xs);
  font-weight: 800;
  color: var(--muted);
}
.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  position: sticky;
  top: calc(var(--topbar-h) + 12px);
}
.side-title {
  font-size: var(--fs-md);
  margin-bottom: 8px;
}
.lg {
  margin-bottom: 10px;
}
.lg-sport {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--faint);
  margin-bottom: 4px;
}
.lg-link {
  display: block;
  padding: 6px 8px;
  border-radius: 8px;
  font-size: var(--fs-sm);
  font-weight: 600;
}
.lg-link:hover {
  background: var(--surface-2);
  color: var(--coral);
}
.promo {
  display: flex;
  gap: 12px;
  padding: 14px;
  color: var(--coral);
  transition: border-color 0.2s;
}
.promo:hover {
  border-color: var(--coral);
}
.promo strong {
  display: block;
  color: var(--text);
}
@media (max-width: 1180px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .side {
    position: static;
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .side > :first-child {
    grid-column: 1 / -1;
  }
}
@media (max-width: 560px) {
  .side {
    grid-template-columns: 1fr;
  }
}
</style>
