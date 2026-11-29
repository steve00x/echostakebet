<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageHeader from '@/components/ui/PageHeader.vue';
import SegTabs from '@/components/ui/SegTabs.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import BarList from '@/components/charts/BarList.vue';
import TeamCrest from '@/components/sports/TeamCrest.vue';
import { get } from '@/api/client';
import type { PlayerStat } from '@/api/types';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';

interface TeamRow { name: string; slug: string; played: number; goalsFor: number; goalsAgainst: number; cleanSheets: number; winPct: number; possession: number | null; shots: number | null; onTarget: number | null }
interface Leaders { scorers: PlayerStat[]; assists: PlayerStat[]; discipline: PlayerStat[]; teams: TeamRow[] }

const ui = useUi();
const route = useRoute();
const router = useRouter();
const competition = ref((route.query.competition as string) || '');
const tab = ref<'players' | 'teams'>('players');
const sortKey = ref<keyof TeamRow>('goalsFor');

watch(competition, (c) => router.replace({ query: c ? { competition: c } : {} }));
const { data, loading, error } = useAsync(() => get<Leaders>(`/stats/leaders${competition.value ? `?competition=${competition.value}` : ''}`), { deps: [competition] });

const footballComps = computed(() => ui.sports.find((s) => s.slug === 'soccer')?.categories.flatMap((c) => c.competitions) ?? []);
const sortedTeams = computed(() => {
  const k = sortKey.value;
  const asc = k === 'goalsAgainst';
  return [...(data.value?.teams ?? [])].sort((x, y) => ((asc ? 1 : -1) * ((Number(x[k]) || 0) - (Number(y[k]) || 0))) || x.name.localeCompare(y.name));
});
const COLS: { key: keyof TeamRow; label: string; fmt?: (v: number) => string }[] = [
  { key: 'played', label: 'P' },
  { key: 'winPct', label: 'Win %', fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'goalsFor', label: 'GF/g' },
  { key: 'goalsAgainst', label: 'GA/g' },
  { key: 'cleanSheets', label: 'CS' },
  { key: 'possession', label: 'Poss %' },
  { key: 'shots', label: 'Shots/g' },
  { key: 'onTarget', label: 'On tgt/g' },
];
</script>

<template>
  <div class="page">
    <PageHeader eyebrow="Analytics" title="Football statistics" icon="chart" subtitle="Leaderboards for players and teams, updated as matches finish.">
      <template #actions>
        <select v-model="competition" class="input sel" aria-label="Competition">
          <option value="">All football competitions</option>
          <option v-for="c in footballComps" :key="c.slug" :value="c.slug">{{ c.name }}</option>
        </select>
      </template>
    </PageHeader>

    <SegTabs v-model="tab" label="Statistics" :options="[{ value: 'players', label: 'Players', icon: 'users' }, { value: 'teams', label: 'Teams', icon: 'table' }]" />

    <SkeletonBlock v-if="loading" :rows="6" :height="40" />
    <div v-else-if="error" class="card"><EmptyState icon="chart" title="Couldn't load statistics" :text="error" /></div>
    <template v-else-if="data && tab === 'players'">
      <div class="grid">
        <section class="card card-pad rise">
          <h2 class="sec">Top scorers</h2>
          <BarList title="Top scorers by goals" :items="data.scorers.map((p) => ({ label: `${p.name} · ${p.team}`, value: p.goals }))" :format="(v) => `${v} goals`" />
        </section>
        <section class="card rise" style="--i: 1">
          <h2 class="sec pad">Assists</h2>
          <EmptyState v-if="!data.assists.length" compact icon="users" title="No assists yet" />
          <RouterLink v-for="(p, i) in data.assists" :key="p.id" :to="`/centre/player/${p.id}`" class="lr">
            <span class="rank num">{{ i + 1 }}</span>
            <TeamCrest :name="p.team" :size="22" />
            <span class="who"><strong>{{ p.name }}</strong><span class="muted small">{{ p.team }}</span></span>
            <span class="val num">{{ p.assists }}</span>
          </RouterLink>
        </section>
        <section class="card rise" style="--i: 2">
          <h2 class="sec pad">Discipline</h2>
          <EmptyState v-if="!data.discipline.length" compact icon="card" title="No cards yet" />
          <RouterLink v-for="(p, i) in data.discipline" :key="p.id" :to="`/centre/player/${p.id}`" class="lr">
            <span class="rank num">{{ i + 1 }}</span>
            <TeamCrest :name="p.team" :size="22" />
            <span class="who"><strong>{{ p.name }}</strong><span class="muted small">{{ p.team }}</span></span>
            <span class="val num"><span class="cy">{{ p.yellow }}</span><span v-if="p.red" class="cr">{{ p.red }}</span></span>
          </RouterLink>
        </section>
      </div>
    </template>
    <section v-else-if="data" class="card rise">
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Team</th>
              <th v-for="c in COLS" :key="c.key" class="r">
                <button class="sort" :class="{ on: sortKey === c.key }" :aria-sort="sortKey === c.key ? (c.key === 'goalsAgainst' ? 'ascending' : 'descending') : 'none'" @click="sortKey = c.key">{{ c.label }}</button>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="t in sortedTeams" :key="t.slug">
              <td><RouterLink :to="`/centre/team/${t.slug}`" class="tm"><TeamCrest :name="t.name" :size="20" /> {{ t.name }}</RouterLink></td>
              <td v-for="c in COLS" :key="c.key" class="r num" :class="{ hl: sortKey === c.key }">{{ t[c.key] == null ? '–' : c.fmt ? c.fmt(t[c.key] as number) : t[c.key] }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sel {
  width: auto;
  min-height: 40px;
  border-radius: var(--pill);
}
.grid {
  display: grid;
  grid-template-columns: 1.3fr 1fr 1fr;
  gap: 12px;
  align-items: start;
}
.sec {
  font-size: var(--fs-md);
  margin-bottom: 14px;
}
.sec.pad {
  padding: 16px 16px 0;
  margin-bottom: 8px;
}
.lr {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 16px;
  border-top: 1px solid var(--border);
}
.lr:hover {
  background: var(--surface-2);
}
.rank {
  width: 18px;
  color: var(--faint);
  font-weight: 700;
}
.who {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.who strong {
  font-size: var(--fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.val {
  font-weight: 700;
  display: flex;
  gap: 4px;
}
.cy,
.cr {
  min-width: 20px;
  padding: 0 4px;
  border-radius: 3px;
  text-align: center;
  font-size: 12px;
}
.cy {
  background: #f7c948;
  color: #3a2a00;
}
.cr {
  background: var(--danger);
  color: #fff;
}
.sort {
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  text-transform: inherit;
  letter-spacing: inherit;
  font-weight: inherit;
  cursor: pointer;
}
.sort.on {
  color: var(--coral);
}
.hl {
  background: color-mix(in srgb, var(--coral) 6%, transparent);
  font-weight: 700;
}
.tm {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
}
.tm:hover {
  color: var(--coral);
}
@media (max-width: 1100px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
