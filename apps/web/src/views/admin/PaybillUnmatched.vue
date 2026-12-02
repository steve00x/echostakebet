<script setup lang="ts">
// Paybill payments whose account number matched no player: assign them by hand.
import { onMounted, ref } from 'vue';
import { get, post, ApiError } from '@/api/client';
import { dateTime, formatKES } from '@/utils/format';
import { useUi } from '@/stores/ui';

interface Row { id: number; transId: string; amount: number; billRef: string | null; msisdn: string | null; payerName: string | null; createdAt: number; source: 'paybill' | 'sms'; note: string | null; claimedBy: string | null }
const ui = useUi();
const items = ref<Row[]>([]);
const phone = ref<Record<number, string>>({});
const busy = ref<number | null>(null);

async function load() {
  try {
    items.value = (await get<{ payments: Row[] }>('/admin/paybill/unmatched')).payments;
    // A player said "I've paid" with this code: suggest their number.
    for (const r of items.value) if (r.claimedBy && !phone.value[r.id]) phone.value[r.id] = r.claimedBy;
  } catch {
    /* hidden when it fails */
  }
}
async function assign(r: Row) {
  busy.value = r.id;
  try {
    const res = await post<{ phone: string }>(`/admin/paybill/unmatched/${r.id}/assign`, { phone: phone.value[r.id] ?? '' });
    ui.toast(`${formatKES(r.amount)} credited to ${res.phone}`, 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not assign', 'error');
  } finally {
    busy.value = null;
  }
}
onMounted(load);
</script>

<template>
  <section v-if="items.length" class="card um">
    <div class="uh">
      <h2>Payments to assign <span class="count">{{ items.length }}</span></h2>
      <span class="muted small">Paybill or SMS payments we couldn't match to a player, or held for checking. Check the M-Pesa message or ask the payer, then credit the right account.</span>
    </div>
    <div v-for="r in items" :key="r.id" class="row">
      <div class="info">
        <strong class="num">{{ formatKES(r.amount) }}</strong>
        <span class="small">M-Pesa <code>{{ r.transId }}</code> · {{ r.source === 'sms' ? 'SMS' : 'Paybill' }} · {{ dateTime(r.createdAt) }}</span>
        <span v-if="r.note" class="small note">{{ r.note }}</span>
        <span v-if="r.claimedBy" class="small claim">Claimed by {{ r.claimedBy }} ("I've paid"): check the name and amount before crediting</span>
        <span class="small muted">Account typed: <strong>{{ r.billRef || '—' }}</strong> · Payer {{ r.payerName || '—' }} {{ r.msisdn || '' }}</span>
      </div>
      <form class="act" @submit.prevent="assign(r)">
        <input v-model="phone[r.id]" class="input" placeholder="Player phone, e.g. 0712345678" :aria-label="`Player phone for ${r.transId}`" required />
        <button class="btn btn-primary btn-sm" :disabled="busy === r.id" type="submit">Credit player</button>
      </form>
    </div>
  </section>
</template>

<style scoped>
.claim {
  color: var(--violet);
  font-weight: 700;
}
.note {
  color: var(--warn);
  font-weight: 700;
}
.um {
  border-color: color-mix(in srgb, var(--warn) 45%, var(--border));
}
.uh {
  padding: 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.uh h2 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
.count {
  font-size: var(--fs-xs);
  padding: 2px 8px;
  border-radius: var(--pill);
  background: color-mix(in srgb, var(--warn) 18%, transparent);
  color: var(--warn);
}
.row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.row:last-child {
  border-bottom: 0;
}
.info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.act {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.act .input {
  width: 230px;
}
</style>
