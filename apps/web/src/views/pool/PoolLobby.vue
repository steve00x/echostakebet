<script setup lang="ts">
// EchoStake Pool: the landing screen.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import BottomSheet from '@/components/BottomSheet.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import OnlineDot from '@/components/ui/OnlineDot.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { useBadges } from '@/stores/badges';
import { presenceLabel, usePresenceOf, type Presence } from '@/stores/presence';
import PoolTable from '@/components/pool/PoolTable.vue';
import PoolBall from '@/components/pool/PoolBall.vue';
import { ApiError, get, post } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { usePool, type PoolMatch, type PoolPlayer } from '@/stores/pool';
import { rack } from '@shared/pool';
import { ACHIEVEMENTS, xpForLevel } from '@shared/pool-items';
import { t } from '@/i18n';

const auth = useAuth();
const ui = useUi();
const pool = usePool();
const router = useRouter();
const showBalls = rack();
const busy = ref<string | null>(null);
interface Past { id: number; mode: string; opponent: PoolPlayer | null; won: boolean; reason: string | null; myPots: number; theirPots: number; at: number }
const recent = ref<Past[]>([]);

// Friends to challenge: chat contacts and recent opponents, online first.
interface Friend { userId: number; name: string; username: string | null; avatar: string; level: number; chat: boolean; presence: Presence | null }
const friends = ref<Friend[]>([]);
const presence = usePresenceOf(() => friends.value.map((f) => f.userId));
const liveOf = (f: Friend) => presence.of(f.userId) ?? f.presence;
const shownFriends = computed(() =>
  [...friends.value].sort((a, b) => Number(!!liveOf(b)?.online) - Number(!!liveOf(a)?.online)).slice(0, 8),
);
const onlineCount = computed(() => friends.value.filter((f) => liveOf(f)?.online).length);
async function loadFriends() {
  if (!auth.loggedIn) return;
  try {
    friends.value = (await get<{ friends: Friend[] }>('/pool/friends')).friends;
  } catch {
    /* keep the last list */
  }
}
const friendsTimer = setInterval(loadFriends, 60_000);
onBeforeUnmount(() => clearInterval(friendsTimer));
async function challenge(f: Friend) {
  if (needLogin()) return;
  busy.value = `ch-${f.userId}`;
  try {
    const { match } = await post<{ match: PoolMatch }>('/pool/challenge', { userId: f.userId });
    ui.toast(t('Challenge sent to {name}. Waiting for them to join…', { name: f.name }), 'success');
    router.push(`/pool/match/${match.id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not send the challenge'), 'error');
  } finally {
    busy.value = null;
  }
}

onMounted(async () => {
  if (!auth.loggedIn) return;
  void loadFriends();
  try {
    await pool.loadMe();
    recent.value = (await get<{ matches: Past[] }>('/pool/history')).matches.slice(0, 5);
  } catch {
    /* shown as empty */
  }
});

const p = computed(() => pool.profile);
const levelProgress = computed(() => {
  if (!p.value) return 0;
  const a = xpForLevel(p.value.level);
  const b = xpForLevel(p.value.level + 1);
  return Math.min(1, (p.value.xp - a) / (b - a));
});
const look = computed(() => ({ cloth: p.value?.equipped.cloth ?? 'cloth-emerald', cue: p.value?.equipped.cue ?? 'cue-maple', balls: p.value?.equipped.balls ?? 'balls-classic' }));

function needLogin() {
  if (auth.loggedIn) return false;
  router.push({ name: 'login', query: { redirect: '/pool' } });
  return true;
}
async function go(path: '/pool/quick' | '/pool/bot' | '/pool/rooms', key: string, body?: object) {
  if (needLogin()) return;
  busy.value = key;
  try {
    const { match } = await post<{ match: PoolMatch }>(path, body ?? {});
    router.push(`/pool/match/${match.id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not start a match'), 'error');
  } finally {
    busy.value = null;
  }
}
const friendsOpen = ref(false);
const rulesOpen = ref(false);
const code = ref('');
async function joinRoom() {
  busy.value = 'join';
  try {
    const { match } = await post<{ match: PoolMatch }>('/pool/rooms/join', { code: code.value });
    router.push(`/pool/match/${match.id}`);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('No room with that code'), 'error');
  } finally {
    busy.value = null;
  }
}
const modes = computed(() => [
  { key: 'quick', title: t('Quick Match'), sub: t('Matched in seconds, against a player or EchoBot'), icon: 'bolt', click: () => go('/pool/quick', 'quick') },
  { key: 'friends', title: t('Play with Friends'), sub: t('Private room with a code to share'), icon: 'users', click: () => (needLogin() ? null : (friendsOpen.value = true)) },
  { key: 'tour', title: t('Tournaments'), sub: t('8-player knockout cups, win coins and the crown'), icon: 'crown', click: () => router.push('/pool/tournaments') },
  { key: 'practice', title: t('Practice Mode'), sub: t('Free play with aiming help and shot stats'), icon: 'target', click: () => router.push('/pool/practice') },
  { key: 'board', title: t('Leaderboard'), sub: t('Daily, weekly and all-time rankings'), icon: 'trophy', click: () => router.push('/pool/leaderboard') },
  { key: 'cues', title: t('Cue Collection'), sub: t('Cues, cloths and ball sets to unlock'), icon: 'sparkle', click: () => router.push('/pool/cues') },
]);
const ago = (ts: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(ts);
// VIP members get a gold name and a crown frame.
const badgeStore = useBadges();
const vipOf = (id: number | null | undefined) => !!badgeStore.of(id)?.vip;
</script>

<template>
  <div class="pool-lobby">
    <div class="glow g1" aria-hidden="true" />
    <div class="glow g2" aria-hidden="true" />

    <section class="hero">
      <div class="copy">
        <!-- The EchoStake Pool lockup: same spaced champagne-gold letters as the sign in the 3D room. -->
        <header class="lockup">
          <h1 class="wordmark" aria-label="EchoStake Pool">ECHOSTAKE</h1>
          <p class="sub">{{ $t('The premium billiards experience') }}</p>
          <span class="rule" aria-hidden="true" />
          <p class="cta">{{ $t('Play') }} <i>•</i> {{ $t('Compete') }} <i>•</i> {{ $t('Win') }}</p>
        </header>

        <div v-if="p" class="me">
          <PlayerAvatar :avatar="p.avatar" :photo="auth.photo" :size="54" ring />
          <div class="me-txt">
            <strong>{{ p.name }}</strong>
            <span class="lvl-row">
              <span class="lvl">{{ $t('Level {n}', { n: p.level }) }}</span>
              <span class="xpbar"><span :style="{ width: `${levelProgress * 100}%` }" /></span>
            </span>
            <span class="chips small">
              <span class="chip-g"><AppIcon name="coin" :size="16" class="ei ei-gold" /> <b class="num">{{ p.coins.toLocaleString() }}</b></span>
              <span class="chip-g"><AppIcon name="star" :size="15" filled class="ei ei-gold" /> <b class="num">{{ p.rating }}</b></span>
              <span class="chip-g">{{ p.wins }}W · {{ p.losses }}L</span>
              <span v-if="p.streak >= 2" class="chip-g hot"><AppIcon name="fire" :size="14" class="ei" /> {{ p.streak }}</span>
            </span>
          </div>
        </div>
        <div v-else-if="!auth.loggedIn" class="me guest small">{{ $t('Log in to play matches, earn coins and climb the rankings. Practice is open to everyone.') }}</div>

        <RouterLink v-if="pool.current && pool.current.status !== 'finished'" :to="`/pool/match/${pool.current.id}`" class="resume">
          <span class="live-dot" /> {{ pool.current.status === 'waiting' ? $t('Back to your waiting room') : $t('Resume your match') }}
          <AppIcon name="chevron-right" :size="16" />
        </RouterLink>

        <button class="play-now" :disabled="busy === 'quick'" :aria-busy="busy === 'quick'" @click="go('/pool/quick', 'quick')">
          <span class="shine" aria-hidden="true" />
          <span class="pn-main">{{ $t('PLAY NOW') }}</span>
          <span class="pn-sub">{{ $t('Quick Match · free') }}</span>
        </button>
        <button class="link-btn small" @click="rulesOpen = true"><AppIcon name="info" :size="14" /> {{ $t('How to play 8-ball') }}</button>
      </div>

      <div class="stage">
        <div class="frame">
          <PoolTable :balls="showBalls" :look="look" :can-shoot="false" showcase />
        </div>
      </div>
    </section>

    <section class="modes">
      <button v-for="m in modes" :key="m.key" class="mode" :class="m.key" :disabled="busy === m.key" @click="m.click()">
        <span class="mi"><AppIcon :name="m.icon" :size="24" :filled="m.icon === 'crown'" /></span>
        <span class="mt"><strong>{{ m.title }}</strong><span class="small">{{ m.sub }}</span></span>
        <AppIcon name="chevron-right" :size="18" class="mc" />
      </button>
    </section>

    <section v-if="auth.loggedIn" class="panel friends">
      <div class="fh">
        <h2>{{ $t('Friends') }}</h2>
        <span v-if="onlineCount" class="small on-count"><i class="dot" />{{ $t('{n} online', { n: onlineCount }) }}</span>
      </div>
      <div v-if="!friends.length" class="empty-p small">
        <AppIcon name="users" :size="22" />
        <span>{{ $t('Chat with players or play a few matches: they appear here so you can challenge them.') }}</span>
      </div>
      <ul v-else class="flist">
        <li v-for="f in shownFriends" :key="f.userId" class="fr">
          <span class="avw" :class="{ 'vip-frame': vipOf(f.userId) }"><PlayerAvatar :avatar="f.avatar" :size="40" /><OnlineDot :user-id="f.userId" :size="12" /></span>
          <span class="fn">
            <strong><span :class="{ 'vip-name': vipOf(f.userId) }">{{ f.name }}</span><UserBadges :user-id="f.userId" :size="13" /></strong>
            <span class="small" :class="liveOf(f)?.online ? 'is-on' : 'muted'">{{ presenceLabel(liveOf(f)) || $t('Lv {n}', { n: f.level }) }}</span>
          </span>
          <button
            class="ch"
            :class="{ hot: liveOf(f)?.online }"
            :disabled="!!busy || (!f.username && !f.chat)"
            :title="!f.username && !f.chat ? $t('They need a username first') : ''"
            @click="challenge(f)"
          >
            <AppIcon name="pool" :size="16" class="ei" /> {{ $t('Challenge') }}
          </button>
        </li>
      </ul>
    </section>

    <section v-if="auth.loggedIn" class="lower">
      <div class="panel">
        <h2>{{ $t('Recent matches') }}</h2>
        <div v-if="!recent.length" class="empty-p small">
          <PoolBall :n="8" :size="34" />
          <span>{{ $t('No matches yet. Hit PLAY NOW: your first opponent is seconds away.') }}</span>
        </div>
        <div v-for="r in recent" :key="r.id" class="hrow">
          <PlayerAvatar :avatar="r.opponent?.avatar ?? 'a12'" :size="30" />
          <span class="hn"><strong>{{ r.opponent?.name ?? '?' }}</strong><span class="small muted">{{ ago(r.at) }} · {{ r.myPots }}-{{ r.theirPots }}</span></span>
          <span class="res" :class="r.won ? 'w' : 'l'">{{ r.won ? $t('WIN') : $t('LOSS') }}</span>
        </div>
      </div>
      <div v-if="p" class="panel">
        <h2>{{ $t('Achievements') }}</h2>
        <div class="badges">
          <span v-for="a in ACHIEVEMENTS" :key="a.id" class="badge" :class="{ got: p.achievements.includes(a.id) }" :title="`${a.name}: ${a.text}`">
            <span class="bi">{{ a.icon }}</span><span class="bn small">{{ $t(a.name) }}</span>
          </span>
        </div>
        <p class="small muted acc">{{ p.accuracy !== null ? $t('Shot accuracy: {n}%', { n: p.accuracy }) : $t('Play a match to see your shot accuracy.') }}</p>
      </div>
    </section>

    <p class="small muted fine">{{ $t('Free to play. Coins are earned by playing and unlock looks only: they can not be bought or cashed out.') }}</p>

    <BottomSheet v-model:open="friendsOpen" :title="$t('Play with Friends')">
      <div class="sheet">
        <button class="btn btn-primary btn-block big" :disabled="busy === 'room'" @click="go('/pool/rooms', 'room')">{{ $t('Create a private room') }}</button>
        <p class="small muted">{{ $t('You get a code to send your friend, or invite them straight from chat.') }}</p>
        <form class="join" @submit.prevent="joinRoom">
          <input v-model="code" class="input num" maxlength="8" :placeholder="$t('Room code')" autocomplete="off" @input="code = code.toUpperCase().replace(/\s+/g, '')" />
          <button class="btn btn-ghost" type="submit" :disabled="code.length < 4 || busy === 'join'">{{ $t('Join') }}</button>
        </form>
      </div>
    </BottomSheet>

    <BottomSheet v-model:open="rulesOpen" :title="$t('How to play 8-ball')">
      <ol class="rules">
        <li>{{ $t('Break from behind the line. Then the first ball you pot decides your group: solids (1-7) or stripes (9-15).') }}</li>
        <li>{{ $t('Pot your group, then the 8 ball to win. Pot the 8 early and you lose.') }}</li>
        <li>{{ $t('Each shot must hit one of your balls first, and then a ball must reach a cushion or drop.') }}</li>
        <li>{{ $t('A foul (cue ball potted, wrong ball first, nothing hit) gives your opponent ball in hand.') }}</li>
        <li>{{ $t('You have {n} seconds for each shot. Drag on the table to aim, set power and spin, then SHOOT.', { n: 40 }) }}</li>
      </ol>
    </BottomSheet>
  </div>
</template>

<style scoped>
.pool-lobby {
  --em: #075b3c;
  --bk: #101412;
  --gd: #d6b46a;
  --iv: #f5f1e7;
  --mi: #39dda0;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 18px;
  border-radius: 28px;
  background: radial-gradient(120% 80% at 80% 0%, rgba(7, 91, 60, 0.55), transparent 60%), linear-gradient(180deg, #0c100e, var(--bk));
  color: var(--iv);
  overflow: hidden;
  isolation: isolate;
}
.glow {
  position: absolute;
  z-index: -1;
  border-radius: 50%;
  filter: blur(70px);
  opacity: 0.5;
  pointer-events: none;
}
.g1 {
  width: 420px;
  height: 420px;
  right: -120px;
  top: -140px;
  background: rgba(57, 221, 160, 0.25);
}
.g2 {
  width: 360px;
  height: 360px;
  left: -160px;
  bottom: -160px;
  background: rgba(214, 180, 106, 0.18);
}
.hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 24px;
  align-items: center;
}
.lockup {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin: 6px 0 16px;
}
.wordmark {
  margin: 0;
  font-family: var(--display);
  font-weight: 800;
  font-size: clamp(32px, 4.6vw, 52px);
  line-height: 1;
  letter-spacing: 0.16em;
  /* letter-spacing adds space after the last letter too; pull it back so it stays centred */
  margin-right: -0.16em;
  background: linear-gradient(180deg, #fff3cf 0%, #e6c987 45%, #d6b46a 55%, #a8823a 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  filter: drop-shadow(0 0 18px rgba(57, 221, 160, 0.22)) drop-shadow(0 2px 0 rgba(60, 40, 10, 0.6));
}
.sub {
  margin: 0;
  font-size: clamp(12px, 1.4vw, 14px);
  font-weight: 800;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--mi);
}
.rule {
  width: min(100%, 340px);
  height: 1px;
  background: linear-gradient(90deg, rgba(214, 180, 106, 0.9), rgba(214, 180, 106, 0.15));
}
.cta {
  margin: 0;
  font-size: clamp(13px, 1.5vw, 15px);
  font-weight: 800;
  letter-spacing: 0.24em;
  text-transform: uppercase;
  color: #ead7a4;
}
.cta i {
  font-style: normal;
  color: rgba(214, 180, 106, 0.7);
  margin: 0 0.25em;
}
.me {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  margin-bottom: 14px;
  border-radius: 18px;
  background: linear-gradient(135deg, rgba(16, 20, 18, 0.85), rgba(7, 91, 60, 0.35));
  border: 1px solid rgba(214, 180, 106, 0.25);
}
.me.guest {
  color: rgba(245, 241, 231, 0.75);
}
.me-txt {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.me-txt strong {
  font-size: 17px;
}
.lvl-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.lvl {
  color: var(--gd);
  font-weight: 800;
  font-size: 13px;
  white-space: nowrap;
}
.xpbar {
  flex: 1;
  height: 6px;
  border-radius: 4px;
  background: rgba(245, 241, 231, 0.12);
  overflow: hidden;
}
.xpbar span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--mi), var(--gd));
  border-radius: 4px;
}
.chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.chip-g {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(245, 241, 231, 0.08);
  border: 1px solid rgba(245, 241, 231, 0.1);
}
.chip-g b {
  color: var(--gd);
}
.chip-g.hot {
  border-color: rgba(224, 83, 58, 0.5);
  color: #ffb199;
}
.resume {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 8px 14px;
  border-radius: 999px;
  background: rgba(57, 221, 160, 0.12);
  border: 1px solid rgba(57, 221, 160, 0.45);
  color: var(--mi);
  font-weight: 800;
}
.live-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--mi);
  box-shadow: 0 0 10px var(--mi);
  animation: pulse 1.4s ease-in-out infinite;
}
.play-now {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: min(100%, 400px);
  min-height: 82px;
  border: 0;
  border-radius: 22px;
  background: linear-gradient(135deg, #f3dc9c 0%, var(--gd) 42%, #a9873d 100%);
  color: var(--bk);
  box-shadow: 0 16px 40px rgba(214, 180, 106, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.35) inset, 0 -4px 0 rgba(0, 0, 0, 0.18) inset;
  overflow: hidden;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.2s;
}
.play-now:hover {
  transform: translateY(-2px);
  box-shadow: 0 22px 48px rgba(214, 180, 106, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.4) inset;
}
.play-now:active {
  transform: scale(0.98);
}
.pn-main {
  font-family: var(--display);
  font-size: 30px;
  font-weight: 900;
  letter-spacing: 0.14em;
}
.pn-sub {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.1em;
  opacity: 0.7;
  text-transform: uppercase;
}
.shine {
  position: absolute;
  top: 0;
  left: -40%;
  width: 30%;
  height: 100%;
  background: linear-gradient(100deg, transparent, rgba(255, 255, 255, 0.55), transparent);
  transform: skewX(-20deg);
  animation: shine 3.2s ease-in-out infinite;
}
@keyframes shine {
  0%, 55% { left: -40%; }
  100% { left: 130%; }
}
.link-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  border: 0;
  background: none;
  color: rgba(245, 241, 231, 0.7);
  font-weight: 700;
}
.stage {
  position: relative;
}
.frame {
  display: flex;
  height: clamp(260px, 36vw, 420px);
  padding: 8px;
  border-radius: 28px;
  background: linear-gradient(135deg, rgba(214, 180, 106, 0.55), rgba(16, 20, 18, 0.2) 40%, rgba(57, 221, 160, 0.35));
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
}
.modes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.mode {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  min-height: 84px;
  border-radius: 20px;
  border: 1px solid rgba(214, 180, 106, 0.18);
  background: linear-gradient(135deg, rgba(245, 241, 231, 0.05), rgba(7, 91, 60, 0.18));
  color: var(--iv);
  text-align: left;
  transition: transform 0.15s, border-color 0.2s, background 0.2s;
}
.mode:hover {
  transform: translateY(-2px);
  border-color: rgba(214, 180, 106, 0.55);
  background: linear-gradient(135deg, rgba(245, 241, 231, 0.08), rgba(7, 91, 60, 0.32));
}
.mi {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  flex: none;
  border-radius: 14px;
  background: radial-gradient(circle at 35% 30%, rgba(214, 180, 106, 0.35), rgba(16, 20, 18, 0.6));
  border: 1px solid rgba(214, 180, 106, 0.35);
  font-size: 24px;
  color: var(--gold);
}
.mt {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mt strong {
  font-size: 16px;
}
.mt .small {
  color: rgba(245, 241, 231, 0.62);
}
.mc {
  color: var(--gd);
  flex: none;
}
.lower {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}
.panel {
  padding: 14px 16px;
  border-radius: 20px;
  background: rgba(16, 20, 18, 0.75);
  border: 1px solid rgba(245, 241, 231, 0.08);
}
.friends .fh {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.on-count {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #22c55e;
  font-weight: 800;
}
.on-count .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #22c55e;
}
.flist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 8px;
}
.fr {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 14px;
  background: rgba(245, 241, 231, 0.04);
}
.fn {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.fn strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.is-on {
  color: #22c55e;
  font-weight: 700;
}
.ch {
  min-height: 36px;
  padding: 0 12px;
  border-radius: 12px;
  border: 1px solid rgba(214, 180, 106, 0.45);
  background: rgba(214, 180, 106, 0.1);
  color: var(--gd);
  font-weight: 800;
  white-space: nowrap;
}
.ch.hot {
  border: 0;
  background: linear-gradient(135deg, #e9cf8d, #d6b46a 50%, #a9873d);
  color: #101412;
}
.ch:disabled {
  opacity: 0.5;
}
.panel h2 {
  margin: 0 0 10px;
  font-size: 13px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--gd);
}
.empty-p {
  display: flex;
  align-items: center;
  gap: 10px;
  color: rgba(245, 241, 231, 0.65);
}
.hrow {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px solid rgba(245, 241, 231, 0.06);
}
.hn {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.hn .muted {
  color: rgba(245, 241, 231, 0.5);
}
.res {
  padding: 2px 10px;
  border-radius: 8px;
  font-weight: 900;
  font-size: 12px;
  letter-spacing: 0.08em;
}
.res.w {
  background: rgba(57, 221, 160, 0.15);
  color: var(--mi);
}
.res.l {
  background: rgba(224, 83, 58, 0.15);
  color: #ff9b85;
}
.badges {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
  gap: 8px;
}
.badge {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 8px 4px;
  border-radius: 14px;
  background: rgba(245, 241, 231, 0.04);
  text-align: center;
  filter: grayscale(1);
  opacity: 0.4;
}
.badge.got {
  filter: none;
  opacity: 1;
  background: linear-gradient(135deg, rgba(214, 180, 106, 0.2), rgba(7, 91, 60, 0.25));
  border: 1px solid rgba(214, 180, 106, 0.4);
}
.bi {
  font-size: 22px;
}
.bn {
  line-height: 1.15;
}
.acc {
  margin: 10px 0 0;
  color: rgba(245, 241, 231, 0.6);
}
.fine {
  margin: 0;
  text-align: center;
  color: rgba(245, 241, 231, 0.5);
}
.sheet {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 6px 16px 18px;
}
.big {
  min-height: 52px;
}
.join {
  display: flex;
  gap: 8px;
}
.join .input {
  flex: 1;
  letter-spacing: 0.2em;
  font-size: 18px;
  text-align: center;
}
.rules {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 8px 20px 20px 36px;
}
@keyframes pulse {
  50% {
    opacity: 0.4;
  }
}
@media (max-width: 900px) {
  .hero {
    grid-template-columns: 1fr;
  }
  .lockup {
    align-items: center;
    text-align: center;
  }
  .rule {
    background: linear-gradient(90deg, rgba(214, 180, 106, 0), rgba(214, 180, 106, 0.9) 50%, rgba(214, 180, 106, 0));
  }
  .stage {
    order: -1;
  }
  /* The preview sits above the text on phones: keep its shadow from darkening the wordmark. */
  .copy {
    position: relative;
    z-index: 1;
  }
  .frame {
    box-shadow: 0 14px 30px rgba(0, 0, 0, 0.45);
  }
  .modes {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .lower {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 520px) {
  .pool-lobby {
    padding: 14px;
    border-radius: 22px;
  }
  .modes {
    grid-template-columns: 1fr;
  }
  .mode {
    min-height: 72px;
    padding: 12px 14px;
  }
  .play-now {
    width: 100%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .shine,
  .live-dot {
    animation: none;
  }
}
</style>
