<script setup lang="ts">
// Pool: Tournaments, Leaderboard, Cue Collection and Match history (one screen, four tabs).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import PoolBall from '@/components/pool/PoolBall.vue';
import { ApiError, get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { usePool, type PoolPlayer, type PoolProfile } from '@/stores/pool';
import { POOL_ITEMS, type ItemKind, type PoolItem } from '@shared/pool-items';
import { t } from '@/i18n';

type Section = 'tournaments' | 'leaderboard' | 'cues' | 'history';
const route = useRoute();
const router = useRouter();
const auth = useAuth();
const ui = useUi();
const pool = usePool();
const section = computed<Section>(() => (['tournaments', 'leaderboard', 'cues', 'history'].includes(String(route.params.section)) ? (route.params.section as Section) : 'tournaments'));
const TABS: { key: Section; label: string; icon: string }[] = [
  { key: 'tournaments', label: 'Tournaments', icon: 'crown' },
  { key: 'leaderboard', label: 'Leaderboard', icon: 'trophy' },
  { key: 'cues', label: 'Cue Collection', icon: 'sparkle' },
  { key: 'history', label: 'Match history', icon: 'history' },
];

// ---------- tournaments ----------
interface TPlayer { seat: number; userId: number | null; name: string; avatar: string; bot: boolean; outRound: number | null }
interface TMatch { id: number; round: number; slot: number; status: string; winner: number | null; players: [string, string]; mine: boolean }
interface Tour { id: number; name: string; size: number; prize: number; status: 'open' | 'running' | 'finished'; round: number; roundName: string | null; players: TPlayer[]; matches: TMatch[]; joined: boolean; startsBy: number | null; winner: string | null }
const tours = ref<Tour[] | null>(null);
async function loadTours() {
  try {
    tours.value = (await get<{ tournaments: Tour[] }>('/pool/tournaments')).tournaments;
  } catch {
    tours.value = [];
  }
}
async function joinTour(tour: Tour) {
  try {
    await post(`/pool/tournaments/${tour.id}/join`);
    ui.toast(t('You are in! It starts when 8 players join.'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not join'), 'error');
  }
  await loadTours();
}
async function leaveTour(tour: Tour) {
  await post(`/pool/tournaments/${tour.id}/leave`).catch(() => undefined);
  await loadTours();
}
const ROUND = ['Quarter-final', 'Semi-final', 'Final'];
const roundsOf = (tour: Tour) => [1, 2, 3].map((r) => ({ r, name: ROUND[r - 1]!, matches: tour.matches.filter((m) => m.round === r) }));

// ---------- leaderboard ----------
interface Row { rank: number; userId: number; name: string; avatar: string; level: number; rating: number; wins: number; losses: number; streak: number }
const period = ref<'daily' | 'weekly' | 'all'>('weekly');
const rows = ref<Row[] | null>(null);
async function loadBoard() {
  rows.value = null;
  try {
    rows.value = (await get<{ rows: Row[] }>(`/pool/leaderboard?period=${period.value}`)).rows;
  } catch {
    rows.value = [];
  }
}
watch(period, loadBoard);

// ---------- cues ----------
const kind = ref<ItemKind>('cue');
const items = computed(() => POOL_ITEMS.filter((i) => i.kind === kind.value));
const prof = computed<PoolProfile | null>(() => pool.profile);
const owned = (i: PoolItem) => !!prof.value?.owned.includes(i.id);
const equipped = (i: PoolItem) => prof.value?.equipped[i.kind] === i.id;
const busyItem = ref<string | null>(null);
async function buy(i: PoolItem) {
  busyItem.value = i.id;
  try {
    pool.profile = (await post<{ profile: PoolProfile }>(`/pool/items/${i.id}/buy`)).profile;
    ui.toast(t('{n} unlocked!', { n: t(i.name) }), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not unlock'), 'error');
  } finally {
    busyItem.value = null;
  }
}
async function equip(i: PoolItem) {
  busyItem.value = i.id;
  try {
    pool.profile = (await post<{ profile: PoolProfile }>(`/pool/items/${i.id}/equip`)).profile;
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not equip'), 'error');
  } finally {
    busyItem.value = null;
  }
}
const lockText = (i: PoolItem) => (i.vip ? t('VIP only') : i.level ? t('Level {n}', { n: i.level }) : i.achievement ? t('Achievement') : `${i.price.toLocaleString()}`);

// ---------- history ----------
interface Past { id: number; mode: string; opponent: PoolPlayer | null; won: boolean; reason: string | null; myPots: number; theirPots: number; at: number }
const past = ref<Past[] | null>(null);
async function loadHistory() {
  try {
    past.value = (await get<{ matches: Past[] }>('/pool/history')).matches;
  } catch {
    past.value = [];
  }
}

function loadSection() {
  if (!auth.loggedIn) return;
  if (!pool.profile) void pool.loadMe().catch(() => undefined);
  if (section.value === 'tournaments') void loadTours();
  if (section.value === 'leaderboard') void loadBoard();
  if (section.value === 'history') void loadHistory();
}
watch(section, loadSection);
let timer: ReturnType<typeof setInterval>;
const now = ref(Date.now());
onMounted(() => {
  loadSection();
  timer = setInterval(() => {
    now.value = Date.now();
    if (section.value === 'tournaments' && Date.now() % 10_000 < 1000) void loadTours();
  }, 1000);
});
onBeforeUnmount(() => clearInterval(timer));
const countdown = (ts: number) => {
  const s = Math.max(0, Math.round((ts - now.value) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const when = (ts: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
</script>

<template>
  <div class="psec">
    <header class="sh">
      <RouterLink to="/pool" class="back" :aria-label="$t('Back to Pool')"><AppIcon name="chevron-left" :size="20" /></RouterLink>
      <h1>{{ $t(TABS.find((x) => x.key === section)!.label) }}</h1>
      <span v-if="prof" class="coins small"><AppIcon name="coin" :size="15" class="ei ei-gold" /> <b class="num">{{ prof.coins.toLocaleString() }}</b></span>
    </header>
    <nav class="tabs" role="tablist">
      <button v-for="tb in TABS" :key="tb.key" role="tab" class="tab" :class="{ on: section === tb.key }" :aria-selected="section === tb.key" @click="router.replace(`/pool/${tb.key}`)">
        <AppIcon :name="tb.icon" :size="16" class="ei" /> {{ $t(tb.label) }}
      </button>
    </nav>

    <div v-if="!auth.loggedIn" class="pcard empty">
      <p>{{ $t('Log in to see this.') }}</p>
      <RouterLink :to="{ name: 'login', query: { redirect: route.fullPath } }" class="gold">{{ $t('Log in') }}</RouterLink>
    </div>

    <!-- Tournaments -->
    <template v-else-if="section === 'tournaments'">
      <div v-if="!tours" class="pcard"><div v-for="i in 2" :key="i" class="sk" /></div>
      <article v-for="tour in tours ?? []" :key="tour.id" class="pcard tour" :class="tour.status">
        <div class="th">
          <span class="tcrown"><AppIcon name="crown" :size="30" filled class="ei ei-gold" /></span>
          <div class="tt">
            <strong>{{ tour.name }}</strong>
            <span class="small muted">
              {{ $t('{n}-player knockout', { n: tour.size }) }} · {{ $t('Prize: {p} coins', { p: tour.prize }) }}
            </span>
          </div>
          <span class="state" :class="tour.status">{{ tour.status === 'open' ? $t('Open') : tour.status === 'running' ? $t(tour.roundName ?? 'Running') : $t('Finished') }}</span>
        </div>
        <template v-if="tour.status === 'open'">
          <div class="seats">
            <span v-for="i in tour.size" :key="i" class="seat" :class="{ taken: tour.players[i - 1] }">
              <PlayerAvatar v-if="tour.players[i - 1]" :avatar="tour.players[i - 1]!.avatar" :size="34" />
              <span v-else class="emptyseat">+</span>
              <span class="small sn">{{ tour.players[i - 1]?.name ?? $t('Free') }}</span>
            </span>
          </div>
          <p class="small muted">{{ tour.startsBy ? $t('Starts when full, or in {t} with EchoBots in the empty seats.', { t: countdown(tour.startsBy) }) : $t('Starts when 8 players have joined.') }}</p>
          <div class="row">
            <button v-if="!tour.joined" class="gold" @click="joinTour(tour)">{{ $t('Join tournament') }}</button>
            <template v-else>
              <span class="you small">✓ {{ $t('You are in') }}</span>
              <button class="dark" @click="leaveTour(tour)">{{ $t('Leave') }}</button>
            </template>
          </div>
        </template>
        <template v-else>
          <div class="bracket">
            <div v-for="rd in roundsOf(tour)" :key="rd.r" class="col">
              <span class="rn small">{{ $t(rd.name) }}</span>
              <div v-for="m in rd.matches" :key="m.id" class="bm" :class="{ mine: m.mine }">
                <span :class="{ w: m.winner === 0, l: m.winner === 1 }">{{ m.players[0] }}</span>
                <span :class="{ w: m.winner === 1, l: m.winner === 0 }">{{ m.players[1] }}</span>
                <RouterLink v-if="m.mine && m.status === 'playing'" :to="`/pool/match/${m.id}`" class="playm small">{{ $t('Play your match') }} ›</RouterLink>
              </div>
              <div v-if="!rd.matches.length" class="bm tbd small muted">{{ $t('To be decided') }}</div>
            </div>
          </div>
          <p v-if="tour.winner" class="champ"><AppIcon name="crown" :size="16" filled class="ei ei-gold" /> {{ $t('Champion: {n}', { n: tour.winner }) }}</p>
        </template>
      </article>
    </template>

    <!-- Leaderboard -->
    <template v-else-if="section === 'leaderboard'">
      <div class="seg3">
        <button v-for="p in (['daily', 'weekly', 'all'] as const)" :key="p" :class="{ on: period === p }" @click="period = p">{{ p === 'daily' ? $t('Today') : p === 'weekly' ? $t('This week') : $t('All time') }}</button>
      </div>
      <div class="pcard board">
        <div v-if="!rows" class="sk" />
        <div v-else-if="!rows.length" class="empty small">{{ $t('No matches in this period yet. Be the first on the board!') }}</div>
        <div v-for="r in rows ?? []" :key="r.userId" class="lrow" :class="{ me: r.userId === auth.user?.id, top: r.rank <= 3 }">
          <span class="rank num" :class="`r${r.rank}`">{{ r.rank }}</span>
          <PlayerAvatar :avatar="r.avatar" :size="34" />
          <span class="ln"><strong>{{ r.name }}</strong><span class="small muted">{{ $t('Lv {n}', { n: r.level }) }}<template v-if="r.streak >= 2"> · <AppIcon name="fire" :size="12" class="ei" /> {{ r.streak }}</template></span></span>
          <span class="wl small num">{{ r.wins }}W · {{ r.losses }}L</span>
          <span class="rt num">{{ period === 'all' ? r.rating : r.wins }}</span>
        </div>
      </div>
      <p class="small muted center">{{ period === 'all' ? $t('All time: ranked by rating (players only, not EchoBot games).') : $t('Ranked by wins in the period.') }}</p>
    </template>

    <!-- Cue Collection -->
    <template v-else-if="section === 'cues'">
      <div class="seg3">
        <button v-for="k in (['cue', 'cloth', 'balls'] as const)" :key="k" :class="{ on: kind === k }" @click="kind = k">{{ k === 'cue' ? $t('Cues') : k === 'cloth' ? $t('Table cloths') : $t('Ball sets') }}</button>
      </div>
      <div class="items">
        <article v-for="i in items" :key="i.id" class="pcard item" :class="{ eq: equipped(i), locked: !owned(i) }">
          <div class="prev" :class="i.kind">
            <template v-if="i.kind === 'cue'">
              <span class="cuebar" :style="{ background: `linear-gradient(90deg, #2a6fc9 0 2%, #f5f1e7 2% 4%, ${i.id === 'cue-maple' ? '#e2c48f' : i.colors.main} 4% 56%, ${i.colors.accent} 56% 58%, ${i.id === 'cue-maple' ? i.colors.accent : i.colors.main} 58% 94%, #0b0b0b 94%)` }" />
            </template>
            <template v-else-if="i.kind === 'cloth'">
              <span class="swatch" :style="{ background: `radial-gradient(circle at 50% 50%, ${i.colors.accent}, ${i.colors.main})`, borderColor: i.colors.extra ?? '#101412' }"><PoolBall :n="8" :size="18" /><PoolBall :n="0" :size="18" /></span>
            </template>
            <template v-else>
              <span class="bset" :style="{ background: i.colors.main }"><PoolBall v-for="n in [1, 9, 8, 3]" :key="n" :n="n" :size="22" /></span>
            </template>
          </div>
          <strong>{{ $t(i.name) }}</strong>
          <span class="small muted">{{ $t(i.blurb) }}</span>
          <div class="act">
            <span v-if="equipped(i)" class="eqd small">✓ {{ $t('Equipped') }}</span>
            <button v-else-if="owned(i)" class="gold sm" :disabled="busyItem === i.id" @click="equip(i)">{{ $t('Equip') }}</button>
            <button v-else-if="i.price > 0" class="dark sm" :disabled="busyItem === i.id || (prof?.coins ?? 0) < i.price" @click="buy(i)"><AppIcon v-if="!i.vip && !i.level && !i.achievement" name="coin" :size="14" class="ei" /> {{ lockText(i) }}</button>
            <RouterLink v-else-if="i.vip" to="/vip" class="lock small vip-lock"><AppIcon name="crown" :size="14" filled class="ei ei-gold" /> {{ lockText(i) }}</RouterLink>
            <span v-else class="lock small"><AppIcon name="lock" :size="13" class="ei" /> {{ lockText(i) }}</span>
          </div>
        </article>
      </div>
      <p class="small muted center">{{ $t('Earn coins by playing: every match, more for wins, tournaments pay the most.') }}</p>
    </template>

    <!-- History -->
    <template v-else>
      <div class="pcard board">
        <div v-if="!past" class="sk" />
        <div v-else-if="!past.length" class="empty small">{{ $t('No finished matches yet.') }}</div>
        <div v-for="m in past ?? []" :key="m.id" class="lrow">
          <PlayerAvatar :avatar="m.opponent?.avatar ?? 'a12'" :size="34" />
          <span class="ln"><strong>{{ $t('vs {n}', { n: m.opponent?.name ?? '?' }) }}</strong><span class="small muted">{{ when(m.at) }} · {{ m.mode === 'tournament' ? $t('Tournament') : m.mode === 'friends' ? $t('Private match') : $t('Quick Match') }} · {{ $t(m.reason ?? '') }}</span></span>
          <span class="wl small num">{{ m.myPots }}–{{ m.theirPots }}</span>
          <span class="res" :class="m.won ? 'w' : 'l'">{{ m.won ? $t('WIN') : $t('LOSS') }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.psec {
  --gd: #d6b46a;
  --mi: #39dda0;
  --iv: #f5f1e7;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: 26px;
  background: radial-gradient(120% 70% at 80% 0%, rgba(7, 91, 60, 0.5), transparent 60%), linear-gradient(180deg, #0c100e, #101412);
  color: var(--iv);
  min-height: 60vh;
}
.sh {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sh h1 {
  flex: 1;
  margin: 0;
  font-family: var(--display);
  font-size: 24px;
}
.back {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: rgba(245, 241, 231, 0.06);
  color: var(--iv);
}
.coins {
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(214, 180, 106, 0.12);
  border: 1px solid rgba(214, 180, 106, 0.35);
}
.coins b {
  color: var(--gd);
}
.tabs {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}
.tab {
  flex: none;
  min-height: 42px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid rgba(245, 241, 231, 0.12);
  background: rgba(245, 241, 231, 0.04);
  color: rgba(245, 241, 231, 0.75);
  font-weight: 700;
  white-space: nowrap;
}
.tab.on {
  background: linear-gradient(135deg, #f3dc9c, var(--gd));
  color: #101412;
  border-color: transparent;
}
.pcard {
  padding: 14px 16px;
  border-radius: 20px;
  background: rgba(16, 20, 18, 0.82);
  border: 1px solid rgba(214, 180, 106, 0.16);
}
.empty {
  text-align: center;
  color: rgba(245, 241, 231, 0.6);
}
.muted {
  color: rgba(245, 241, 231, 0.55);
}
.center {
  text-align: center;
  margin: 0;
}
.sk {
  height: 60px;
  margin: 6px 0;
  border-radius: 14px;
  background: linear-gradient(90deg, rgba(245, 241, 231, 0.04), rgba(245, 241, 231, 0.1), rgba(245, 241, 231, 0.04));
  background-size: 200% 100%;
  animation: shimmer 1.2s linear infinite;
}
.gold,
.dark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 18px;
  border-radius: 14px;
  border: 0;
  font-weight: 800;
}
.gold {
  background: linear-gradient(135deg, #f3dc9c, var(--gd) 45%, #a9873d);
  color: #101412;
}
.dark {
  background: rgba(245, 241, 231, 0.08);
  border: 1px solid rgba(245, 241, 231, 0.18);
  color: var(--iv);
}
.sm {
  min-height: 38px;
  padding: 0 14px;
}
.row {
  display: flex;
  gap: 10px;
  align-items: center;
}
/* tournaments */
.tour {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tour.open {
  border-color: rgba(57, 221, 160, 0.4);
}
.th {
  display: flex;
  align-items: center;
  gap: 10px;
}
.tcrown {
  font-size: 28px;
}
.tt {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.tt strong {
  font-size: 17px;
}
.state {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 800;
  background: rgba(245, 241, 231, 0.08);
}
.state.open {
  background: rgba(57, 221, 160, 0.15);
  color: var(--mi);
}
.state.running {
  background: rgba(214, 180, 106, 0.16);
  color: var(--gd);
}
.seats {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 6px;
}
.seat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-width: 0;
}
.emptyseat {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px dashed rgba(245, 241, 231, 0.25);
  color: rgba(245, 241, 231, 0.4);
}
.sn {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: rgba(245, 241, 231, 0.6);
}
.you {
  color: var(--mi);
  font-weight: 800;
}
.bracket {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  align-items: center;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rn {
  color: var(--gd);
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 10px;
}
.bm {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: 10px;
  background: rgba(245, 241, 231, 0.05);
  border: 1px solid rgba(245, 241, 231, 0.08);
  font-size: 12px;
}
.bm span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bm .w {
  color: var(--mi);
  font-weight: 800;
}
.bm .l {
  opacity: 0.45;
  text-decoration: line-through;
}
.bm.mine {
  border-color: rgba(214, 180, 106, 0.6);
}
.playm {
  color: var(--gd);
  font-weight: 800;
}
.champ {
  margin: 0;
  text-align: center;
  font-weight: 800;
  color: var(--gd);
}
/* leaderboard */
.seg3 {
  display: flex;
  gap: 6px;
  padding: 4px;
  border-radius: 999px;
  background: rgba(245, 241, 231, 0.05);
  align-self: flex-start;
}
.seg3 button {
  min-height: 38px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: none;
  color: rgba(245, 241, 231, 0.7);
  font-weight: 700;
}
.seg3 button.on {
  background: rgba(214, 180, 106, 0.2);
  color: var(--gd);
}
.board {
  padding: 6px 10px;
}
.lrow {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 4px;
  border-bottom: 1px solid rgba(245, 241, 231, 0.06);
}
.lrow:last-child {
  border-bottom: 0;
}
.lrow.me {
  background: rgba(57, 221, 160, 0.07);
  border-radius: 12px;
}
.rank {
  width: 28px;
  text-align: center;
  font-weight: 900;
  color: rgba(245, 241, 231, 0.6);
}
.lrow.top .rank {
  font-size: 18px;
}
/* Gold, silver and bronze medals for the top three. */
.rank.r1,
.rank.r2,
.rank.r3 {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  font-size: 14px;
  color: #1a1408;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 2px 6px rgba(0, 0, 0, 0.35);
}
.rank.r1 {
  background: linear-gradient(135deg, #f7e3a3, #d6b46a 55%, #a8823a);
}
.rank.r2 {
  background: linear-gradient(135deg, #f1f3f5, #c3c9cf 55%, #8d959c);
}
.rank.r3 {
  background: linear-gradient(135deg, #f0c9a0, #c98b55 55%, #8e5a2e);
}
.ln {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.ln strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wl {
  color: rgba(245, 241, 231, 0.65);
}
.rt {
  min-width: 48px;
  text-align: right;
  font-weight: 900;
  color: var(--gd);
}
.res {
  padding: 2px 10px;
  border-radius: 8px;
  font-weight: 900;
  font-size: 12px;
}
.res.w {
  background: rgba(57, 221, 160, 0.15);
  color: var(--mi);
}
.res.l {
  background: rgba(224, 83, 58, 0.15);
  color: #ff9b85;
}
/* cues */
.items {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
}
.item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.item.eq {
  border-color: rgba(57, 221, 160, 0.6);
  box-shadow: 0 0 24px rgba(57, 221, 160, 0.12);
}
.prev {
  display: grid;
  place-items: center;
  height: 88px;
  border-radius: 14px;
  background: radial-gradient(circle at 50% 40%, rgba(7, 91, 60, 0.5), rgba(16, 20, 18, 0.9));
  margin-bottom: 4px;
}
.cuebar {
  width: 86%;
  height: 10px;
  border-radius: 6px;
  transform: rotate(-12deg);
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.5);
}
.swatch {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  width: 80%;
  height: 62px;
  border-radius: 10px;
  border: 6px solid #101412;
  box-shadow: 0 0 0 1px rgba(214, 180, 106, 0.6), 0 6px 14px rgba(0, 0, 0, 0.5);
}
.bset {
  display: flex;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 14px;
}
.act {
  margin-top: auto;
  padding-top: 6px;
}
.eqd {
  color: var(--mi);
  font-weight: 800;
}
.lock {
  color: rgba(245, 241, 231, 0.55);
}
@keyframes shimmer {
  to {
    background-position: -200% 0;
  }
}
@media (max-width: 640px) {
  .seats {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .bracket {
    grid-template-columns: 1fr;
  }
  .wl {
    display: none;
  }
}
</style>
