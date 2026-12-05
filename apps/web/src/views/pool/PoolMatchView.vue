<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// A pool match: matchmaking / private room, then the game, then the result.
// The server decides every shot; this screen replays them.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import BottomSheet from '@/components/BottomSheet.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import PoolTable from '@/components/pool/PoolTable.vue';
import PoolPlayerBar from '@/components/pool/PoolPlayerBar.vue';
import { ApiError, get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { usePool, type FinishedEvent, type PoolMatch, type ShotEvent } from '@/stores/pool';
import type { PoolState, Shot, ShotOutcome } from '@shared/pool';
import { ACHIEVEMENTS, EMOTES, TURN_SECONDS } from '@shared/pool-items';
import { sfx, soundOn } from '@/utils/gameAudio';
import { useGameFullscreen } from '@/pool/fullscreen';
import { goBack } from '@/pool/goBack';
import { t } from '@/i18n';

const route = useRoute();
const router = useRouter();
const auth = useAuth();
const ui = useUi();
const pool = usePool();
const id = computed(() => Number(route.params.id));
const match = ref<PoolMatch | null>(null);
const state = ref<PoolState | null>(null);
const seq = ref(0);
const table = ref<InstanceType<typeof PoolTable> | null>(null);
const animating = ref(false);
const error = ref<string | null>(null);
const banner = ref<{ text: string; kind: 'good' | 'bad' | 'info' } | null>(null);
const result = ref<FinishedEvent | null>(null);
const emotes = ref<Record<number, string | null>>({ 0: null, 1: null });
let bannerTimer: ReturnType<typeof setTimeout> | undefined;
const queue: ShotEvent[] = [];

const me = computed(() => match.value?.you ?? 0);
const them = computed(() => (1 - me.value) as 0 | 1);
const myTurn = computed(() => !!state.value && match.value?.status === 'playing' && state.value.turn === me.value && state.value.winner === null);
const canShoot = computed(() => myTurn.value && !animating.value && !sending.value);
const look = computed(() => ({ cloth: pool.profile?.equipped.cloth ?? 'cloth-emerald', cue: pool.profile?.equipped.cue ?? 'cue-maple', balls: pool.profile?.equipped.balls ?? 'balls-classic' }));

function say(text: string, kind: 'good' | 'bad' | 'info' = 'info', ms = 2200) {
  banner.value = { text, kind };
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => (banner.value = null), ms);
}

async function load() {
  try {
    const m = (await get<{ match: PoolMatch }>(`/pool/matches/${id.value}`)).match;
    match.value = m;
    if (!animating.value) {
      state.value = m.state;
      seq.value = m.seq;
    }
    if (m.status === 'finished' && !result.value) result.value = { matchId: m.id, winner: m.winner!, reason: m.endReason ?? '', rewards: {} };
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : t('Could not open this match');
  }
}

/** Shows a shot (yours or theirs), then settles on the server's table. */
async function showShot(ev: { seq: number; by: 0 | 1; shot: Shot; outcome: ShotOutcome; before: PoolState; state: PoolState; turnEndsAt?: number }) {
  if (ev.seq <= seq.value) return;
  if (ev.seq !== seq.value + 1) {
    await load(); // missed something: catch up from the server
    return;
  }
  animating.value = true;
  seq.value = ev.seq;
  await table.value?.play(ev.before.balls, ev.shot);
  state.value = ev.state;
  if (match.value && ev.turnEndsAt) match.value.turnEndsAt = ev.turnEndsAt;
  animating.value = false;
  const mine = ev.by === me.value;
  const o = ev.outcome;
  if (o.winner !== null) return;
  if (o.foul) say(mine ? t('Foul: {f}', { f: t(o.foul) }) : t('{n} fouled: ball in hand!', { n: match.value?.players[ev.by]?.name ?? '' }), mine ? 'bad' : 'good');
  else if (o.assigned) say(mine ? t('You are {g}', { g: t(o.assigned === 'solids' ? 'Solids' : 'Stripes') }) : t('{n} is {g}', { n: match.value?.players[ev.by]?.name ?? '', g: t(o.assigned === 'solids' ? 'Solids' : 'Stripes') }), 'info');
  else if (o.again && mine) say(o.potted.length > 1 ? t('{n} balls!', { n: o.potted.length }) : t('Nice shot!'), 'good', 1400);
  else if (!o.again && ev.state.turn === me.value) say(t('Your turn'), 'info', 1400);
  const next = queue.shift();
  if (next) void showShot(next);
}

const sending = ref(false);
async function onShoot(shot: Shot) {
  if (!state.value || !match.value) return;
  sending.value = true;
  const before = state.value;
  try {
    const r = await post<{ seq: number; shot: Shot; outcome: ShotOutcome; state: PoolState }>(`/pool/matches/${id.value}/shot`, { ...shot, seq: seq.value });
    await showShot({ seq: r.seq, by: me.value, shot: r.shot, outcome: r.outcome, before, state: r.state });
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Shot not sent. Check your connection.'), 'error');
    if (e instanceof ApiError && e.status === 409) await load();
  } finally {
    sending.value = false;
  }
}

let off: (() => void) | undefined;
let poll: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  if (!pool.profile) void pool.loadMe().catch(() => undefined);
  await load();
  off = pool.on({
    update: (d) => d.matchId === id.value && !animating.value && load().then(() => d.reason === 'timeout' && say(t('Out of time: ball in hand to the other player'), 'bad')),
    shot: (d) => {
      if (d.matchId !== id.value) return;
      if (animating.value) queue.push(d);
      else void showShot(d);
    },
    finished: (d) => {
      if (d.matchId !== id.value) return;
      const show = () => {
        result.value = d;
        void load();
        void pool.loadMe().catch(() => undefined);
        if (d.winner === me.value) {
          sfx.bigWin();
          navigator.vibrate?.([30, 60, 30]);
        } else sfx.lose();
      };
      // Let the winning shot finish rolling first.
      const wait = () => (animating.value ? setTimeout(wait, 200) : setTimeout(show, 350));
      wait();
    },
    emote: (d) => {
      if (d.matchId !== id.value) return;
      const e = EMOTES.find((x) => x.key === d.key);
      emotes.value[d.by] = e ? `${e.icon} ${t(e.text)}` : null;
      setTimeout(() => (emotes.value[d.by] = null), 2600);
    },
  });
  // A safety net if a live update is missed.
  poll = setInterval(() => !animating.value && match.value?.status !== 'finished' && load(), 8000);
});
onBeforeUnmount(() => {
  off?.();
  clearInterval(poll);
  clearTimeout(bannerTimer);
});

// ---------- waiting room ----------
const waited = ref(0);
const tick = setInterval(() => (waited.value = match.value ? Math.floor((Date.now() - match.value.createdAt) / 1000) : 0), 500);
onBeforeUnmount(() => clearInterval(tick));
async function cancel() {
  try {
    await post(`/pool/matches/${id.value}/cancel`);
  } catch {
    /* already started */
  }
  router.push('/pool');
}
async function playBot() {
  try {
    const { match: m } = await post<{ match: PoolMatch }>('/pool/bot');
    if (m.id !== id.value) router.replace(`/pool/match/${m.id}`);
    else await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not start a match'), 'error');
  }
}
async function copyCode() {
  if (!match.value?.code) return;
  try {
    await navigator.clipboard.writeText(match.value.code);
    ui.toast(t('Room code copied'), 'success');
  } catch {
    /* shown on screen */
  }
}
async function shareCode() {
  const c = match.value?.code;
  if (!c) return;
  const text = t('Play pool with me on EchoStake! Room code: {c}', { c });
  if (navigator.share) await navigator.share({ title: 'EchoStake Pool', text, url: `${location.origin}/pool` }).catch(() => undefined);
  else await copyCode();
}
const inviteName = ref('');
async function invite() {
  try {
    await post(`/pool/rooms/${id.value}/invite`, { username: inviteName.value });
    ui.toast(t('Invite sent in chat'), 'success');
    inviteName.value = '';
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not send the invite'), 'error');
  }
}

// ---------- in game ----------
const emoteOpen = ref(false);
const menuOpen = ref(false);
async function sendEmote(key: string) {
  emoteOpen.value = false;
  const e = EMOTES.find((x) => x.key === key);
  if (e) {
    emotes.value[me.value] = `${e.icon} ${t(e.text)}`;
    setTimeout(() => (emotes.value[me.value] = null), 2600);
  }
  try {
    await post(`/pool/matches/${id.value}/emote`, { key });
  } catch {
    /* rate limited: fine */
  }
}
async function resign() {
  if (!await askConfirm(t('Resign this match? It counts as a loss.'))) return;
  menuOpen.value = false;
  try {
    await post(`/pool/matches/${id.value}/resign`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not resign'), 'error');
  }
}
async function again() {
  result.value = null;
  try {
    const { match: m } = await post<{ match: PoolMatch }>(match.value?.mode === 'friends' ? '/pool/rooms' : '/pool/quick');
    router.replace(`/pool/match/${m.id}`);
    await nextTick();
    match.value = null;
    state.value = null;
    seq.value = 0;
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not start a match'), 'error');
  }
}

const won = computed(() => result.value && result.value.winner === me.value);
const myReward = computed(() => (result.value && auth.user ? result.value.rewards[auth.user.id] ?? null : null));
const statsRows = computed(() => {
  const s = state.value?.stats;
  if (!s) return [];
  const mine = s[me.value];
  const theirs = s[them.value];
  const acc = (x: { shots: number; pots: number }) => (x.shots ? `${Math.round((x.pots / x.shots) * 100)}%` : '–');
  return [
    { k: t('Balls potted'), a: mine.pots, b: theirs.pots },
    { k: t('Shots'), a: mine.shots, b: theirs.shots },
    { k: t('Accuracy'), a: acc(mine), b: acc(theirs) },
    { k: t('Best run'), a: mine.bestRun, b: theirs.bestRun },
    { k: t('Fouls'), a: mine.fouls, b: theirs.fouls },
  ];
});
const particles = Array.from({ length: 36 }, (_, i) => ({ i, x: Math.random() * 100, d: Math.random() * 1.6, s: 0.6 + Math.random() * 0.9, r: Math.random() * 360 }));
const fmtWait = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const fs = useGameFullscreen();
</script>

<template>
  <div class="pool-match">
    <div v-if="error" class="pm-card center">
      <p>{{ error }}</p>
      <RouterLink to="/pool" class="btn btn-ghost btn-sm">{{ $t('Back to Pool') }}</RouterLink>
    </div>

    <div v-else-if="!match" class="pm-card center loading">
      <span class="spinner" aria-hidden="true" />
      <p>{{ $t('Setting up the table…') }}</p>
    </div>

    <!-- Matchmaking -->
    <div v-else-if="match.status === 'waiting' && match.mode === 'quick'" class="pm-card center wait">
      <div class="radar" aria-hidden="true"><span /><span /><span /><span class="core"><AppIcon name="pool" :size="30" /></span></div>
      <h2>{{ $t('Finding an opponent') }}</h2>
      <p class="num big">{{ fmtWait(waited) }}</p>
      <p class="muted small">{{ $t('If nobody is free in a few seconds, EchoBot will play you.') }}</p>
      <div class="row">
        <button class="btn-gold" @click="playBot">{{ $t('Play EchoBot now') }}</button>
        <button class="btn-dark" @click="cancel">{{ $t('Cancel') }}</button>
      </div>
    </div>

    <!-- Private room -->
    <div v-else-if="match.status === 'waiting' && match.mode === 'friends'" class="pm-card center wait">
      <h2>{{ $t('Your private table') }}</h2>
      <p class="muted small">{{ $t('Send this code to a friend. The match starts as soon as they join.') }}</p>
      <div class="code num" aria-live="polite">{{ match.code }}</div>
      <div class="row">
        <button class="btn-gold" @click="shareCode"><AppIcon name="share" :size="16" /> {{ $t('Share') }}</button>
        <button class="btn-dark" @click="copyCode"><AppIcon name="copy" :size="16" /> {{ $t('Copy') }}</button>
      </div>
      <form class="invite" @submit.prevent="invite">
        <input v-model="inviteName" class="input" :placeholder="$t('Or invite by username (sent in chat)')" autocomplete="off" autocapitalize="off" />
        <button class="btn-dark" type="submit" :disabled="inviteName.trim().length < 3">{{ $t('Invite') }}</button>
      </form>
      <p class="muted small">{{ $t('Waiting for your friend… {t}', { t: fmtWait(waited) }) }}</p>
      <button class="link" @click="cancel">{{ $t('Close the room') }}</button>
    </div>

    <div v-else-if="match.status === 'cancelled'" class="pm-card center">
      <p>{{ $t('This table was closed.') }}</p>
      <RouterLink to="/pool" class="btn-gold">{{ $t('Back to Pool') }}</RouterLink>
    </div>

    <!-- The game -->
    <template v-else-if="state">
      <div class="topline">
      <button type="button" class="back" :aria-label="$t('Back')" :title="$t('Back')" @click="goBack(router)"><AppIcon name="chevron-left" :size="20" /></button>
      <PoolPlayerBar
        class="thembar"
        :player="match.players[them]"
        :group="state.groups[them]"
        :balls="state.balls"
        :active="state.turn === them && match.status === 'playing'"
        :turn-ends-at="match.turnEndsAt"
        :turn-seconds="TURN_SECONDS"
        :emote="emotes[them]"
        side="top"
      />
      </div>
      <div class="table-wrap">
        <PoolTable ref="table" :balls="state.balls" :look="look" :can-shoot="canShoot" :ball-in-hand="state.ballInHand && myTurn" :kitchen="state.kitchen" @shoot="onShoot" />
        <transition name="ban"><div v-if="banner" class="banner" :class="banner.kind">{{ banner.text }}</div></transition>
        <div class="mode-tag small">{{ match.mode === 'tournament' ? $t('Tournament') : match.mode === 'friends' ? $t('Private match') : $t('Quick Match') }}<template v-if="match.round"> · {{ $t('Round {n}', { n: match.round }) }}</template></div>
      </div>
      <div class="bottom">
        <PoolPlayerBar class="mebar" :player="match.players[me]" :group="state.groups[me]" :balls="state.balls" :active="myTurn" :turn-ends-at="match.turnEndsAt" :turn-seconds="TURN_SECONDS" :emote="emotes[me]" you side="bottom" />
        <button v-if="fs.supported" class="ib" :aria-label="fs.active.value ? $t('Exit full screen') : $t('Full screen')" :title="fs.active.value ? $t('Exit full screen') : $t('Full screen')" @click="fs.toggle()"><AppIcon :name="fs.active.value ? 'shrink' : 'expand'" :size="18" /></button>
        <button class="ib" :aria-label="$t('Emotes')" @click="emoteOpen = true">😀</button>
        <button class="ib" :aria-label="$t('Settings')" @click="menuOpen = true"><AppIcon name="settings" :size="18" /></button>
      </div>
    </template>

    <!-- Result -->
    <transition name="res">
      <div v-if="result && match" class="result" :class="{ win: won }" role="dialog" :aria-label="won ? $t('You won') : $t('You lost')">
        <div v-if="won" class="confetti" aria-hidden="true">
          <i v-for="p in particles" :key="p.i" :style="{ left: `${p.x}%`, animationDelay: `${p.d}s`, transform: `scale(${p.s}) rotate(${p.r}deg)` }" />
        </div>
        <div class="rcard">
          <span class="crown"><AppIcon :name="won ? 'crown' : 'pool'" :filled="!!won" :size="56" :class="{ 'ei-gold': won }" /></span>
          <h2>{{ won ? $t('Victory!') : $t('Defeat') }}</h2>
          <p class="muted small">{{ $t(result.reason || '') }}</p>
          <div class="vs">
            <span class="side"><PlayerAvatar :avatar="match.players[me]?.avatar ?? 'a01'" :size="46" :ring="!!won" /><strong>{{ match.players[me]?.name }}</strong></span>
            <span class="score num">{{ state?.stats[me].pots ?? 0 }} – {{ state?.stats[them].pots ?? 0 }}</span>
            <span class="side"><PlayerAvatar :avatar="match.players[them]?.avatar ?? 'a12'" :size="46" :ring="!won" /><strong>{{ match.players[them]?.name }}</strong></span>
          </div>
          <table class="stats small">
            <tr v-for="r in statsRows" :key="r.k"><td class="num">{{ r.a }}</td><th>{{ r.k }}</th><td class="num">{{ r.b }}</td></tr>
          </table>
          <div v-if="myReward" class="rewards">
            <span class="rw">+{{ myReward.xp }} XP</span>
            <span class="rw"><AppIcon name="coin" :size="15" class="ei ei-gold" /> +{{ myReward.coins }}</span>
            <span v-if="myReward.rating" class="rw" :class="myReward.rating > 0 ? 'up' : 'down'"><AppIcon name="star" :size="15" filled class="ei" /> {{ myReward.rating > 0 ? '+' : '' }}{{ myReward.rating }}</span>
          </div>
          <p v-else-if="result.unrated" class="muted small">{{ $t('Too short to count: no rewards for this one.') }}</p>
          <div v-if="myReward?.achievements.length" class="ach">
            <span v-for="a in myReward.achievements" :key="a" class="badge">{{ ACHIEVEMENTS.find((x) => x.id === a)?.icon }} {{ $t(ACHIEVEMENTS.find((x) => x.id === a)?.name ?? '') }}</span>
          </div>
          <div class="row">
            <button v-if="match.mode !== 'tournament'" class="btn-gold" @click="again">{{ $t('Play again') }}</button>
            <RouterLink v-else to="/pool/tournaments" class="btn-gold">{{ $t('Tournament bracket') }}</RouterLink>
            <RouterLink to="/pool" class="btn-dark">{{ $t('Lobby') }}</RouterLink>
          </div>
        </div>
      </div>
    </transition>

    <BottomSheet v-model:open="emoteOpen" :title="$t('Emotes')">
      <div class="emotes">
        <button v-for="e in EMOTES" :key="e.key" class="emote" @click="sendEmote(e.key)"><span>{{ e.icon }}</span>{{ $t(e.text) }}</button>
      </div>
    </BottomSheet>
    <BottomSheet v-model:open="menuOpen" :title="$t('Settings')">
      <div class="menu">
        <button class="li" @click="sfx.toggle()"><AppIcon :name="soundOn ? 'volume' : 'mute'" :size="18" /> {{ soundOn ? $t('Sound on') : $t('Sound off') }}</button>
        <RouterLink to="/pool" class="li"><AppIcon name="home" :size="18" /> {{ $t('Lobby (the match keeps going)') }}</RouterLink>
        <button v-if="match?.status === 'playing'" class="li danger" @click="resign"><AppIcon name="flag" :size="18" /> {{ $t('Resign') }}</button>
      </div>
    </BottomSheet>
  </div>
</template>

<style scoped>
.pool-match {
  --gd: #d6b46a;
  --mi: #39dda0;
  --iv: #f5f1e7;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* The game covers the whole screen (app bars included); sheets and toasts stay above it. */
  position: fixed;
  inset: 0;
  z-index: 50;
  height: 100dvh;
  padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  background: radial-gradient(90% 60% at 50% 40%, rgba(7, 91, 60, 0.45), transparent 70%), #0b0f0d;
  color: var(--iv);
  overflow: hidden;
}
@media (max-width: 1022px) {
  .pool-match {
    gap: 6px;
  }
}
.topline {
  display: flex;
  align-items: center;
  gap: 8px;
}
.thembar {
  flex: 1;
  min-width: 0;
}
.back {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 12px;
  background: rgba(245, 241, 231, 0.06);
  border: 1px solid rgba(214, 180, 106, 0.3);
  color: #f5f1e7;
}
.back:active {
  transform: scale(0.94);
}
.table-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}
.bottom {
  display: flex;
  gap: 8px;
  align-items: center;
}
.mebar {
  flex: 1;
  min-width: 0;
}
.ib {
  width: 48px;
  height: 48px;
  flex: none;
  border-radius: 14px;
  border: 1px solid rgba(214, 180, 106, 0.3);
  background: linear-gradient(180deg, #1a201d, #101412);
  color: var(--iv);
  font-size: 20px;
  display: grid;
  place-items: center;
}
.mode-tag {
  position: absolute;
  top: 8px;
  right: 10px;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(16, 20, 18, 0.7);
  color: var(--gd);
  font-weight: 700;
  pointer-events: none;
}
.banner {
  position: absolute;
  top: 38%;
  left: 50%;
  transform: translate(-50%, -50%);
  padding: 10px 20px;
  border-radius: 16px;
  font-weight: 900;
  font-size: 18px;
  letter-spacing: 0.02em;
  background: rgba(16, 20, 18, 0.88);
  border: 1px solid rgba(245, 241, 231, 0.2);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  pointer-events: none;
  white-space: nowrap;
  z-index: 3;
}
.banner.good {
  color: var(--mi);
  border-color: rgba(57, 221, 160, 0.5);
}
.banner.bad {
  color: #ff9b85;
  border-color: rgba(224, 83, 58, 0.5);
}
.banner.info {
  color: var(--gd);
  border-color: rgba(214, 180, 106, 0.5);
}
.ban-enter-active,
.ban-leave-active {
  transition: transform 0.25s, opacity 0.25s;
}
.ban-enter-from,
.ban-leave-to {
  opacity: 0;
  transform: translate(-50%, -40%) scale(0.92);
}
.pm-card {
  margin: auto;
  width: min(100%, 460px);
  padding: 28px 22px;
  border-radius: 24px;
  background: linear-gradient(160deg, rgba(16, 20, 18, 0.95), rgba(7, 91, 60, 0.35));
  border: 1px solid rgba(214, 180, 106, 0.25);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
}
.center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  text-align: center;
}
.pm-card h2 {
  margin: 4px 0 0;
  font-family: var(--display);
}
.big {
  font-size: 34px;
  font-weight: 800;
  margin: 0;
  color: var(--gd);
}
.muted {
  color: rgba(245, 241, 231, 0.6);
}
.row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: center;
}
.btn-gold,
.btn-dark {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 46px;
  padding: 0 20px;
  border-radius: 14px;
  font-weight: 800;
  border: 0;
}
.btn-gold {
  background: linear-gradient(135deg, #f3dc9c, var(--gd) 45%, #a9873d);
  color: #101412;
  box-shadow: 0 8px 22px rgba(214, 180, 106, 0.3);
}
.btn-dark {
  background: rgba(245, 241, 231, 0.08);
  border: 1px solid rgba(245, 241, 231, 0.18);
  color: var(--iv);
}
.link {
  border: 0;
  background: none;
  color: rgba(245, 241, 231, 0.6);
  text-decoration: underline;
}
.radar {
  position: relative;
  width: 140px;
  height: 140px;
  margin-bottom: 4px;
}
.radar span {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 2px solid rgba(57, 221, 160, 0.5);
  animation: radar 2.4s ease-out infinite;
}
.radar span:nth-child(2) {
  animation-delay: 0.8s;
}
.radar span:nth-child(3) {
  animation-delay: 1.6s;
}
.radar .core {
  inset: 38px;
  border: 0;
  display: grid;
  place-items: center;
  font-size: 46px;
  animation: spin 3s linear infinite;
  background: radial-gradient(circle, rgba(214, 180, 106, 0.3), transparent 70%);
}
@keyframes radar {
  from {
    transform: scale(0.35);
    opacity: 1;
  }
  to {
    transform: scale(1);
    opacity: 0;
  }
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.code {
  margin: 6px 0;
  padding: 10px 18px;
  border-radius: 16px;
  background: rgba(214, 180, 106, 0.12);
  border: 1px dashed rgba(214, 180, 106, 0.6);
  color: var(--gd);
  font-size: 34px;
  font-weight: 900;
  letter-spacing: 0.3em;
}
.invite {
  display: flex;
  gap: 8px;
  width: 100%;
}
.invite .input {
  flex: 1;
}
.loading .spinner {
  width: 46px;
  height: 46px;
  border-radius: 50%;
  border: 3px solid rgba(214, 180, 106, 0.2);
  border-top-color: var(--gd);
  animation: spin 0.9s linear infinite;
}
/* Result */
.result {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(5, 7, 6, 0.72);
  backdrop-filter: blur(4px);
  overflow: hidden;
}
.rcard {
  position: relative;
  width: min(100%, 440px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 24px 20px;
  border-radius: 26px;
  background: linear-gradient(160deg, #141a17, #0c100e);
  border: 1px solid rgba(245, 241, 231, 0.12);
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6);
  text-align: center;
  animation: pop 0.45s cubic-bezier(0.2, 1.4, 0.4, 1);
}
.win .rcard {
  border-color: rgba(214, 180, 106, 0.55);
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6), 0 0 60px rgba(214, 180, 106, 0.2);
}
.crown {
  font-size: 44px;
}
.rcard h2 {
  margin: 0;
  font-family: var(--display);
  font-size: 34px;
}
.win .rcard h2 {
  background: linear-gradient(180deg, #fff6d8, var(--gd));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.vs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
}
.side {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.side strong {
  font-size: 13px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.score {
  font-size: 30px;
  font-weight: 900;
  color: var(--gd);
}
.stats {
  width: 100%;
  border-collapse: collapse;
}
.stats td,
.stats th {
  padding: 5px 4px;
  border-bottom: 1px solid rgba(245, 241, 231, 0.07);
}
.stats th {
  color: rgba(245, 241, 231, 0.55);
  font-weight: 600;
}
.stats td:first-child {
  text-align: left;
  color: var(--mi);
  font-weight: 800;
}
.stats td:last-child {
  text-align: right;
  font-weight: 800;
}
.rewards {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}
.rw {
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(214, 180, 106, 0.14);
  border: 1px solid rgba(214, 180, 106, 0.4);
  color: var(--gd);
  font-weight: 800;
}
.rw.up {
  color: var(--mi);
  border-color: rgba(57, 221, 160, 0.4);
  background: rgba(57, 221, 160, 0.1);
}
.rw.down {
  color: #ff9b85;
}
.ach {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: center;
}
.badge {
  padding: 4px 10px;
  border-radius: 10px;
  background: linear-gradient(135deg, rgba(214, 180, 106, 0.25), rgba(7, 91, 60, 0.3));
  font-weight: 700;
  font-size: 13px;
}
.confetti {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.confetti i {
  position: absolute;
  top: -20px;
  width: 8px;
  height: 14px;
  border-radius: 2px;
  background: linear-gradient(180deg, #fff1c2, var(--gd));
  animation: fall 2.8s cubic-bezier(0.3, 0.6, 0.5, 1) forwards;
}
.confetti i:nth-child(3n) {
  width: 10px;
  height: 10px;
  border-radius: 50%;
}
.confetti i:nth-child(5n) {
  background: var(--mi);
}
@keyframes fall {
  to {
    top: 105%;
    transform: translateX(40px) rotate(540deg);
    opacity: 0.2;
  }
}
@keyframes pop {
  from {
    transform: scale(0.85);
    opacity: 0;
  }
}
.res-enter-active,
.res-leave-active {
  transition: opacity 0.3s;
}
.res-enter-from,
.res-leave-to {
  opacity: 0;
}
.emotes {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  padding: 6px 16px 18px;
}
.emote {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 0 12px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font-weight: 700;
}
.emote span {
  font-size: 22px;
}
.menu {
  display: flex;
  flex-direction: column;
  padding: 4px 16px 18px;
}
.li {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 50px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  color: inherit;
  font-weight: 600;
  text-align: left;
}
.danger {
  color: var(--danger);
}
@media (prefers-reduced-motion: reduce) {
  .radar span,
  .radar .core,
  .confetti i,
  .rcard {
    animation: none;
  }
}
</style>
