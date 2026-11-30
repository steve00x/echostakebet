<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import TeamCrest from '../sports/TeamCrest.vue';
import OddsButton from '../sports/OddsButton.vue';
import { get } from '@/api/client';
import type { MatchDTO, OutcomeDTO } from '@/api/types';
import { useLive } from '@/stores/live';
import { useBetslip } from '@/stores/betslip';
import { kickoff } from '@/utils/format';

const live = useLive();
const slip = useBetslip();
const matches = ref<MatchDTO[] | null>(null);
const mode = ref<'live' | 'soon'>('live');

async function load() {
  try {
    let r = await get<{ matches: MatchDTO[] }>('/matches?tab=live&limit=10');
    mode.value = 'live';
    if (!r.matches.length) {
      r = await get<{ matches: MatchDTO[] }>('/matches?tab=upcoming&limit=8');
      mode.value = 'soon';
    }
    matches.value = r.matches;
  } catch {
    matches.value = [];
  }
}

function select(m: MatchDTO, o: OutcomeDTO) {
  slip.toggle({ outcomeId: o.id, matchId: m.id, home: m.home, away: m.away, market: m.mainMarket?.name ?? '', pick: o.label, odds: o.odds, startTime: m.startTime });
}

let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  timer = setInterval(load, 20_000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <section class="spot">
    <div class="section-head">
      <h2><span class="pulse" /> {{ mode === 'live' ? $t('Live pulse') : $t('Kicking off soon') }}</h2>
      <RouterLink to="/live" class="section-link">{{ $t('All live →') }}</RouterLink>
    </div>
    <div class="track">
      <template v-if="matches === null">
        <div v-for="i in 3" :key="i" class="skeleton card-sk" />
      </template>
      <article v-for="raw in matches ?? []" v-else :key="raw.id" class="spot-card" :class="{ live: live.match(raw).status === 'live' }">
        <RouterLink :to="`/m/${raw.id}`" class="top">
          <span class="comp">{{ raw.competition.name }}</span>
          <span v-if="live.match(raw).status === 'live'" class="live-tag"><span class="pulse" />{{ raw.real ? 'LIVE' : `${live.match(raw).minute}'` }}</span>
          <span v-else class="when small">{{ kickoff(raw.startTime) }}</span>
        </RouterLink>
        <RouterLink :to="`/m/${raw.id}`" class="board">
          <span class="side"><TeamCrest :name="raw.home" :size="40" /><span class="nm">{{ raw.home }}</span></span>
          <span class="score num">
            <template v-if="live.match(raw).status === 'upcoming'">vs</template>
            <template v-else>{{ live.match(raw).homeScore }}<i>:</i>{{ live.match(raw).awayScore }}</template>
          </span>
          <span class="side"><TeamCrest :name="raw.away" :size="40" /><span class="nm">{{ raw.away }}</span></span>
        </RouterLink>
        <div class="odds" :class="`n${raw.mainMarket?.outcomes.length ?? 0}`">
          <OddsButton
            v-for="o in (raw.mainMarket?.outcomes ?? []).map((x) => live.outcome(x))"
            :key="o.id"
            :odds="o.odds"
            :label="o.label"
            :status="live.match(raw).suspended || live.match(raw).status === 'finished' ? 'suspended' : o.status"
            :selected="slip.isSelected(o.id)"
            @select="select(raw, o)"
          />
        </div>
      </article>
      <div v-if="matches && !matches.length" class="card empty" style="flex: 1">{{ $t('No matches right now.') }}</div>
    </div>
  </section>
</template>

<style scoped>
.track {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  padding-bottom: 2px;
}
.track::-webkit-scrollbar {
  display: none;
}
.card-sk {
  flex: 0 0 300px;
  height: 196px;
  border-radius: var(--r-lg);
}
.spot-card {
  flex: 0 0 300px;
  scroll-snap-align: start;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: var(--r-lg);
  background:
    radial-gradient(120% 80% at 50% 0%, var(--surface-2), transparent 70%),
    var(--surface);
  border: 1px solid var(--border);
  transition: border-color 0.2s, transform 0.2s var(--ease);
}
.spot-card:hover {
  transform: translateY(-2px);
}
.spot-card.live {
  border-color: color-mix(in srgb, var(--violet) 40%, var(--border));
  background:
    radial-gradient(120% 80% at 50% 0%, var(--violet-soft), transparent 70%),
    var(--surface);
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.comp {
  font-size: var(--fs-xs);
  font-weight: 800;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.when {
  color: var(--muted);
  white-space: nowrap;
}
.board {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 8px;
}
.side {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.nm {
  font-weight: 700;
  font-size: var(--fs-sm);
  text-align: center;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.score {
  font-size: 28px;
  font-weight: 700;
}
.score i {
  font-style: normal;
  color: var(--faint);
  margin: 0 4px;
}
.live .score {
  color: var(--violet);
}
.odds {
  display: grid;
  gap: 6px;
}
.odds.n3 {
  grid-template-columns: repeat(3, 1fr);
}
.odds.n2 {
  grid-template-columns: repeat(2, 1fr);
}
.odds :deep(.odds) {
  min-height: 38px;
  padding: 0 9px;
}
@media (max-width: 560px) {
  .spot-card,
  .card-sk {
    flex-basis: 84%;
  }
}
</style>
