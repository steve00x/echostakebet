<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from './components/AppIcon.vue';
import { useFavorites } from './stores/favorites';
import { useNotifications } from './stores/notifications';
import { useRoute, useRouter } from 'vue-router';
import AppRail from './components/layout/AppRail.vue';
import TopBar from './components/layout/TopBar.vue';
import CallOverlay from './components/chat/CallOverlay.vue';
import GroupCallOverlay from './components/chat/GroupCallOverlay.vue';
import NotifyPrompt from './components/NotifyPrompt.vue';
import AppDialog from './components/AppDialog.vue';
import { askForNotifications, keepSubscribed } from './utils/pushSetup';
import { useCalls } from './stores/calls';
import { useGroupCalls } from './stores/groupCalls';
import BottomNav from './components/layout/BottomNav.vue';
import MenuSheet from './components/layout/MenuSheet.vue';
import AppFooter from './components/layout/AppFooter.vue';
import BottomSheet from './components/BottomSheet.vue';
import ToastStack from './components/ToastStack.vue';
import RouteProgress from './components/layout/RouteProgress.vue';
import BetslipPanel from './components/betslip/BetslipPanel.vue';
import SlipBar from './components/betslip/SlipBar.vue';
import WalletSheet from './components/WalletSheet.vue';
import HelpChat from './components/HelpChat.vue';
import PaybillBar from './components/layout/PaybillBar.vue';
import RegionNotice from './components/RegionNotice.vue';
import { useUi } from './stores/ui';
import { useLive } from './stores/live';
import { useAuth } from './stores/auth';
import { useBetslip } from './stores/betslip';
import { useChat } from './stores/chat';

const ui = useUi();
const live = useLive();
const auth = useAuth();
const route = useRoute();
// Into or out of a full-screen game: swap pages instantly. A fade would show the
// nearly empty page behind the game (just the footer) for a moment.
// Voice calls: start listening once logged in.
const calls = useCalls();
const groupCalls = useGroupCalls();
watch(() => auth.loggedIn, (on) => {
  if (!on) return;
  calls.init();
  groupCalls.init();
  void keepSubscribed(); // allowed before: make sure this phone still gets alerts
}, { immediate: true });
// Opening chat: offer to turn on alerts (once, then not for a week after "Not now").
watch(() => route.path, (p) => auth.loggedIn && p.startsWith('/chat') && setTimeout(() => askForNotifications('chat'), 1500), { immediate: true });
const instantSwap = ref(false);
// Which way the page moves: forward (a new page) or back (the back button / swipe).
const pageAnim = ref<'page-fwd' | 'page-back'>('page-fwd');
let lastPos = typeof history !== 'undefined' ? Number((history.state as { position?: number } | null)?.position ?? 0) : 0;
const router = useRouter();
// On first load the page waits for the login check and its code; until then show
// a small placeholder, not the footer alone on an empty page.
const pageReady = ref(false);
void router.isReady().then(() => (pageReady.value = true));
router.beforeEach((to, from) => {
  instantSwap.value = to.meta.immersive === true || from.meta.immersive === true;
});
router.afterEach(() => {
  const pos = Number((history.state as { position?: number } | null)?.position ?? 0);
  pageAnim.value = pos < lastPos ? 'page-back' : 'page-fwd';
  lastPos = pos;
});

const favorites = useFavorites();
const chat = useChat();
const notes = useNotifications();

const isAdmin = computed(() => route.matched.some((r) => r.meta.layout === 'admin'));
// The betslip column belongs on betting pages; elsewhere it appears only once it has picks.
const BETTING_PAGES = new Set(['home', 'sports', 'sport', 'competition', 'match', 'live', 'live-sport', 'search', 'share']);
const slip = useBetslip();
// Game screens (pool match / practice) use the whole screen: no banners, bottom menu or chat bubble.
const immersive = computed(() => route.meta.immersive === true);
const showSlip = computed(() => ui.sportsbook && !isAdmin.value && !immersive.value && route.name !== 'betslip' && (BETTING_PAGES.has(String(route.name)) || slip.count > 0));
const announcementHidden = ref(false);
const regionHidden = ref(sessionStorage.getItem('es.region') === '1');
function hideRegion() {
  regionHidden.value = true;
  try {
    sessionStorage.setItem('es.region', '1');
  } catch {
    /* fine */
  }
}

// Per-user data and the socket's private room follow the signed-in account.
watch(
  () => auth.user?.id ?? null,
  (id, prev) => {
    if (id === prev) return;
    live.reauth();
    if (id) {
      favorites.load();
      notes.load();
      slip.loadFreeBets();
      chat.wire();
      void chat.refresh();
    } else {
      chat.clear();
      favorites.clear();
      notes.clear();
      slip.freeBets = [];
      slip.freeBetId = null;
    }
  },
);

const timers: ReturnType<typeof setInterval>[] = [];
onMounted(() => {
  ui.applyTheme();
  ui.loadConfig();
  ui.loadSports();
  // A new free bet (promo notification) shows up in the betslip straight away.
  live.connect().on('notification', (n: { kind: string }) => {
    if (n.kind === 'promo' && auth.loggedIn) slip.loadFreeBets();
  });
  timers.push(setInterval(() => auth.refreshMe(), 30_000));
  timers.push(setInterval(() => ui.loadSports(), 60_000));
});
onBeforeUnmount(() => timers.forEach(clearInterval));
</script>

<template>
  <div class="shell">
    <RouteProgress />
    <AppRail />
    <div class="frame">
      <PaybillBar v-if="!isAdmin && !immersive" />
      <TopBar :class="{ 'in-chat': route.name === 'chat-room' }" />
      <Transition name="fade">
        <div v-if="ui.config.announcement && !announcementHidden" class="announce" :class="ui.config.announcement.level" role="status">
          <AppIcon :name="ui.config.announcement.level === 'warning' ? 'info' : 'megaphone'" :size="16" />
          <span>{{ ui.config.announcement.text }}</span>
          <button aria-label="Dismiss announcement" @click="announcementHidden = true"><AppIcon name="close" :size="14" /></button>
        </div>
      </Transition>
      <div v-if="auth.user?.canBet === false && !isAdmin && !regionHidden" class="region-bar">
        <RegionNotice compact />
        <button :aria-label="$t('Dismiss')" @click="hideRegion"><AppIcon name="close" :size="14" /></button>
      </div>
      <div v-if="ui.sportsbook && !ui.config.features.betting && !isAdmin" class="announce warning" role="status">
        <AppIcon name="lock" :size="16" /><span>Betting is temporarily paused. Scores and statistics remain available.</span>
      </div>
      <div class="layout" :class="{ wide: !showSlip, 'has-bar': ui.sportsbook && !isAdmin && !immersive && slip.count > 0, immersive }">
        <main id="main" class="main">
          <div v-if="!pageReady" class="page-wait" role="status" :aria-label="$t('Loading')">
            <span class="pw-bar" /><span class="pw-bar short" /><span class="pw-card" /><span class="pw-card" />
          </div>
          <RouterView v-slot="{ Component }">
            <Transition :name="pageAnim" mode="out-in" :css="!instantSwap">
              <component :is="Component" :key="isAdmin ? 'admin' : route.path.startsWith('/chat') ? 'chat' : route.fullPath.split('?')[0]" />
            </Transition>
          </RouterView>
          <AppFooter v-if="pageReady && !isAdmin && !immersive" />
        </main>
        <aside v-if="showSlip" class="slip-col" aria-label="Betslip">
          <div class="sticky"><BetslipPanel /></div>
        </aside>
      </div>
    </div>

    <SlipBar v-if="ui.sportsbook && !isAdmin && !immersive && route.name !== 'betslip'" />
    <BottomNav v-if="!isAdmin && !immersive" />
    <BottomSheet v-model:open="ui.slipOpen" title="Betslip">
      <BetslipPanel embedded @placed="ui.slipOpen = false" />
    </BottomSheet>
    <MenuSheet />
    <WalletSheet />
    <HelpChat v-if="!immersive" />
    <CallOverlay />
    <GroupCallOverlay />
    <NotifyPrompt />
    <AppDialog />
    <ToastStack />
  </div>
</template>

<style scoped>
.shell {
  min-height: 100vh;
  padding-left: var(--rail-w);
}
.frame {
  min-width: 0;
}
.layout {
  max-width: 1360px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 348px;
  gap: 20px;
  padding: 6px 24px 24px;
  align-items: start;
}
.layout.wide {
  grid-template-columns: minmax(0, 1fr);
  max-width: 1440px;
}
.main {
  min-width: 0;
}
/* While a page slides in or out it is shifted sideways for a moment: don't let that
   make the whole page scroll sideways on phones. */
.main:has(.page-fwd-enter-active, .page-fwd-leave-active, .page-back-enter-active, .page-back-leave-active) {
  overflow-x: clip;
}
.announce {
  max-width: 1312px;
  margin: 0 auto 8px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: var(--r);
  font-size: var(--fs-sm);
  font-weight: 600;
  background: var(--violet-soft);
  color: var(--text);
  border: 1px solid color-mix(in srgb, var(--violet) 35%, transparent);
}
.region-bar {
  position: relative;
  max-width: 1312px;
  margin: 0 auto 8px;
}
.region-bar > button {
  position: absolute;
  top: 8px;
  right: 8px;
  border: 0;
  background: none;
  color: var(--muted);
}
@media (max-width: 1360px) {
  .region-bar {
    margin: 0 24px 8px;
  }
}
@media (max-width: 1022px) {
  .region-bar {
    margin: 0 12px 8px;
  }
}
.announce.warning {
  background: color-mix(in srgb, var(--warn) 12%, var(--surface));
  border-color: color-mix(in srgb, var(--warn) 40%, transparent);
}
.announce span {
  flex: 1;
}
.announce button {
  border: 0;
  background: none;
  color: var(--muted);
  display: grid;
  place-items: center;
}
@media (max-width: 1360px) {
  .announce {
    margin: 0 24px 8px;
  }
}
@media (max-width: 1022px) {
  .announce {
    margin: 0 12px 8px;
  }
}
.sticky {
  position: sticky;
  top: calc(var(--topbar-h) + 12px);
}

@media (max-width: 1180px) {
  .layout {
    grid-template-columns: minmax(0, 1fr) 312px;
    padding: 6px 16px 24px;
  }
}

@media (max-width: 1022px) {
  .shell {
    padding-left: 0;
  }
  .layout,
  .layout.wide {
    grid-template-columns: minmax(0, 1fr);
    padding: 4px 12px calc(var(--bottom-nav-h) + 28px + env(safe-area-inset-bottom));
  }
  .layout.immersive {
    padding-bottom: calc(8px + env(safe-area-inset-bottom));
  }
  .layout.has-bar {
    padding-bottom: calc(var(--bottom-nav-h) + 100px + env(safe-area-inset-bottom));
  }
  .slip-col {
    display: none;
  }
}
.page-wait {
  display: grid;
  gap: 12px;
  padding: 8px 0;
}
.page-wait span {
  display: block;
  border-radius: 14px;
  background: linear-gradient(90deg, var(--surface-2, rgba(255, 255, 255, 0.04)) 0%, rgba(255, 255, 255, 0.08) 50%, var(--surface-2, rgba(255, 255, 255, 0.04)) 100%);
  background-size: 200% 100%;
  animation: pw-shimmer 1.2s linear infinite;
}
.pw-bar {
  height: 44px;
}
.pw-bar.short {
  width: 60%;
  height: 20px;
}
.pw-card {
  height: 150px;
}
@keyframes pw-shimmer {
  to {
    background-position: -200% 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .page-wait span {
    animation: none;
  }
}
</style>
