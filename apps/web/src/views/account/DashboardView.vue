<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import GroupedBarChart from '@/components/charts/GroupedBarChart.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import ScoreRow from '@/components/ui/ScoreRow.vue';
import RecentlyViewed from '@/components/ui/RecentlyViewed.vue';
import TeamCrest from '@/components/sports/TeamCrest.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import ProfilePicture from '@/components/ProfilePicture.vue';
import UsernameSheet from '@/components/UsernameSheet.vue';
import { get } from '@/api/client';
import type { Bet, MatchDTO, UserStats } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { useFavorites } from '@/stores/favorites';
import { useNotifications } from '@/stores/notifications';
import { compactKES, dateTime, dayLabel, formatKES, odds, percent } from '@/utils/format';
import { isSportsbookPath } from '@/utils/sportsbook';

const auth = useAuth();
const ui = useUi();
const router = useRouter();
const stats = ref<UserStats | null>(null);
const picOpen = ref(false);
const nameOpen = ref(false);
const recent = ref<Bet[] | null>(null);
const fav = useFavorites();
const notes = useNotifications();
const feed = ref<{ live: MatchDTO[]; upcoming: MatchDTO[]; results: MatchDTO[] } | null>(null);

onMounted(async () => {
  auth.refreshMe();
  if (!notes.loaded) notes.load();
  if (!fav.loaded) fav.load();
  get<{ live: MatchDTO[]; upcoming: MatchDTO[]; results: MatchDTO[] }>('/me/feed')
    .then((f) => (feed.value = f))
    .catch(() => (feed.value = { live: [], upcoming: [], results: [] }));
  const [s, b] = await Promise.all([
    get<UserStats>('/me/stats').catch(() => null),
    get<{ bets: Bet[] }>('/bets?status=all').catch(() => ({ bets: [] })),
  ]);
  stats.value = s;
  recent.value = b.bets.slice(0, 5);
});

const chartData = computed(() => (stats.value?.daily ?? []).map((d) => ({ label: dayLabel(d.day), values: [d.staked, d.returned] })));
const hasActivity = computed(() => (stats.value?.daily ?? []).some((d) => d.staked || d.returned));
const onBreak = computed(() => !!auth.user?.excludedUntil && auth.user.excludedUntil > Date.now());
const statusLabel = (s: string) => ({ open: 'Open', won: 'Won', lost: 'Lost', void: 'Void', cashed_out: 'Cashed out' })[s] ?? s;

const allLinks = [
  { to: '/bot', label: 'Bet Bot', icon: 'bolt', sub: 'Your bookmakers & bot' },
  { to: '/mybets', label: 'My bets', icon: 'list', sub: 'Open & settled' },
  { to: '/account/bonuses', label: 'Bonuses', icon: 'gift', sub: 'Free bets & offers' },
  { to: '/account/referrals', label: 'Refer a friend', icon: 'users', sub: 'Earn free bets' },
  { to: '/account/alerts', label: 'Alerts', icon: 'bell', sub: 'Push & SMS' },
  { to: '/account/transactions', label: 'Transactions', icon: 'wallet', sub: 'Wallet history' },
  { to: '/account/auto-bet', label: 'Auto Bet', icon: 'bolt', sub: 'Bets by your rule' },
  { to: '/account/responsible-gaming', label: 'Play safe', icon: 'shield', sub: 'Limits & breaks' },
  { to: '/account/support', label: 'Support', icon: 'chat', sub: 'Write to our team' },
  { to: '/account/security', label: 'Security', icon: 'lock', sub: 'Password & account' },
];
const links = computed(() => allLinks.filter((l) => (ui.sportsbook || !isSportsbookPath(l.to)) && (l.to !== '/bot' || ui.config.features.bot !== false)));

async function logout() {
  await auth.logout();
  ui.toast('You have been logged out');
  router.push('/');
}
</script>

<template>
  <div v-if="auth.user" class="page dash">
    <header class="head">
      <button type="button" class="me-pic" :aria-label="$t('Change profile picture')" @click="picOpen = true">
        <PlayerAvatar :avatar="auth.user.avatar" :photo="auth.photo" :size="64" ring />
        <span class="cam"><AppIcon name="edit" :size="13" /></span>
      </button>
      <div class="me-txt">
        <span class="eyebrow">{{ $t('Dashboard') }}</span>
        <h1>{{ $t('Hi, {name}', { name: auth.user.username ?? `${auth.user.phone.slice(0, 4)}•••${auth.user.phone.slice(-3)}` }) }}</h1>
        <button type="button" class="name-btn" @click="nameOpen = true">
          <AppIcon name="edit" :size="13" /> {{ auth.user.username ? $t('Change username') : $t('Choose a username') }}
        </button>
      </div>
      <div class="head-actions">
        <RouterLink v-if="auth.user.role === 'admin'" to="/admin" class="btn btn-violet btn-sm"><AppIcon name="shield" :size="16" /> {{ $t('Admin') }}</RouterLink>
        <button class="btn btn-ghost btn-sm" @click="logout"><AppIcon name="logout" :size="16" /> {{ $t('Log out') }}</button>
      </div>
    </header>

    <div v-if="onBreak" class="alert alert-warn">You're on a break until {{ dateTime(auth.user.excludedUntil!) }}. Betting and deposits are paused.</div>

    <section class="wallet-card">
      <div>
        <span class="wl">{{ $t('Wallet balance') }}</span>
        <span class="wv num">{{ formatKES(auth.user.balance) }}</span>
        <span class="wl small">M-Pesa · {{ auth.user.phone }}</span>
      </div>
      <div class="wallet-btns">
        <RouterLink to="/account/deposit" class="btn wbtn-primary"><AppIcon name="plus" :size="18" /> {{ $t('Deposit') }}</RouterLink>
        <RouterLink to="/account/withdraw" class="btn wbtn">{{ $t('Withdraw') }}</RouterLink>
      </div>
      <svg class="wave" viewBox="0 0 200 80" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 50 Q 25 20 50 50 T 100 50 T 150 50 T 200 50" /><path d="M0 62 Q 25 32 50 62 T 100 62 T 150 62 T 200 62" />
      </svg>
    </section>

    <section class="foryou">
      <div class="card card-pad following">
        <div class="section-head"><h2><AppIcon name="star" :size="18" /> {{ $t('Following') }}</h2><RouterLink to="/centre" class="section-link">{{ $t('Find more →') }}</RouterLink></div>
        <div v-if="fav.count" class="chips">
          <RouterLink v-for="t in fav.data.teams" :key="`t${t.id}`" :to="`/centre/team/${t.slug}`" class="chip"><TeamCrest :name="t.name" :size="18" /> {{ t.name }}</RouterLink>
          <RouterLink v-for="c in fav.data.competitions" :key="`c${c.id}`" :to="`/centre/league/${c.slug}`" class="chip"><AppIcon :name="c.sport" :size="14" /> {{ c.name }}</RouterLink>
        </div>
        <EmptyState v-else compact icon="star" :title="$t('Follow your teams')" text="Tap the star on any team or league to get a personal feed and match alerts." />
      </div>
      <div class="card feed">
        <div class="section-head pad"><h2><AppIcon name="calendar" :size="18" /> {{ $t('Your matches') }}</h2></div>
        <SkeletonBlock v-if="!feed" :rows="3" :height="40" :card="false" />
        <template v-else-if="feed.live.length || feed.upcoming.length || feed.results.length">
          <ScoreRow v-for="mm in [...feed.live, ...feed.upcoming].slice(0, 6)" :key="mm.id" :match="mm" />
          <template v-if="feed.results.length">
            <div class="feed-sub">{{ $t('Latest results') }}</div>
            <ScoreRow v-for="mm in feed.results.slice(0, 3)" :key="mm.id" :match="mm" />
          </template>
        </template>
        <EmptyState v-else compact icon="calendar" :title="$t('No matches yet')" text="Matches for the teams and leagues you follow appear here." />
      </div>
      <div class="card alerts">
        <div class="section-head pad"><h2><AppIcon name="bell" :size="18" /> {{ $t('Latest alerts') }}</h2><RouterLink to="/notifications" class="section-link">{{ $t('All →') }}</RouterLink></div>
        <RouterLink v-for="nn in notes.items.slice(0, 4)" :key="nn.id" :to="nn.link ?? '/notifications'" class="alert-row" :class="{ unread: !nn.read }">
          <strong>{{ $t(nn.title) }}</strong><span class="muted small">{{ nn.body }}</span>
        </RouterLink>
        <EmptyState v-if="notes.loaded && !notes.items.length" compact icon="bell" :title="$t('No alerts yet')" />
      </div>
    </section>

    <RecentlyViewed />

    <section class="stats">
      <template v-if="!stats">
        <div v-for="i in 6" :key="i" class="skeleton" style="height: 92px; border-radius: var(--r-lg)" />
      </template>
      <template v-else>
        <div class="stat"><div class="stat-label">{{ $t('Total staked') }}</div><div class="stat-value">{{ formatKES(stats.totals.staked) }}</div><div class="stat-sub">{{ stats.totals.bets }} bet{{ stats.totals.bets === 1 ? '' : 's' }} · {{ stats.totals.crashRounds }} crash round{{ stats.totals.crashRounds === 1 ? '' : 's' }}</div></div>
        <div class="stat"><div class="stat-label">{{ $t('Total returned') }}</div><div class="stat-value">{{ formatKES(stats.totals.returned) }}</div><div class="stat-sub">{{ $t('Payouts, cash outs & refunds') }}</div></div>
        <div class="stat">
          <div class="stat-label">{{ $t('Net result') }}</div>
          <div class="stat-value" :class="stats.totals.net >= 0 ? 'up' : 'down'">{{ stats.totals.net >= 0 ? '+' : '−' }}{{ formatKES(Math.abs(stats.totals.net)) }}</div>
          <div class="stat-sub">{{ stats.totals.net >= 0 ? $t('Ahead overall') : $t('Behind overall') }}</div>
        </div>
        <div class="stat"><div class="stat-label">{{ $t('Win rate') }}</div><div class="stat-value">{{ percent(stats.totals.winRate) }}</div><div class="stat-sub">{{ $t('Of settled sports bets') }}</div></div>
        <div class="stat"><div class="stat-label">{{ $t('Open bets') }}</div><div class="stat-value">{{ stats.totals.openBets }}</div><div class="stat-sub"><RouterLink to="/mybets" class="section-link">{{ $t('View →') }}</RouterLink></div></div>
        <div class="stat"><div class="stat-label">{{ $t('Best payout') }}</div><div class="stat-value">{{ formatKES(stats.totals.biggestWin) }}</div><div class="stat-sub">{{ stats.totals.bestCrash ? `Best crash ${stats.totals.bestCrash.toFixed(2)}x` : 'Single bet' }}</div></div>
      </template>
    </section>

    <div class="cols">
      <section class="card card-pad">
        <div class="section-head"><h2>{{ $t('Last 14 days') }}</h2></div>
        <GroupedBarChart
          v-if="stats && hasActivity"
          :title="$t('Amount staked and returned per day, last 14 days')"
          :series="[{ name: 'Staked', color: 'var(--series-1)' }, { name: 'Returned', color: 'var(--series-2)' }]"
          :data="chartData"
          :format="formatKES"
          :axis-format="compactKES"
        />
        <div v-else-if="stats" class="empty small">{{ $t('No betting activity in the last 14 days yet.') }}</div>
        <div v-else class="skeleton" style="height: 220px" />
      </section>

      <section class="card card-pad">
        <div class="section-head"><h2>{{ $t('Recent bets') }}</h2><RouterLink to="/mybets" class="section-link">{{ $t('All →') }}</RouterLink></div>
        <div v-if="!recent" class="skeleton" style="height: 200px" />
        <div v-else-if="!recent.length" class="empty small">
          <p>{{ $t('No bets yet.') }}</p>
          <RouterLink to="/" class="btn btn-primary btn-sm">{{ $t('Find a match') }}</RouterLink>
        </div>
        <RouterLink v-for="b in recent ?? []" :key="b.id" :to="`/mybets/${b.id}`" class="rb">
          <span>
            <strong>{{ b.kind === 'jackpot' ? 'Jackpot' : b.selectionCount === 1 ? 'Single' : `Multi ×${b.selectionCount}` }}</strong>
            <span class="muted small">{{ formatKES(b.stake) }}<template v-if="b.kind === 'sports'"> @ {{ odds(b.totalOdds) }}</template></span>
          </span>
          <span class="status-pill" :class="b.status">{{ statusLabel(b.status) }}</span>
        </RouterLink>
      </section>
    </div>

    <nav class="links">
      <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="link card">
        <span class="lico"><AppIcon :name="l.icon" :size="20" /></span>
        <span><strong>{{ $t(l.label) }}</strong><span class="muted small">{{ $t(l.sub) }}</span></span>
        <AppIcon name="chevron-right" :size="16" class="chev" />
      </RouterLink>
    </nav>
    <ProfilePicture v-model:open="picOpen" />
    <UsernameSheet v-model:open="nameOpen" />
  </div>
</template>

<style scoped>
.me-pic {
  position: relative;
  flex: none;
  padding: 0;
  border: 0;
  background: none;
  border-radius: 50%;
  transition: transform 0.15s var(--ease);
}
.me-pic:hover {
  transform: scale(1.04);
}
.cam {
  position: absolute;
  right: -2px;
  bottom: -2px;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--coral);
  color: var(--coral-ink);
  box-shadow: 0 0 0 2px var(--surface);
}
.name-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--coral);
  font-weight: 700;
  font-size: var(--fs-sm);
}
.me-txt {
  flex: 1;
  min-width: 0;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.head h1 {
  font-size: var(--fs-2xl);
}
.head-actions {
  display: flex;
  gap: 8px;
}
.wallet-card {
  position: relative;
  overflow: hidden;
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  flex-wrap: wrap;
  padding: 24px;
  border-radius: var(--r-lg);
  color: #fff;
  background: linear-gradient(125deg, #ff7a45 0%, #ff3d6e 55%, #8b3dff 120%);
  isolation: isolate;
}
.wl {
  display: block;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.85;
}
.wl.small {
  text-transform: none;
  letter-spacing: 0;
  font-weight: 600;
}
.wv {
  display: block;
  font-size: 38px;
  font-weight: 700;
  margin: 4px 0;
}
.wallet-btns {
  display: flex;
  gap: 8px;
}
.wbtn-primary {
  background: #fff;
  color: #1a1526;
}
.wbtn-primary:hover:not(:disabled) {
  background: #fff;
  filter: brightness(0.95);
}
.wbtn {
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
}
.wbtn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.28);
}
.wave {
  position: absolute;
  inset: auto 0 0 auto;
  width: 60%;
  height: 100%;
  z-index: -1;
  fill: none;
  stroke: rgba(255, 255, 255, 0.18);
  stroke-width: 2;
}
.stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.foryou {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}
.foryou .card {
  overflow: hidden;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.section-head.pad {
  padding: 16px 16px 6px;
  margin: 0;
}
.feed :deep(.sk) {
  padding: 0 14px 14px;
}
.feed-sub {
  padding: 10px 14px 6px;
  font-size: var(--fs-xs);
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--faint);
  border-top: 1px solid var(--border);
}
.alert-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  font-size: var(--fs-sm);
}
.alert-row:hover {
  background: var(--surface-2);
}
.alert-row.unread {
  box-shadow: inset 3px 0 0 var(--coral);
}
@media (max-width: 1180px) {
  .foryou {
    grid-template-columns: 1fr;
  }
}
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: 12px;
}
.rb {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.rb strong {
  display: block;
  font-size: var(--fs-sm);
}
.links {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.link {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  transition: border-color 0.2s;
}
.link:hover {
  border-color: var(--coral);
}
.link strong {
  display: block;
  font-size: var(--fs-sm);
}
.lico {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: var(--coral-soft);
  color: var(--coral);
  flex: none;
}
.chev {
  margin-left: auto;
  color: var(--faint);
}
@media (max-width: 1180px) {
  .cols {
    grid-template-columns: 1fr;
  }
  .links {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 560px) {
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .links {
    grid-template-columns: 1fr;
  }
  .wv {
    font-size: 30px;
  }
  .stat-value {
    font-size: 19px;
  }
}
</style>
