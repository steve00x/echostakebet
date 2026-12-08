<script setup lang="ts">
import { computed } from 'vue';
import OddsButton from './OddsButton.vue';
import TeamCrest from './TeamCrest.vue';
import { useLive } from '@/stores/live';
import { useBetslip } from '@/stores/betslip';
import type { MatchDTO, OutcomeDTO } from '@/api/types';
import { kickoff } from '@/utils/format';

const props = withDefaults(defineProps<{ match: MatchDTO; showLeague?: boolean }>(), { showLeague: false });
const live = useLive();
const slip = useBetslip();

const m = computed(() => live.match(props.match));
const outcomes = computed(() => (props.match.mainMarket?.outcomes ?? []).map((o) => live.outcome(o)));
const when = computed(() => kickoff(props.match.startTime).split(' '));
// '+N more': every other open selection on the match (falls back to market count).
const extra = computed(() => props.match.selectionCount != null ? Math.max(0, props.match.selectionCount - outcomes.value.length) : Math.max(0, props.match.marketCount - 1));
const progress = computed(() => Math.min(100, (m.value.minute / props.match.duration) * 100));

function select(o: OutcomeDTO) {
  slip.toggle({
    outcomeId: o.id,
    matchId: props.match.id,
    home: props.match.home,
    away: props.match.away,
    market: props.match.mainMarket?.name ?? '',
    pick: o.label,
    odds: o.odds,
    startTime: props.match.startTime,
  });
}
</script>

<template>
  <article class="row" :class="{ finished: m.status === 'finished', live: m.status === 'live' }">
    <RouterLink :to="`/m/${match.id}`" class="clock" :aria-label="`${match.home} v ${match.away} details`">
      <template v-if="m.status === 'live'">
        <span class="live-tag"><span class="pulse" />{{ match.real ? 'LIVE' : `${m.minute}'` }}</span>
        <span class="bar"><span :style="{ width: progress + '%' }" /></span>
      </template>
      <template v-else-if="m.status === 'finished'">
        <span class="ft">{{ match.voided ? 'VOID' : 'FT' }}</span>
      </template>
      <template v-else>
        <span class="day">{{ when.slice(0, -1).join(' ') }}</span>
        <span class="time num">{{ when.at(-1) }}</span>
      </template>
    </RouterLink>

    <RouterLink :to="`/m/${match.id}`" class="teams">
      <span v-if="showLeague" class="league">{{ match.competition.name }}</span>
      <span class="team"><TeamCrest :name="match.home" :size="22" /><span class="nm">{{ match.home }}</span><b v-if="m.status !== 'upcoming' && !(match.noLiveScore && m.status === 'live')" class="num sc">{{ m.homeScore }}</b></span>
      <span class="team"><TeamCrest :name="match.away" :size="22" /><span class="nm">{{ match.away }}</span><b v-if="m.status !== 'upcoming' && !(match.noLiveScore && m.status === 'live')" class="num sc">{{ m.awayScore }}</b></span>
    </RouterLink>

    <div class="markets" :class="`n${outcomes.length}`">
      <OddsButton
        v-for="o in outcomes"
        :key="o.id"
        :odds="o.odds"
        :status="m.status === 'finished' || m.suspended ? 'suspended' : o.status"
        :selected="slip.isSelected(o.id)"
        :label="o.label"
        @select="select(o)"
      />
    </div>
    <RouterLink :to="`/m/${match.id}`" class="more" :aria-label="$t('{n} more selections', { n: extra })">
      <span class="num">+{{ extra }}</span>
      <span class="mlbl">{{ $t('more') }}</span>
    </RouterLink>
  </article>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: 62px minmax(0, 1fr) minmax(200px, 290px) 52px;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
  transition: background 0.15s;
}
.row:hover {
  background: color-mix(in srgb, var(--surface-2) 55%, transparent);
}
.row.finished {
  opacity: 0.55;
}
.clock {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: var(--fs-xs);
  color: var(--muted);
  font-weight: 700;
}
.time {
  font-size: 15px;
  color: var(--text);
}
.ft {
  font-family: var(--display);
  font-weight: 700;
  color: var(--muted);
}
.bar {
  display: block;
  height: 3px;
  width: 44px;
  border-radius: 3px;
  background: var(--surface-3);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--violet);
  transition: width 1s linear;
}
.teams {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.league {
  font-size: var(--fs-xs);
  color: var(--faint);
  font-weight: 700;
}
.team {
  display: flex;
  align-items: center;
  gap: 9px;
  font-weight: 700;
  font-size: 14px;
  min-width: 0;
}
.nm {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sc {
  font-size: 16px;
  color: var(--text);
}
.live .sc {
  color: var(--violet);
}
.markets {
  display: grid;
  gap: 6px;
}
.markets.n3 {
  grid-template-columns: repeat(3, 1fr);
}
.markets.n2 {
  grid-template-columns: repeat(2, 1fr);
}
.more {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  line-height: 1.1;
  height: 42px;
  border-radius: var(--r);
  font-size: var(--fs-sm);
  font-weight: 700;
  color: var(--muted);
  border: 1px dashed var(--border);
}
.mlbl {
  font-size: 10px;
  font-weight: 600;
}
.more:hover {
  color: var(--coral);
  border-color: var(--coral);
}

@media (max-width: 640px) {
  .row {
    grid-template-columns: 52px minmax(0, 1fr) 52px;
    grid-template-areas: 'clock teams more' 'markets markets markets';
    row-gap: 10px;
    padding: 12px;
  }
  .clock {
    grid-area: clock;
  }
  .teams {
    grid-area: teams;
  }
  .markets {
    grid-area: markets;
  }
  .more {
    grid-area: more;
    height: 36px;
  }
}
</style>
