<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { get } from '@/api/client';
import { dateTime, formatKESExact } from '@/utils/format';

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
    <section class="card">
      <div v-if="!items" style="padding: 12px"><div v-for="i in 5" :key="i" class="skeleton" style="height: 44px; margin-bottom: 8px" /></div>
      <div v-else-if="!items.length" class="empty">{{ $t('No transactions yet.') }}</div>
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
