<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// Send real M-Pesa from the business account to any Safaricom number.
// Needs the admin's password and authenticator code every time.
import { computed, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, newIdempotencyKey, post } from '@/api/client';
import { dateTime, formatKES } from '@/utils/format';
import { useAuth } from '@/stores/auth';
import { useUi } from '@/stores/ui';

interface Payout { id: number; phone: string; amount: number; reason: string; status: string; receipt: string | null; failureReason: string | null; createdAt: number; admin: string; adminId: number; approval: 'waiting' | 'approved' | 'rejected' | null; approver: string | null }
interface List { items: Payout[]; today: number; dailyLimit: number; limits: { minKes: number; maxKes: number }; dualApproval: number }

const auth = useAuth();
const ui = useUi();
const data = ref<List | null>(null);
const phone = ref('');
const amount = ref<number | null>(null);
const reason = ref('');
const password = ref('');
const code = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
let key = newIdempotencyKey();
let poll: ReturnType<typeof setTimeout> | undefined;

const needsCode = computed(() => !!auth.user?.twoStep);
const left = computed(() => (data.value ? Math.max(0, data.value.dailyLimit - data.value.today) : 0));
const ready = computed(() => phone.value.trim().length >= 9 && !!amount.value && amount.value > 0 && reason.value.trim().length >= 3 && !!password.value && (!needsCode.value || code.value.length === 6));

async function load() {
  try {
    data.value = await get<List>('/admin/payouts');
    // Pending payouts update when Safaricom confirms: check again shortly.
    clearTimeout(poll);
    if (data.value.items.some((p) => p.status === 'pending')) poll = setTimeout(load, 4000);
  } catch {
    /* shown as empty */
  }
}
onMounted(load);

async function send() {
  if (!ready.value) return;
  if (!await askConfirm(`Send ${formatKES(Math.round(amount.value! * 100))} by M-Pesa to ${phone.value.trim()}?\n\nThis is real money from the business account and can't be undone.\n\nReason: ${reason.value.trim()}`)) return;
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ payout: Payout }>('/admin/payouts', {
      phone: phone.value, amount: amount.value, reason: reason.value.trim(), password: password.value,
      ...(needsCode.value ? { code: code.value } : {}), idempotencyKey: key,
    });
    ui.toast(r.payout.approval === 'waiting' ? `Sent for approval: a different CEO or Director must approve ${formatKES(r.payout.amount)}` : `${formatKES(r.payout.amount)} is being sent to ${r.payout.phone}`, 'success');
    phone.value = '';
    amount.value = null;
    reason.value = '';
    password.value = '';
    code.value = '';
    key = newIdempotencyKey();
    await load();
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : 'Could not send';
    code.value = '';
  } finally {
    busy.value = false;
  }
}
const statusText = (p: Payout) => (p.approval === 'waiting' ? 'Waiting for approval' : p.status === 'completed' ? 'Sent' : p.status === 'failed' ? 'Failed' : 'Sending…');

// Big payouts wait for a second admin (CEO or Director, not the one who asked).
const waiting = computed(() => data.value?.items.filter((p) => p.approval === 'waiting') ?? []);
const canApprove = (p: Payout) => !!auth.user?.permissions?.includes('approve') && p.adminId !== auth.user?.id;
const deciding = ref<number | null>(null);
const apPassword = ref('');
const apCode = ref('');
const turnDown = ref('');
async function decide(p: Payout, yes: boolean) {
  busy.value = true;
  error.value = null;
  try {
    if (yes) {
      if (!await askConfirm(`Approve and send ${formatKES(p.amount)} to ${p.phone} now? This is real money.`)) return;
      await post(`/admin/payouts/${p.id}/approve`, { password: apPassword.value, ...(needsCode.value ? { code: apCode.value } : {}) });
      ui.toast(`Approved: ${formatKES(p.amount)} is being sent to ${p.phone}`, 'success');
    } else {
      await post(`/admin/payouts/${p.id}/reject`, { reason: turnDown.value.trim() });
      ui.toast('Payout turned down. Nothing was sent.');
    }
    deciding.value = null;
    apPassword.value = apCode.value = turnDown.value = '';
    await load();
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : 'That did not work';
    apCode.value = '';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card card-pad sm">
    <div class="head">
      <h2><AppIcon name="phone" :size="18" /> Send M-Pesa</h2>
      <span class="muted small">Sends <strong>real money</strong> from the business M-Pesa account to any Safaricom number (refunds, prizes). It does not change any EchoStake wallet.</span>
      <span v-if="data" class="small">Today: <strong class="num">{{ formatKES(data.today) }}</strong> of <strong class="num">{{ formatKES(data.dailyLimit) }}</strong> · {{ formatKES(left) }} left</span>
    </div>
    <div v-if="ui.testPayments" class="alert small">M-Pesa is simulated right now: no real money will move.</div>

    <p v-if="data && data.dualApproval > 0" class="muted small">Sends of {{ formatKES(data.dualApproval) }} or more wait until a different CEO or Director approves them.</p>

    <div v-for="p in waiting" :key="'w' + p.id" class="wait">
      <div><strong class="num">{{ formatKES(p.amount) }}</strong> to <span class="num">{{ p.phone }}</span> · {{ p.reason }} <span class="muted small">asked by {{ p.admin }}, {{ dateTime(p.createdAt) }}</span></div>
      <template v-if="canApprove(p)">
        <button v-if="deciding !== p.id" class="btn btn-ghost btn-sm" @click="deciding = p.id">Approve or turn down</button>
        <form v-else class="grid" autocomplete="off" @submit.prevent="decide(p, true)">
          <div class="field"><label :for="'ap-pw' + p.id">Your password</label><input :id="'ap-pw' + p.id" v-model="apPassword" class="input" type="password" autocomplete="current-password" /></div>
          <div v-if="needsCode" class="field"><label :for="'ap-c' + p.id">Authenticator code</label><input :id="'ap-c' + p.id" v-model="apCode" class="input num" inputmode="numeric" maxlength="6" autocomplete="one-time-code" @input="apCode = apCode.replace(/D/g, '')" /></div>
          <div class="actions"><button class="btn btn-primary btn-sm" type="submit" :disabled="busy || !apPassword || (needsCode && apCode.length !== 6)">Approve &amp; send</button></div>
          <div class="field wide"><label :for="'ap-r' + p.id">Or turn down (reason)</label><input :id="'ap-r' + p.id" v-model="turnDown" class="input" maxlength="200" /></div>
          <div class="actions"><button class="btn btn-danger btn-sm" type="button" :disabled="busy || turnDown.trim().length < 3" @click="decide(p, false)">Turn down</button></div>
        </form>
      </template>
      <span v-else class="small muted">{{ p.adminId === auth.user?.id ? 'You asked for this: another CEO or Director must approve it.' : 'A CEO or Director must approve this.' }}</span>
    </div>

    <form class="grid" autocomplete="off" @submit.prevent="send">
      <div class="field"><label for="sm-phone">Phone number</label><input id="sm-phone" v-model="phone" class="input" inputmode="tel" placeholder="0712345678" required /></div>
      <div class="field"><label for="sm-amt">Amount (KES)</label><input id="sm-amt" v-model.number="amount" class="input" type="number" :min="data?.limits.minKes ?? 10" :max="data?.limits.maxKes ?? 150000" step="1" required /></div>
      <div class="field wide"><label for="sm-why">Reason</label><input id="sm-why" v-model="reason" class="input" maxlength="200" placeholder="e.g. Refund for failed deposit, M-Pesa code QX12…" required /></div>
      <div class="field"><label for="sm-pw">Your password</label><input id="sm-pw" v-model="password" class="input" type="password" autocomplete="current-password" required /></div>
      <div v-if="needsCode" class="field"><label for="sm-code">Authenticator code</label><input id="sm-code" v-model="code" class="input num" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required @input="code = code.replace(/\D/g, '')" /></div>
      <div class="actions">
        <button class="btn btn-primary" type="submit" :aria-busy="busy" :disabled="busy || !ready">Send {{ amount ? formatKES(Math.round(amount * 100)) : '' }}</button>
      </div>
    </form>
    <div v-if="error" class="alert alert-error small">{{ error }}</div>

    <div v-if="data?.items.length" class="table-wrap">
      <table class="table">
        <thead><tr><th>When</th><th>To</th><th class="r">Amount</th><th>Reason</th><th>By</th><th>Status</th></tr></thead>
        <tbody>
          <tr v-for="p in data.items" :key="p.id">
            <td class="muted">{{ dateTime(p.createdAt) }}</td>
            <td class="num">{{ p.phone }}</td>
            <td class="r num">{{ formatKES(p.amount) }}</td>
            <td>{{ p.reason }}</td>
            <td class="muted">{{ p.admin }}</td>
            <td>
              <span class="status-pill" :class="p.status === 'completed' ? 'completed' : p.status === 'failed' ? 'failed' : 'pending'">{{ statusText(p) }}</span>
              <span v-if="p.approver" class="small muted"> {{ p.approval === 'rejected' ? 'turned down' : 'approved' }} by {{ p.approver }}</span>
              <span v-if="p.receipt" class="small muted"> {{ p.receipt }}</span>
              <span v-if="p.failureReason" class="small down"> {{ p.failureReason }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.sm {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-color: color-mix(in srgb, var(--coral) 35%, var(--border));
}
.head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.head h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.wait {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--violet-soft);
}
.grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  align-items: end;
}
.grid .field {
  margin: 0;
}
.field.wide {
  grid-column: span 2;
}
.actions {
  display: flex;
  align-items: end;
}
.num {
  letter-spacing: 0.04em;
}
@media (max-width: 900px) {
  .grid {
    grid-template-columns: 1fr 1fr;
  }
}
@media (max-width: 560px) {
  .grid {
    grid-template-columns: 1fr;
  }
  .field.wide {
    grid-column: auto;
  }
}
</style>
