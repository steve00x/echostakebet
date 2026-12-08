<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import PageHeader from '@/components/ui/PageHeader.vue';
import SegTabs from '@/components/ui/SegTabs.vue';
import StandingsTable from '@/components/ui/StandingsTable.vue';
import ScoreRow from '@/components/ui/ScoreRow.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import FavoriteButton from '@/components/ui/FavoriteButton.vue';
import AppIcon from '@/components/AppIcon.vue';
import { get } from '@/api/client';
import type { MatchDTO, PlayerStat, StandingRow } from '@/api/types';
import { useAsync } from '@/composables/useAsync';
import { dateTime, percent } from '@/utils/format';

interface LeagueData {
  competition: { id: number; slug: string; name: string; category: string; sport: string; sportName: string; threeWay: boolean; real: boolean; recordedSince: number | null; tableAsOf?: number | null };
  table: StandingRow[];
  summary: { matches: number; avgGoals: number; homeWinPct: number; drawPct: number; awayWinPct: number; bttsPct: number; overPct: number; overLine: number | null };
  results: MatchDTO[];
  fixtures: MatchDTO[];
  scorers: PlayerStat[];
}

const route = useRoute();
const slug = computed(() => route.params.slug as string);
const tab = ref<'table' | 'fixtures' | 'results' | 'scorers' | 'stats'>('table');
const { data, loading, error } = useAsync(() => get<LeagueData>(`/competitions/${slug.value}`), { deps: [slug], refreshMs: 30_000 });

const tabs = computed(() => [
  { value: 'table' as const, label: 'Table', icon: 'table' },
  { value: 'fixtures' as const, label: 'Fixtures', icon: 'calendar' },
  { value: 'results' as const, label: 'Results', icon: 'check-circle' },
  ...(data.value?.scorers.length ? [{ value: 'scorers' as const, label: 'Top scorers', icon: 'soccer' }] : []),
  { value: 'stats' as const, label: 'League stats', icon: 'chart' },
]);
</script>

<template>
  <div class="page">
    <RouterLink to="/centre" class="back small"><AppIcon name="chevron-left" :size="16" /> Sports Centre</RouterLink>
    <SkeletonBlock v-if="loading && !data" :rows="8" :height="40" />
    <div v-else-if="error" class="card"><EmptyState icon="table" title="League not found" :text="error"><RouterLink to="/centre" class="btn btn-sm">Back to Sports Centre</RouterLink></EmptyState></div>
    <template v-else-if="data">
      <PageHeader :eyebrow="`${data.competition.sportName} · ${data.competition.category}`" :title="data.competition.name" :icon="data.competition.sport">
        <template #actions>
          <FavoriteButton kind="competition" :id="data.competition.id" :label="data.competition.name" />
          <RouterLink :to="`/s/${data.competition.sport}/${data.competition.slug}`" class="btn btn-primary btn-sm"><AppIcon name="ticket" :size="16" /> Odds</RouterLink>
        </template>
      </PageHeader>

      <SegTabs v-model="tab" label="League sections" :options="tabs" />

      <section v-if="tab === 'table'" class="card rise">
        <p v-if="data.competition.real" class="note small">
          <AppIcon name="info" :size="14" />
          <template v-if="data.competition.tableAsOf">The league table as it stood on {{ new Date(data.competition.tableAsOf).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' }) }}, plus the results confirmed on EchoStake since then.</template>
          <template v-else>Built from results recorded on EchoStake{{ data.competition.recordedSince ? ` since ${dateTime(data.competition.recordedSince)}` : '' }} — not the official league table.</template>
        </p>
        <StandingsTable :rows="data.table" :three-way="data.competition.threeWay" />
        <p class="legend muted small"><span class="k top" /> Leader <span class="k rel" /> Bottom two · Points: {{ data.competition.threeWay ? 'win 3, draw 1' : 'win 2' }}</p>
      </section>

      <section v-else-if="tab === 'fixtures'" class="card rise">
        <ScoreRow v-for="m in data.fixtures" :key="m.id" :match="m" />
        <EmptyState v-if="!data.fixtures.length" compact icon="calendar" title="No upcoming fixtures" />
      </section>

      <section v-else-if="tab === 'results'" class="card rise">
        <ScoreRow v-for="m in data.results" :key="m.id" :match="m" />
        <EmptyState v-if="!data.results.length" compact icon="check-circle" title="No results yet" />
      </section>

      <section v-else-if="tab === 'scorers'" class="card rise">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>#</th><th>Player</th><th>Team</th><th class="r">Goals</th><th class="r">Assists</th></tr></thead>
            <tbody>
              <tr v-for="(p, i) in data.scorers" :key="p.id">
                <td class="num muted">{{ i + 1 }}</td>
                <td><RouterLink :to="`/centre/player/${p.id}`" class="strong-link">{{ p.name }}</RouterLink></td>
                <td><RouterLink :to="`/centre/team/${p.teamSlug}`" class="muted">{{ p.team }}</RouterLink></td>
                <td class="r num strong">{{ p.goals }}</td>
                <td class="r num">{{ p.assists }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <RouterLink :to="`/centre/stats?competition=${data.competition.slug}`" class="more-link">All {{ data.competition.name }} statistics →</RouterLink>
      </section>

      <section v-else class="stats rise">
        <div class="stat"><div class="stat-label">Matches played</div><div class="stat-value">{{ data.summary.matches }}</div></div>
        <div class="stat"><div class="stat-label">{{ data.competition.threeWay ? 'Goals' : 'Points' }} per match</div><div class="stat-value">{{ data.summary.avgGoals }}</div></div>
        <div class="stat"><div class="stat-label">Home wins</div><div class="stat-value">{{ percent(data.summary.homeWinPct) }}</div></div>
        <div v-if="data.competition.threeWay" class="stat"><div class="stat-label">Draws</div><div class="stat-value">{{ percent(data.summary.drawPct) }}</div></div>
        <div class="stat"><div class="stat-label">Away wins</div><div class="stat-value">{{ percent(data.summary.awayWinPct) }}</div></div>
        <div v-if="data.competition.threeWay" class="stat"><div class="stat-label">Both teams scored</div><div class="stat-value">{{ percent(data.summary.bttsPct) }}</div></div>
        <div v-if="data.summary.overLine" class="stat"><div class="stat-label">Over {{ data.summary.overLine }} goals</div><div class="stat-value">{{ percent(data.summary.overPct) }}</div></div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-weight: 700;
}
.back:hover {
  color: var(--coral);
}
.note {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 10px 14px;
  color: var(--muted);
  border-bottom: 1px solid var(--border);
  background: var(--violet-soft);
}
.legend {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  margin: 0;
  border-top: 1px solid var(--border);
}
.k {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 3px;
  margin-left: 6px;
}
.k.top {
  background: var(--success);
}
.k.rel {
  background: var(--danger);
}
.strong-link {
  font-weight: 700;
}
.strong-link:hover {
  color: var(--coral);
}
.strong {
  font-weight: 700;
}
.more-link {
  display: block;
  padding: 12px 14px;
  border-top: 1px solid var(--border);
  font-weight: 700;
  font-size: var(--fs-sm);
  color: var(--coral);
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 10px;
}
</style>
