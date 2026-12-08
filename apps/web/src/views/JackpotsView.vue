<script setup lang="ts">
import EmptyState from '@/components/ui/EmptyState.vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import { get, newIdempotencyKey, post } from '@/api/client';
import type { Bet, JackpotView } from '@/api/types';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { countdown, formatKES, kickoff } from '@/utils/format';

const auth = useAuth();
const ui = useUi();
const router = useRouter();
const route = useRoute();

const current = ref<JackpotView | null>(null);
const results = ref<JackpotView[]>([]);
const loaded = ref(false);
const picks = ref<Record<number, '1' | 'X' | '2'>>({});
const busy = ref(false);
const error = ref<string | null>(null);
const now = ref(Date.now());
const tab = ref<'play' | 'results'>('play');
let key = newIdempotencyKey();

async function load() {
  const r = await get<{ current: JackpotView | null; results: JackpotView[] }>('/jackpots');
  if (current.value?.id !== r.current?.id) picks.value = {};
  current.value = r.current;
  results.value = r.results;
  loaded.value = true;
}

const complete = computed(() => !!current.value && current.value.matches.every((m) => picks.value[m.id]));
const pickedCount = computed(() => Object.keys(picks.value).length);
const closesIn = computed(() => (current.value ? current.value.closesAt - now.value : 0));

function pick(matchId: number, p: '1' | 'X' | '2') {
  picks.value = { ...picks.value, [matchId]: p };
  key = newIdempotencyKey();
}

function autoPick() {
  if (!current.value) return;
  const opts = ['1', 'X', '2'] as const;
  picks.value = Object.fromEntries(current.value.matches.map((m) => [m.id, opts[Math.floor(Math.random() * 3)]!]));
  key = newIdempotencyKey();
}

async function submit() {
  if (!current.value) return;
  if (!auth.loggedIn) return router.push({ name: 'login', query: { redirect: route.fullPath } });
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ bet: Bet; balance: number }>(`/jackpots/${current.value.id}/bets`, {
      picks: Object.entries(picks.value).map(([matchId, p]) => ({ matchId: Number(matchId), pick: p })),
      idempotencyKey: key,
    });
    auth.setBalance(r.balance);
    ui.toast(`Jackpot entry #${r.bet.id} placed. Good luck!`, 'success');
    picks.value = {};
    key = newIdempotencyKey();
    load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not place entry';
  } finally {
    busy.value = false;
  }
}

let t1: ReturnType<typeof setInterval>;
let t2: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  t1 = setInterval(() => (now.value = Date.now()), 1000);
  t2 = setInterval(load, 30_000);
});
onBeforeUnmount(() => {
  clearInterval(t1);
  clearInterval(t2);
});
</script>

<template>
  <div class="page">
    <section class="hero card">
      <div>
        <span class="kicker"><AppIcon name="trophy" :size="16" /> {{ current?.name ?? $t('Jackpot') }}</span>
        <div class="prize num">{{ current ? formatKES(current.prize) : '—' }}</div>
        <div class="meta">
          <span v-if="current">Stake {{ formatKES(current.stake) }}</span>
          <span v-if="current">{{ $t('Closes in') }} <b class="num">{{ countdown(closesIn) }}</b></span>
          <span v-if="current">{{ current.entries }} entries</span>
        </div>
      </div>
      <div v-if="current" class="bonuses">
        <div v-for="b in current.bonuses" :key="b.correct" class="bonus"><b>{{ b.correct }}/{{ current.matches.length }}</b> {{ formatKES(b.amount) }}</div>
      </div>
    </section>

    <div class="card">
      <div class="tabbar">
        <div class="seg" role="tablist">
          <button class="seg-btn" role="tab" :aria-selected="tab === 'play'" :class="{ active: tab === 'play' }" @click="tab = 'play'">{{ $t('Play') }}</button>
          <button class="seg-btn" role="tab" :aria-selected="tab === 'results'" :class="{ active: tab === 'results' }" @click="tab = 'results'">{{ $t('Results') }}</button>
        </div>
      </div>

      <template v-if="tab === 'play'">
        <div v-if="!loaded" style="padding: 12px"><div v-for="i in 6" :key="i" class="skeleton" style="height: 48px; margin-bottom: 8px" /></div>
        <EmptyState v-else-if="!current" icon="trophy" :title="$t('The next jackpot opens soon')" :text="$t('Check back in a few minutes.')" />
        <template v-else>
          <div class="toolbar">
            <span class="small muted">{{ pickedCount }}/{{ current.matches.length }} picked</span>
            <div class="tb-btns">
              <button class="btn btn-ghost btn-sm" @click="picks = {}">{{ $t('Clear') }}</button>
              <button class="btn btn-sm" @click="autoPick">{{ $t('Auto pick') }}</button>
            </div>
          </div>
          <div v-for="(m, i) in current.matches" :key="m.id" class="jm">
            <span class="pos">{{ i + 1 }}</span>
            <div class="teams">
              <div class="t">{{ m.home }}</div>
              <div class="t">{{ m.away }}</div>
              <div class="muted small">{{ kickoff(m.startTime) }} · {{ m.competition }}</div>
            </div>
            <div class="opts" role="radiogroup" :aria-label="`${m.home} v ${m.away}`">
              <button v-for="o in (['1', 'X', '2'] as const)" :key="o" role="radio" class="opt" :class="{ on: picks[m.id] === o }" :aria-checked="picks[m.id] === o" @click="pick(m.id, o)">{{ o }}</button>
            </div>
          </div>
          <div class="submit">
            <div v-if="error" class="alert alert-error">{{ error }}</div>
            <button class="btn btn-gold btn-block" :aria-busy="busy" :disabled="busy || !complete" @click="submit">
              {{ !auth.loggedIn ? 'Log in to play' : busy ? 'Placing…' : complete ? `Place entry ${formatKES(current.stake)}` : `Pick all ${current.matches.length} matches` }}
            </button>
          </div>
        </template>
      </template>

      <template v-else>
        <EmptyState v-if="!results.length" compact icon="history" :title="$t('No jackpot results yet')" />
        <details v-for="j in results" :key="j.id" class="result" :open="j === results[0]">
          <summary>
            <strong>{{ j.name }} #{{ j.id }}</strong>
            <span class="status-pill" :class="j.status === 'settled' ? 'completed' : 'pending'">{{ j.status === 'settled' ? $t('Settled') : $t('In play') }}</span>
          </summary>
          <div v-for="m in j.matches" :key="m.id" class="rm">
            <span>{{ m.home }} v {{ m.away }}</span>
            <span class="num">{{ m.status === 'finished' ? `${m.homeScore}-${m.awayScore}` : m.status === 'live' ? 'Live' : kickoff(m.startTime) }}</span>
            <span class="res">{{ m.result ?? '–' }}</span>
          </div>
        </details>
      </template>
    </div>
  </div>
</template>

<style scoped>
.hero {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  flex-wrap: wrap;
  padding: 22px 20px;
  color: #fff;
  border: 0;
  background:
    radial-gradient(circle at 90% 10%, rgba(245, 184, 61, 0.55), transparent 50%),
    linear-gradient(130deg, #1b2a12, #3a2c05 60%, #5a3d00);
}
.kicker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-sm);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #f5d27a;
}
.prize {
  font-size: 34px;
  font-weight: 800;
  letter-spacing: -0.02em;
  margin: 4px 0;
}
.meta {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  font-size: var(--fs-sm);
  opacity: 0.9;
}
.bonuses {
  display: flex;
  gap: 8px;
}
.bonus {
  padding: 8px 12px;
  border-radius: var(--r);
  background: rgba(255, 255, 255, 0.12);
  font-size: var(--fs-sm);
}
.tabbar {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.tb-btns {
  display: flex;
  gap: 6px;
}
.jm {
  display: grid;
  grid-template-columns: 26px 1fr auto;
  gap: 10px;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.pos {
  font-weight: 700;
  color: var(--muted);
  font-size: var(--fs-sm);
}
.t {
  font-weight: 600;
  font-size: 13px;
}
.opts {
  display: flex;
  gap: 6px;
}
.opt {
  width: 44px;
  height: 40px;
  border-radius: var(--r);
  border: 1px solid var(--border);
  background: var(--odds-bg);
  font-weight: 800;
  transition: background 0.15s, color 0.15s;
}
.opt.on {
  background: var(--gold);
  color: var(--gold-ink);
  border-color: var(--gold);
}
.submit {
  padding: 14px;
}
.result {
  border-bottom: 1px solid var(--border);
}
.result summary {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 14px;
  cursor: pointer;
}
.rm {
  display: grid;
  grid-template-columns: 1fr auto 30px;
  gap: 10px;
  padding: 8px 14px;
  font-size: var(--fs-sm);
  border-top: 1px solid var(--border);
}
.res {
  font-weight: 800;
  text-align: center;
  color: var(--gold);
}
@media (max-width: 480px) {
  .opt {
    width: 38px;
  }
  .prize {
    font-size: 28px;
  }
}
</style>
