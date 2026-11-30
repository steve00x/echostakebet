<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import OddsButton from '@/components/sports/OddsButton.vue';
import { get } from '@/api/client';
import { useBetslip } from '@/stores/betslip';
import { useUi } from '@/stores/ui';
import { kickoff } from '@/utils/format';

interface Pick {
  outcomeId: number; matchId: number; home: string; away: string; competition: string;
  market: string; pick: string; odds: number; startTime: number; live: boolean; backers: number | null;
}

const slip = useBetslip();
const ui = useUi();
const picks = ref<Pick[]>([]);
const loaded = ref(false);

onMounted(async () => {
  try {
    picks.value = (await get<{ picks: Pick[] }>('/popular')).picks;
  } catch {
    /* optional section */
  } finally {
    loaded.value = true;
  }
});

const anyBacked = computed(() => picks.value.some((p) => p.backers));
const multi = computed(() => picks.value.slice(0, 4));
const multiOdds = computed(() => multi.value.reduce((a, p) => a * p.odds, 1));
const allIn = computed(() => multi.value.length > 1 && multi.value.every((p) => slip.isSelected(p.outcomeId)));

const toSel = (p: Pick) => ({ outcomeId: p.outcomeId, matchId: p.matchId, home: p.home, away: p.away, market: p.market, pick: p.pick, odds: p.odds, startTime: p.startTime });
function toggle(p: Pick) {
  slip.toggle(toSel(p));
}
function addMulti() {
  for (const p of multi.value) if (!slip.isSelected(p.outcomeId)) slip.toggle(toSel(p));
  ui.toast(`${multi.value.length} picks added to your betslip`, 'success');
  if (window.matchMedia('(max-width: 1022px)').matches) ui.slipOpen = true;
}
</script>

<template>
  <section v-if="picks.length" class="popular">
    <div class="section-head wrap">
      <h2><AppIcon :name="anyBacked ? 'fire' : 'star'" :size="18" /> {{ anyBacked ? $t('Popular bets') : "Today's favourites" }}</h2>
      <button v-if="multi.length > 1" class="btn btn-sm multi" :class="allIn ? 'btn-ghost' : 'btn-primary'" :disabled="allIn" @click="addMulti">
        <AppIcon :name="allIn ? 'check' : 'plus'" :size="15" />
        {{ allIn ? 'Multi added' : `Add ${multi.length}-pick multi` }}
        <span class="num mo">@{{ multiOdds.toFixed(2) }}</span>
      </button>
    </div>
    <div class="grid">
      <article v-for="(p, i) in picks" :key="p.outcomeId" class="pick card rise" :style="{ '--i': i }">
        <RouterLink :to="`/m/${p.matchId}`" class="top">
          <span class="comp small muted">{{ p.competition }}</span>
          <span v-if="p.live" class="live-tag small"><span class="pulse" />LIVE</span>
          <span v-else class="small muted">{{ kickoff(p.startTime) }}</span>
        </RouterLink>
        <RouterLink :to="`/m/${p.matchId}`" class="teams">{{ p.home }} <span class="muted">v</span> {{ p.away }}</RouterLink>
        <div class="row">
          <div class="what">
            <span class="small muted">{{ p.market }}</span>
            <strong>{{ p.pick }}</strong>
          </div>
          <div class="btn-wrap"><OddsButton :odds="p.odds" status="active" :selected="slip.isSelected(p.outcomeId)" @select="toggle(p)" /></div>
        </div>
        <div v-if="p.backers" class="backers small"><AppIcon name="users" :size="13" /> {{ p.backers }} {{ p.backers === 1 ? 'bet' : 'bets' }} today</div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.section-head h2 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.multi {
  gap: 6px;
}
.mo {
  opacity: 0.85;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 10px;
}
.pick {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
}
.top {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.comp {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.teams {
  font-weight: 800;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 92px;
  align-items: center;
  gap: 10px;
  margin-top: 2px;
}
.what {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.what strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.backers {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--coral);
  font-weight: 700;
}
</style>
