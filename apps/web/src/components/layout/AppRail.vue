<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import BrandLogo from '../BrandLogo.vue';
import AppIcon from '../AppIcon.vue';
import PlayerAvatar from '../ui/PlayerAvatar.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { useChat } from '@/stores/chat';
import { t } from '@/i18n';
import { isSportsbookPath } from '@/utils/sportsbook';

const auth = useAuth();
const ui = useUi();
const chat = useChat();
const route = useRoute();

const themeName = computed(() => (ui.themePref === 'auto' ? t('Auto') : ui.themePref === 'light' ? t('Light') : t('Dark')));
const liveCount = computed(() => ui.sports.reduce((n, s) => n + s.liveCount, 0));

const allItems = [
  { to: '/', label: 'Home', icon: 'home', match: (p: string) => p === '/' },
  { to: '/sports', label: 'Sports', icon: 'soccer', match: (p: string) => p.startsWith('/sports') || p.startsWith('/s/') || p.startsWith('/m/') },
  { to: '/live', label: 'Live', icon: 'live', match: (p: string) => p.startsWith('/live') },
  { to: '/bot', label: 'Bet Bot', icon: 'bolt', match: (p: string) => p.startsWith('/bot') },
  { to: '/centre', label: 'Centre', icon: 'scoreboard', match: (p: string) => p.startsWith('/centre') },
  { to: '/jackpots', label: 'Jackpot', icon: 'trophy', match: (p: string) => p.startsWith('/jackpots') },
  // One Games entry covers Crash, virtual football and the casino games.
  { to: '/games', label: 'Games', icon: 'gamepad', match: (p: string) => ['/games', '/crash', '/virtuals', '/casino', '/ludo', '/pool'].some((g) => p.startsWith(g)) },
  { to: '/promotions', label: 'Offers', icon: 'gift', match: (p: string) => p.startsWith('/promotions') },
  { to: '/chat', label: 'Chat', icon: 'chat', match: (p: string) => p.startsWith('/chat') },
  { to: '/vip', label: 'VIP', icon: 'star', match: (p: string) => p.startsWith('/vip') },
];
// Sportsbook links only while an admin has the sportsbook on.
const items = computed(() => allItems.filter((i) => (ui.sportsbook || !isSportsbookPath(i.to)) && (i.to !== '/bot' || ui.config.features.bot !== false)));
</script>

<template>
  <nav class="rail" :aria-label="$t('Main')">
    <BrandLogo compact :size="40" class="mark" />
    <div class="items">
      <RouterLink v-for="i in items" :key="i.to" :to="i.to" class="item" :class="{ on: i.match(route.path) }">
        <span class="ico">
          <AppIcon :name="i.icon" :size="21" />
          <span v-if="i.to === '/live' && liveCount" class="dot num">{{ liveCount }}</span>
          <span v-if="i.to === '/chat' && chat.unread" class="dot num" :aria-label="$t('{n} unread', { n: chat.unread })">{{ chat.unread > 99 ? '99+' : chat.unread }}</span>
        </span>
        <span class="lbl">{{ $t(i.label) }}</span>
      </RouterLink>
    </div>
    <div class="items bottom">
      <RouterLink v-if="auth.user?.role === 'admin'" to="/admin" class="item" :class="{ on: route.path.startsWith('/admin') }">
        <span class="ico"><AppIcon name="shield" :size="21" /></span><span class="lbl">{{ $t('Admin') }}</span>
      </RouterLink>
      <RouterLink :to="auth.loggedIn ? '/account' : '/login'" class="item" :class="{ on: route.path.startsWith('/account') || route.path.startsWith('/mybets') }">
        <span class="ico"><PlayerAvatar v-if="auth.user" :avatar="auth.user.avatar" :photo="auth.photo" :size="26" /><AppIcon v-else name="user" :size="21" /></span><span class="lbl">{{ auth.loggedIn ? $t('Me') : $t('Log in') }}</span>
      </RouterLink>
      <button class="item" :aria-label="$t('Theme: {name}. Tap to change.', { name: themeName })" @click="ui.toggleTheme()">
        <span class="ico"><AppIcon :name="ui.theme === 'dark' ? 'moon' : 'sun'" :size="21" /></span>
        <span class="lbl">{{ themeName }}</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.rail {
  position: fixed;
  inset: 0 auto 0 0;
  z-index: 45;
  width: var(--rail-w);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 14px 0;
  background: var(--rail-bg);
  border-right: 1px solid rgba(255, 255, 255, 0.05);
  color: #c9c1dc;
}
/* Never lose the bottom items (Admin, Me, theme) on shorter screens: compact, then scroll. */
.rail {
  overflow-y: auto;
  scrollbar-width: none;
}
.rail::-webkit-scrollbar {
  display: none;
}
@media (max-height: 880px) {
  .mark {
    margin-bottom: 10px;
  }
  .items {
    gap: 1px;
  }
  .item {
    padding: 6px 0 5px !important;
  }
}
@media (max-height: 700px) {
  .item .lbl {
    display: none;
  }
}
.mark {
  margin-bottom: 18px;
}
.items {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 0 10px;
}
.bottom {
  margin-top: auto;
}
.item {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 9px 0 8px;
  border: 0;
  border-radius: 14px;
  background: none;
  color: inherit;
  font-size: 11px;
  font-weight: 700;
  transition: background 0.2s, color 0.2s;
}
.item:hover {
  background: rgba(255, 255, 255, 0.06);
  color: #fff;
}
.item.on {
  color: #fff;
  background: rgba(255, 106, 61, 0.16);
}
.item.on::before {
  content: '';
  position: absolute;
  left: -10px;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--coral);
}
.item.on .ico {
  color: #ff8a5f;
}
.ico {
  position: relative;
  display: grid;
  place-items: center;
}
.dot {
  position: absolute;
  top: -7px;
  right: -14px;
  min-width: 18px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: #9b7bff;
  color: #fff;
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}
@media (max-width: 1022px) {
  .rail {
    display: none;
  }
}
</style>
