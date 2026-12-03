<script setup lang="ts">
// Weekly Crash tournament: best single cash-out of the week wins free bets.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import { get } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { countdown, formatKES } from '@/utils/format';
import { band } from './types';

interface Tour {
  enabled: boolean; weekStart: number; endsAt: number; minStake: number; prizes: number[]; serverNow: number;
  leaderboard: { rank: number; player: string; avatar?: string; best: number; prize: number; me: boolean }[];
  me: { rank: number | null; best: number | null } | null;
  lastWeek: { rank: number; player: string; avatar?: string; best: number; prize: number }[];
}
const auth = useAuth();
const t = ref<Tour | null>(null);
const skew = ref(0);
const now = ref(Date.now());
const showLast = ref(false);

async function load() {
  try {
    t.value = await get<Tour>('/crash/tournament');
    skew.value = t.value.serverNow - Date.now();
  } catch {
    /* keep the last data */
  }
}
let poll: ReturnType<typeof setInterval>;
let tick: ReturnType<typeof setInterval>;
onMounted(() => {
  load();
  poll = setInterval(load, 15_000);
  tick = setInterval(() => (now.value = Date.now()), 1000);
});
onBeforeUnmount(() => {
  clearInterval(poll);
  clearInterval(tick);
});

const left = computed(() => (t.value ? countdown(t.value.endsAt - (now.value + skew.value)) : ''));
const totalPrizes = computed(() => (t.value?.prizes ?? []).reduce((a, p) => a + p, 0));
const ord = (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
</script>

<template>
  <div v-if="!t" class="empty small">…</div>
  <div v-else-if="!t.enabled" class="empty small">{{ $t('There is no tournament this week.') }}</div>
  <div v-else class="tour">
    <div class="hero">
      <span class="trophy"><AppIcon name="trophy" :size="22" /></span>
      <div>
        <strong>{{ $t('Weekly tournament') }}</strong>
        <span class="small muted">{{ $t('{total} in free bets · ends in {left}', { total: formatKES(totalPrizes), left }) }}</span>
      </div>
    </div>
    <p class="small muted rules">{{ $t('Your best single cash-out this week counts, on bets of {min} or more. Ties go to whoever got there first. Prizes are paid as free bets every Monday.', { min: formatKES(t.minStake) }) }}</p>

    <div v-if="auth.loggedIn && t.me" class="me" :class="{ none: !t.me.rank }">
      <template v-if="t.me.rank">
        <span>{{ $t('You are') }} <strong class="num">#{{ t.me.rank }}</strong></span>
        <span class="hchip num" :class="band(t.me.best!)">{{ t.me.best!.toFixed(2) }}x</span>
      </template>
      <span v-else class="small">{{ $t('Cash out a bet of {min} or more to join.', { min: formatKES(t.minStake) }) }}</span>
    </div>

    <div class="sub-tabs">
      <button :class="{ on: !showLast }" @click="showLast = false">{{ $t('This week') }}</button>
      <button :class="{ on: showLast }" @click="showLast = true">{{ $t('Last week') }}</button>
    </div>

    <template v-if="!showLast">
      <div v-if="!t.leaderboard.length" class="empty small">{{ $t('No qualifying cash-outs yet. Be the first!') }}</div>
      <div v-for="r in t.leaderboard" :key="r.rank" class="row" :class="{ me: r.me, prize: r.prize > 0 }">
        <span class="rank num" :class="`r${r.rank}`">{{ r.rank }}</span>
        <PlayerAvatar :avatar="r.avatar" :size="30" :ring="r.rank === 1" />
        <span class="who"><strong>{{ r.player }}</strong><span v-if="r.prize" class="small muted">{{ $t('{place} prize: {prize}', { place: ord(r.rank), prize: formatKES(r.prize) }) }}</span></span>
        <span class="hchip num" :class="band(r.best)">{{ r.best.toFixed(2) }}x</span>
      </div>
    </template>
    <template v-else>
      <div v-if="!t.lastWeek.length" class="empty small">{{ $t('No winners last week.') }}</div>
      <div v-for="r in t.lastWeek" :key="r.rank" class="row prize">
        <span class="rank num" :class="`r${r.rank}`">{{ r.rank }}</span>
        <PlayerAvatar :avatar="r.avatar" :size="30" :ring="r.rank === 1" />
        <span class="who"><strong>{{ r.player }}</strong><span class="small muted">{{ $t('Won {prize}', { prize: formatKES(r.prize) }) }}</span></span>
        <span class="hchip num" :class="band(r.best)">{{ r.best.toFixed(2) }}x</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.tour {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 12px 12px;
}
.hero {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 10px;
  border-radius: var(--r);
  background: linear-gradient(135deg, color-mix(in srgb, var(--gold) 22%, transparent), transparent 70%), var(--surface-2);
}
.hero > div {
  display: flex;
  flex-direction: column;
}
.trophy {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--gold) 24%, transparent);
  color: var(--gold);
  flex: none;
}
.rules {
  margin: 0;
}
.me {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 1px solid color-mix(in srgb, var(--coral) 40%, var(--border));
  background: var(--coral-soft);
}
.me.none {
  border-color: var(--border);
  background: var(--surface-2);
}
.sub-tabs {
  display: flex;
  gap: 6px;
}
.sub-tabs button {
  border: 1px solid var(--border);
  background: none;
  color: var(--muted);
  border-radius: var(--pill);
  padding: 5px 12px;
  font-size: var(--fs-xs);
  font-weight: 700;
}
.sub-tabs button.on {
  color: var(--text);
  border-color: var(--text);
}
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 4px;
  border-bottom: 1px solid var(--border);
}
.row.me {
  background: var(--coral-soft);
  border-radius: var(--r-sm);
}
.rank {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-weight: 800;
  font-size: var(--fs-sm);
  background: var(--surface-3);
  flex: none;
}
.rank.r1 {
  background: var(--gold);
  color: var(--gold-ink);
}
.rank.r2 {
  background: #9aa3b5;
  color: #10131a;
}
.rank.r3 {
  background: #b9773f;
  color: #fff;
}
.who {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.hchip {
  flex: none;
  padding: 3px 10px;
  border-radius: var(--pill);
  font-size: var(--fs-xs);
  font-weight: 800;
  background: var(--surface-2);
}
.hchip.low {
  color: var(--muted);
}
.hchip.mid {
  color: var(--coral);
  background: var(--coral-soft);
}
.hchip.high {
  color: var(--gold-ink);
  background: var(--gold);
}
</style>
