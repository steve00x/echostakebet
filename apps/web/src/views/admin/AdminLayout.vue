<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import TwoStepSetup from '@/components/TwoStepSetup.vue';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';

const auth = useAuth();
const ui = useUi();
// The admin area needs two-step login (unless the server has it switched off).
const locked = computed(() => ui.config.features.admin2fa !== false && !auth.user?.twoStep);

const nav = [
  { to: '/admin', label: 'Overview', icon: 'home', exact: true },
  { to: '/admin/users', label: 'Users', icon: 'user' },
  { to: '/admin/bets', label: 'Bets', icon: 'ticket' },
  { to: '/admin/catalog', label: 'Sports & leagues', icon: 'layers' },
  { to: '/admin/matches', label: 'Fixtures', icon: 'calendar' },
  { to: '/admin/feed', label: 'Data feed', icon: 'trend' },
  { to: '/admin/integrations', label: 'Integrations', icon: 'layers' },
  { to: '/admin/finance', label: 'Finance', icon: 'chart' },
  { to: '/admin/payments', label: 'Payments', icon: 'wallet' },
  { to: '/admin/notifications', label: 'Notifications', icon: 'megaphone' },
  { to: '/admin/settings', label: 'Settings', icon: 'settings' },
  { to: '/admin/backups', label: 'Backups', icon: 'database' },
  { to: '/admin/audit', label: 'Audit log', icon: 'shield' },
];
</script>

<template>
  <div class="admin">
    <header class="bar">
      <div>
        <span class="eyebrow ops">Back office</span>
        <h1>EchoStake Control</h1>
      </div>
      <span class="status-pill admin">Admin</span>
    </header>
    <section v-if="locked" class="lock">
      <div class="alert alert-warn" role="status">
        <strong>Turn on two-step login to use the admin area.</strong>
        It protects player money if your password is ever stolen. It takes about a minute.
      </div>
      <TwoStepSetup />
    </section>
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
