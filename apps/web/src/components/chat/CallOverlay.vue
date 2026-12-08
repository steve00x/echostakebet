<script setup lang="ts">
// The full-screen call screen: incoming (answer / decline), calling, connected
// (timer, mute, hang up) and "call ended" (with Report). Shown above everything.
import { computed, nextTick, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import PlayerAvatar from '@/components/ui/PlayerAvatar.vue';
import UserBadges from '@/components/ui/UserBadges.vue';
import { useCalls } from '@/stores/calls';
import { t } from '@/i18n';

const calls = useCalls();
// Video: the other person full screen, you in a small corner preview.
const remoteEl = ref<HTMLVideoElement | null>(null);
const localEl = ref<HTMLVideoElement | null>(null);
const showVideo = computed(() => calls.isVideo && calls.phase !== 'idle' && calls.phase !== 'ended');
const bind = (el: HTMLVideoElement | null, s: MediaStream | null) => {
  if (el && el.srcObject !== s) {
    el.srcObject = s;
    if (s) void el.play().catch(() => undefined);
  }
};
watch([() => calls.remoteStream, remoteEl], () => void nextTick(() => bind(remoteEl.value, calls.remoteStream)), { immediate: true });
watch([() => calls.localStream, localEl], () => void nextTick(() => bind(localEl.value, calls.localStream)), { immediate: true });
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
    incoming: calls.isVideo ? t('Incoming video call') : t('Incoming voice call'),
    outgoing: t('Calling…'),
    connecting: t('Connecting…'),
    active: calls.timer,
    ended: calls.endedText,
    idle: '',
  })[calls.phase];
</script>

<template>
  <transition name="call">
    <div v-if="calls.phase !== 'idle' && calls.peer" class="call" :class="{ vid: showVideo && calls.phase === 'active' }" role="dialog" :aria-label="calls.isVideo ? t('Video call') : t('Voice call')">
      <div class="glow" aria-hidden="true" />
      <!-- Video: their picture fills the screen; yours sits in the corner (mirrored, like a mirror). -->
      <video v-if="showVideo" ref="remoteEl" class="remote" :class="{ show: calls.phase === 'active' && !!calls.remoteStream }" autoplay playsinline muted />
      <video v-if="showVideo && calls.localStream" ref="localEl" class="local" :class="{ mirror: calls.facing === 'user', off: !calls.cameraOn, big: calls.phase !== 'active' }" autoplay playsinline muted />
      <p class="brand small"><AppIcon name="lock" :size="13" class="ei" /> {{ calls.isVideo ? $t('EchoStake video call') : $t('EchoStake voice call') }}</p>
      <div v-if="!(showVideo && calls.phase === 'active')" class="who">
        <span class="ring" :class="{ pulse: calls.phase === 'incoming' || calls.phase === 'outgoing' }">
          <PlayerAvatar :avatar="calls.peer.avatar" :size="112" />
        </span>
        <h2>{{ calls.peer.username }}<UserBadges :user-id="calls.peer.id" :size="18" /></h2>
        <p class="st" :class="{ live: calls.phase === 'active' }">{{ status() }}</p>
      </div>

      <div v-if="calls.phase === 'incoming'" class="btns wide">
        <button class="cb red" :aria-label="$t('Decline')" @click="calls.hangUp()"><AppIcon name="phone" :size="28" class="down" /><span>{{ $t('Decline') }}</span></button>
        <button class="cb green" :aria-label="$t('Answer')" @click="calls.answer()"><AppIcon name="phone" :size="28" /><span>{{ $t('Answer') }}</span></button>
      </div>
      <p v-if="showVideo && calls.phase === 'active'" class="vtimer">{{ calls.peer.username }} · {{ calls.timer }}</p>
      <button v-if="showVideo && calls.phase === 'active'" type="button" class="tovoice" @click="calls.switchToVoice()">
        <AppIcon name="phone" :size="14" /> {{ $t('Voice only') }}
      </button>
      <!-- They asked to switch this voice call to video. -->
      <div v-if="calls.videoReq === 'asked' && calls.phase === 'active'" class="vreq" role="alertdialog" :aria-label="$t('Switch to video?')">
        <AppIcon name="video" :size="22" />
        <span><strong>{{ $t('{name} wants to switch to video', { name: calls.peer.username }) }}</strong></span>
        <span class="vreq-acts">
          <button type="button" class="btn btn-ghost btn-sm" @click="calls.declineVideo()">{{ $t('Not now') }}</button>
          <button type="button" class="btn btn-primary btn-sm" @click="calls.acceptVideo()">{{ $t('Switch') }}</button>
        </span>
      </div>
      <div v-if="calls.phase !== 'incoming' && calls.phase !== 'ended'" class="btns" :class="{ compact: calls.isVideo }">
        <template v-if="calls.isVideo">
          <button class="cb dark" :class="{ on: !calls.cameraOn }" :aria-pressed="!calls.cameraOn" :aria-label="calls.cameraOn ? $t('Camera off') : $t('Camera on')" @click="calls.toggleCamera()">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2.5" /><path d="M16 10l6-3v10l-6-3" /><path v-if="!calls.cameraOn" d="M3 3l18 18" /></svg>
            <span>{{ calls.cameraOn ? $t('Camera off') : $t('Camera on') }}</span>
          </button>
          <button class="cb dark" :aria-label="$t('Switch camera')" @click="calls.flipCamera()">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><path d="M9 13a3 3 0 0 1 5-2.2M15 13a3 3 0 0 1-5 2.2" /><path d="M14 9v2h-2M10 17v-2h2" /></svg>
            <span>{{ $t('Flip') }}</span>
          </button>
        </template>
        <button v-if="!calls.isVideo && calls.phase === 'active'" class="cb dark" :disabled="calls.videoReq !== 'none'" :aria-label="$t('Switch to video')" @click="calls.requestVideo()">
          <AppIcon name="video" :size="26" /><span>{{ calls.videoReq === 'asking' ? $t('Asking…') : $t('Video') }}</span>
        </button>
        <button v-if="calls.canPickOutput && calls.phase === 'active'" class="cb dark" :aria-label="$t('Sound: {name}', { name: calls.outputLabel })" @click="calls.nextOutput()">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z" /><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" /></svg>
          <span class="outl">{{ calls.outputLabel }}</span>
        </button>
        <button class="cb dark" :class="{ on: calls.muted }" :aria-pressed="calls.muted" :aria-label="calls.muted ? $t('Unmute') : $t('Mute')" @click="calls.toggleMute()">
          <AppIcon :name="calls.muted ? 'mute' : 'volume'" :size="26" /><span>{{ calls.muted ? $t('Unmute') : $t('Mute') }}</span>
        </button>
        <button class="cb red" :aria-label="$t('Hang up')" @click="calls.hangUp()"><AppIcon name="phone" :size="28" class="down" /><span>{{ $t('Hang up') }}</span></button>
      </div>
      <div v-if="calls.phase === 'ended'" class="end">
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
/* Video layout */
.remote {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #000;
  opacity: 0;
  transition: opacity 0.4s;
}
.remote.show {
  opacity: 1;
}
.local {
  position: absolute;
  top: max(16px, env(safe-area-inset-top));
  right: 16px;
  z-index: 2;
  width: 108px;
  height: 150px;
  object-fit: cover;
  border-radius: 16px;
  border: 2px solid rgba(214, 180, 106, 0.7);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.5);
  background: #0a120e;
  transition: all 0.4s var(--ease);
}
/* Before it connects, your camera fills the background, dimmed. */
.local.big {
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  border-radius: 0;
  opacity: 0.35;
  z-index: 0;
}
.local.mirror {
  transform: scaleX(-1);
}
.local.off {
  opacity: 0.15;
}
.call.vid {
  justify-content: flex-end;
  background: #000;
}
.call > *:not(.remote):not(.local):not(.glow) {
  position: relative;
  z-index: 1;
}
.vtimer {
  position: absolute !important;
  top: max(20px, env(safe-area-inset-top));
  left: 16px;
  margin: 0;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.5);
  color: #39dda0;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}
.tovoice {
  position: absolute !important;
  top: max(60px, calc(env(safe-area-inset-top) + 40px));
  left: 16px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid rgba(214, 180, 106, 0.45);
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.5);
  color: #f7f5ef;
  font-weight: 800;
  font-size: 12px;
  cursor: pointer;
}
.vreq {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  width: min(100%, 380px);
  padding: 12px 14px;
  border-radius: 18px;
  border: 1px solid rgba(214, 180, 106, 0.5);
  background: rgba(6, 20, 14, 0.85);
  backdrop-filter: blur(10px);
  color: #d6b46a;
}
.vreq strong {
  color: #f7f5ef;
}
.vreq-acts {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.outl {
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cb:disabled {
  opacity: 0.6;
  cursor: default;
}
.btns.wide {
  gap: 56px;
}
.btns.compact {
  gap: 22px;
  padding: 14px 18px;
  border-radius: 28px;
  background: rgba(5, 8, 7, 0.55);
  backdrop-filter: blur(10px);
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
  flex-wrap: wrap;
  justify-content: center;
  gap: 28px;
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
