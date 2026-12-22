<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { get } from '@/api/client';
import AppIcon from '@/components/AppIcon.vue';
import TwoStepSetup from '@/components/TwoStepSetup.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { ROLE_NAMES, type Permission } from '@shared/roles';

const auth = useAuth();
const ui = useUi();
// The admin area needs two-step login (unless the server has it switched off).
const locked = computed(() => ui.config.features.admin2fa !== false && !auth.user?.twoStep);

const all: { to: string; label: string; icon: string; need: Permission; exact?: boolean }[] = [
  { to: '/admin', label: 'Overview', icon: 'home', need: 'overview', exact: true },
  { to: '/admin/users', label: 'Users', icon: 'user', need: 'players' },
  { to: '/admin/bets', label: 'Bets', icon: 'ticket', need: 'bets' },
  { to: '/admin/risk', label: 'Risk', icon: 'fire', need: 'risk' },
  { to: '/admin/price-check', label: 'Price check', icon: 'shield', need: 'risk' },
  { to: '/admin/auto-bet', label: 'Auto Bet', icon: 'bolt', need: 'risk' },
  { to: '/admin/support', label: 'Support', icon: 'chat', need: 'support' },
  { to: '/admin/chat', label: 'Chat', icon: 'shield', need: 'chat' },
  { to: '/admin/catalog', label: 'Sports & leagues', icon: 'layers', need: 'trading' },
  { to: '/admin/matches', label: 'Fixtures', icon: 'calendar', need: 'trading' },
  { to: '/admin/local-leagues', label: 'Kenyan leagues', icon: 'soccer', need: 'trading' },
  { to: '/admin/feed', label: 'Data feed', icon: 'trend', need: 'trading' },
  { to: '/admin/integrations', label: 'Integrations', icon: 'layers', need: 'settings' },
  { to: '/admin/finance', label: 'Finance', icon: 'chart', need: 'finance' },
  { to: '/admin/payments', label: 'Payments', icon: 'wallet', need: 'payments' },
  { to: '/admin/notifications', label: 'Notifications', icon: 'megaphone', need: 'marketing' },
  { to: '/admin/campaigns', label: 'Campaigns', icon: 'gift', need: 'marketing' },
  { to: '/admin/team', label: 'Team', icon: 'users', need: 'team' },
  { to: '/admin/bet-bot', label: 'Bet Bot bookmakers', icon: 'bolt', need: 'settings' },
  { to: '/admin/settings', label: 'Settings', icon: 'settings', need: 'settings' },
  { to: '/admin/backups', label: 'Backups', icon: 'database', need: 'settings' },
  { to: '/admin/audit', label: 'Audit log', icon: 'shield', need: 'audit' },
  { to: '/admin/basketball-ev-bot', label: 'Basketball EV bot', icon: 'trend', need: 'ev-bot' },
];
// Only show the sections this admin's role may use (the server enforces it too).
const nav = computed(() => all.filter((n) => auth.user?.permissions?.includes(n.need) ?? true));
// Things quietly broken (forwarder phone silent, odds credits low) that this admin can fix.
interface HealthItem { kind: string; level: 'warn' | 'bad'; title: string; text: string; link: string }
const health = ref<HealthItem[]>([]);
async function loadHealth() {
  if (locked.value) return;
  try {
    health.value = (await get<{ items: HealthItem[] }>('/admin/health')).items;
  } catch {
    /* banners are a bonus: never block the admin area */
  }
}
let healthTimer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void loadHealth();
  healthTimer = setInterval(loadHealth, 60_000);
});
onBeforeUnmount(() => clearInterval(healthTimer));
const roleName = computed(() => (auth.user?.adminRole ? ROLE_NAMES[auth.user.adminRole] : 'Admin'));
</script>

<template>
  <div class="admin">
    <header class="bar">
      <div>
        <span class="eyebrow ops">Back office</span>
        <h1>EchoStake Control</h1>
      </div>
      <span class="status-pill admin">{{ roleName }}</span>
    </header>
    <section v-if="locked" class="lock">
      <div class="alert alert-warn" role="status">
        <strong>Turn on two-step login to use the admin area.</strong>
        It protects player money if your password is ever stolen. It takes about a minute.
      </div>
      <TwoStepSetup />
    </section>
    <div v-if="!locked && health.length" class="health">
      <RouterLink v-for="h in health" :key="h.kind" :to="h.link" class="alert small" :class="h.level === 'bad' ? 'alert-error' : 'alert-warn'" role="alert">
        <AppIcon :name="h.level === 'bad' ? 'fire' : 'info'" :size="16" />
        <span><strong>{{ h.title }}.</strong> {{ h.text }}</span>
      </RouterLink>
    </div>
    <nav v-if="!locked" class="tabs" aria-label="Admin sections">
      <RouterLink
        v-for="n in nav"
        :key="n.to"
        :to="n.to"
        class="tab"
        :active-class="n.exact ? '' : 'on'"
        :exact-active-class="'on'"
      >
        <AppIcon :name="n.icon" :size="16" /> {{ n.label }}
      </RouterLink>
    </nav>
    <RouterView v-if="!locked" />
  </div>
</template>

<style scoped>
.admin {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 12px;
}
.bar h1 {
  font-size: var(--fs-2xl);
}
.health {
  display: grid;
  gap: 8px;
}
.health .alert {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  color: inherit;
}
.lock {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 640px;
}
.ops {
  color: var(--violet);
}
.tabs {
  display: flex;
  gap: 4px;
  padding: 4px;
  border-radius: var(--r);
  background: var(--surface);
  border: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: none;
}
.tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 9px 14px;
  border-radius: 9px;
  font-weight: 700;
  font-size: var(--fs-sm);
  color: var(--muted);
  white-space: nowrap;
  transition: background 0.2s, color 0.2s;
}
.tab:hover {
  color: var(--text);
}
.tab.on {
  background: var(--violet-soft);
  color: var(--violet);
}
</style>
