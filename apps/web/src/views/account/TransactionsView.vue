<script setup lang="ts">
import EmptyState from '@/components/ui/EmptyState.vue';
import { onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { download, get } from '@/api/client';
import { dateTime, eatDay, formatKESExact } from '@/utils/format';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

const ui = useUi();
// Statement: defaults to the last 30 days.
const today = eatDay(Date.now());
const from = ref(eatDay(Date.now() - 29 * 86_400_000));
const to = ref(today);
const downloading = ref<'pdf' | 'csv' | null>(null);
async function statement(format: 'pdf' | 'csv') {
  if (from.value > to.value) {
    ui.toast(t('The start date must be on or before the end date'), 'error');
    return;
  }
  downloading.value = format;
  try {
    await download(`/me/statement?from=${from.value}&to=${to.value}&format=${format}`, `echostake-statement.${format}`);
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : t('Download failed'), 'error');
  } finally {
    downloading.value = null;
  }
}

interface Tx { id: number; amount: number; kind: string; description: string; createdAt: number }
const items = ref<Tx[] | null>(null);
const total = ref(0);
const page = ref(1);

async function load() {
  const r = await get<{ items: Tx[]; total: number }>(`/wallet/transactions?page=${page.value}`);
  items.value = page.value === 1 ? r.items : [...(items.value ?? []), ...r.items];
  total.value = r.total;
}
onMounted(load);
</script>

<template>
  <div class="page narrow">
    <div class="page-title"><h1>{{ $t('Transactions') }}</h1></div>
    <section class="card card-pad stmt">
      <div class="sh">
        <AppIcon name="download" :size="18" />
        <div><strong>{{ $t('Account statement') }}</strong><span class="muted small">{{ $t('Every deposit, withdrawal, bet and win in the period, with your running balance.') }}</span></div>
      </div>
      <div class="dates">
        <div class="field"><label for="st-from">{{ $t('From') }}</label><input id="st-from" v-model="from" class="input" type="date" :max="to" /></div>
        <div class="field"><label for="st-to">{{ $t('To') }}</label><input id="st-to" v-model="to" class="input" type="date" :min="from" :max="today" /></div>
      </div>
      <div class="btns">
        <button class="btn btn-primary btn-sm" :aria-busy="downloading === 'pdf'" :disabled="!!downloading || !from || !to" @click="statement('pdf')">{{ $t('Download PDF') }}</button>
        <button class="btn btn-ghost btn-sm" :aria-busy="downloading === 'csv'" :disabled="!!downloading || !from || !to" @click="statement('csv')">{{ $t('Download CSV (Excel)') }}</button>
      </div>
    </section>
    <section class="card">
      <div v-if="!items" style="padding: 12px"><div v-for="i in 5" :key="i" class="skeleton" style="height: 44px; margin-bottom: 8px" /></div>
      <EmptyState v-else-if="!items.length" icon="wallet" :title="$t('No transactions yet')" :text="$t('Deposits, bets, wins and withdrawals will show up here.')">
        <RouterLink to="/account/deposit" class="btn btn-primary btn-sm">{{ $t('Deposit') }}</RouterLink>
      </EmptyState>
      <template v-else>
        <div v-for="t in items" :key="t.id" class="tx">
          <div>
            <div class="desc">{{ t.description }}</div>
            <div class="muted small">{{ dateTime(t.createdAt) }}</div>
          </div>
          <div class="amt num" :class="t.amount >= 0 ? 'up' : 'down'">{{ t.amount >= 0 ? '+' : '−' }}{{ formatKESExact(Math.abs(t.amount)).replace('KES ', '') }}</div>
        </div>
        <div v-if="items.length < total" class="empty" style="padding: 12px">
          <button class="btn btn-ghost btn-sm" @click="page++; load()">{{ $t('Load more') }}</button>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 640px;
  margin: 0 auto;
}
.stmt {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 12px;
}
.sh {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.sh div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sh :deep(svg) {
  color: var(--coral);
  margin-top: 2px;
  flex: none;
}
.dates {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.dates .field {
  margin: 0;
}
.btns {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.tx {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.desc {
  font-weight: 600;
}
.amt {
  font-weight: 800;
  white-space: nowrap;
}
</style>
