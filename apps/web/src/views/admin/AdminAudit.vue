<script setup lang="ts">
import AdminPager from './AdminPager.vue';
import { usePaged } from './usePaged';
import { dateTime } from '@/utils/format';

interface Row { id: number; userId: number | null; phone: string | null; action: string; detail: string | null; ip: string | null; createdAt: number }
const list = usePaged<Row>(() => '/admin/audit', 'entries');

const detail = (d: string | null) => {
  if (!d) return '—';
  try {
    return Object.entries(JSON.parse(d) as Record<string, unknown>).map(([k, v]) => `${k}: ${v}`).join(' · ');
  } catch {
    return d;
  }
};
</script>

<template>
  <section class="card">
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>When</th><th>Account</th><th>Action</th><th>Detail</th><th>IP</th></tr></thead>
        <tbody>
          <tr v-for="a in list.items.value ?? []" :key="a.id">
            <td class="muted">{{ dateTime(a.createdAt) }}</td>
            <td><RouterLink v-if="a.userId && a.phone" :to="`/admin/users/${a.userId}`" class="section-link">{{ a.phone }}</RouterLink><span v-else class="muted">—</span></td>
            <td><strong>{{ a.action.replace(/_/g, ' ') }}</strong></td>
            <td class="muted detail">{{ detail(a.detail) }}</td>
            <td class="muted">{{ a.ip ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <AdminPager :page="list.page.value" :pages="list.pages()" :total="list.total.value" @go="list.page.value = $event" />
  </section>
</template>

<style scoped>
.detail {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
