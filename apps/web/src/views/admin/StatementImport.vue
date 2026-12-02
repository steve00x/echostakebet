<script setup lang="ts">
// Upload the M-PESA statement (CSV) to catch payments whose SMS never came.
// Preview first (nothing changes), then apply.
import { ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, post } from '@/api/client';
import { dateTime, formatKES } from '@/utils/format';
import { useUi } from '@/stores/ui';

interface Preview {
  rows: number; alreadyHave: number; ignoredOut: number;
  missingDeposits: { code: string; amount: number; phone: string | null; name: string | null; account: string | null; at: number | null }[];
  missingPayouts: { code: string; amount: number; phone: string | null; at: number | null }[];
}
const emit = defineEmits<{ changed: [] }>();
const ui = useUi();
const csv = ref<string | null>(null);
const fileName = ref('');
const preview = ref<Preview | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);

async function pick(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  preview.value = null;
  error.value = null;
  if (!f) return;
  if (!/\.csv$/i.test(f.name)) {
    error.value = 'Choose the statement as a .csv file (in Excel: Save As → CSV).';
    return;
  }
  fileName.value = f.name;
  csv.value = await f.text();
  busy.value = true;
  try {
    preview.value = await post<Preview>('/admin/payments/statement/preview', { csv: csv.value });
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not read the statement';
  } finally {
    busy.value = false;
  }
}
async function apply() {
  if (!csv.value || !preview.value) return;
  busy.value = true;
  try {
    const r = await post<{ credited: number; toAssign: number; payoutsClosed: number }>('/admin/payments/statement/apply', { csv: csv.value });
    ui.toast(`Done: ${r.credited} credited, ${r.toAssign} to assign, ${r.payoutsClosed} payouts marked sent`, 'success');
    preview.value = null;
    csv.value = null;
    fileName.value = '';
    emit('changed');
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : 'Could not apply the statement';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card card-pad si">
    <h2><AppIcon name="table" :size="18" /> Check against the M-PESA statement</h2>
    <p class="muted small">If the business phone was off or the forwarder stopped, some payments never sent an SMS. Export the statement from the M-PESA business portal as <strong>CSV</strong> and upload it: payments we already have are skipped, missing deposits go through the same checks as an SMS, and payouts that match "Payouts to send" are closed.</p>
    <label class="btn btn-ghost btn-sm file">
      <AppIcon name="download" :size="14" /> {{ fileName || 'Choose statement (.csv)' }}
      <input type="file" accept=".csv,text/csv" class="sr-file" @change="pick" />
    </label>
    <div v-if="error" class="alert alert-error small">{{ error }}</div>
    <p v-if="busy && !preview" class="muted small">Reading…</p>

    <div v-if="preview" class="pv">
      <p class="small"><strong>{{ preview.rows }}</strong> payments in the statement · <strong>{{ preview.alreadyHave }}</strong> already recorded · {{ preview.ignoredOut }} other payments out (not withdrawals) ignored</p>
      <template v-if="preview.missingDeposits.length">
        <h3>Deposits with no SMS ({{ preview.missingDeposits.length }})</h3>
        <ul>
          <li v-for="d in preview.missingDeposits" :key="d.code" class="small">
            <code>{{ d.code }}</code> <strong class="num">{{ formatKES(d.amount) }}</strong> from {{ d.name ?? '' }} <span class="num">{{ d.phone ?? '—' }}</span>
            <template v-if="d.account"> · account <span class="num">{{ d.account }}</span></template>
            <span v-if="d.at" class="muted"> · {{ dateTime(d.at) }}</span>
          </li>
        </ul>
      </template>
      <template v-if="preview.missingPayouts.length">
        <h3>Payouts sent with no SMS ({{ preview.missingPayouts.length }})</h3>
        <ul>
          <li v-for="p in preview.missingPayouts" :key="p.code" class="small"><code>{{ p.code }}</code> <strong class="num">{{ formatKES(p.amount) }}</strong> to <span class="num">{{ p.phone }}</span></li>
        </ul>
      </template>
      <p v-if="!preview.missingDeposits.length && !preview.missingPayouts.length" class="small"><AppIcon name="check-circle" :size="14" /> Nothing missing: every payment has its SMS.</p>
      <div class="row">
        <button v-if="preview.missingDeposits.length || preview.missingPayouts.length" class="btn btn-primary btn-sm" :disabled="busy" :aria-busy="busy" @click="apply">Apply</button>
        <button class="btn btn-ghost btn-sm" :disabled="busy" @click="preview = null; csv = null; fileName = ''">Cancel</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.si {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.si h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.si > p {
  margin: 0;
}
.file {
  position: relative;
  align-self: flex-start;
  overflow: hidden;
}
.sr-file {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.pv {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.pv h3 {
  margin: 6px 0 0;
  font-size: var(--fs-md, 1rem);
}
.pv ul {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 3px;
}
.pv p {
  margin: 0;
}
.row {
  display: flex;
  gap: 8px;
}
</style>
