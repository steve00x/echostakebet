<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue';

const nav = [
  { to: '/admin', label: 'Overview', icon: 'home', exact: true },
  { to: '/admin/users', label: 'Users', icon: 'user' },
  { to: '/admin/bets', label: 'Bets', icon: 'ticket' },
  { to: '/admin/catalog', label: 'Sports & leagues', icon: 'layers' },
  { to: '/admin/matches', label: 'Fixtures', icon: 'calendar' },
  { to: '/admin/feed', label: 'Data feed', icon: 'trend' },
  { to: '/admin/integrations', label: 'Integrations', icon: 'layers' },
  { to: '/admin/payments', label: 'Payments', icon: 'wallet' },
  { to: '/admin/notifications', label: 'Notifications', icon: 'megaphone' },
  { to: '/admin/settings', label: 'Settings', icon: 'settings' },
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
    <nav class="tabs" aria-label="Admin sections">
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
    <RouterView />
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
