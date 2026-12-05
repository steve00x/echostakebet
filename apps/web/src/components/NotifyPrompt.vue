<script setup lang="ts">
// The in-app "allow notifications" prompt (so calls and messages reach you when
// the app is closed), and the one-time tip to make call alerts pop on screen.
import { ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { useUi } from '@/stores/ui';
import { enablePush, maybeShowPopTip, notifyPrompt, showTestAlert, snoozePrompt } from '@/utils/pushSetup';
import { t } from '@/i18n';

const ui = useUi();
const busy = ref(false);
async function sendTest() {
  const ok = await showTestAlert(t('EchoStake test alert'), t('Press and hold this notification, tap Settings, and turn on "Pop on screen".'));
  if (!ok) ui.toast(t('Allow notifications first'), 'error');
}
async function allow() {
  busy.value = true;
  try {
    const r = await enablePush();
    notifyPrompt.open = false;
    if (r.result === 'on') {
      ui.toast(t('Notifications are on for this device'), 'success');
      // A first notification: Android then lists EchoStake's notification settings (needed for "Pop on screen").
      void showTestAlert(t('EchoStake alerts are on ✅'), t('Press and hold this notification, tap Settings, and turn on "Pop on screen" so calls appear over your screen.'));
      maybeShowPopTip();
    } else if (r.result === 'blocked') {
      ui.toast(t('Notifications are blocked. Allow them in your phone settings for EchoStake.'), 'error');
    }
  } catch {
    ui.toast(t('Could not turn on notifications on this device'), 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <transition name="np">
    <div v-if="notifyPrompt.open" class="np card" role="dialog" :aria-label="$t('Allow notifications')">
      <span class="np-ico" aria-hidden="true"><AppIcon name="bell" :size="22" /></span>
      <div class="np-txt">
        <strong>{{ notifyPrompt.reason === 'call' ? $t("Don't miss calls") : $t('Never miss a call or message') }}</strong>
        <span class="small muted">{{ $t('Allow notifications so calls ring and messages arrive even when EchoStake is closed.') }}</span>
      </div>
      <div class="np-acts">
        <button class="btn btn-ghost btn-sm" @click="snoozePrompt">{{ $t('Not now') }}</button>
        <button class="btn btn-primary btn-sm" :disabled="busy" @click="allow">{{ $t('Allow') }}</button>
      </div>
    </div>
  </transition>
  <transition name="np">
    <div v-if="notifyPrompt.tip" class="np card tip" role="dialog" :aria-label="$t('Make calls pop on screen')">
      <span class="np-ico" aria-hidden="true"><AppIcon name="mobile" :size="22" /></span>
      <div class="np-txt">
        <strong>{{ $t('Make calls pop on screen') }}</strong>
        <ol class="small muted">
          <li>{{ $t('When an EchoStake notification arrives, press and hold it.') }}</li>
          <li>{{ $t('Tap Settings (⚙️).') }}</li>
          <li>{{ $t('Turn on "Pop on screen" (or "Floating notifications") and allow sound.') }}</li>
        </ol>
      </div>
      <div class="np-acts">
        <button class="btn btn-ghost btn-sm" @click="sendTest">{{ $t('Send a test alert') }}</button>
        <button class="btn btn-primary btn-sm" @click="notifyPrompt.tip = false"><AppIcon name="check" :size="14" /> {{ $t('Got it') }}</button>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.np {
  position: fixed;
  left: 50%;
  bottom: calc(var(--bottom-nav-h) + 16px + env(safe-area-inset-bottom));
  z-index: 70;
  transform: translateX(-50%);
  width: min(94vw, 480px);
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px 12px;
  padding: 14px;
  border-color: rgba(214, 180, 106, 0.5);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
}
@media (min-width: 1023px) {
  .np {
    bottom: 24px;
  }
}
.np-ico {
  font-size: 26px;
  line-height: 1;
}
.np-txt {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.np-txt ol {
  margin: 4px 0 0;
  padding-left: 18px;
}
.np-acts {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.np-enter-active,
.np-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}
.np-enter-from,
.np-leave-to {
  opacity: 0;
  transform: translate(-50%, 12px);
}
</style>
