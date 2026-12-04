<script setup lang="ts">
import LangSwitch from './LangSwitch.vue';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import BrandLogo from '../BrandLogo.vue';
import AppIcon from '../AppIcon.vue';
import NotificationBell from '../ui/NotificationBell.vue';
import { useChat } from '@/stores/chat';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { formatKESExact } from '@/utils/format';

const auth = useAuth();
const ui = useUi();
const chat = useChat();
const router = useRouter();
const q = ref('');

function search() {
  router.push({ path: '/search', query: q.value.trim() ? { q: q.value.trim() } : {} });
  q.value = '';
}
</script>

<template>
  <header class="topbar">
    <div class="inner">
      <BrandLogo class="logo" />
      <form class="search" role="search" @submit.prevent="search">
        <AppIcon name="search" :size="18" />
        <input v-model="q" type="search" :placeholder="$t('Search teams, players, leagues')" :aria-label="$t('Search')" maxlength="60" />
      </form>
      <div class="actions">
        <LangSwitch class="lang-top" />
        <RouterLink to="/search" class="icon-btn mobile-only" :aria-label="$t('Search')"><AppIcon name="search" /></RouterLink>
        <template v-if="auth.loggedIn && auth.user">
          <RouterLink to="/chat" class="icon-btn chat-btn" :aria-label="chat.unread ? $t('Chat: {n} unread', { n: chat.unread }) : $t('Chat')">
            <AppIcon name="chat" /><span v-if="chat.unread" class="cbadge num">{{ chat.unread > 99 ? '99+' : chat.unread }}</span>
          </RouterLink>
          <NotificationBell />
          <div class="wallet">
            <button type="button" class="bal" :aria-label="$t('Balance') + ': ' + formatKESExact(auth.user.balance) + '. ' + $t('Open wallet')" @click="ui.walletOpen = true">
              <span class="bal-label">{{ $t('Balance') }}<AppIcon name="chevron-down" :size="12" /></span>
              <span class="num">{{ formatKESExact(auth.user.balance) }}</span>
            </button>
            <RouterLink v-if="auth.user.canBet !== false" to="/account/deposit" class="topup" :aria-label="$t('Deposit')"><AppIcon name="plus" :size="18" /><span>{{ $t('Deposit') }}</span></RouterLink>
          </div>
        </template>
        <template v-else-if="auth.ready">
          <RouterLink to="/login" class="btn btn-ghost btn-sm">{{ $t('Log in') }}</RouterLink>
          <RouterLink to="/register" class="btn btn-primary btn-sm">{{ $t('Join') }}</RouterLink>
        </template>
        <button class="icon-btn mobile-only" :aria-label="$t('Open menu')" @click="ui.menuOpen = true"><AppIcon name="menu" /></button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  background: color-mix(in srgb, var(--bg) 78%, transparent);
  backdrop-filter: blur(16px) saturate(1.2);
  -webkit-backdrop-filter: blur(16px) saturate(1.2);
  border-bottom: 1px solid var(--hairline);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
.inner {
  max-width: 1360px;
  margin: 0 auto;
  height: var(--topbar-h);
  padding: 0 24px;
  display: flex;
  align-items: center;
  gap: 16px;
}
.logo {
  display: none;
}
.search {
  flex: 1;
  max-width: 440px;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 42px;
  padding: 0 16px;
  border-radius: var(--pill);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--muted);
  transition: border-color 0.2s, box-shadow 0.2s;
}
.search:focus-within {
  border-color: var(--coral);
  box-shadow: 0 0 0 3px var(--coral-soft);
}
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--text);
  outline: none;
}
.actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.wallet {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 4px 4px 16px;
  border-radius: var(--pill);
  background: var(--emerald-grad);
  border: 1px solid var(--hairline);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 6px 18px rgba(0, 0, 0, 0.3);
}
.bal {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-height: 34px;
  justify-content: center;
  line-height: 1.1;
  padding: 0 8px 0 0;
  border: 0;
  background: none;
  color: inherit;
  text-align: left;
}
.bal-label {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.bal-label {
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
}
.bal .num {
  font-weight: 800;
  font-size: 15px;
  color: #fff;
  letter-spacing: 0.01em;
}
:root[data-theme='light'] .bal .num,
:root[data-theme='light'] .bal-label {
  color: #fff;
}
.topup {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 34px;
  padding: 0 14px 0 10px;
  border-radius: var(--pill);
  background: var(--gold-grad);
  color: #15110a;
  font-weight: 800;
  font-size: var(--fs-sm);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 4px 14px rgba(214, 180, 106, 0.3);
  position: relative;
  overflow: hidden;
  transition: transform 0.15s, filter 0.2s;
}
/* A slow sheen across the Deposit button. */
.topup::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(110deg, transparent 35%, rgba(255, 255, 255, 0.45) 50%, transparent 65%);
  transform: translateX(-120%);
  animation: topup-sheen 5s ease-in-out infinite;
}
.topup:hover {
  filter: brightness(1.06);
}
.topup:active {
  transform: scale(0.96);
}
@keyframes topup-sheen {
  0%,
  70% {
    transform: translateX(-120%);
  }
  100% {
    transform: translateX(120%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .topup::after {
    animation: none;
  }
}
.icon-btn {
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: linear-gradient(180deg, var(--surface-2), var(--surface));
  color: var(--text);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  transition: border-color 0.2s, color 0.2s, transform 0.15s;
}
.icon-btn:hover {
  border-color: var(--hairline);
  color: var(--coral);
}
.icon-btn:active {
  transform: scale(0.94);
}
.mobile-only {
  display: none;
}
.chat-btn {
  position: relative;
}
.cbadge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--coral);
  color: var(--coral-ink);
  font-size: 11px;
  font-weight: 800;
  line-height: 18px;
  text-align: center;
}

@media (max-width: 1022px) {
  .inner {
    padding: 0 12px;
    gap: 8px;
  }
  .logo {
    display: inline-flex;
  }
  .search {
    display: none;
  }
  .mobile-only {
    display: inline-grid;
  }
  .lang-top {
    display: none;
  }
}

/* Phones: the wordmark sits small under the logo instead of beside it. */
@media (max-width: 480px) {
  .logo {
    flex-direction: column;
    gap: 2px;
  }
  .logo :deep(svg) {
    width: 30px;
    height: 30px;
  }
  .logo :deep(.word) {
    font-size: 12px;
    letter-spacing: -0.02em;
  }
}

@media (max-width: 420px) {
  .topup span {
    display: none;
  }
  .topup {
    padding: 0 8px;
  }
  .bal-label {
    display: none;
  }
  .icon-btn {
    width: 40px;
    height: 40px;
  }
}
</style>
