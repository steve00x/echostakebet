<script setup lang="ts">
// The full-screen call screen: incoming (answer / decline), calling, connected
// (timer, mute, hang up) and "call ended" (with Report). Shown above everything.
import { ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { useCalls } from '@/stores/calls';
import { t } from '@/i18n';

const calls = useCalls();
const reporting = ref(false);
const reason = ref('');
async function sendReport() {
  if (reason.value.trim().length < 3) return;
  await calls.report(reason.value);
  reporting.value = false;
  reason.value = '';
  calls.dismiss();
}
const status = () =>
  ({
    incoming: t('Incoming voice call'),
    outgoing: t('Calling…'),
    connecting: t('Connecting…'),
    active: calls.timer,
    ended: calls.endedText,
    idle: '',
  })[calls.phase];
</script>

<template>
  <transition name="call">
    <div v-if="calls.phase !== 'idle' && calls.peer" class="call" role="dialog" :aria-label="t('Voice call')">
      <div class="glow" aria-hidden="true" />
      <p class="brand small">🔒 {{ $t('EchoStake voice call') }}</p>
      <div class="who">
        <span class="ring" :class="{ pulse: calls.phase === 'incoming' || calls.phase === 'outgoing' }">
          <PlayerAvatar :avatar="calls.peer.avatar" :size="112" />
        </span>
        <h2>{{ calls.peer.username }}<UserBadges :user-id="calls.peer.id" :size="18" /></h2>
        <p class="st" :class="{ live: calls.phase === 'active' }">{{ status() }}</p>
      </div>

      <div v-if="calls.phase === 'incoming'" class="btns">
        <button class="cb red" :aria-label="$t('Decline')" @click="calls.hangUp()"><AppIcon name="phone" :size="28" class="down" /><span>{{ $t('Decline') }}</span></button>
        <button class="cb green" :aria-label="$t('Answer')" @click="calls.answer()"><AppIcon name="phone" :size="28" /><span>{{ $t('Answer') }}</span></button>
      </div>
      <div v-else-if="calls.phase !== 'ended'" class="btns">
        <button class="cb dark" :class="{ on: calls.muted }" :aria-pressed="calls.muted" :aria-label="calls.muted ? $t('Unmute') : $t('Mute')" @click="calls.toggleMute()">
          <AppIcon :name="calls.muted ? 'mute' : 'volume'" :size="26" /><span>{{ calls.muted ? $t('Unmute') : $t('Mute') }}</span>
        </button>
        <button class="cb red" :aria-label="$t('Hang up')" @click="calls.hangUp()"><AppIcon name="phone" :size="28" class="down" /><span>{{ $t('Hang up') }}</span></button>
      </div>
      <div v-else class="end">
        <template v-if="!reporting">
          <button class="btn btn-primary" @click="calls.dismiss()">{{ $t('Close') }}</button>
          <button class="link small" @click="reporting = true">{{ $t('Report this call') }}</button>
        </template>
        <form v-else class="rep" @submit.prevent="sendReport">
          <p class="small">{{ $t('Calls are not recorded. Tell our moderators what happened:') }}</p>
          <textarea v-model="reason" class="input" rows="3" maxlength="300" :placeholder="$t('e.g. threats, abuse, a scam')" />
          <div class="row">
            <button type="button" class="btn btn-ghost" @click="reporting = false">{{ $t('Cancel') }}</button>
            <button class="btn btn-primary" :disabled="reason.trim().length < 3">{{ $t('Send report') }}</button>
          </div>
        </form>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.call {
  position: fixed;
  inset: 0;
  z-index: 85;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  padding: max(28px, env(safe-area-inset-top)) 20px max(36px, env(safe-area-inset-bottom));
  background: radial-gradient(120% 70% at 50% 25%, #0f3d2b 0%, #06140e 55%, #030504 100%);
  color: #f7f5ef;
  overflow: hidden;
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
.who {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  margin-top: 6vh;
}
.ring {
  position: relative;
  display: inline-grid;
  border-radius: 50%;
  box-shadow: 0 0 0 4px #0a120e, 0 0 0 6px #d6b46a, 0 0 40px rgba(214, 180, 106, 0.35);
}
.ring.pulse::after {
  content: '';
  position: absolute;
  inset: -6px;
  border-radius: 50%;
  border: 2px solid rgba(214, 180, 106, 0.7);
  animation: call-pulse 1.6s ease-out infinite;
}
.who h2 {
  margin: 8px 0 0;
  font-family: var(--display);
  font-size: 28px;
  display: inline-flex;
  align-items: center;
}
.st {
  margin: 0;
  color: rgba(247, 245, 239, 0.7);
  font-weight: 700;
}
.st.live {
  color: #39dda0;
  font-variant-numeric: tabular-nums;
  font-size: 18px;
}
.btns {
  display: flex;
  gap: 56px;
  margin-bottom: 4vh;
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
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  width: min(100%, 360px);
  margin-bottom: 4vh;
}
.end .btn {
  min-width: 160px;
}
.link {
  border: 0;
  background: none;
  color: rgba(247, 245, 239, 0.65);
  text-decoration: underline;
  cursor: pointer;
}
.rep {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.rep .row {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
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
@keyframes call-pulse {
  from {
    transform: scale(1);
    opacity: 1;
  }
  to {
    transform: scale(1.35);
    opacity: 0;
  }
}
@keyframes call-bob {
  50% {
    transform: translateY(-4px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .ring.pulse::after,
  .cb.green :deep(svg) {
    animation: none;
  }
}
</style>
