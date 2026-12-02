<script setup lang="ts">
// Plan B deposits: M-PESA "money received" SMS on the business phone.
// The phone's SMS forwarder posts them to us; an admin can also paste one.
import { computed, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime, formatKES, timeAgo } from '@/utils/format';
import { useUi } from '@/stores/ui';

type Status = 'credited' | 'unmatched' | 'held' | 'duplicate' | 'unreadable';
interface Item { id: number; source: 'phone' | 'admin'; status: Status; code: string | null; amount: number | null; payerPhone: string | null; payerName: string | null; player: string | null; userId: number | null; note: string | null; raw: string | null; createdAt: number }
interface Data { enabled: boolean; configured: boolean; senders: string; feeKes: number; autoCreditMaxKes: number; lastFromPhone: number | null; items: Item[] }

const emit = defineEmits<{ changed: [] }>();
const ui = useUi();
const d = ref<Data | null>(null);
const text = ref('');
const busy = ref(false);
const help = ref(false);
const origin = typeof location !== 'undefined' ? location.origin : '';
const STATUS: Record<Status, { label: string; cls: string }> = {
  credited: { label: 'Credited', cls: 'completed' },
  unmatched: { label: 'To assign', cls: 'pending' },
  held: { label: 'Held', cls: 'pending' },
  duplicate: { label: 'Already received', cls: '' },
  unreadable: { label: 'Unreadable', cls: 'failed' },
};
const state = computed(() =>
  !d.value ? '' : !d.value.configured ? 'Not set up: add SMS_WEBHOOK_SECRET to .env' : !d.value.enabled ? 'Off (turn on in Settings)' : d.value.lastFromPhone ? `On · last SMS ${timeAgo(d.value.lastFromPhone)}` : 'On · no SMS from the phone yet',
);

async function load() {
  try {
    d.value = await get<Data>('/admin/sms-deposits');
  } catch {
    d.value = null;
  }
}
async function paste() {
  busy.value = true;
  try {
    const r = await post<{ status: Status | 'duplicate'; message: string }>('/admin/sms-deposits', { text: text.value });
    ui.toast(r.message, r.status === 'credited' ? 'success' : undefined);
    text.value = '';
    await load();
    emit('changed');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not read the message', 'error');
  } finally {
    busy.value = false;
  }
}
onMounted(load);
defineExpose({ load });
</script>

<template>
  <section v-if="d" class="card card-pad sms">
    <div class="head">
      <h2><AppIcon name="phone" :size="18" /> SMS deposits <span class="muted small">Plan B</span></h2>
      <span class="status-pill" :class="d.enabled && d.configured ? 'completed' : ''">{{ state }}</span>
    </div>
    <p class="muted small">
      A backup to Daraja for when STK or Paybill callbacks aren't available. The phone that receives your M-PESA payments forwards the "money received" SMS here; the payer's number is matched to a player and their wallet is credited.
      Over {{ formatKES(d.autoCreditMaxKes * 100) }}, or with no matching player, it waits under <strong>Payments to assign</strong>.
    </p>

    <form class="paste" @submit.prevent="paste">
      <label for="sms-text" class="small"><strong>Paste an M-PESA message</strong> (if the phone missed one)</label>
      <textarea id="sms-text" v-model="text" class="input" rows="3" maxlength="2000" placeholder="QGH7AB12CD Confirmed. Ksh100.00 received from 254712345678 JOHN DOE on 2/12/26 at 10:45 AM…" />
      <div class="row">
        <button class="btn btn-primary btn-sm" type="submit" :disabled="busy || text.trim().length < 20" :aria-busy="busy">Read &amp; credit</button>
        <button class="btn btn-ghost btn-sm" type="button" :aria-expanded="help" @click="help = !help"><AppIcon name="help" :size="14" /> Set up the phone</button>
      </div>
    </form>

    <div v-if="help" class="help small">
      <ol>
        <li>In <code>apps/api/.env</code> set <code>SMS_WEBHOOK_SECRET</code> to a long random value (32+ characters) and restart EchoStake.</li>
        <li>On the phone that receives the M-PESA messages, install an SMS-forwarding app that can post to a web address (webhook). Give it SMS permission only.</li>
        <li>Make a rule: sender <strong>{{ d.senders }}</strong> only, forward to<br /><code>{{ origin }}/api/v1/payments/sms/&lt;SMS_WEBHOOK_SECRET&gt;</code><br />as JSON: <code>{"from": "%sender%", "text": "%text%"}</code> (use the app's own names for sender and text).</li>
        <li>Turn on <strong>Read deposits from SMS</strong> in Settings, then send a small test payment from another phone.</li>
      </ol>
      <p class="muted">Messages from other senders are dropped without being saved. Keep the secret private: anyone who has it could post fake messages.</p>
    </div>

    <div v-if="d.items.length" class="table-wrap">
      <table class="table">
        <thead><tr><th>When</th><th>M-Pesa</th><th class="r">Amount</th><th>Payer</th><th>Player</th><th>Result</th></tr></thead>
        <tbody>
          <tr v-for="i in d.items" :key="i.id">
            <td class="muted">{{ dateTime(i.createdAt) }}<span v-if="i.source === 'admin'" class="small"> · pasted</span></td>
            <td class="num">{{ i.code ?? '—' }}</td>
            <td class="r num">{{ i.amount != null ? formatKES(i.amount) : '—' }}</td>
            <td class="small">{{ i.payerName ?? '' }} <span class="num">{{ i.payerPhone ?? '' }}</span></td>
            <td><RouterLink v-if="i.userId" :to="`/admin/users/${i.userId}`" class="section-link num">{{ i.player }}</RouterLink><span v-else class="muted">—</span></td>
            <td>
              <span class="status-pill" :class="STATUS[i.status].cls">{{ STATUS[i.status].label }}</span>
              <span v-if="i.note" class="small muted"> {{ i.note }}</span>
              <details v-if="i.raw" class="small"><summary>Message</summary>{{ i.raw }}</details>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.sms {
  display: flex;
  flex-direction: column;
  gap: 12px;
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
.sms > p {
  margin: 0;
}
.paste {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.help {
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--violet-soft);
}
.help ol {
  margin: 0 0 6px;
  padding-left: 18px;
  display: grid;
  gap: 6px;
}
.help code {
  word-break: break-all;
}
</style>
