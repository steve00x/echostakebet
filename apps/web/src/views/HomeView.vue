<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import QuickNav from '@/components/home/QuickNav.vue';
import HomeGames from '@/components/home/HomeGames.vue';
import { useUi } from '@/stores/ui';
import { t as tr } from '@/i18n';
import LiveSpotlight from '@/components/home/LiveSpotlight.vue';
import SportTiles from '@/components/home/SportTiles.vue';
import GameTeasers from '@/components/home/GameTeasers.vue';
import PromoStrip from '@/components/home/PromoStrip.vue';
import HeroCarousel from '@/components/home/HeroCarousel.vue';
import PopularBets from '@/components/home/PopularBets.vue';
import MatchList from '@/components/sports/MatchList.vue';
import RecentlyViewed from '@/components/ui/RecentlyViewed.vue';
import AppIcon from '@/components/AppIcon.vue';
import { useAuth } from '@/stores/auth';

const auth = useAuth();
const centreLinks = [
  { to: '/centre', icon: 'scoreboard', title: 'Live scores', text: 'Every match, minute by minute' },
  { to: '/centre/league/savannah-premier-league', icon: 'table', title: 'League tables', text: 'Standings, form and results' },
  { to: '/centre/stats', icon: 'chart', title: 'Statistics', text: 'Top scorers and team rankings' },
];
const tabs = [
  { key: 'upcoming', label: 'Starting soon' },
  { key: 'highlights', label: 'Featured' },
  { key: 'today', label: 'Today' },
];
const tab = ref('upcoming');

// League chips: the most popular football leagues, one tap away.
const ui = useUi();
const league = ref<string | null>(null);
// Every league with games (not just the featured ones), most popular first.
const football = computed(() => ui.sports.find((sp) => sp.slug === 'soccer'));
const leagues = computed(() => (football.value?.popularCompetitions ?? football.value?.topCompetitions ?? []).filter((c) => c.count > 0).slice(0, 14));
const leagueName = computed(() => leagues.value.find((c) => c.slug === league.value)?.name ?? null);
watch(league, (l) => {
  if (l && tab.value === 'highlights') tab.value = 'upcoming';
});
const heading = computed(() => (leagueName.value ? tr('{league} games', { league: leagueName.value }) : tab.value === 'today' ? tr('Games today') : tr('Matches')));
</script>

<template>
  <div class="page home">
    <h1 class="sr-only">{{ $t('EchoStake: sports betting, live odds and jackpots') }}</h1>
    <QuickNav />
    <HeroCarousel />

    <HomeGames />

    <LiveSpotlight />

    <!-- Top football: live and the next 24 hours, biggest leagues first. -->
    <section v-if="football" class="top-football">
      <div class="section-head">
        <h2><AppIcon name="soccer" :size="18" /> {{ $t('Top football') }}</h2>
        <RouterLink to="/s/soccer" class="section-link">{{ $t('All football →') }}</RouterLink>
      </div>
      <p class="muted small sub">{{ $t('Live now and kicking off in the next 24 hours, biggest leagues first.') }}</p>
      <MatchList tab="next24" sport="soccer" sort="popular" :limit="10" empty-text="No football in the next 24 hours." :empty-link="{ to: '/s/soccer', label: 'See all upcoming football' }" />
    </section>

    <section>
      <div class="section-head">
        <h2>{{ $t('Sports') }}</h2>
        <RouterLink to="/sports" class="section-link">{{ $t('All sports →') }}</RouterLink>
      </div>
      <SportTiles />
    </section>

    <nav class="centre-links" :aria-label="$t('Sports Centre')">
      <RouterLink v-for="(c, i) in centreLinks" :key="c.to" :to="c.to" class="cl card rise" :style="{ '--i': i }">
        <span class="cl-ico"><AppIcon :name="c.icon" :size="20" /></span>
        <span><strong>{{ $t(c.title) }}</strong><span class="muted small">{{ $t(c.text) }}</span></span>
        <AppIcon name="chevron-right" :size="16" class="chev" />
      </RouterLink>
    </nav>

    <PopularBets />

    <RecentlyViewed />

    <GameTeasers />

    <section>
      <div class="section-head wrap">
        <h2>{{ heading }}</h2>
        <div class="seg" role="tablist" :aria-label="$t('Match filter')">
          <button v-for="t in tabs" :key="t.key" role="tab" class="seg-btn" :class="{ active: tab === t.key }" :aria-selected="tab === t.key" @click="tab = t.key">
            {{ $t(t.label) }}
          </button>
        </div>
      </div>
      <div v-if="leagues.length" class="leagues" role="group" :aria-label="$t('Leagues')">
        <button class="lg" :class="{ on: !league }" :aria-pressed="!league" @click="league = null">{{ $t('All') }}</button>
        <button v-for="c in leagues" :key="c.slug" class="lg" :class="{ on: league === c.slug }" :aria-pressed="league === c.slug" @click="league = league === c.slug ? null : c.slug">
          <AppIcon name="soccer" :size="14" /> {{ c.name }} <span class="num">{{ c.count }}</span>
        </button>
      </div>
      <MatchList :key="league ?? 'all'" :tab="tab" :limit="20" :sport="league ? 'soccer' : undefined" :competition="league ?? undefined" empty-text="Nothing here yet - try Starting soon." />
    </section>

    <PromoStrip />
  </div>
</template>

<style scoped>
.home {
  gap: 30px;
}
.home :deep(.section-head) {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.home :deep(.section-head h2) {
  position: relative;
  padding-left: 12px;
  font-size: var(--fs-xl);
}
/* A small gold bar before each section title. */
.home :deep(.section-head h2)::before {
  content: '';
  position: absolute;
  left: 0;
  top: 18%;
  bottom: 18%;
  width: 4px;
  border-radius: 2px;
  background: var(--gold-grad);
}
.home :deep(.section-link) {
  color: var(--coral);
  font-weight: 700;
  font-size: var(--fs-sm);
}
@media (max-width: 640px) {
  .home {
    gap: 22px;
  }
  .home :deep(.section-head h2) {
    font-size: var(--fs-lg);
  }
}
.top-football h2 {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.top-football .sub {
  margin: -6px 0 10px;
}
.leagues {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  margin: -4px 0 10px;
  padding-bottom: 2px;
}
.leagues::-webkit-scrollbar {
  display: none;
}
.lg {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: var(--r);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-weight: 700;
  font-size: var(--fs-sm);
  white-space: nowrap;
}
.lg .num {
  color: var(--muted);
  font-size: var(--fs-xs);
}
.lg.on {
  border-color: var(--gold);
  box-shadow: inset 0 0 0 1px var(--gold);
}
.welcome {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding-top: 6px;
}
.welcome h1 {
  font-size: 34px;
  margin-top: 4px;
  letter-spacing: -0.035em;
}
.wrap {
  flex-wrap: wrap;
}
.centre-links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.cl {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  transition: border-color 0.2s, transform 0.2s var(--ease);
}
.cl:hover {
  border-color: var(--violet);
  transform: translateY(-2px);
}
.cl strong {
  display: block;
  font-family: var(--display);
}
.cl-ico {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 12px;
  background: var(--violet-soft);
  color: var(--violet);
}
.chev {
  margin-left: auto;
  color: var(--faint);
}
@media (max-width: 900px) {
  .centre-links {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 560px) {
  .welcome h1 {
    font-size: 26px;
  }
  .welcome .btn {
    display: none;
  }
}
</style>
