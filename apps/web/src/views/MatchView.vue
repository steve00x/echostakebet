<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '@/i18n';
import { useRoute } from 'vue-router';
import OddsButton from '@/components/sports/OddsButton.vue';
import TeamCrest from '@/components/sports/TeamCrest.vue';
import MatchTracker from '@/components/sports/MatchTracker.vue';
import BuilderBar, { type Leg } from '@/components/sports/BuilderBar.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import AppIcon from '@/components/AppIcon.vue';
import SegTabs from '@/components/ui/SegTabs.vue';
import MatchTimeline from '@/components/ui/MatchTimeline.vue';
import StatCompare from '@/components/ui/StatCompare.vue';
import StandingsTable from '@/components/ui/StandingsTable.vue';
import FormPills from '@/components/ui/FormPills.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import FavoriteButton from '@/components/ui/FavoriteButton.vue';
import { get } from '@/api/client';
import type { MarketDTO, MatchCentre, MatchDetailDTO, OutcomeDTO } from '@/api/types';
import { useLive } from '@/stores/live';
import { useBetslip } from '@/stores/betslip';
import { useRecent } from '@/stores/recent';
import { kickoff, dateTime } from '@/utils/format';

type Tab = 'markets' | 'watch' | 'timeline' | 'stats' | 'h2h' | 'lineups' | 'table';

const route = useRoute();
const live = useLive();
const slip = useBetslip();
const recent = useRecent();
const match = ref<MatchDetailDTO | null>(null);
const centre = ref<MatchCentre | null>(null);
const error = ref<string | null>(null);
const tab = ref<Tab>('markets');
type Group = 'all' | 'main' | 'goals' | 'handicap' | 'score' | 'specials';
const group = ref<Group>('all');
const collapsed = ref(new Set<number>());
const toggleMarket = (id: number) => {
  const s = new Set(collapsed.value);
  if (s.has(id)) s.delete(id);
  else s.add(id);
  collapsed.value = s;
};

const id = Number(route.params.id);

// Markets render as soon as the match arrives; the heavier match-centre data
// (timeline, stats, H2H, table) loads alongside without blocking them.
async function load() {
  const first = !match.value;
  const centreReq = get<MatchCentre>(`/matches/${id}/centre`).catch(() => null);
  try {
    const mm = await get<{ match: MatchDetailDTO }>(`/matches/${id}`);
    match.value = mm.match;
    document.title = `${mm.match.home} v ${mm.match.away} · EchoStake`;
    if (first) recent.add({ id, home: mm.match.home, away: mm.match.away, competition: mm.match.competition.name, sport: mm.match.sport, startTime: mm.match.startTime });
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Match not found';
    return;
  }
  const cc = await centreReq;
  if (cc) {
    const firstCentre = !centre.value;
    centre.value = cc;
    if (firstCentre && match.value?.status === 'finished' && tab.value === 'markets') tab.value = cc.timelineSupported ? 'timeline' : 'table';
  }
}

const m = computed(() => (match.value ? live.match(match.value) : null));
const progress = computed(() => (m.value && match.value ? Math.min(100, (m.value.minute / match.value.duration) * 100) : 0));
// Market code -> group shown in the market filter.
const GROUP_OF: Record<string, Exclude<Group, 'all'>> = {
  '1X2': 'main', WIN: 'main', DC: 'main', DNB: 'main',
  OU: 'goals', OUA: 'goals', TOTAL: 'goals', TTH: 'goals', TTA: 'goals', EXG: 'goals', OE: 'goals', BTTS: 'goals', CSH: 'goals', CSA: 'goals',
  AH: 'handicap', AHA: 'handicap', WM: 'handicap',
  CS: 'score',
  RBTTS: 'specials',
};
const groupOf = (code: string) => GROUP_OF[code] ?? 'specials';
const markets = computed(() => (match.value?.markets ?? []).filter((mk) => group.value === 'all' || groupOf(mk.code) === group.value));
const groups = computed(() => {
  const all = match.value?.markets ?? [];
  const pointsWord = match.value?.sport === 'basketball' ? 'Points' : 'Goals';
  const defs: { key: Group; label: string }[] = [
    { key: 'all', label: 'All' }, { key: 'main', label: 'Main' }, { key: 'goals', label: pointsWord },
    { key: 'handicap', label: 'Handicap & margin' }, { key: 'score', label: 'Correct score' }, { key: 'specials', label: 'Specials' },
  ];
  return defs
    .map((d) => ({ ...d, count: d.key === 'all' ? all.length : all.filter((mk) => groupOf(mk.code) === d.key).length }))
    .filter((d) => d.count > 0 || d.key === 'all');
});
const isFootball = computed(() => match.value?.sport === 'soccer');
/** Live 1X2 / match-winner prices, used for the tracker's win-chance bar. */
const winOdds = computed(() => {
  const mk = match.value?.markets.find((x) => x.code === '1X2' || x.code === 'WIN');
  return mk ? mk.outcomes.map((o) => live.outcome(o)) : [];
});
const goals = computed(() => (centre.value?.events ?? []).filter((e) => e.type === 'goal'));

const tabs = computed(() => {
  const c = centre.value;
  return [
    { value: 'markets' as Tab, label: 'Markets', icon: 'ticket', count: match.value?.markets.length ?? null },
    ...(match.value?.hasStream && match.value.status !== 'finished' ? [{ value: 'watch' as Tab, label: 'Watch', icon: 'live', live: match.value.status === 'live' }] : []),
    ...(c?.timelineSupported ? [{ value: 'timeline' as Tab, label: 'Timeline', icon: 'history' }] : []),
    ...(c?.stats ? [{ value: 'stats' as Tab, label: 'Stats', icon: 'chart' }] : []),
    { value: 'h2h' as Tab, label: 'Form & H2H', icon: 'compare' },
    ...(c?.lineups?.home ? [{ value: 'lineups' as Tab, label: 'Line-ups', icon: 'users' }] : []),
    { value: 'table' as Tab, label: 'Table', icon: 'table' },
  ];
});

const statRows = computed(() => {
  const s = centre.value?.stats;
  if (!s) return [];
  return [
    { label: 'Possession', home: s.possession, away: 100 - s.possession, suffix: '%' },
    { label: 'Shots', home: s.shots[0], away: s.shots[1] },
    { label: 'Shots on target', home: s.onTarget[0], away: s.onTarget[1] },
    { label: 'Corners', home: s.corners[0], away: s.corners[1] },
    { label: 'Fouls', home: s.fouls[0], away: s.fouls[1], lowerIsBetter: true },
    { label: 'Yellow cards', home: s.yellow[0], away: s.yellow[1], lowerIsBetter: true },
    { label: 'Red cards', home: s.red[0], away: s.red[1], lowerIsBetter: true },
  ];
});

// ---- Bet builder: same-match selections priced together ----
const auth = useAuth();
const ui = useUi();
const BUILDER_CODES = new Set(['1X2', 'WIN', 'DC', 'OU', 'OUA', 'TOTAL', 'BTTS', 'TTH', 'TTA', 'EXG', 'OE', 'CSH', 'CSA', 'CS', 'WM', 'RBTTS']);
const builderOn = ref(false);
const legs = ref<Leg[]>([]);
const builderAvailable = computed(
  () => !!ui.config.features.builder && !!match.value && ['soccer', 'icehockey'].includes(match.value.sport) && m.value?.status === 'upcoming',
);
const builderOk = (mk: MarketDTO) => BUILDER_CODES.has(mk.code) && !(mk.line != null && ['OU', 'OUA', 'TOTAL', 'TTH', 'TTA'].includes(mk.code) && mk.line % 1 === 0);
function toggleBuilder() {
  builderOn.value = !builderOn.value;
  if (!builderOn.value) legs.value = [];
}
function builderPick(market: MarketDTO, o: OutcomeDTO) {
  if (legs.value.some((l) => l.outcomeId === o.id)) {
    legs.value = legs.value.filter((l) => l.outcomeId !== o.id);
    return;
  }
  if (legs.value.length >= 6 && !legs.value.some((l) => l.marketId === market.id)) {
    ui.toast(t('A bet builder can have up to 6 selections'), 'error');
    return;
  }
  // One pick per market: choosing another outcome in the same market replaces it.
  legs.value = [...legs.value.filter((l) => l.marketId !== market.id), { outcomeId: o.id, marketId: market.id, market: market.name, pick: labelFor(market, o), odds: o.odds }];
}
function onBuilderPlaced() {
  legs.value = [];
  builderOn.value = false;
}

// ---- Watch (provider stream) ----
const streamUrl = ref<string | null>(null);
const streamError = ref<string | null>(null);
watch(tab, async (v) => {
  if (v !== 'watch' || streamUrl.value || !auth.loggedIn) return;
  streamError.value = null;
  try {
    streamUrl.value = (await get<{ url: string }>(`/matches/${id}/stream`)).url;
  } catch (e) {
    streamError.value = e instanceof Error ? e.message : t('The stream is not available right now');
  }
});

function select(market: MarketDTO, o: OutcomeDTO) {
  if (!match.value) return;
  if (builderOn.value) return builderPick(market, o);
  slip.toggle({
    outcomeId: o.id, matchId: match.value.id, home: match.value.home, away: match.value.away,
    market: market.name, pick: o.label, odds: o.odds, startTime: match.value.startTime,
  });
}

const labelFor = (market: MarketDTO, o: OutcomeDTO) => {
  if (!match.value) return o.label;
  const twoWay = market.code === '1X2' || market.code === 'WIN' || market.code === 'DNB';
  if (twoWay && o.code === '1') return match.value.home;
  if (twoWay && o.code === '2') return match.value.away;
  if (o.code === 'X') return 'Draw';
  return o.label;
};

let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  timer = setInterval(load, 12_000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="page">
    <div v-if="error" class="card">
      <EmptyState icon="info" :title="$t('Match not found')" :text="error"><RouterLink to="/" class="btn btn-sm">{{ $t('Back to home') }}</RouterLink></EmptyState>
    </div>
    <template v-else-if="!match || !m">
      <div class="skeleton" style="height: 240px; border-radius: var(--r-lg)" />
      <SkeletonBlock :rows="4" :height="64" />
    </template>
    <template v-else>
      <RouterLink :to="`/centre/league/${match.competition.slug}`" class="back small">
        <AppIcon name="chevron-left" :size="16" /> {{ match.competition.category }} · {{ match.competition.name }}
      </RouterLink>

      <section class="board" :class="{ live: m.status === 'live' }">
        <div class="ripples" aria-hidden="true"><i /><i /><i /></div>
        <div class="state">
          <span v-if="m.status === 'live'" class="live-tag"><span class="pulse" />LIVE{{ match.real ? '' : ` ${m.minute}'` }}</span>
          <span v-else-if="m.status === 'finished'" class="status-pill">{{ match.voided ? $t('Void') : $t('Full time') }}</span>
          <span v-else class="status-pill open" :title="dateTime(match.startTime)">{{ kickoff(match.startTime) }}</span>
          <span v-if="match.noLiveScore && m.status === 'live'" class="status-pill">{{ $t('Score after full time') }}</span>
          <span v-if="m.suspended" class="status-pill suspended">{{ $t('Markets paused') }}</span>
        </div>
        <div class="teams">
          <div class="side">
            <RouterLink :to="match.homeSlug ? `/centre/team/${match.homeSlug}` : ''" class="crest-link"><TeamCrest :name="match.home" :size="64" /></RouterLink>
            <RouterLink :to="match.homeSlug ? `/centre/team/${match.homeSlug}` : ''" class="nm">{{ match.home }}</RouterLink>
            <FavoriteButton v-if="centre?.teams.home" kind="team" :id="centre.teams.home.id" :label="match.home" compact />
          </div>
          <div class="score num" :class="{ dim: m.status === 'upcoming' }">
            <template v-if="m.status === 'upcoming' || (match.noLiveScore && m.status === 'live')">VS</template>
            <template v-else>{{ m.homeScore }}<i>–</i>{{ m.awayScore }}</template>
          </div>
          <div class="side">
            <RouterLink :to="match.awaySlug ? `/centre/team/${match.awaySlug}` : ''" class="crest-link"><TeamCrest :name="match.away" :size="64" /></RouterLink>
            <RouterLink :to="match.awaySlug ? `/centre/team/${match.awaySlug}` : ''" class="nm">{{ match.away }}</RouterLink>
            <FavoriteButton v-if="centre?.teams.away" kind="team" :id="centre.teams.away.id" :label="match.away" compact />
          </div>
        </div>
        <div v-if="goals.length" class="scorers">
          <span>
            <template v-for="g in goals.filter((x) => x.side === 'home')" :key="g.id">{{ g.player ?? $t('Goal') }} {{ g.minute }}'<br /></template>
          </span>
          <AppIcon name="soccer" :size="14" />
          <span>
            <template v-for="g in goals.filter((x) => x.side === 'away')" :key="g.id">{{ g.player ?? $t('Goal') }} {{ g.minute }}'<br /></template>
          </span>
        </div>
        <div v-if="m.status === 'live'" class="timeline">
          <span class="num">0'</span>
          <span class="track"><span :style="{ width: progress + '%' }" /></span>
          <span class="num">{{ match.duration }}'</span>
        </div>
      </section>

      <MatchTracker
        v-if="m.status === 'live' && !match.noLiveScore"
        :sport="match.sport"
        :home="match.home"
        :away="match.away"
        :home-score="m.homeScore"
        :away-score="m.awayScore"
        :minute="m.minute"
        :duration="match.duration"
        :real="!!match.real"
        :events="centre?.events ?? []"
        :stats="centre?.stats ?? null"
        :win-odds="m.suspended ? [] : winOdds"
      />

      <SegTabs v-model="tab" label="Match sections" :options="tabs" />

      <!-- Markets -->
      <template v-if="tab === 'markets'">
        <div v-if="builderAvailable" class="bb-toggle" :class="{ on: builderOn }">
          <span class="bb-text">
            <strong><AppIcon name="layers" :size="16" /> {{ $t('Bet builder') }}</strong>
            <span class="small muted">{{ builderOn ? $t('Tap selections from different markets to combine them.') : $t('Combine selections from this match into one bet.') }}</span>
          </span>
          <span class="switch"><input type="checkbox" :checked="builderOn" :aria-label="$t('Bet builder')" @change="toggleBuilder" /><span /></span>
        </div>
        <div class="seg sub" role="tablist" :aria-label="$t('Market groups')">
          <button v-for="g in groups" :key="g.key" role="tab" class="seg-btn" :class="{ active: group === g.key }" :aria-selected="group === g.key" @click="group = g.key">
            {{ $t(g.label) }} <span class="gcount num">{{ g.count }}</span>
          </button>
        </div>
        <section v-for="(market, i) in markets" :key="market.id" class="market card rise" :class="{ closed: collapsed.has(market.id), 'bb-off': builderOn && !builderOk(market) }" :style="{ '--i': Math.min(i, 12) }">
          <button class="mk-head" :aria-expanded="!collapsed.has(market.id)" @click="toggleMarket(market.id)">
            <h2 class="mk-title">{{ market.name }}</h2>
            <AppIcon name="chevron-down" :size="16" class="chev" />
          </button>
          <div v-show="!collapsed.has(market.id)" class="outcomes" :class="market.outcomes.length <= 3 ? `n${market.outcomes.length}` : 'many'">
            <OddsButton
              v-for="o in market.outcomes.map((x) => live.outcome(x))"
              :key="o.id"
              :odds="o.odds"
              :status="m.status === 'finished' || m.suspended || (builderOn && !builderOk(market)) ? 'suspended' : o.status"
              :selected="builderOn ? legs.some((l) => l.outcomeId === o.id) : slip.isSelected(o.id)"
              :label="labelFor(market, o)"
              @select="select(market, o)"
            />
          </div>
        </section>
        <div v-if="!markets.length" class="card"><EmptyState compact icon="ticket" :title="$t('No markets')" text="Betting markets aren't available for this match." /></div>
        <BuilderBar v-if="builderOn" :legs="legs" @remove="(id) => (legs = legs.filter((l) => l.outcomeId !== id))" @clear="legs = []" @placed="onBuilderPlaced" />
      </template>

      <!-- Watch -->
      <section v-else-if="tab === 'watch'" class="card watch">
        <div v-if="!auth.loggedIn" class="watch-msg">
          <AppIcon name="live" :size="28" />
          <p>{{ $t('Log in to watch this match.') }}</p>
          <RouterLink :to="{ name: 'login', query: { redirect: $route.fullPath } }" class="btn btn-primary btn-sm">{{ $t('Log in') }}</RouterLink>
        </div>
        <div v-else-if="streamError" class="watch-msg">
          <AppIcon name="info" :size="28" />
          <p>{{ streamError }}</p>
          <RouterLink to="/account/deposit" class="btn btn-primary btn-sm">{{ $t('Deposit') }}</RouterLink>
        </div>
        <div v-else-if="!streamUrl" class="skeleton" style="aspect-ratio: 16 / 9" />
        <iframe
          v-else
          :src="streamUrl"
          class="player"
          :title="`${match.home} v ${match.away}`"
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
          allowfullscreen
          referrerpolicy="origin"
          sandbox="allow-scripts allow-same-origin allow-presentation"
        />
      </section>

      <!-- Timeline -->
      <section v-else-if="tab === 'timeline'" class="card card-pad">
        <MatchTimeline v-if="centre && centre.events.length" :events="centre.events" :home="match.home" :away="match.away" />
        <EmptyState v-else compact icon="history" :title="$t('Nothing has happened yet')" text="Goals, cards and key moments appear here once the match starts." />
      </section>

      <!-- Stats -->
      <section v-else-if="tab === 'stats' && centre?.stats" class="card card-pad">
        <StatCompare :home-label="match.home" :away-label="match.away" :rows="statRows" />
      </section>

      <!-- Form & H2H -->
      <template v-else-if="tab === 'h2h' && centre">
        <div class="two">
          <section v-for="side in (['home', 'away'] as const)" :key="side" class="card card-pad">
            <div class="fh"><TeamCrest :name="side === 'home' ? match.home : match.away" :size="26" /><strong>{{ side === 'home' ? match.home : match.away }}</strong></div>
            <FormPills :form="centre.form[side]" />
            <div class="kvs">
              <div class="kv"><span>{{ $t('Played') }}</span><strong>{{ centre.season[side].played }}</strong></div>
              <div class="kv"><span>W-D-L</span><strong>{{ centre.season[side].won }}-{{ centre.season[side].drawn }}-{{ centre.season[side].lost }}</strong></div>
              <div class="kv"><span>{{ $t('Scored / game') }}</span><strong>{{ centre.season[side].goalsFor }}</strong></div>
              <div class="kv"><span>{{ $t('Conceded / game') }}</span><strong>{{ centre.season[side].goalsAgainst }}</strong></div>
            </div>
          </section>
        </div>
        <section class="card card-pad">
          <h2 class="sec">{{ $t('Head to head') }}</h2>
          <div class="h2h">
            <div><span class="big num">{{ centre.h2h.summary.aWins }}</span><span class="muted small">{{ match.home }}</span></div>
            <div><span class="big num">{{ centre.h2h.summary.draws }}</span><span class="muted small">{{ $t('Draws') }}</span></div>
            <div><span class="big num">{{ centre.h2h.summary.bWins }}</span><span class="muted small">{{ match.away }}</span></div>
          </div>
          <EmptyState v-if="!centre.h2h.meetings.length" compact icon="history" :title="$t('First meeting')" text="These teams haven't played each other yet." />
          <RouterLink v-for="h in centre.h2h.meetings" :key="h.matchId" :to="`/m/${h.matchId}`" class="meet">
            <span class="muted small">{{ dateTime(h.date) }} · {{ h.competition }}</span>
            <span><strong>{{ h.home }}</strong> <span class="num sc">{{ h.homeScore }}-{{ h.awayScore }}</span> <strong>{{ h.away }}</strong></span>
          </RouterLink>
        </section>
      </template>

      <!-- Line-ups -->
      <div v-else-if="tab === 'lineups' && centre?.lineups" class="two">
        <section v-for="side in (['home', 'away'] as const)" :key="side" class="card">
          <div class="fh pad"><TeamCrest :name="side === 'home' ? match.home : match.away" :size="26" /><strong>{{ side === 'home' ? match.home : match.away }}</strong><span class="muted small">{{ centre.lineups[side]?.formation }}</span></div>
          <RouterLink v-for="p in centre.lineups[side]?.starters ?? []" :key="p.id" :to="`/centre/player/${p.id}`" class="lp">
            <span class="no num">{{ p.number }}</span><span class="pn">{{ p.name }}</span><span class="pos">{{ p.position }}</span>
          </RouterLink>
          <div class="subs-h">{{ $t('Substitutes') }}</div>
          <RouterLink v-for="p in centre.lineups[side]?.subs ?? []" :key="p.id" :to="`/centre/player/${p.id}`" class="lp sub">
            <span class="no num">{{ p.number }}</span><span class="pn">{{ p.name }}</span><span class="pos">{{ p.position }}</span>
          </RouterLink>
        </section>
      </div>

      <!-- Table -->
      <section v-else-if="tab === 'table' && centre" class="card">
        <StandingsTable :rows="centre.table" :highlight="[match.home, match.away]" :three-way="match.sport === 'soccer' || match.sport === 'ice-hockey'" />
      </section>

      <SkeletonBlock v-else :rows="4" :height="40" />
    </template>
  </div>
</template>

<style scoped>
.bb-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--border);
  transition: border-color 0.2s var(--ease), background 0.2s var(--ease);
}
.bb-toggle.on {
  border-color: color-mix(in srgb, var(--violet) 55%, var(--border));
  background: color-mix(in srgb, var(--violet) 9%, var(--surface));
}
.bb-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bb-text strong {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.market.bb-off {
  opacity: 0.45;
}
.watch {
  overflow: hidden;
}
.player {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  border: 0;
  background: #000;
}
.watch-msg {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 36px 16px;
  text-align: center;
  color: var(--muted);
}
.watch-msg p {
  margin: 0;
  max-width: 420px;
}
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
.board {
  position: relative;
  overflow: hidden;
  padding: 22px 18px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background:
    radial-gradient(80% 120% at 50% 0%, var(--coral-soft), transparent 65%),
    var(--surface);
}
.board.live {
  background:
    radial-gradient(80% 120% at 50% 0%, var(--violet-soft), transparent 65%),
    var(--surface);
}
.ripples {
  position: absolute;
  left: 50%;
  top: 50%;
  pointer-events: none;
}
.ripples i {
  position: absolute;
  width: 120px;
  height: 120px;
  margin: -60px;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--coral) 30%, transparent);
}
.live .ripples i {
  border-color: color-mix(in srgb, var(--violet) 40%, transparent);
  animation: ring 3s ease-out infinite;
}
.ripples i:nth-child(2) {
  width: 220px;
  height: 220px;
  margin: -110px;
  animation-delay: 1s;
}
.ripples i:nth-child(3) {
  width: 320px;
  height: 320px;
  margin: -160px;
  animation-delay: 2s;
}
@keyframes ring {
  0% {
    transform: scale(0.6);
    opacity: 0;
  }
  30% {
    opacity: 1;
  }
  100% {
    transform: scale(1.3);
    opacity: 0;
  }
}
.state {
  position: relative;
  display: flex;
  justify-content: center;
  gap: 8px;
  margin-bottom: 14px;
}
.teams {
  position: relative;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: start;
  gap: 12px;
}
.side {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.crest-link {
  transition: transform 0.2s var(--ease);
}
.crest-link:hover {
  transform: scale(1.05);
}
.nm {
  font-family: var(--display);
  font-weight: 700;
  font-size: var(--fs-lg);
  text-align: center;
}
a.nm:hover {
  color: var(--coral);
}
.score {
  align-self: center;
  font-size: 44px;
  font-weight: 700;
  letter-spacing: -0.03em;
}
.score i {
  font-style: normal;
  color: var(--faint);
  margin: 0 8px;
}
.live .score {
  color: var(--violet);
}
.score.dim {
  font-size: 20px;
  color: var(--faint);
}
.scorers {
  position: relative;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 12px;
  margin-top: 12px;
  font-size: var(--fs-xs);
  color: var(--muted);
}
.scorers > span:first-child {
  text-align: right;
}
.scorers svg {
  color: var(--faint);
  margin-top: 2px;
}
.timeline {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
  font-size: var(--fs-xs);
  color: var(--muted);
}
.track {
  flex: 1;
  height: 4px;
  border-radius: 4px;
  background: var(--surface-3);
  overflow: hidden;
}
.track span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--violet), var(--coral));
  transition: width 1s linear;
}
.seg.sub {
  align-self: flex-start;
}
.market {
  padding: 14px;
}
.mk-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin-bottom: 10px;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
}
.closed .mk-head {
  margin-bottom: 0;
}
.mk-head .chev {
  color: var(--faint);
  transition: transform 0.2s var(--ease);
}
.closed .mk-head .chev {
  transform: rotate(-90deg);
}
.mk-title {
  font-size: var(--fs-md);
}
.gcount {
  font-size: 11px;
  opacity: 0.6;
}
.outcomes {
  display: grid;
  gap: 8px;
}
.outcomes.n3 {
  grid-template-columns: repeat(3, 1fr);
}
.outcomes.n2 {
  grid-template-columns: repeat(2, 1fr);
}
.outcomes.many {
  grid-template-columns: repeat(3, 1fr);
}
.outcomes :deep(.odds) {
  min-height: 48px;
}
.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.fh {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.fh.pad {
  padding: 14px 14px 4px;
}
.fh strong {
  font-family: var(--display);
}
.kvs {
  margin-top: 12px;
}
.sec {
  font-size: var(--fs-md);
  margin-bottom: 12px;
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
  flex-wrap: wrap;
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
.lp {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-top: 1px solid var(--border);
  font-size: var(--fs-sm);
}
.lp:hover {
  background: var(--surface-2);
}
.lp.sub {
  color: var(--muted);
}
.no {
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: var(--surface-2);
  font-weight: 700;
  font-size: 12px;
}
.pn {
  flex: 1;
  font-weight: 600;
}
.pos {
  font-size: var(--fs-xs);
  font-weight: 800;
  color: var(--faint);
}
.subs-h {
  padding: 10px 14px 6px;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--faint);
  border-top: 1px solid var(--border);
}
@media (max-width: 700px) {
  .two {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 560px) {
  .nm {
    font-size: var(--fs-md);
  }
  .score {
    font-size: 34px;
  }
  .outcomes.n3 {
    grid-template-columns: 1fr;
  }
  .outcomes.many {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
