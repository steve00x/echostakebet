<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from './AppIcon.vue';
import BottomSheet from './BottomSheet.vue';
import RegionNotice from './RegionNotice.vue';
import { get } from '@/api/client';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';
import { timeAgo, formatKESExact } from '@/utils/format';

// Opened from the balance in the top bar: deposit, withdraw and the latest money movements in one tap.
const ui = useUi();
const auth = useAuth();
const route = useRoute();

interface Tx { id: number; amount: number; kind: string; description: string; createdAt: number }
const recent = ref<Tx[] | null>(null);
const failed = ref(false);

watch(
  () => ui.walletOpen,
  async (open) => {
    if (!open) return;
    failed.value = false;
    void auth.refreshMe();
    try {
      recent.value = (await get<{ items: Tx[] }>('/wallet/transactions?page=1')).items.slice(0, 3);
    } catch {
      failed.value = true;
    }
  },
);
// Any link inside closes the sheet once the page changes.
watch(() => route.fullPath, () => (ui.walletOpen = false));
</script>

<template>
  <BottomSheet v-model:open="ui.walletOpen" :title="$t('Wallet')">
    <div v-if="auth.user" class="wallet">
      <div class="bal">
        <span class="muted small">{{ $t('Balance') }}</span>
        <strong class="num">{{ formatKESExact(auth.user.balance) }}</strong>
      </div>
      <RegionNotice v-if="auth.user.canBet === false" compact />
      <div v-else class="acts">
        <RouterLink to="/account/deposit" class="act dep"><AppIcon name="plus" :size="22" /><span>{{ $t('Deposit') }}</span></RouterLink>
        <RouterLink to="/account/withdraw" class="act wd"><AppIcon name="download" :size="22" /><span>{{ $t('Withdraw') }}</span></RouterLink>
      </div>
      <h3>{{ $t('Latest') }}</h3>
      <div v-if="failed" class="muted small">{{ $t('Could not load your transactions.') }}</div>
      <div v-else-if="!recent"><div v-for="i in 3" :key="i" class="skeleton" style="height: 40px; margin-bottom: 6px" /></div>
      <div v-else-if="!recent.length" class="muted small">{{ $t('No transactions yet.') }}</div>
      <ul v-else class="txs">
        <li v-for="t in recent" :key="t.id">
          <span class="desc">{{ t.description }}<span class="muted small">{{ timeAgo(t.createdAt) }}</span></span>
          <span class="amt num" :class="t.amount >= 0 ? 'up' : 'down'">{{ t.amount >= 0 ? '+' : '−' }}{{ formatKESExact(Math.abs(t.amount)).replace('KES ', '') }}</span>
        </li>
      </ul>
      <div class="links">
        <RouterLink to="/account/transactions">{{ $t('All transactions') }}<AppIcon name="chevron-right" :size="16" /></RouterLink>
        <RouterLink to="/mybets">{{ $t('My bets') }}<AppIcon name="chevron-right" :size="16" /></RouterLink>
      </div>
    </div>
  </BottomSheet>
</template>

<style scoped>
.wallet {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 8px;
}
.bal {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}
.bal strong {
  font-size: 30px;
  font-weight: 800;
}
.acts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.act {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 52px;
  border-radius: var(--r);
  font-weight: 800;
  font-size: 15px;
}
.dep {
  background: var(--coral);
  color: var(--coral-ink);
}
.wd {
  background: var(--surface-2);
  border: 1px solid var(--border);
}
h3 {
  margin: 4px 0 -4px;
  font-size: var(--fs-sm);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.txs {
  list-style: none;
  margin: 0;
  padding: 0;
}
.txs li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.desc {
  display: flex;
  flex-direction: column;
  font-weight: 600;
  min-width: 0;
}
.amt {
  font-weight: 800;
  white-space: nowrap;
}
.amt.up {
  color: var(--success);
}
.links {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}
.links a {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 44px;
  font-weight: 700;
  color: var(--coral);
}
</style>
