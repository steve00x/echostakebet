<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import PageHeader from '@/components/ui/PageHeader.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import TeamCrest from '@/components/sports/TeamCrest.vue';
import AppIcon from '@/components/AppIcon.vue';
import { get } from '@/api/client';
import type { PlayerStat } from '@/api/types';
import { useAsync } from '@/composables/useAsync';
import { dateTime } from '@/utils/format';

interface PlayerData {
  player: PlayerStat & { starter: boolean };
  events: { matchId: number; minute: number; type: 'goal' | 'assist' | 'yellow' | 'red'; home: string; away: string; homeScore: number; awayScore: number; date: number }[];
}

const route = useRoute();
const id = computed(() => Number(route.params.id));
const { data, loading, error } = useAsync(() => get<PlayerData>(`/players/${id.value}`), { deps: [id] });
const POS = { GK: 'Goalkeeper', DF: 'Defender', MF: 'Midfielder', FW: 'Forward' } as Record<string, string>;
const LABEL = { goal: 'Goal', assist: 'Assist', yellow: 'Yellow card', red: 'Red card' };
const ratio = computed(() => (data.value && data.value.player.apps ? (data.value.player.goals / data.value.player.apps).toFixed(2) : '0.00'));
</script>

<template>
  <div class="page">
    <SkeletonBlock v-if="loading" :rows="5" :height="56" />
    <div v-else-if="error || !data" class="card"><EmptyState icon="user" title="Player not found" :text="error ?? ''" /></div>
    <template v-else>
      <RouterLink :to="`/centre/team/${data.player.teamSlug}`" class="back small"><AppIcon name="chevron-left" :size="16" /> {{ data.player.team }}</RouterLink>
      <section class="hero card rise">
        <span class="shirt num">{{ data.player.number }}</span>
        <PageHeader :eyebrow="`${POS[data.player.position]} · ${data.player.starter ? 'First team' : 'Squad'}`" :title="data.player.name">
          <template #subtitle>
            <RouterLink :to="`/centre/team/${data.player.teamSlug}`" class="team-link"><TeamCrest :name="data.player.team" :size="18" /> {{ data.player.team }}</RouterLink>
          </template>
        </PageHeader>
      </section>
      <section class="tiles">
        <div class="stat rise"><div class="stat-label">Appearances</div><div class="stat-value">{{ data.player.apps }}</div></div>
        <div class="stat rise" style="--i: 1"><div class="stat-label">Goals</div><div class="stat-value">{{ data.player.goals }}</div><div class="stat-sub">{{ ratio }} per game</div></div>
        <div class="stat rise" style="--i: 2"><div class="stat-label">Assists</div><div class="stat-value">{{ data.player.assists }}</div></div>
        <div class="stat rise" style="--i: 3"><div class="stat-label">Cards</div><div class="stat-value">{{ data.player.yellow }}<span class="muted small"> Y</span> {{ data.player.red }}<span class="muted small"> R</span></div></div>
      </section>
      <section class="card">
        <h2 class="sec">Match contributions</h2>
        <EmptyState v-if="!data.events.length" compact icon="soccer" title="No goals, assists or cards yet" />
        <RouterLink v-for="(e, i) in data.events" :key="i" :to="`/m/${e.matchId}`" class="ev">
          <span class="badge-type" :class="e.type">{{ LABEL[e.type] }}</span>
          <span class="m"><strong>{{ e.home }} {{ e.homeScore }}-{{ e.awayScore }} {{ e.away }}</strong><span class="muted small">{{ dateTime(e.date) }}</span></span>
          <span class="num min">{{ e.minute }}'</span>
        </RouterLink>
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
.hero {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 22px;
  background:
    radial-gradient(70% 140% at 100% 0%, var(--violet-soft), transparent 60%),
    var(--surface);
}
.shirt {
  display: grid;
  place-items: center;
  width: 68px;
  height: 68px;
  flex: none;
  border-radius: 20px;
  font-size: 30px;
  font-weight: 700;
  color: #fff;
  background: linear-gradient(140deg, #9b7bff, #5b3fd1);
}
.team-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  color: var(--coral);
}
.tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.sec {
  font-size: var(--fs-md);
  padding: 14px;
}
.ev {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
}
.ev:hover {
  background: var(--surface-2);
}
.m {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.m strong {
  font-size: var(--fs-sm);
}
.min {
  font-weight: 700;
  color: var(--muted);
}
.badge-type {
  flex: none;
  width: 92px;
  text-align: center;
  padding: 3px 8px;
  border-radius: var(--pill);
  font-size: var(--fs-xs);
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.goal {
  background: var(--coral-soft);
  color: var(--coral);
}
.assist {
  background: var(--violet-soft);
  color: var(--violet);
}
.yellow {
  background: color-mix(in srgb, #f7c948 22%, transparent);
  color: #c99a12;
}
.red {
  background: color-mix(in srgb, var(--danger) 16%, transparent);
  color: var(--danger);
}
@media (max-width: 700px) {
  .tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
