<script setup lang="ts">
import { computed, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, get, post } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';
import { dateTime, timeAgo } from '@/utils/format';

interface LeagueStatus {
  key: string; name: string; sport: string; slug: string | null; upcoming: number; live: number; finished: number;
  lastEvents: number | null; lastOdds: number | null; lastScores: number | null; oddsEveryMin: number | null; nextOddsAt: number | null; error: string | null;
}
interface FeedStatus {
  mode: 'oddsapi' | 'simulated';
  configured?: boolean;
  quota?: { remaining: number | null; used: number | null; last: number | null; at: number | null };
  spentToday?: number;
  /** Credits left (remembered across restarts), usual spend per day, and how long that lasts. */
  credits?: { remaining: number | null; at: number | null; perDay: number; daysLeft: number | null };
  creditsAlert?: number;
  extraSpentToday?: number;
  dailyBudget?: number;
  inPlay?: boolean;
  margin?: number;
  lastError?: string | null;
  leagues?: LeagueStatus[];
}

const ui = useUi();
const { data, loading, reload } = useAsync(() => get<FeedStatus>('/admin/feed'), { refreshMs: 20_000 });
const syncing = ref<string | null>(null);

const budgetPct = computed(() => (data.value?.dailyBudget ? Math.min(100, ((data.value.spentToday ?? 0) / data.value.dailyBudget) * 100) : 0));
const remaining = computed(() => data.value?.credits?.remaining ?? data.value?.quota?.remaining ?? null);
const daysLeft = computed(() => data.value?.credits?.daysLeft ?? null);
const low = computed(() => remaining.value != null && !!data.value?.creditsAlert && remaining.value < data.value.creditsAlert);

function every(min: number | null) {
  if (min == null) return 'Idle (no fixtures)';
  return min >= 60 ? `Every ${min / 60} h` : `Every ${min} min`;
}

async function sync(key: string) {
  syncing.value = key;
  try {
    data.value = await post<FeedStatus>(`/admin/feed/sync/${key}`);
    ui.toast('League synced', 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Sync failed', 'error');
  } finally {
    syncing.value = null;
  }
}
</script>

<template>
  <SkeletonBlock v-if="loading && !data" :rows="5" :height="52" />
  <div v-else-if="data?.mode === 'simulated'" class="card">
    <EmptyState icon="layers" title="Running on simulated data" text="Set DATA_SOURCE=oddsapi and ODDS_API_KEY in apps/api/.env, then restart the server to load real fixtures, odds and results." />
  </div>
  <div v-else-if="data" class="feed">
    <div v-if="!data.configured" class="alert alert-error">ODDS_API_KEY is not set: the feed cannot fetch anything.</div>
    <div v-else-if="data.lastError" class="alert alert-warn">Last error: {{ data.lastError }}</div>

    <section class="tiles">
      <div class="stat">
        <div class="stat-label">Provider credits left</div>
        <div class="stat-value" :class="{ warn: low }">{{ remaining?.toLocaleString() ?? '—' }}</div>
        <div class="stat-sub">
          <template v-if="daysLeft != null">About {{ daysLeft }} day{{ daysLeft === 1 ? '' : 's' }} left at {{ data.credits?.perDay }} a day</template>
          <template v-else>{{ data.quota?.used?.toLocaleString() ?? '—' }} used</template>
          <template v-if="data.creditsAlert"> · warning below {{ data.creditsAlert.toLocaleString() }}</template>
        </div>
      </div>
      <div class="stat">
        <div class="stat-label">Spent today</div>
        <div class="stat-value">{{ data.spentToday }} <span class="muted small">/ {{ data.dailyBudget }}</span></div>
        <div class="bar"><span :style="{ width: `${budgetPct}%` }" :class="{ hot: budgetPct >= 90 }" /></div>
        <div class="stat-sub">{{ data.extraSpentToday ?? 0 }} on match extras (max 40%)</div>
      </div>
      <div class="stat">
        <div class="stat-label">Margin</div>
        <div class="stat-value">{{ Math.round((data.margin ?? 0) * 1000) / 10 }}%</div>
        <div class="stat-sub">Over the bookmaker consensus</div>
      </div>
      <div class="stat">
        <div class="stat-label">In-play betting</div>
        <div class="stat-value">{{ data.inPlay ? 'On' : 'Off' }}</div>
        <div class="stat-sub">Change in <RouterLink to="/admin/settings" class="section-link">Settings</RouterLink></div>
      </div>
    </section>

    <section class="card">
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>League</th><th class="r">Upcoming</th><th class="r">Live</th><th class="r">Settled</th><th>Odds refresh</th><th>Last odds</th><th>Last scores</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="l in data.leagues" :key="l.key">
              <td>
                <RouterLink v-if="l.slug" :to="`/centre/league/${l.slug}`" class="lg"><AppIcon :name="l.sport" :size="15" /> <strong>{{ l.name }}</strong></RouterLink>
                <div class="muted small mono">{{ l.key }}</div>
              </td>
              <td class="r num">{{ l.upcoming }}</td>
              <td class="r num">{{ l.live }}</td>
              <td class="r num">{{ l.finished }}</td>
              <td class="muted">{{ every(l.oddsEveryMin) }}</td>
              <td class="muted" :title="l.lastOdds ? dateTime(l.lastOdds) : ''">{{ l.lastOdds ? timeAgo(l.lastOdds) : 'Never' }}</td>
              <td class="muted">{{ l.lastScores ? timeAgo(l.lastScores) : '—' }}</td>
              <td>
                <span v-if="l.error" class="status-pill failed" :title="l.error">{{ l.error.length > 28 ? `${l.error.slice(0, 28)}…` : l.error }}</span>
                <span v-else-if="l.lastOdds" class="status-pill completed">OK</span>
                <span v-else class="status-pill">Pending</span>
              </td>
              <td class="r"><button class="btn btn-ghost btn-sm" :disabled="!!syncing" @click="sync(l.key)">{{ syncing === l.key ? 'Syncing…' : 'Sync now' }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <p class="muted small">
      Fixtures refresh free every 30 minutes. Odds (match result, totals, handicap) cost 3 credits per league refresh and run more often as kick-off approaches.
      Featured football leagues also get Both Teams To Score and extra goal lines per match (2 credits, inside 24h and again inside 3h of kick-off).
      Score checks for settlement run every 10 minutes while a league has matches in play and take priority over odds.
      <button class="section-link link-btn" @click="reload">Refresh status</button>
    </p>
  </div>
</template>

<style scoped>
.feed {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.bar {
  height: 6px;
  margin-top: 10px;
  border-radius: 6px;
  background: var(--surface-3);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--series-1);
  transition: width 0.4s var(--ease);
}
.bar span.hot {
  background: var(--warn);
}
.lg {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.lg:hover strong {
  color: var(--coral);
}
.mono {
  font-family: ui-monospace, monospace;
  font-size: 11px;
}
.link-btn {
  border: 0;
  background: none;
  padding: 0;
}
@media (max-width: 900px) {
  .tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.stat-value.warn {
  color: var(--danger);
}
</style>
