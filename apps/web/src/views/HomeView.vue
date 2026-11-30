<script setup lang="ts">
import { ref } from 'vue';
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
</script>

<template>
  <div class="page home">
    <h1 class="sr-only">{{ $t('EchoStake: sports betting, live odds and jackpots') }}</h1>
    <HeroCarousel />

    <LiveSpotlight />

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
        <h2>{{ $t('Matches') }}</h2>
        <div class="seg" role="tablist" :aria-label="$t('Match filter')">
          <button v-for="t in tabs" :key="t.key" role="tab" class="seg-btn" :class="{ active: tab === t.key }" :aria-selected="tab === t.key" @click="tab = t.key">
            {{ $t(t.label) }}
          </button>
        </div>
      </div>
      <MatchList :tab="tab" :limit="20" empty-text="Nothing here yet - try Starting soon." />
    </section>

    <PromoStrip />
  </div>
</template>

<style scoped>
.home {
  gap: 26px;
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
