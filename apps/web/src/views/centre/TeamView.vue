<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import PageHeader from '@/components/ui/PageHeader.vue';
import SegTabs from '@/components/ui/SegTabs.vue';
import ScoreRow from '@/components/ui/ScoreRow.vue';
import FormPills from '@/components/ui/FormPills.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import FavoriteButton from '@/components/ui/FavoriteButton.vue';
import TeamCrest from '@/components/sports/TeamCrest.vue';
import AppIcon from '@/components/AppIcon.vue';
import { get } from '@/api/client';
import type { FormEntry, MatchDTO, PlayerStat, TeamSeason } from '@/api/types';
import { useAsync } from '@/composables/useAsync';
import { percent } from '@/utils/format';

interface TeamData {
  team: { id: number; name: string; slug: string; sport: string; sportName: string; competition: { slug: string; name: string; category: string } };
  position: number | null;
  tableSize: number;
  season: TeamSeason;
  form: FormEntry[];
  upcoming: MatchDTO[];
  recent: MatchDTO[];
  squad: PlayerStat[];
}

const route = useRoute();
const slug = computed(() => route.params.slug as string);
const tab = ref<'overview' | 'squad'>('overview');
const { data, loading, error } = useAsync(() => get<TeamData>(`/teams/${slug.value}`), { deps: [slug], refreshMs: 30_000 });
const isFootball = computed(() => data.value?.team.sport === 'soccer');
const POS = { GK: 'Goalkeepers', DF: 'Defenders', MF: 'Midfielders', FW: 'Forwards' } as const;
const squadGroups = computed(() =>
  (['GK', 'DF', 'MF', 'FW'] as const).map((p) => ({ label: POS[p], players: (data.value?.squad ?? []).filter((x) => x.position === p) })),
);
</script>

<template>
  <div class="page">
    <RouterLink to="/centre" class="back small"><AppIcon name="chevron-left" :size="16" /> Sports Centre</RouterLink>
    <SkeletonBlock v-if="loading && !data" :rows="6" :height="56" />
    <div v-else-if="error" class="card"><EmptyState icon="users" title="Team not found" :text="error" /></div>
    <template v-else-if="data">
      <section class="hero card rise">
        <TeamCrest :name="data.team.name" :size="76" />
        <div class="hero-txt">
          <PageHeader :eyebrow="`${data.team.sportName} · ${data.team.competition.category}`" :title="data.team.name">
            <template #subtitle>
              <RouterLink :to="`/centre/league/${data.team.competition.slug}`" class="comp-link">{{ data.team.competition.name }}</RouterLink>
              <template v-if="data.position"> · <strong>{{ data.position }}</strong> of {{ data.tableSize }}</template>
            </template>
            <template #actions>
              <FavoriteButton kind="team" :id="data.team.id" :label="data.team.name" />
              <RouterLink :to="`/centre/compare?a=${data.team.slug}`" class="btn btn-ghost btn-sm"><AppIcon name="compare" :size="16" /> Compare</RouterLink>
            </template>
          </PageHeader>
          <div class="form-row"><span class="muted small">Form</span><FormPills :form="data.form" /></div>
        </div>
      </section>

      <SegTabs v-if="isFootball" v-model="tab" label="Team sections" :options="[{ value: 'overview', label: 'Overview', icon: 'chart' }, { value: 'squad', label: 'Squad & players', icon: 'users' }]" />

      <template v-if="tab === 'overview'">
        <section class="tiles">
          <div class="stat rise" style="--i: 0"><div class="stat-label">Played</div><div class="stat-value">{{ data.season.played }}</div><div class="stat-sub">{{ data.season.won }}W · {{ data.season.drawn }}D · {{ data.season.lost }}L</div></div>
          <div class="stat rise" style="--i: 1"><div class="stat-label">Win rate</div><div class="stat-value">{{ percent(data.season.winPct) }}</div></div>
          <div class="stat rise" style="--i: 2"><div class="stat-label">{{ isFootball ? 'Goals' : 'Points' }} for / game</div><div class="stat-value">{{ data.season.goalsFor }}</div><div class="stat-sub">{{ data.season.gf }} total</div></div>
          <div class="stat rise" style="--i: 3"><div class="stat-label">Against / game</div><div class="stat-value">{{ data.season.goalsAgainst }}</div><div class="stat-sub">{{ data.season.ga }} total</div></div>
          <template v-if="data.season.football">
            <div class="stat rise" style="--i: 4"><div class="stat-label">Possession</div><div class="stat-value">{{ data.season.football.possession }}%</div></div>
            <div class="stat rise" style="--i: 5"><div class="stat-label">Shots / game</div><div class="stat-value">{{ data.season.football.shots }}</div><div class="stat-sub">{{ data.season.football.onTarget }} on target</div></div>
            <div class="stat rise" style="--i: 6"><div class="stat-label">Clean sheets</div><div class="stat-value">{{ data.season.cleanSheets }}</div></div>
            <div class="stat rise" style="--i: 7"><div class="stat-label">Cards</div><div class="stat-value">{{ data.season.football.yellow }}<span class="muted small"> Y</span> {{ data.season.football.red }}<span class="muted small"> R</span></div></div>
          </template>
        </section>

        <div class="two">
          <section class="card">
            <h2 class="sec">Next fixtures</h2>
            <ScoreRow v-for="m in data.upcoming" :key="m.id" :match="m" />
            <EmptyState v-if="!data.upcoming.length" compact icon="calendar" title="No fixtures scheduled" />
          </section>
          <section class="card">
            <h2 class="sec">Recent results</h2>
            <ScoreRow v-for="m in data.recent" :key="m.id" :match="m" />
            <EmptyState v-if="!data.recent.length" compact icon="check-circle" title="No results yet" />
          </section>
        </div>
      </template>

      <template v-else>
        <section v-for="g in squadGroups" :key="g.label" class="card rise">
          <h2 class="sec">{{ g.label }}</h2>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>#</th><th>Player</th><th class="r">Apps</th><th class="r">Goals</th><th class="r">Assists</th><th class="r">Cards</th></tr></thead>
              <tbody>
                <tr v-for="p in g.players" :key="p.id">
                  <td class="num muted">{{ p.number }}</td>
                  <td><RouterLink :to="`/centre/player/${p.id}`" class="pl">{{ p.name }}</RouterLink></td>
                  <td class="r num">{{ p.apps }}</td>
                  <td class="r num" :class="{ strong: p.goals }">{{ p.goals }}</td>
                  <td class="r num">{{ p.assists }}</td>
                  <td class="r num"><span v-if="p.yellow" class="cy">{{ p.yellow }}</span> <span v-if="p.red" class="cr">{{ p.red }}</span><span v-if="!p.yellow && !p.red" class="muted">–</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>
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
.hero {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 22px;
  background:
    radial-gradient(70% 140% at 100% 0%, var(--coral-soft), transparent 60%),
    var(--surface);
}
.hero-txt {
  flex: 1;
  min-width: 0;
}
.comp-link {
  color: var(--coral);
  font-weight: 700;
}
.form-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
}
.tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.sec {
  font-size: var(--fs-md);
  padding: 14px 14px 10px;
}
.pl {
  font-weight: 700;
}
.pl:hover {
  color: var(--coral);
}
.strong {
  font-weight: 800;
  color: var(--coral);
}
.cy,
.cr {
  display: inline-block;
  min-width: 18px;
  padding: 0 4px;
  border-radius: 3px;
  text-align: center;
  font-size: 11px;
  font-weight: 700;
}
.cy {
  background: #f7c948;
  color: #3a2a00;
}
.cr {
  background: var(--danger);
  color: #fff;
}
@media (max-width: 900px) {
  .tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .two {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 560px) {
  .hero {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
