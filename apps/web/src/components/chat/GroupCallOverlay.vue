<script setup lang="ts">
// The full-screen group call: ringing (Join / Not now), in the call (a tile for
// each person, lit up while they talk; mute, leave) and "call ended".
import { computed } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import { useGroupCalls } from '@/stores/groupCalls';
import { t } from '@/i18n';

const g = useGroupCalls();
const tiles = computed(() => g.inCall);
// More than 4 people: smaller tiles, so all 8 fit on a phone screen.
const many = computed(() => tiles.value.length > 4);
const status = (id: number) => {
  if (id === g.me) return g.muted ? t('Muted') : '';
  const l = g.links[id];
  return l === 'connected' ? '' : l === 'failed' ? t("Couldn't connect") : t('Connecting…');
};
const ringingText = computed(() => (g.ringingCount ? t('Ringing {n} more…', { n: g.ringingCount }) : tiles.value.length < 2 ? t('Waiting for others to join…') : ''));
</script>

<template>
  <transition name="call">
    <div v-if="g.phase !== 'idle' && g.call" class="gcall" role="dialog" :aria-label="$t('Group call')">
      <div class="glow" aria-hidden="true" />
      <p class="brand small"><AppIcon name="lock" :size="13" /> {{ $t('EchoStake group call') }}</p>

      <!-- Ringing -->
      <template v-if="g.phase === 'incoming'">
        <div class="head">
          <div class="stack">
            <PlayerAvatar v-for="p in tiles.slice(0, 3)" :key="p.id" :avatar="p.avatar" :size="72" />
          </div>
          <h2>{{ g.call.group }}</h2>
          <p class="st">{{ $t('{name} is calling the group', { name: g.call.startedBy.username }) }}</p>
          <p class="small faint">{{ $t('{n} of {max} in the call', { n: tiles.length, max: g.call.max }) }}</p>
        </div>
        <div class="btns wide">
          <button class="cb red" :aria-label="$t('Not now')" @click="g.decline()"><AppIcon name="phone" :size="28" class="down" /><span>{{ $t('Not now') }}</span></button>
          <button class="cb green" :aria-label="$t('Join')" @click="g.join(g.call.id)"><AppIcon name="phone" :size="28" /><span>{{ $t('Join') }}</span></button>
        </div>
      </template>

      <!-- In the call -->
      <template v-else-if="g.phase === 'active' || g.phase === 'joining'">
        <div class="top">
          <h2>{{ g.call.group }}</h2>
          <p class="st live">{{ g.phase === 'joining' ? $t('Joining…') : g.timer }}</p>
        </div>
        <ul class="grid" :class="{ many }">
          <li v-for="p in tiles" :key="p.id" class="tile" :class="{ talk: g.speaking.includes(p.id), bad: g.links[p.id] === 'failed' }">
            <span class="av"><PlayerAvatar :avatar="p.avatar" :size="many ? 50 : 76" /></span>
            <strong>{{ p.id === g.me ? $t('You') : p.username }}</strong>
            <span v-if="status(p.id)" class="small faint">{{ status(p.id) }}</span>
          </li>
        </ul>
        <p v-if="ringingText" class="small faint ringing">{{ ringingText }}</p>
        <div class="btns">
          <button class="cb dark" :class="{ on: g.muted }" :aria-pressed="g.muted" :aria-label="g.muted ? $t('Unmute') : $t('Mute')" @click="g.toggleMute()">
            <AppIcon :name="g.muted ? 'mute' : 'volume'" :size="26" /><span>{{ g.muted ? $t('Unmute') : $t('Mute') }}</span>
          </button>
          <button class="cb red" :aria-label="$t('Leave')" @click="g.leave()"><AppIcon name="phone" :size="28" class="down" /><span>{{ $t('Leave') }}</span></button>
        </div>
      </template>

      <!-- Ended -->
      <template v-else>
        <div class="head">
          <h2>{{ g.call.group }}</h2>
          <p class="st">{{ g.endedText }}</p>
        </div>
        <div class="end"><button class="btn btn-primary" @click="g.dismiss()">{{ $t('Close') }}</button></div>
      </template>
    </div>
  </transition>
</template>

<style scoped>
.gcall {
  position: fixed;
  inset: 0;
  z-index: 85;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: max(28px, env(safe-area-inset-top)) 20px max(36px, env(safe-area-inset-bottom));
  background: radial-gradient(120% 70% at 50% 25%, #0f3d2b 0%, #06140e 55%, #030504 100%);
  color: #f7f5ef;
  overflow-x: hidden;
  overflow-y: auto;
}
.gcall > *:not(.glow) {
  position: relative;
  z-index: 1;
}
.glow {
  position: absolute;
  inset: -20% -20% auto;
  height: 60%;
  background: radial-gradient(closest-side, rgba(214, 180, 106, 0.16), transparent);
  pointer-events: none;
}
.brand {
  margin: 0;
  color: rgba(247, 245, 239, 0.6);
  letter-spacing: 0.04em;
}
.head,
.top {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
}
.head {
  margin-top: 6vh;
}
h2 {
  margin: 0;
  font-family: var(--display);
  font-size: 26px;
}
.st {
  margin: 0;
  color: rgba(247, 245, 239, 0.75);
  font-weight: 700;
}
.st.live {
  color: #39dda0;
  font-variant-numeric: tabular-nums;
  font-size: 17px;
}
.faint {
  color: rgba(247, 245, 239, 0.6);
}
.stack {
  display: flex;
  margin-bottom: 6px;
}
.stack > :deep(*) {
  border-radius: 50%;
  box-shadow: 0 0 0 3px #0a120e, 0 0 0 5px #d6b46a;
}
.stack > :deep(*:not(:first-child)) {
  margin-left: -18px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  width: min(100%, 420px);
  margin: 0;
  padding: 0;
  list-style: none;
}
.tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 170px;
  padding: 16px 8px;
  border-radius: 22px;
  border: 1px solid rgba(214, 180, 106, 0.25);
  background: rgba(255, 255, 255, 0.05);
  text-align: center;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.tile strong {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.av {
  display: inline-grid;
  border-radius: 50%;
  box-shadow: 0 0 0 3px #0a120e, 0 0 0 5px rgba(214, 180, 106, 0.45);
  transition: box-shadow 0.15s;
}
/* Talking: a bright green ring. */
.tile.talk {
  border-color: rgba(57, 221, 160, 0.7);
  box-shadow: 0 0 24px rgba(57, 221, 160, 0.2);
}
.tile.talk .av {
  box-shadow: 0 0 0 3px #0a120e, 0 0 0 6px #39dda0, 0 0 26px rgba(57, 221, 160, 0.5);
}
.grid.many {
  gap: 10px;
}
.grid.many .tile {
  min-height: 104px;
  gap: 6px;
  padding: 10px 6px;
  border-radius: 18px;
  font-size: 13px;
}
@media (min-width: 640px) {
  .grid.many {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    width: min(100%, 680px);
  }
}
.tile.bad {
  opacity: 0.6;
}
.ringing {
  margin: 0;
}
.btns {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 28px;
  margin-bottom: 4vh;
}
.btns.wide {
  gap: 56px;
}
.cb {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  border: 0;
  background: none;
  color: #f7f5ef;
  font-weight: 700;
  font-size: 13px;
  cursor: pointer;
}
.cb :deep(svg) {
  box-sizing: content-box;
  padding: 18px;
  border-radius: 50%;
}
.cb.green :deep(svg) {
  background: linear-gradient(160deg, #2fd38a, #13995c);
  box-shadow: 0 8px 24px rgba(47, 211, 138, 0.4);
  animation: call-bob 1.2s ease-in-out infinite;
}
.cb.red :deep(svg) {
  background: linear-gradient(160deg, #ff6b7e, #d92d50);
  box-shadow: 0 8px 24px rgba(217, 45, 80, 0.4);
}
.cb.dark :deep(svg) {
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(214, 180, 106, 0.35);
}
.cb.dark.on :deep(svg) {
  background: #f7f5ef;
  color: #101412;
}
.down {
  transform: rotate(135deg);
}
.end {
  margin-bottom: 4vh;
}
.end .btn {
  min-width: 160px;
}
.call-enter-active,
.call-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}
.call-enter-from,
.call-leave-to {
  opacity: 0;
  transform: scale(1.03);
}
@keyframes call-bob {
  50% {
    transform: translateY(-4px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .cb.green :deep(svg) {
    animation: none;
  }
}
</style>
