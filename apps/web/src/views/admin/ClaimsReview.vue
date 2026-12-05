<script setup lang="ts">
import { askPrompt } from '@/utils/dialog';
// "I've paid" claims an admin must check: no M-PESA message came for the code,
// or the payment was credited to someone else.
import { onMounted, ref } from 'vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime } from '@/utils/format';
import { useUi } from '@/stores/ui';

interface Claim { id: number; code: string; userId: number; phone: string; createdAt: number; note: string | null; unmatchedId: number | null; creditedToOther: boolean }
const ui = useUi();
const items = ref<Claim[]>([]);
const busy = ref<number | null>(null);

async function load() {
  try {
    items.value = (await get<{ claims: Claim[] }>('/admin/payments/claims')).claims;
  } catch {
    /* hidden when it fails */
  }
}
async function reject(c: Claim) {
  const reason = await askPrompt(`Close the claim for ${c.code} from ${c.phone}?\n\nReason (the player sees it):`, 'No payment with this code reached our Paybill. Check the code, or contact Support with your M-PESA message.');
  if (!reason || reason.trim().length < 3) return;
  busy.value = c.id;
  try {
    await post(`/admin/payments/claims/${c.id}/reject`, { reason: reason.trim() });
    ui.toast('Claim closed; the player has been told');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not close the claim', 'error');
  } finally {
    busy.value = null;
  }
}
onMounted(load);
defineExpose({ load });
</script>

<template>
  <section v-if="items.length" class="card card-pad cr">
    <h2>"I've paid" to check <span class="count">{{ items.length }}</span></h2>
    <p class="muted small">Players say they paid, but no M-PESA message arrived for the code (phone off?), or it went to another account. Check the M-PESA statement: uploading it below credits real payments automatically.</p>
    <div v-for="c in items" :key="c.id" class="row">
      <div class="info">
        <code class="num">{{ c.code }}</code>
        <RouterLink :to="`/admin/users/${c.userId}`" class="section-link num">{{ c.phone }}</RouterLink>
        <span class="small muted">{{ dateTime(c.createdAt) }} · {{ c.creditedToOther ? 'Credited to another account' : c.unmatchedId ? 'Received: assign it under Payments to assign' : c.note }}</span>
      </div>
      <button class="btn btn-ghost btn-sm" :disabled="busy === c.id" @click="reject(c)">Not found: close</button>
    </div>
  </section>
</template>

<style scoped>
.cr {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-color: color-mix(in srgb, var(--warn) 45%, var(--border));
}
.cr h2,
.cr p {
  margin: 0;
}
.count {
  padding: 0 8px;
  border-radius: 999px;
  background: var(--violet-soft);
  color: var(--violet);
  font-size: var(--fs-sm);
}
.row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 0;
  border-top: 1px solid var(--border);
}
.info {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
</style>
