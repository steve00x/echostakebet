<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import PageHeader from '@/components/ui/PageHeader.vue';
import SegTabs from '@/components/ui/SegTabs.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import AppIcon from '@/components/AppIcon.vue';
import { useNotifications } from '@/stores/notifications';
import type { AppNotification } from '@/api/types';
import { dateTime, timeAgo } from '@/utils/format';

const n = useNotifications();
const router = useRouter();
const filter = ref<'all' | 'unread' | 'bet' | 'match' | 'wallet' | 'promo'>('all');
const ICON: Record<string, string> = { bet: 'ticket', wallet: 'wallet', match: 'whistle', promo: 'megaphone', system: 'info' };

onMounted(() => n.load());

const items = computed(() =>
  n.items.filter((i) => (filter.value === 'all' ? true : filter.value === 'unread' ? !i.read : i.kind === filter.value)),
);

function open(item: AppNotification) {
  if (!item.read) n.markRead([item.id]);
  if (item.link) router.push(item.link);
}
</script>

<template>
  <div class="page narrow">
    <PageHeader eyebrow="Inbox" :title="$t('Notifications')" icon="bell" subtitle="Bet results, wallet activity, match alerts for teams you follow and news.">
      <template #actions>
        <button class="btn btn-ghost btn-sm" :disabled="!n.unread" @click="n.markRead()"><AppIcon name="check" :size="16" /> {{ $t('Mark all read') }}</button>
      </template>
    </PageHeader>
    <SegTabs
      v-model="filter"
      label="Filter notifications"
      :options="[
        { value: 'all', label: 'All' },
        { value: 'unread', label: 'Unread', count: n.unread },
        { value: 'bet', label: 'Bets', icon: 'ticket' },
        { value: 'match', label: 'Matches', icon: 'whistle' },
        { value: 'wallet', label: 'Wallet', icon: 'wallet' },
        { value: 'promo', label: 'News', icon: 'megaphone' },
      ]"
    />
    <SkeletonBlock v-if="!n.loaded" :rows="5" :height="56" />
    <div v-else-if="!items.length" class="card">
      <EmptyState icon="bell" :title="filter === 'unread' ? 'No unread notifications' : 'Nothing here yet'" text="Follow teams from any match or team page to get kick-off and full-time alerts.">
        <RouterLink to="/centre" class="btn btn-primary btn-sm">{{ $t('Explore Sports Centre') }}</RouterLink>
      </EmptyState>
    </div>
    <section v-else class="card list">
      <button v-for="(item, i) in items" :key="item.id" class="item rise" :class="{ unread: !item.read }" :style="{ '--i': Math.min(i, 10) }" @click="open(item)">
        <span class="ico" :class="item.kind"><AppIcon :name="ICON[item.kind] ?? 'info'" :size="18" /></span>
        <span class="txt">
          <strong>{{ $t(item.title) }}</strong>
          <span class="muted">{{ item.body }}</span>
        </span>
        <span class="when small" :title="dateTime(item.createdAt)">{{ timeAgo(item.createdAt) }}</span>
      </button>
      <div v-if="n.items.length < n.total" class="more">
        <button class="btn btn-ghost btn-sm" @click="n.more()">{{ $t('Load older') }}</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 780px;
}
.list {
  overflow: hidden;
}
.item {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 14px 16px;
  border: 0;
  border-top: 1px solid var(--border);
  background: none;
  text-align: left;
  transition: background 0.15s;
}
.item:first-child {
  border-top: 0;
}
.item:hover {
  background: var(--surface-2);
}
.item.unread {
  background: color-mix(in srgb, var(--coral) 6%, transparent);
  box-shadow: inset 3px 0 0 var(--coral);
}
.ico {
  flex: none;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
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
.ico.promo {
  color: var(--gold);
  background: color-mix(in srgb, var(--gold) 14%, transparent);
}
.txt {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: var(--fs-sm);
}
.when {
  color: var(--faint);
  white-space: nowrap;
}
.more {
  padding: 12px;
  text-align: center;
  border-top: 1px solid var(--border);
}
</style>
