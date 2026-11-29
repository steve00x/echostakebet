<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import AppIcon from '../AppIcon.vue';
import EmptyState from './EmptyState.vue';
import { useNotifications } from '@/stores/notifications';
import type { AppNotification } from '@/api/types';
import { timeAgo } from '@/utils/format';

const n = useNotifications();
const router = useRouter();
const open = ref(false);
const root = ref<HTMLElement | null>(null);

const ICON: Record<string, string> = { bet: 'ticket', wallet: 'wallet', match: 'whistle', promo: 'megaphone', system: 'info' };

function toggle() {
  if (window.matchMedia('(max-width: 640px)').matches) {
    router.push('/notifications');
    return;
  }
  open.value = !open.value;
  if (open.value && !n.loaded) n.load();
}

async function openItem(item: AppNotification) {
  if (!item.read) n.markRead([item.id]);
  open.value = false;
  if (item.link) router.push(item.link);
}

const onDoc = (e: MouseEvent) => {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false;
};
const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') open.value = false;
};
onMounted(() => {
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDoc);
  document.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div ref="root" class="bell-wrap">
    <button class="bell" :aria-label="`Notifications${n.unread ? `, ${n.unread} unread` : ''}`" :aria-expanded="open" @click="toggle">
      <AppIcon name="bell" />
      <span v-if="n.unread" :key="n.unread" class="dot num">{{ n.unread > 9 ? '9+' : n.unread }}</span>
    </button>
    <Transition name="pop">
      <div v-if="open" class="panel" role="dialog" aria-label="Notifications">
        <header>
          <strong>Notifications</strong>
          <button v-if="n.unread" class="link" @click="n.markRead()">Mark all read</button>
        </header>
        <div class="list">
          <EmptyState v-if="n.loaded && !n.items.length" compact icon="bell" title="You're all caught up" text="Follow teams to get kick-off and full-time alerts." />
          <button v-for="item in n.items.slice(0, 8)" :key="item.id" class="item" :class="{ unread: !item.read }" @click="openItem(item)">
            <span class="ico" :class="item.kind"><AppIcon :name="ICON[item.kind] ?? 'info'" :size="16" /></span>
            <span class="txt">
              <strong>{{ item.title }}</strong>
              <span class="muted small">{{ item.body }}</span>
              <span class="when">{{ timeAgo(item.createdAt) }}</span>
            </span>
          </button>
        </div>
        <RouterLink to="/notifications" class="all" @click="open = false">View all notifications</RouterLink>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.bell-wrap {
  position: relative;
}
.bell {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--surface);
}
.dot {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 19px;
  height: 19px;
  padding: 0 5px;
  border-radius: 10px;
  background: var(--coral);
  color: var(--coral-ink);
  font-size: 11px;
  font-weight: 700;
  line-height: 19px;
  animation: pop 0.35s var(--ease);
}
.panel {
  position: absolute;
  right: 0;
  top: calc(100% + 10px);
  width: 360px;
  max-height: 480px;
  display: flex;
  flex-direction: column;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--border);
  box-shadow: var(--shadow);
  overflow: hidden;
  z-index: 50;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
}
.link {
  border: 0;
  background: none;
  color: var(--coral);
  font-weight: 700;
  font-size: var(--fs-sm);
}
.list {
  overflow-y: auto;
}
.item {
  display: flex;
  gap: 12px;
  width: 100%;
  padding: 12px 16px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  text-align: left;
  transition: background 0.15s;
}
.item:hover {
  background: var(--surface-2);
}
.item.unread {
  background: color-mix(in srgb, var(--coral) 6%, transparent);
}
.item.unread strong::after {
  content: '';
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-left: 6px;
  border-radius: 50%;
  background: var(--coral);
  vertical-align: middle;
}
.ico {
  flex: none;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  background: var(--surface-2);
  color: var(--muted);
}
.ico.bet {
  color: var(--coral);
  background: var(--coral-soft);
}
.ico.match {
  color: var(--violet);
  background: var(--violet-soft);
}
.ico.wallet {
  color: var(--success);
  background: color-mix(in srgb, var(--success) 14%, transparent);
}
.txt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.txt strong {
  font-size: var(--fs-sm);
}
.when {
  font-size: var(--fs-xs);
  color: var(--faint);
}
.all {
  padding: 12px;
  text-align: center;
  font-weight: 700;
  font-size: var(--fs-sm);
  color: var(--coral);
}
.pop-enter-active,
.pop-leave-active {
  transition: opacity 0.18s var(--ease), transform 0.18s var(--ease);
}
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.98);
}
</style>
