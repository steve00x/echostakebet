<script setup lang="ts">
import { onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, get, post, put } from '@/api/client';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

interface Prefs { pushBets: boolean; pushMatches: boolean; pushPromos: boolean; smsWins: boolean; pushChat: boolean; pushChatPreview: boolean }

const ui = useUi();
const prefs = ref<Prefs | null>(null);
const devices = ref(0);
const publicKey = ref('');
const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);
const thisDevice = ref(false);
const permission = ref<NotificationPermission | 'unsupported'>(supported ? Notification.permission : 'unsupported');
const busy = ref(false);

const TOGGLES: { key: keyof Prefs; title: string; text: string; icon: string }[] = [
  { key: 'pushBets', title: 'Bet results & wallet', text: 'When a bet wins, loses or is cashed out, and when money arrives.', icon: 'ticket' },
  { key: 'pushMatches', title: 'Your teams', text: 'Kick-off reminders 15 minutes before teams you follow play.', icon: 'star' },
  { key: 'pushChat', title: 'Chat messages', text: "New messages when you're not in the app. Muted chats stay quiet.", icon: 'chat' },
  { key: 'pushChatPreview', title: 'Show message text', text: 'Show the message in the alert. Turn off to see only "New message" on your lock screen.', icon: 'lock' },
  { key: 'pushPromos', title: 'Offers & free bets', text: 'New free bets and offers. No more than a few a week.', icon: 'gift' },
  { key: 'smsWins', title: 'SMS when a bet wins', text: 'A text message to your phone number, even without data.', icon: 'phone' },
];

async function registration() {
  return (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register('/sw.js'));
}

const keyBytes = (b64: string) => {
  const s = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};

onMounted(async () => {
  try {
    const r = await get<{ prefs: Prefs; devices: number; publicKey: string }>('/alerts');
    prefs.value = r.prefs;
    devices.value = r.devices;
    publicKey.value = r.publicKey;
  } catch {
    ui.toast(t('Could not load your alert settings'), 'error');
  }
  if (supported) {
    const reg = await navigator.serviceWorker.getRegistration();
    thisDevice.value = !!(await reg?.pushManager.getSubscription());
  }
});

async function enable() {
  if (!supported) return;
  busy.value = true;
  try {
    permission.value = await Notification.requestPermission();
    if (permission.value !== 'granted') {
      ui.toast(t('Notifications are blocked. Allow them in your browser settings for this site.'), 'error');
      return;
    }
    const reg = await registration();
    await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey.value) });
    const r = await post<{ devices: number }>('/push/subscribe', sub.toJSON());
    devices.value = r.devices;
    thisDevice.value = true;
    ui.toast(t('Notifications are on for this device'), 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : t('Could not turn on notifications on this device'), 'error');
  } finally {
    busy.value = false;
  }
}

async function disable() {
  busy.value = true;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await post<{ devices: number }>('/push/unsubscribe', { endpoint: sub.endpoint }).then((r) => (devices.value = r.devices));
      await sub.unsubscribe();
    }
    thisDevice.value = false;
    ui.toast(t('Notifications are off for this device'), 'success');
  } finally {
    busy.value = false;
  }
}

async function toggle(key: keyof Prefs) {
  if (!prefs.value) return;
  const next = !prefs.value[key];
  prefs.value = { ...prefs.value, [key]: next };
  try {
    prefs.value = (await put<{ prefs: Prefs }>('/alerts', { [key]: next })).prefs;
  } catch {
    prefs.value = { ...prefs.value, [key]: !next };
    ui.toast(t('Could not save'), 'error');
  }
}
</script>

<template>
  <div class="page narrow alerts">
    <div class="page-title"><h1>{{ $t('Alerts') }}</h1></div>

    <section class="card card-pad device">
      <span class="di"><AppIcon name="bell" :size="22" /></span>
      <div class="dtext">
        <strong>{{ $t('Notifications on this device') }}</strong>
        <p class="small muted">
          <template v-if="!supported && isIos">{{ $t('On iPhone, first add EchoStake to your Home Screen (Share → Add to Home Screen), then open it from there.') }}</template>
          <template v-else-if="!supported">{{ $t('This browser does not support notifications.') }}</template>
          <template v-else-if="permission === 'denied'">{{ $t('Notifications are blocked. Allow them in your browser settings for this site.') }}</template>
          <template v-else-if="thisDevice">{{ $t('On. You will get alerts even when EchoStake is closed.') }}</template>
          <template v-else>{{ $t('Get bet results and kick-off reminders even when EchoStake is closed.') }}</template>
        </p>
        <p v-if="devices" class="small muted">{{ $t('Devices with notifications on: {n}', { n: devices }) }}</p>
      </div>
      <button v-if="supported && !thisDevice" class="btn btn-primary btn-sm" :aria-busy="busy" :disabled="busy || permission === 'denied'" @click="enable">{{ $t('Turn on') }}</button>
      <button v-else-if="thisDevice" class="btn btn-ghost btn-sm" :disabled="busy" @click="disable">{{ $t('Turn off') }}</button>
    </section>

    <SkeletonBlock v-if="!prefs" :rows="4" :height="56" />
    <section v-else class="card">
      <label v-for="tg in TOGGLES" :key="tg.key" class="tg">
        <span class="ti"><AppIcon :name="tg.icon" :size="18" /></span>
        <span class="tt"><strong>{{ $t(tg.title) }}</strong><span class="small muted">{{ $t(tg.text) }}</span></span>
        <span class="switch"><input type="checkbox" :checked="prefs[tg.key]" :aria-label="$t(tg.title)" @change="toggle(tg.key)" /><span /></span>
      </label>
    </section>
    <p class="small muted">{{ $t('You will always see every alert in Notifications on the site. Receiving our text messages is free.') }}</p>
  </div>
</template>

<style scoped>
.alerts {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.device {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 14px;
  align-items: center;
}
.dtext p {
  margin: 4px 0 0;
}
.di,
.ti {
  display: inline-grid;
  place-items: center;
  border-radius: 12px;
  background: var(--coral-soft);
  color: var(--coral);
}
.di {
  width: 44px;
  height: 44px;
}
.ti {
  width: 34px;
  height: 34px;
}
.tg {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 14px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
}
.tg:last-child {
  border-bottom: 0;
}
.tt {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
@media (max-width: 520px) {
  .device {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .device .btn {
    grid-column: 1 / -1;
  }
}
</style>
