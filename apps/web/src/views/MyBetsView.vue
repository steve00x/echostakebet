<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { get } from '@/api/client';
import type { Bet } from '@/api/types';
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

const label = (s: string) => ({ open: 'Open', won: 'Won', lost: 'Lost', void: 'Void', cashed_out: 'Cashed out' })[s] ?? s;

watch(filter, () => {
  bets.value = null;
  load();
});
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  timer = setInterval(() => filter.value === 'open' && page.value === 1 && load(), 20_000);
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
      <div v-else-if="!bets.length" class="empty">
        <p>No {{ filter === 'all' ? '' : filter }} bets yet.</p>
        <RouterLink to="/" class="btn btn-primary btn-sm">{{ $t('Find a match') }}</RouterLink>
      </div>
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
