<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import BrandLogo from '../BrandLogo.vue';
import AppIcon from '../AppIcon.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';

const auth = useAuth();
const ui = useUi();
const route = useRoute();

const liveCount = computed(() => ui.sports.reduce((n, s) => n + s.liveCount, 0));

const items = [
  { to: '/', label: 'Home', icon: 'home', match: (p: string) => p === '/' },
  { to: '/sports', label: 'Sports', icon: 'soccer', match: (p: string) => p.startsWith('/sports') || p.startsWith('/s/') || p.startsWith('/m/') },
  { to: '/live', label: 'Live', icon: 'live', match: (p: string) => p.startsWith('/live') },
  { to: '/centre', label: 'Centre', icon: 'scoreboard', match: (p: string) => p.startsWith('/centre') },
  { to: '/jackpots', label: 'Jackpot', icon: 'trophy', match: (p: string) => p.startsWith('/jackpots') },
  { to: '/crash', label: 'Crash', icon: 'rocket', match: (p: string) => p.startsWith('/crash') },
  { to: '/virtuals', label: 'Virtuals', icon: 'gamepad', match: (p: string) => p.startsWith('/virtuals') },
  { to: '/casino', label: 'Casino', icon: 'dice', match: (p: string) => p.startsWith('/casino') },
  { to: '/promotions', label: 'Offers', icon: 'gift', match: (p: string) => p.startsWith('/promotions') },
];
</script>

<template>
  <nav class="rail" :aria-label="$t('Main')">
    <BrandLogo compact :size="40" class="mark" />
    <div class="items">
      <RouterLink v-for="i in items" :key="i.to" :to="i.to" class="item" :class="{ on: i.match(route.path) }">
        <span class="ico">
          <AppIcon :name="i.icon" :size="21" />
          <span v-if="i.to === '/live' && liveCount" class="dot num">{{ liveCount }}</span>
        </span>
        <span class="lbl">{{ $t(i.label) }}</span>
      </RouterLink>
    </div>
    <div class="items bottom">
      <RouterLink v-if="auth.user?.role === 'admin'" to="/admin" class="item" :class="{ on: route.path.startsWith('/admin') }">
        <span class="ico"><AppIcon name="shield" :size="21" /></span><span class="lbl">{{ $t('Admin') }}</span>
      </RouterLink>
      <RouterLink :to="auth.loggedIn ? '/account' : '/login'" class="item" :class="{ on: route.path.startsWith('/account') || route.path.startsWith('/mybets') }">
        <span class="ico"><AppIcon name="user" :size="21" /></span><span class="lbl">{{ auth.loggedIn ? $t('Me') : $t('Log in') }}</span>
      </RouterLink>
      <button class="item" :aria-label="ui.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'" @click="ui.toggleTheme()">
        <span class="ico"><AppIcon :name="ui.theme === 'dark' ? 'sun' : 'moon'" :size="21" /></span>
        <span class="lbl">{{ ui.theme === 'dark' ? $t('Light') : $t('Dark') }}</span>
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
