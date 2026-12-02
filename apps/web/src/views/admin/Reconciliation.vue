<script setup lang="ts">
// Business M-Pesa balance and the daily money check: what came in, what went
// out, and anything that doesn't add up.
import { onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime, eatDay, formatKES, timeAgo } from '@/utils/format';
import { useUi } from '@/stores/ui';

interface Tot { count: number; amount: number }
interface Balance { accounts: { name: string; amount: number }[]; at: number | null; pending: boolean; lastError: string | null; playerMoney: number; covered: boolean | null; available?: boolean }
interface Rec {
  date: string; deposits: Tot; withdrawals: Tot; failedWithdrawals: Tot; payouts: Tot; net: number;
  balance: Balance; issues: { kind: string; text: string; ref: string }[];
}

const ui = useUi();
const date = ref(eatDay(Date.now()));
const rec = ref<Rec | null>(null);
const bal = ref<Balance | null>(null);
const asking = ref(false);
const error = ref<string | null>(null);
let poll: ReturnType<typeof setTimeout> | undefined;

async function load() {
  try {
    const [r, b] = await Promise.all([get<Rec>(`/admin/reconciliation?date=${date.value}`), get<Balance>('/admin/mpesa/balance')]);
    rec.value = r;
    bal.value = b;
    clearTimeout(poll);
    if (b.pending) poll = setTimeout(load, 5000);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
async function askBalance() {
  asking.value = true;
  try {
    await post('/admin/mpesa/balance');
    ui.toast('Asked Safaricom for the balance. It usually arrives within a minute.');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not ask Safaricom', 'error');
  } finally {
    asking.value = false;
  }
}
watch(date, load);
onMounted(load);
const ISSUE_ICON: Record<string, string> = { ledger: 'wallet', receipt: 'ticket', stuck: 'clock', paybill: 'phone', approval: 'users' };
</script>

<template>
  <section class="card card-pad rec">
    <div class="head">
      <h2><AppIcon name="shield" :size="18" /> Money check</h2>
      <input v-model="date" class="input day" type="date" :max="eatDay(Date.now())" aria-label="Day to check" />
    </div>
    <div v-if="error" class="alert alert-error small">{{ error }}</div>

    <div v-if="bal" class="bal">
      <div>
        <span class="muted small">Business M-Pesa balance</span>
        <template v-if="bal.accounts.length">
          <div v-for="a in bal.accounts" :key="a.name" class="acc"><strong class="num">{{ formatKES(a.amount) }}</strong> <span class="muted small">{{ a.name }}</span></div>
          <span class="muted small">as of {{ dateTime(bal.at!) }} ({{ timeAgo(bal.at!) }})</span>
        </template>
        <p v-else class="small muted">{{ bal.available === false ? 'M-Pesa is simulated: no real account.' : 'Not checked yet.' }}</p>
        <p v-if="bal.lastError" class="small down">Last check failed: {{ bal.lastError }}</p>
      </div>
      <div>
        <span class="muted small">Players' wallets (money we owe)</span>
        <strong class="num big">{{ formatKES(bal.playerMoney) }}</strong>
        <span v-if="bal.covered === true" class="status-pill completed">Covered</span>
        <span v-else-if="bal.covered === false" class="status-pill failed">Not covered: top up the account</span>
      </div>
      <button v-if="bal.available !== false" class="btn btn-ghost btn-sm" :disabled="asking || bal.pending" :aria-busy="asking || bal.pending" @click="askBalance">
        <AppIcon name="refresh" :size="14" /> {{ bal.pending ? 'Waiting for Safaricom…' : 'Check balance' }}
      </button>
    </div>

    <dl v-if="rec" class="tots">
      <div><dt>Deposits in</dt><dd class="num">{{ formatKES(rec.deposits.amount) }}</dd><span class="small muted">{{ rec.deposits.count }} payments</span></div>
      <div><dt>Withdrawals out</dt><dd class="num">{{ formatKES(rec.withdrawals.amount) }}</dd><span class="small muted">{{ rec.withdrawals.count }} sent · {{ rec.failedWithdrawals.count }} failed &amp; refunded</span></div>
      <div><dt>Admin sends</dt><dd class="num">{{ formatKES(rec.payouts.amount) }}</dd><span class="small muted">{{ rec.payouts.count }} sent</span></div>
      <div><dt>Net through M-Pesa</dt><dd class="num" :class="rec.net < 0 ? 'down' : ''">{{ formatKES(rec.net) }}</dd></div>
    </dl>

    <div v-if="rec">
      <p v-if="!rec.issues.length" class="ok small"><AppIcon name="check-circle" :size="16" /> Everything adds up for this day.</p>
      <ul v-else class="issues">
        <li v-for="(i, n) in rec.issues" :key="n"><AppIcon :name="ISSUE_ICON[i.kind] ?? 'info'" :size="14" /> {{ i.text }}</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.rec {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.head h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.day {
  width: auto;
}
.bal {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 14px;
  align-items: start;
}
.bal > div {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.big {
  font-size: var(--fs-xl);
}
.tots {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
}
.tots > div {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
}
.tots dt {
  font-size: var(--fs-sm);
  color: var(--muted);
}
.tots dd {
  margin: 2px 0;
  font-weight: 800;
  font-size: var(--fs-lg);
}
.issues {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
  font-size: var(--fs-sm);
}
.issues li {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 8px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--warn) 14%, transparent);
}
.ok {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0;
  color: var(--green, inherit);
}
@media (max-width: 760px) {
  .bal {
    grid-template-columns: 1fr;
  }
  .tots {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
