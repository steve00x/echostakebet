<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import AdminPager from './AdminPager.vue';
import { usePaged } from './usePaged';
import { dateTime, formatKES } from '@/utils/format';

interface Row { id: number; phone: string; username: string | null; role: string; verified: boolean; suspended: boolean; balance: number; bets: number; staked: number; createdAt: number }

const router = useRouter();
const q = ref('');
const applied = ref('');
const status = ref<'all' | 'suspended' | 'admin'>('all');
const list = usePaged<Row>(() => `/admin/users?status=${status.value}${applied.value ? `&q=${encodeURIComponent(applied.value)}` : ''}`, 'users');
</script>

<template>
  <section class="card">
    <div class="toolbar">
      <form class="search" @submit.prevent="applied = q.trim()">
        <input v-model="q" class="input" placeholder="Search phone, username or user ID" aria-label="Search users" />
        <button class="btn btn-sm">Search</button>
      </form>
      <div class="seg">
        <button v-for="s in (['all', 'suspended', 'admin'] as const)" :key="s" class="seg-btn" :class="{ active: status === s }" @click="status = s">
          {{ s === 'all' ? 'All' : s === 'suspended' ? 'Suspended' : 'Admins' }}
        </button>
      </div>
    </div>
    <div v-if="list.error.value" class="alert alert-error" style="margin: 12px">{{ list.error.value }}</div>
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr><th>ID</th><th>Phone</th><th>Status</th><th class="r">Balance</th><th class="r">Bets</th><th class="r">Staked</th><th>Joined</th></tr>
        </thead>
        <tbody>
          <tr v-for="u in list.items.value ?? []" :key="u.id" class="clickable" tabindex="0" @click="router.push(`/admin/users/${u.id}`)" @keydown.enter="router.push(`/admin/users/${u.id}`)">
            <td class="num">#{{ u.id }}</td>
            <td><strong>{{ u.phone }}</strong><span v-if="u.username" class="muted small"> · {{ u.username }}</span></td>
            <td>
              <span v-if="u.suspended" class="status-pill suspended">Suspended</span>
              <span v-else-if="u.role === 'admin'" class="status-pill admin">Admin</span>
              <span v-else-if="!u.verified" class="status-pill">Unverified</span>
              <span v-else class="status-pill completed">Active</span>
            </td>
            <td class="r num">{{ formatKES(u.balance) }}</td>
            <td class="r num">{{ u.bets }}</td>
            <td class="r num">{{ formatKES(u.staked) }}</td>
            <td class="muted">{{ dateTime(u.createdAt) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="list.items.value && !list.items.value.length" class="empty">No users match.</div>
    </div>
    <AdminPager :page="list.page.value" :pages="list.pages()" :total="list.total.value" @go="list.page.value = $event" />
  </section>
</template>

<style scoped>
.toolbar {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.search {
  display: flex;
  gap: 8px;
  flex: 1;
  max-width: 420px;
}
.search .input {
  min-height: 36px;
}
</style>
