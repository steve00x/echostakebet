<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageHeader from '@/components/ui/PageHeader.vue';
import StatCompare from '@/components/ui/StatCompare.vue';
import FormPills from '@/components/ui/FormPills.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import TeamCrest from '@/components/sports/TeamCrest.vue';
import { get } from '@/api/client';
import type { FormEntry, H2H, TeamSeason } from '@/api/types';
import { useUi } from '@/stores/ui';
import { dateTime } from '@/utils/format';

interface Side { team: { name: string; slug: string; competition: string; sport: string }; season: TeamSeason; form: FormEntry[] }
interface CompareData { a: Side; b: Side; h2h: H2H }

const ui = useUi();
const route = useRoute();
const router = useRouter();
const sport = ref<string>('soccer');
const teams = ref<{ slug: string; name: string; sport: string; competition: string }[]>([]);
const a = ref((route.query.a as string) || '');
const b = ref((route.query.b as string) || '');
const data = ref<CompareData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);

async function loadTeams() {
  teams.value = (await get<{ teams: typeof teams.value }>(`/teams?sport=${sport.value}`)).teams;
}

// If a team was preselected via the URL, adopt its sport first (without
// letting the sport watcher clear the preselection).
let initialising = true;
(async () => {
  try {
    if (a.value) {
      const all = (await get<{ teams: typeof teams.value }>('/teams')).teams;
      sport.value = all.find((t) => t.slug === a.value)?.sport ?? 'soccer';
    }
    await loadTeams();
  } finally {
    initialising = false;
  }
})();

watch(sport, async () => {
  if (initialising) return;
  a.value = '';
  b.value = '';
  data.value = null;
  await loadTeams();
});

watch([a, b], async () => {
  router.replace({ query: { ...(a.value ? { a: a.value } : {}), ...(b.value ? { b: b.value } : {}) } });
  if (!a.value || !b.value || a.value === b.value) {
    data.value = null;
    return;
  }
  loading.value = true;
  error.value = null;
  try {
    data.value = await get<CompareData>(`/teams/compare?a=${a.value}&b=${b.value}`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Comparison failed';
  } finally {
    loading.value = false;
  }
}, { immediate: true });

const rows = computed(() => {
  if (!data.value) return [];
  const A = data.value.a.season;
  const B = data.value.b.season;
  const base = [
    { label: 'Win rate', home: Math.round(A.winPct * 100), away: Math.round(B.winPct * 100), suffix: '%' },
    { label: 'Scored / game', home: A.goalsFor, away: B.goalsFor },
    { label: 'Conceded / game', home: A.goalsAgainst, away: B.goalsAgainst, lowerIsBetter: true },
    { label: 'Clean sheets', home: A.cleanSheets, away: B.cleanSheets },
  ];
  if (A.football && B.football) {
    base.push(
      { label: 'Possession', home: A.football.possession, away: B.football.possession, suffix: '%' },
      { label: 'Shots / game', home: A.football.shots, away: B.football.shots },
      { label: 'On target / game', home: A.football.onTarget, away: B.football.onTarget },
      { label: 'Corners / game', home: A.football.corners, away: B.football.corners },
      { label: 'Fouls / game', home: A.football.fouls, away: B.football.fouls, lowerIsBetter: true },
    );
  }
  return base;
});
</script>

<template>
  <div class="page">
    <PageHeader eyebrow="Analytics" title="Team comparison" icon="compare" subtitle="Season form, attacking and defensive numbers, and head-to-head record." />

    <section class="card card-pad pickers">
      <div class="field">
        <label for="sport">Sport</label>
        <select id="sport" v-model="sport" class="input">
          <option v-for="s in ui.sports" :key="s.slug" :value="s.slug">{{ s.name }}</option>
        </select>
      </div>
      <div class="field">
        <label for="team-a">Team A</label>
        <select id="team-a" v-model="a" class="input">
          <option value="">Choose a team…</option>
          <option v-for="t in teams" :key="t.slug" :value="t.slug" :disabled="t.slug === b">{{ t.name }} · {{ t.competition }}</option>
        </select>
      </div>
      <span class="vs">VS</span>
      <div class="field">
        <label for="team-b">Team B</label>
        <select id="team-b" v-model="b" class="input">
          <option value="">Choose a team…</option>
          <option v-for="t in teams" :key="t.slug" :value="t.slug" :disabled="t.slug === a">{{ t.name }} · {{ t.competition }}</option>
        </select>
      </div>
    </section>

    <SkeletonBlock v-if="loading" :rows="6" :height="34" />
    <div v-else-if="error" class="card"><EmptyState icon="compare" title="Couldn't compare" :text="error" /></div>
    <div v-else-if="!data" class="card"><EmptyState icon="compare" title="Pick two teams" text="Choose two teams from the same sport to compare them side by side." /></div>
    <template v-else>
      <section class="heads">
        <RouterLink v-for="(s, i) in [data.a, data.b]" :key="s.team.slug" :to="`/centre/team/${s.team.slug}`" class="card head rise" :style="{ '--i': i }">
          <TeamCrest :name="s.team.name" :size="54" />
          <strong>{{ s.team.name }}</strong>
          <span class="muted small">{{ s.team.competition }} · {{ s.season.played }} played</span>
          <FormPills :form="s.form" />
        </RouterLink>
      </section>
      <div class="two">
        <section class="card card-pad">
          <h2 class="sec">Season comparison</h2>
          <StatCompare :home-label="data.a.team.name" :away-label="data.b.team.name" :rows="rows" />
        </section>
        <section class="card card-pad">
          <h2 class="sec">Head to head</h2>
          <div class="h2h">
            <div><span class="big num">{{ data.h2h.summary.aWins }}</span><span class="muted small">{{ data.a.team.name }}</span></div>
            <div><span class="big num">{{ data.h2h.summary.draws }}</span><span class="muted small">Draws</span></div>
            <div><span class="big num">{{ data.h2h.summary.bWins }}</span><span class="muted small">{{ data.b.team.name }}</span></div>
          </div>
          <EmptyState v-if="!data.h2h.meetings.length" compact icon="history" title="No previous meetings" />
          <RouterLink v-for="m in data.h2h.meetings" :key="m.matchId" :to="`/m/${m.matchId}`" class="meet">
            <span class="muted small">{{ dateTime(m.date) }}</span>
            <span><strong>{{ m.home }}</strong> <span class="num sc">{{ m.homeScore }}-{{ m.awayScore }}</span> <strong>{{ m.away }}</strong></span>
          </RouterLink>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.pickers {
  display: grid;
  grid-template-columns: 180px 1fr auto 1fr;
  gap: 12px;
  align-items: end;
}
.pickers .field {
  margin: 0;
}
.vs {
  font-family: var(--display);
  font-weight: 700;
  color: var(--faint);
  padding-bottom: 12px;
}
.heads {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 18px;
  text-align: center;
  transition: border-color 0.2s;
}
.head:hover {
  border-color: var(--coral);
}
.head strong {
  font-family: var(--display);
  font-size: var(--fs-lg);
}
.two {
  display: grid;
  grid-template-columns: 1.3fr 1fr;
  gap: 12px;
}
.sec {
  font-size: var(--fs-md);
  margin-bottom: 14px;
}
.h2h {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  text-align: center;
  gap: 8px;
  margin-bottom: 12px;
}
.h2h div {
  display: flex;
  flex-direction: column;
  padding: 10px;
  border-radius: var(--r);
  background: var(--surface-2);
}
.big {
  font-size: 26px;
  font-weight: 700;
}
.meet {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 0;
  border-top: 1px solid var(--border);
  font-size: var(--fs-sm);
}
.meet:hover strong {
  color: var(--coral);
}
.sc {
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--surface-2);
  font-weight: 700;
}
@media (max-width: 900px) {
  .pickers {
    grid-template-columns: 1fr;
  }
  .vs {
    display: none;
  }
  .two {
    grid-template-columns: 1fr;
  }
}
</style>
