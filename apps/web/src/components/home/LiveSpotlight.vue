<script setup lang="ts">
import EmptyState from '@/components/ui/EmptyState.vue';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import TeamCrest from '../sports/TeamCrest.vue';
import OddsButton from '../sports/OddsButton.vue';
import { get } from '@/api/client';
import type { MatchDTO, OutcomeDTO } from '@/api/types';
import { useLive } from '@/stores/live';
import { useBetslip } from '@/stores/betslip';
import { kickoff } from '@/utils/format';
import AppIcon from '../AppIcon.vue';
import { t } from '@/i18n';

/** "1st half 34'", "Q3", "P2"... from the minute and the match length. */
function period(m: MatchDTO, minute: number): string {
  if (m.real || !m.duration) return t('Live');
  const parts = m.sport === 'basketball' ? 4 : m.sport === 'ice-hockey' ? 3 : m.sport === 'tennis' ? 0 : 2;
  if (!parts) return t('Live');
  const part = Math.min(parts, Math.floor((Math.max(0, minute - 0.001) / m.duration) * parts) + 1);
  if (parts === 2) return part === 1 ? t('1st half') : t('2nd half');
  return parts === 4 ? `Q${part}` : `P${part}`;
}
const progress = (m: MatchDTO, minute: number) => (m.duration ? Math.max(2, Math.min(100, (minute / m.duration) * 100)) : 0);
const SPORT_ICON: Record<string, string> = { soccer: 'soccer', basketball: 'basketball', tennis: 'tennis', 'ice-hockey': 'ice-hockey', rugby: 'rugby' };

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
          <span class="comp"><AppIcon :name="SPORT_ICON[raw.sport] ?? 'soccer'" :size="14" /> {{ raw.competition.name }}</span>
          <span v-if="live.match(raw).status === 'live'" class="live-tag"><span class="pulse" />{{ $t('LIVE') }}<b v-if="!raw.real" class="num">{{ live.match(raw).minute }}'</b></span>
          <span v-else class="when small">{{ kickoff(raw.startTime) }}</span>
        </RouterLink>
        <RouterLink :to="`/m/${raw.id}`" class="board">
          <span class="side"><span class="crest"><TeamCrest :name="raw.home" :size="44" /></span><span class="nm">{{ raw.home }}</span></span>
          <span class="mid">
            <span class="score num">
              <template v-if="live.match(raw).status === 'upcoming' || (raw.noLiveScore && live.match(raw).status === 'live')"><i class="vs">VS</i></template>
              <template v-else><b :class="{ lead: live.match(raw).homeScore > live.match(raw).awayScore }">{{ live.match(raw).homeScore }}</b><i>–</i><b :class="{ lead: live.match(raw).awayScore > live.match(raw).homeScore }">{{ live.match(raw).awayScore }}</b></template>
            </span>
            <span v-if="live.match(raw).status === 'live'" class="period small">{{ period(raw, live.match(raw).minute) }}</span>
            <span v-else-if="live.match(raw).status === 'finished'" class="period small">{{ $t('Full time') }}</span>
          </span>
          <span class="side"><span class="crest"><TeamCrest :name="raw.away" :size="44" /></span><span class="nm">{{ raw.away }}</span></span>
        </RouterLink>
        <!-- Match clock: how far into the match we are. -->
        <span v-if="live.match(raw).status === 'live' && !raw.real && raw.duration" class="clock" role="progressbar" :aria-valuenow="live.match(raw).minute" aria-valuemin="0" :aria-valuemax="raw.duration" :aria-label="$t('Match time')">
          <span :style="{ width: `${progress(raw, live.match(raw).minute)}%` }" />
        </span>
        <div class="mk small">
          <span class="mk-name">{{ raw.mainMarket?.name ?? $t('Match result') }}</span>
          <span v-if="live.match(raw).suspended" class="susp">{{ $t('Suspended') }}</span>
        </div>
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
        <RouterLink :to="`/m/${raw.id}`" class="foot small">
          <span v-if="raw.hasStream" class="tv"><AppIcon name="live" :size="13" /> {{ $t('Watch') }}</span>
          <span class="more">{{ $t('+{n} markets', { n: Math.max(0, raw.marketCount - 1) }) }} <AppIcon name="chevron-right" :size="13" /></span>
        </RouterLink>
      </article>
      <div v-if="matches && !matches.length" class="card" style="flex: 1">
        <EmptyState compact icon="live" :title="$t('No live matches right now')" :text="$t('See what kicks off next.')">
          <RouterLink to="/sports" class="btn btn-ghost btn-sm">{{ $t('Upcoming matches') }}</RouterLink>
        </EmptyState>
      </div>
    </div>
  </section>
</template>

<style scoped>
.track {
  display: flex;
  gap: 14px;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  padding: 4px 2px 8px;
}
.track::-webkit-scrollbar {
  display: none;
}
.card-sk {
  flex: 0 0 312px;
  height: 250px;
  border-radius: var(--r-lg);
}
/* A premium live card: deep emerald, gold hairline, the score up front. */
.spot-card {
  flex: 0 0 312px;
  scroll-snap-align: start;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 14px 10px;
  border-radius: var(--r-lg);
  background: radial-gradient(130% 70% at 50% 0%, rgba(20, 160, 107, 0.16), transparent 65%), linear-gradient(180deg, #0f1814, #0a100d);
  border: 1px solid rgba(214, 180, 106, 0.2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04), 0 12px 28px rgba(0, 0, 0, 0.4);
  transition: border-color 0.25s, transform 0.25s var(--ease), box-shadow 0.25s;
}
.spot-card:hover {
  transform: translateY(-3px);
  border-color: rgba(214, 180, 106, 0.45);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 18px 34px rgba(0, 0, 0, 0.5);
}
.spot-card.live {
  border-color: rgba(57, 221, 160, 0.32);
  background: radial-gradient(130% 70% at 50% 0%, rgba(57, 221, 160, 0.18), transparent 65%), linear-gradient(180deg, #0f1a15, #0a100d);
}
:root[data-theme='light'] .spot-card {
  background: var(--surface);
  border-color: var(--border);
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  color: inherit;
  text-decoration: none;
}
.comp {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.03em;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.when {
  color: #e6c987;
  font-weight: 700;
  white-space: nowrap;
}
.live-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: var(--pill);
  background: rgba(255, 90, 110, 0.14);
  border: 1px solid rgba(255, 90, 110, 0.4);
  color: #ff8a98;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.06em;
  white-space: nowrap;
}
.section-head h2 .pulse {
  display: inline-block;
  margin-right: 4px;
  vertical-align: middle;
}
.live-tag b {
  color: #fff;
  letter-spacing: 0;
}
.section-head h2 .pulse,
.live-tag .pulse {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ff5a6e;
  box-shadow: 0 0 0 0 rgba(255, 90, 110, 0.6);
  animation: lp-pulse 1.4s ease-out infinite;
}
.board {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 8px;
  color: inherit;
  text-decoration: none;
}
.side {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.crest {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: radial-gradient(circle at 50% 35%, rgba(255, 255, 255, 0.08), rgba(0, 0, 0, 0.25));
  border: 1px solid rgba(214, 180, 106, 0.22);
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
}
.nm {
  font-weight: 800;
  font-size: var(--fs-sm);
  text-align: center;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mid {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.score {
  display: inline-flex;
  align-items: center;
  font-family: var(--display);
  font-size: 34px;
  font-weight: 800;
  line-height: 1;
  color: #fff;
}
.score b {
  min-width: 22px;
  text-align: center;
}
.score b.lead {
  color: #e6c987;
}
.score i {
  font-style: normal;
  color: rgba(214, 180, 106, 0.6);
  margin: 0 6px;
  font-size: 26px;
}
.score .vs {
  margin: 0;
  font-size: 16px;
  letter-spacing: 0.15em;
  color: var(--muted);
}
.period {
  color: #39dda0;
  font-weight: 800;
  white-space: nowrap;
}
.clock {
  display: block;
  height: 4px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.clock span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: linear-gradient(90deg, #39dda0, #d6b46a);
  transition: width 1s var(--ease);
}
.mk {
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: var(--muted);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-size: 10.5px;
}
.susp {
  color: var(--warn);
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
  min-height: 42px;
  padding: 0 10px;
  border-radius: 12px;
}
.foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  color: var(--muted);
  text-decoration: none;
  font-weight: 700;
}
.tv {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #39dda0;
}
.more {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  color: #e6c987;
}
@keyframes lp-pulse {
  70% {
    box-shadow: 0 0 0 7px rgba(255, 90, 110, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(255, 90, 110, 0);
  }
}
@media (max-width: 560px) {
  .spot-card,
  .card-sk {
    flex-basis: 86%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .section-head h2 .pulse,
  .live-tag .pulse {
    animation: none;
  }
  .clock span {
    transition: none;
  }
}
</style>
