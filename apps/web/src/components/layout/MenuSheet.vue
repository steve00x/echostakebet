<script setup lang="ts">
import { isSportsbookPath } from '@/utils/sportsbook';
import { computed } from 'vue';
import LangSwitch from './LangSwitch.vue';
import { usePwaInstall } from '@/composables/usePwaInstall';
import { useRouter } from 'vue-router';
import BottomSheet from '../BottomSheet.vue';
import AppIcon from '../AppIcon.vue';
import { useUi } from '@/stores/ui';
import { useAuth } from '@/stores/auth';
import { formatKESExact } from '@/utils/format';

const ui = useUi();
const auth = useAuth();
const router = useRouter();

const go = (to: string) => {
  ui.menuOpen = false;
  router.push(to);
};

async function logout() {
  ui.menuOpen = false;
  await auth.logout();
  ui.toast('You have been logged out', 'info');
  router.push('/');
}

const pwa = usePwaInstall();
async function installApp() {
  if (await pwa.install()) ui.toast('EchoStake was added to your home screen', 'success');
}

const allProducts = [
  { to: '/bot', label: 'Bet Bot', icon: 'bolt' },
  { to: '/live', label: 'Live', icon: 'live' },
  { to: '/centre', label: 'Scores', icon: 'scoreboard' },
  { to: '/centre/stats', label: 'Stats', icon: 'chart' },
  { to: '/jackpots', label: 'Jackpot', icon: 'trophy' },
  { to: '/games', label: 'Games', icon: 'gamepad' },
  { to: '/crash', label: 'Crash', icon: 'rocket' },
  { to: '/virtuals', label: 'Virtuals', icon: 'gamepad' },
  { to: '/ludo', label: 'Ludo', icon: 'gamepad' },
  { to: '/casino', label: 'Casino', icon: 'dice' },
  { to: '/promotions', label: 'Offers', icon: 'gift' },
  { to: '/results', label: 'Results', icon: 'list' },
  { to: '/help', label: 'Help', icon: 'help' },
];
const products = computed(() => allProducts.filter((p) => (ui.sportsbook || !isSportsbookPath(p.to)) && (p.to !== '/bot' || ui.config.features.bot !== false)));
</script>

<template>
  <BottomSheet v-model:open="ui.menuOpen" :title="$t('Menu')">
    <div class="menu">
      <div v-if="auth.user" class="account card">
        <div>
          <div class="muted small">{{ auth.user.phone }}</div>
          <div class="bal num">{{ formatKESExact(auth.user.balance) }}</div>
        </div>
        <div class="acts">
          <button class="btn btn-primary btn-sm" @click="go('/account/deposit')">{{ $t('Deposit') }}</button>
          <button class="btn btn-sm" @click="go('/account/withdraw')">{{ $t('Withdraw') }}</button>
        </div>
      </div>
      <div v-else class="acts guest">
        <button class="btn btn-ghost btn-block" @click="go('/login')">{{ $t('Log in') }}</button>
        <button class="btn btn-primary btn-block" @click="go('/register')">{{ $t('Register') }}</button>
      </div>

      <div class="grid">
        <button v-for="p in products" :key="p.to" class="tile" @click="go(p.to)">
          <AppIcon :name="p.icon" :size="22" /><span>{{ $t(p.label) }}</span>
        </button>
      </div>

      <div class="lang-row">
        <span class="small muted">Language / Lugha</span>
        <LangSwitch full />
      </div>

      <div class="list">
        <template v-if="auth.user">
          <button class="li" @click="go('/account')"><AppIcon name="user" :size="18" />{{ $t('Dashboard') }}</button>
          <button class="li" @click="go('/mybets')"><AppIcon name="ticket" :size="18" />{{ $t('My bets') }}</button>
          <button class="li" @click="go('/chat')"><AppIcon name="chat" :size="18" />{{ $t('Chat') }}</button>
          <button class="li" @click="go('/notifications')"><AppIcon name="bell" :size="18" />{{ $t('Notifications') }}</button>
          <button class="li" @click="go('/account/bonuses')"><AppIcon name="gift" :size="18" />{{ $t('Bonuses & free bets') }}</button>
          <button class="li" @click="go('/account/referrals')"><AppIcon name="users" :size="18" />{{ $t('Refer a friend') }}</button>
          <button class="li" @click="go('/vip')"><AppIcon name="crown" :size="18" filled class="ei-gold" />{{ $t('VIP & badges') }}</button>
          <button class="li" @click="go('/account/auto-bet')"><AppIcon name="bolt" :size="18" />{{ $t('Auto Bet') }}</button>
          <button class="li" @click="go('/account/alerts')"><AppIcon name="bell" :size="18" />{{ $t('Alerts') }}</button>
          <button class="li" @click="go('/account/transactions')"><AppIcon name="wallet" :size="18" />{{ $t('Transactions') }}</button>
          <button v-if="auth.user.role === 'admin'" class="li admin" @click="go('/admin')"><AppIcon name="shield" :size="18" />{{ $t('Admin console') }}</button>
          <button class="li" @click="go('/account/responsible-gaming')"><AppIcon name="shield" :size="18" />{{ $t('Responsible gaming') }}</button>
        </template>
        <button v-if="pwa.canInstall.value" class="li install" @click="installApp"><AppIcon name="download" :size="18" />{{ $t('Install the EchoStake app') }}</button>
        <div class="li theme-row" role="group" :aria-label="$t('Theme')">
          <AppIcon :name="ui.theme === 'dark' ? 'moon' : 'sun'" :size="18" /><span>{{ $t('Theme') }}</span>
          <span class="theme-pills">
            <button v-for="p in (['dark', 'light', 'auto'] as const)" :key="p" :class="{ on: ui.themePref === p }" :aria-pressed="ui.themePref === p" @click="ui.setTheme(p)">
              {{ p === 'dark' ? $t('Dark') : p === 'light' ? $t('Light') : $t('Auto') }}
            </button>
          </span>
        </div>
        <button class="li" @click="go('/legal/terms')"><AppIcon name="info" :size="18" />{{ $t('Terms & legal') }}</button>
        <button v-if="auth.user" class="li danger" @click="logout"><AppIcon name="logout" :size="18" />{{ $t('Log out') }}</button>
      </div>
    </div>
  </BottomSheet>
</template>

<style scoped>
.theme-row {
  cursor: default;
}
.theme-pills {
  margin-left: auto;
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border-radius: var(--pill);
  background: var(--surface-2);
}
.theme-pills button {
  min-height: 34px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--pill);
  background: none;
  color: var(--muted);
  font-weight: 700;
  font-size: var(--fs-sm);
}
.theme-pills button.on {
  background: var(--coral);
  color: var(--coral-ink);
}
.lang-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 2px;
}
.menu {
  padding: 14px 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.account {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 14px;
}
.bal {
  font-size: var(--fs-lg);
  font-weight: 700;
}
.acts {
  display: flex;
  gap: 8px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 14px 6px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background: var(--surface-2);
  font-size: var(--fs-sm);
  font-weight: 600;
}
.list {
  display: flex;
  flex-direction: column;
}
.li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 4px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  text-align: left;
  font-weight: 500;
}
.danger {
  color: var(--danger);
}
.admin {
  color: var(--violet);
}
</style>
