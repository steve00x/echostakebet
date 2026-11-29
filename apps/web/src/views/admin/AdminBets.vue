<script setup lang="ts">
import { ref } from 'vue';
import AdminPager from './AdminPager.vue';
import { usePaged } from './usePaged';
import { dateTime, formatKES, odds } from '@/utils/format';

interface Row { id: number; userId: number; phone: string; kind: string; legs: number; stake: number; totalOdds: number; potentialWin: number; payout: number; status: string; createdAt: number }
const status = ref('all');
const list = usePaged<Row>(() => `/admin/bets?status=${status.value}`, 'bets');
const statuses = ['all', 'open', 'won', 'lost', 'cashed_out', 'void'];
</script>

<template>
  <section class="card">
    <div class="toolbar">
      <div class="seg">
        <button v-for="s in statuses" :key="s" class="seg-btn" :class="{ active: status === s }" @click="status = s">{{ s === 'all' ? 'All' : s.replace('_', ' ') }}</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr><th>Bet</th><th>Player</th><th>Type</th><th class="r">Stake</th><th class="r">Odds</th><th class="r">To win / Paid</th><th>Status</th><th>Placed</th></tr>
        </thead>
        <tbody>
          <tr v-for="b in list.items.value ?? []" :key="b.id">
            <td class="num">#{{ b.id }}</td>
            <td><RouterLink :to="`/admin/users/${b.userId}`" class="section-link">{{ b.phone }}</RouterLink></td>
            <td>{{ b.kind === 'jackpot' ? 'Jackpot' : b.legs === 1 ? 'Single' : `Multi ×${b.legs}` }}</td>
            <td class="r num">{{ formatKES(b.stake) }}</td>
            <td class="r num">{{ b.kind === 'sports' ? odds(b.totalOdds) : '—' }}</td>
            <td class="r num">{{ formatKES(b.status === 'open' ? b.potentialWin : b.payout) }}</td>
            <td><span class="status-pill" :class="b.status">{{ b.status.replace('_', ' ') }}</span></td>
            <td class="muted">{{ dateTime(b.createdAt) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="list.items.value && !list.items.value.length" class="empty">No bets.</div>
    </div>
    <AdminPager :page="list.page.value" :pages="list.pages()" :total="list.total.value" @go="list.page.value = $event" />
  </section>
</template>

<style scoped>
.toolbar {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.seg-btn {
  text-transform: capitalize;
}
</style>
