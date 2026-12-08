<script setup lang="ts">
import EmptyState from '@/components/ui/EmptyState.vue';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { get } from '@/api/client';
import type { Bet, BetSelectionView } from '@/api/types';
import { useLive } from '@/stores/live';
import { kickoff } from '@/utils/format';
import { dateTime, formatKES, odds } from '@/utils/format';

const filter = ref<'open' | 'settled' | 'all'>('open');
const bets = ref<Bet[] | null>(null);
const page = ref(1);
const more = ref(false);
const error = ref<string | null>(null);

async function load(reset = true) {
  if (reset) page.value = 1;
  error.value = null;
  try {
    const r = await get<{ bets: Bet[] }>(`/bets?status=${filter.value}&page=${page.value}`);
    bets.value = reset ? r.bets : [...(bets.value ?? []), ...r.bets];
    more.value = r.bets.length === 20;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not load bets';
  }
}

const live = useLive();
/** A leg with the newest score from the socket laid over what the list returned. */
function leg(s: BetSelectionView) {
  const u = live.matches.get(s.matchId);
  return u ? { ...s, matchStatus: u.status, minute: u.minute, homeScore: u.homeScore, awayScore: u.awayScore } : s;
}
/** How an open multi is going: legs won, lost, live and still to play. */
function progress(b: Bet) {
  const legs = (b.selections ?? []).map(leg);
  const won = legs.filter((l) => l.status === 'won').length;
  const lost = legs.filter((l) => l.status === 'lost').length;
  const inPlay = legs.filter((l) => l.status === 'open' && l.matchStatus === 'live');
  const decided = legs.filter((l) => l.status !== 'open').length;
  return { legs, won, lost, inPlay, decided, total: legs.length };
}

const label = (s: string) => ({ open: 'Open', won: 'Won', lost: 'Lost', void: 'Void', cashed_out: 'Cashed out' })[s] ?? s;

watch(filter, () => {
  bets.value = null;
  load();
});
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  live.connect();
  timer = setInterval(() => filter.value !== 'settled' && page.value === 1 && load(), 15_000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="page">
    <div class="page-title"><h1>{{ $t('My bets') }}</h1></div>
    <div class="card">
      <div class="tabbar">
        <div class="seg" role="tablist">
          <button v-for="f in (['open', 'settled', 'all'] as const)" :key="f" class="seg-btn" role="tab" :class="{ active: filter === f }" :aria-selected="filter === f" @click="filter = f">
            {{ f === 'open' ? $t('Open') : f === 'settled' ? $t('Settled') : $t('All') }}
          </button>
        </div>
      </div>
      <div v-if="error" class="empty">{{ error }}</div>
      <div v-else-if="!bets" style="padding: 12px"><div v-for="i in 4" :key="i" class="skeleton" style="height: 64px; margin-bottom: 8px" /></div>
      <EmptyState v-else-if="!bets.length" icon="ticket" :title="filter === 'open' ? $t('No open bets') : filter === 'settled' ? $t('No settled bets yet') : $t('No bets yet')" :text="$t('Pick a match, tap the odds and your bets show up here.')">
        <RouterLink to="/" class="btn btn-primary btn-sm">{{ $t('Find a match') }}</RouterLink>
        <RouterLink to="/jackpots" class="btn btn-ghost btn-sm">{{ $t('Try the jackpot') }}</RouterLink>
      </EmptyState>
      <template v-else>
        <RouterLink v-for="b in bets" :key="b.id" :to="`/mybets/${b.id}`" class="bet">
          <div>
            <div class="title">
              {{ b.kind === 'jackpot' ? 'Jackpot' : b.selectionCount === 1 ? 'Single' : `Multi (${b.selectionCount})` }}
              <span class="muted small">#{{ b.id }}</span>
            </div>
            <div class="muted small">{{ dateTime(b.createdAt) }}<template v-if="b.shareCode"> · {{ $t('Code') }} <strong class="num">{{ b.shareCode }}</strong></template></div>
          </div>
          <div class="nums">
            <div class="small muted">Stake {{ formatKES(b.stake) }}<template v-if="b.kind === 'sports'"> · Odds {{ odds(b.totalOdds) }}</template></div>
            <div class="win num">{{ b.status === 'open' ? formatKES(b.potentialWin) : formatKES(b.payout) }}</div>
          </div>
          <span class="status-pill" :class="b.status">{{ label(b.status) }}</span>
          <div v-if="b.status === 'open' && b.selections?.length" class="prog">
            <template v-for="p in [progress(b)]" :key="b.id">
              <div class="prog-bar" :aria-label="$t('{won} of {total} won', { won: p.won, total: p.total })">
                <span v-for="l in p.legs" :key="l.id" class="seg" :class="l.status === 'open' ? (l.matchStatus === 'live' ? 'live' : '') : l.status" />
              </div>
              <div class="prog-text small">
                <strong>{{ $t('{won} of {total} won', { won: p.won, total: p.total }) }}</strong>
                <span v-if="p.lost" class="bad"> · {{ $t('{n} lost', { n: p.lost }) }}</span>
                <span v-if="p.inPlay.length" class="livetag"> · {{ $t('{n} live', { n: p.inPlay.length }) }}</span>
                <span v-else-if="p.decided < p.total" class="muted"> · {{ $t('{n} to play', { n: p.total - p.decided }) }}</span>
              </div>
              <ul class="legs">
                <li v-for="l in p.legs" :key="l.id" :class="l.status">
                  <span class="mark" aria-hidden="true">{{ l.status === 'won' ? '✓' : l.status === 'lost' ? '✗' : l.status === 'void' ? '–' : l.matchStatus === 'live' ? '●' : '○' }}</span>
                  <span class="teams">{{ l.home }} v {{ l.away }}</span>
                  <span class="pick muted">{{ l.pick }}</span>
                  <span class="score num">
                    <template v-if="l.matchStatus === 'live' || l.matchStatus === 'finished'">{{ l.homeScore }}-{{ l.awayScore }}<em v-if="l.matchStatus === 'live'"> {{ l.minute }}'</em></template>
                    <template v-else>{{ kickoff(l.startTime) }}</template>
                  </span>
                </li>
              </ul>
            </template>
          </div>
        </RouterLink>
        <div v-if="more" class="empty" style="padding: 12px">
          <button class="btn btn-ghost btn-sm" @click="page++; load(false)">{{ $t('Load more') }}</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.tabbar {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.bet {
  display: grid;
  grid-template-columns: 1fr auto 86px;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  transition: background 0.15s;
}
.bet:hover {
  background: var(--surface-2);
}
.title {
  font-weight: 700;
}
.nums {
  text-align: right;
}
.win {
  font-weight: 800;
}
.status-pill {
  justify-self: end;
}
.prog {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.prog-bar {
  display: flex;
  gap: 2px;
  height: 6px;
}
.seg {
  flex: 1;
  border-radius: 3px;
  background: var(--surface-3);
}
.seg.won {
  background: var(--success);
}
.seg.lost {
  background: var(--danger);
}
.seg.void {
  background: var(--faint);
}
.seg.live {
  background: var(--coral);
  animation: pulse 1.6s ease-in-out infinite;
}
.prog-text .bad {
  color: var(--danger);
  font-weight: 700;
}
.livetag {
  color: var(--coral);
  font-weight: 700;
}
.legs {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fs-sm);
}
.legs li {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto auto;
  gap: 8px;
  align-items: center;
}
.legs .teams,
.legs .pick {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.legs .pick {
  max-width: 110px;
}
.legs .mark {
  text-align: center;
  color: var(--faint);
}
.legs .won .mark {
  color: var(--success);
}
.legs .lost .mark {
  color: var(--danger);
}
.legs .score em {
  font-style: normal;
  color: var(--coral);
  font-size: var(--fs-xs);
}
@keyframes pulse {
  50% {
    opacity: 0.45;
  }
}
@media (max-width: 480px) {
  .bet {
    grid-template-columns: 1fr auto;
  }
  .status-pill {
    grid-column: 2;
    grid-row: 1;
  }
  .nums {
    grid-column: 1 / -1;
    text-align: left;
    display: flex;
    justify-content: space-between;
  }
}
</style>
