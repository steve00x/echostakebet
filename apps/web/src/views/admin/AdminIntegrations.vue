<script setup lang="ts">
import { ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, get, post } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';

interface Integrations {
  payments: { provider: string; live: boolean; environment: 'sandbox' | 'production' | null; missing: string[]; callbackUrl: string | null; shortcode: string | null; pendingDeposits: number; pendingWithdrawals: number };
  sms: { provider: string; live: boolean; missing: string[] };
  data: { source: 'oddsapi' | 'simulated' };
  brand: { company: string; licence: string; supportPhone: string; supportEmail: string; address: string };
  publicBaseUrl: string | null;
  trustProxy: boolean;
  paybill?: { shortcode: string | null; autoRegister: boolean; confirmUrl: string | null; registration: { at: number; ok: boolean; message: string; shortcode: string } | null };
}

const ui = useUi();
const { data, loading } = useAsync(() => get<Integrations>('/admin/integrations'));
const testing = ref(false);
const testResult = ref<{ ok: boolean; message: string } | null>(null);

async function testMpesa() {
  testing.value = true;
  testResult.value = null;
  try {
    const r = await post<{ ok: boolean; message: string }>('/admin/integrations/mpesa/test');
    testResult.value = r;
  } catch (e) {
    testResult.value = { ok: false, message: e instanceof ApiError ? e.message : 'Connection failed' };
  } finally {
    testing.value = false;
  }
}

// ---- Paybill (C2B) ----
const pbBusy = ref(false);
const pbResult = ref<{ ok: boolean; message: string } | null>(null);
const simAccount = ref('');
const simAmount = ref(100);
async function paybill(action: 'register' | 'simulate') {
  pbBusy.value = true;
  pbResult.value = null;
  try {
    pbResult.value = await post<{ ok: boolean; message: string }>(`/admin/integrations/paybill/${action}`, action === 'simulate' ? { account: simAccount.value, amount: simAmount.value } : {});
  } catch (e) {
    pbResult.value = { ok: false, message: e instanceof ApiError ? e.message : 'Failed' };
  } finally {
    pbBusy.value = false;
  }
}

const copy = (text: string) => navigator.clipboard.writeText(text).then(() => ui.toast('Copied', 'success'));
</script>

<template>
  <SkeletonBlock v-if="loading" :rows="4" :height="90" />
  <div v-else-if="data" class="int">
    <!-- Payments -->
    <section class="card card-pad block">
      <header class="bh">
        <span class="ico mpesa">M</span>
        <div>
          <h2>M-Pesa payments</h2>
          <p class="muted small">Deposits by STK Push, withdrawals by B2C (Safaricom Daraja).</p>
        </div>
        <span class="status-pill" :class="data.payments.live ? 'completed' : 'pending'">
          {{ data.payments.live ? `Live · ${data.payments.environment}` : 'Simulated' }}
        </span>
      </header>
      <div class="kvs">
        <div class="kv"><span>Pending deposits / withdrawals</span><strong>{{ data.payments.pendingDeposits }} / {{ data.payments.pendingWithdrawals }}</strong></div>
        <div v-if="data.payments.shortcode" class="kv"><span>Shortcode</span><strong>{{ data.payments.shortcode }}</strong></div>
        <div v-if="data.payments.callbackUrl" class="kv"><span>Callback URL</span><strong class="mono">{{ data.payments.callbackUrl }}</strong></div>
      </div>
      <div v-if="data.payments.missing.length" class="todo">
        <strong><AppIcon name="settings" :size="15" /> To switch on real M-Pesa, add to <code>apps/api/.env</code> and restart:</strong>
        <ul>
          <li><code>MPESA_MODE=daraja</code> and <code>MPESA_ENV=sandbox</code> (then <code>production</code> once approved)</li>
          <li v-for="m in data.payments.missing" :key="m"><code>{{ m }}</code></li>
          <li><code>MPESA_CALLBACK_SECRET</code>: a long random value (24+ characters)</li>
        </ul>
      </div>
      <div class="actions">
        <button class="btn btn-primary btn-sm" :disabled="testing || !data.payments.live" @click="testMpesa">
          <AppIcon name="check-circle" :size="16" /> {{ testing ? 'Testing…' : 'Test connection' }}
        </button>
        <span v-if="testResult" class="small" :class="testResult.ok ? 'up' : 'down'">{{ testResult.message }}</span>
      </div>
    </section>

    <!-- Paybill -->
    <section class="card card-pad block">
      <header class="bh">
        <span class="ico mpesa">P</span>
        <div>
          <h2>Paybill deposits</h2>
          <p class="muted small">Players pay from the M-Pesa menu (Lipa na M-Pesa → Pay Bill) with their phone number as the account. Credited automatically when Safaricom confirms.</p>
        </div>
        <span class="status-pill" :class="ui.config.payments.paybill ? 'completed' : 'pending'">{{ ui.config.payments.paybill ? `Paybill ${ui.config.payments.paybill}` : 'Not set' }}</span>
      </header>
      <div v-if="!ui.config.payments.paybill" class="todo">
        <strong><AppIcon name="settings" :size="15" /> Add your Paybill number to <code>apps/api/.env</code> and restart:</strong>
        <ul><li><code>MPESA_C2B_SHORTCODE=</code> your Paybill (defaults to <code>MPESA_SHORTCODE</code> for paybills)</li></ul>
      </div>
      <div v-if="data.paybill?.registration" class="kv reg" :class="data.paybill.registration.ok ? 'up' : 'down'">
        <span>Registered with Safaricom</span>
        <strong>{{ data.paybill.registration.ok ? 'Yes' : 'Failed' }} · {{ data.paybill.registration.shortcode }} · {{ new Date(data.paybill.registration.at).toLocaleString() }}</strong>
      </div>
      <p v-if="data.paybill?.registration && !data.paybill.registration.ok" class="small down">{{ data.paybill.registration.message }}</p>
      <ol class="small muted steps">
        <li>Put your Paybill in <code>MPESA_C2B_SHORTCODE</code> and restart. With real M-Pesa and an https site address, the server registers it with Safaricom by itself{{ data.paybill?.autoRegister === false ? ' (turned off: MPESA_C2B_AUTO_REGISTER=false)' : '' }}. You can also press <strong>Register Paybill URLs</strong>.</li>
        <li>Test with a payment below. Payments to an unknown account wait under Payments → Unmatched Paybill payments.</li>
      </ol>
      <div class="actions">
        <button class="btn btn-primary btn-sm" :disabled="pbBusy || !data.payments.live" @click="paybill('register')">Register Paybill URLs</button>
      </div>
      <form class="actions sim" @submit.prevent="paybill('simulate')">
        <input v-model="simAccount" class="input" placeholder="Account (player phone)" aria-label="Account number" required />
        <input v-model.number="simAmount" class="input" type="number" min="1" aria-label="Amount (KES)" required />
        <button class="btn btn-ghost btn-sm" :disabled="pbBusy" type="submit">Send test payment</button>
      </form>
      <p v-if="pbResult" class="small" :class="pbResult.ok ? 'up' : 'down'">{{ pbResult.message }}</p>
    </section>

    <!-- SMS -->
    <section class="card card-pad block">
      <header class="bh">
        <span class="ico"><AppIcon name="phone" :size="18" /></span>
        <div>
          <h2>SMS (verification codes)</h2>
          <p class="muted small">Sign-up and password-reset codes.</p>
        </div>
        <span class="status-pill" :class="data.sms.live ? 'completed' : 'pending'">{{ data.sms.live ? `Live · ${data.sms.provider}` : 'Off (codes shown on screen)' }}</span>
      </header>
      <div v-if="!data.sms.live" class="todo">
        <strong><AppIcon name="settings" :size="15" /> To send real SMS via Africa's Talking, add:</strong>
        <ul>
          <li><code>SMS_PROVIDER=africastalking</code></li>
          <li><code>AT_USERNAME</code> (use <code>sandbox</code> to test) and <code>AT_API_KEY</code></li>
          <li><code>AT_SENDER_ID</code> (optional, once approved)</li>
        </ul>
      </div>
    </section>

    <!-- Data -->
    <section class="card card-pad block">
      <header class="bh">
        <span class="ico"><AppIcon name="trend" :size="18" /></span>
        <div>
          <h2>Sports data</h2>
          <p class="muted small">Fixtures, odds and results.</p>
        </div>
        <span class="status-pill" :class="data.data.source === 'oddsapi' ? 'completed' : 'pending'">{{ data.data.source === 'oddsapi' ? 'Live · The Odds API' : 'Simulated leagues' }}</span>
      </header>
      <RouterLink to="/admin/feed" class="section-link">Open data feed status →</RouterLink>
    </section>

    <!-- Site -->
    <section class="card card-pad block">
      <header class="bh">
        <span class="ico"><AppIcon name="shield" :size="18" /></span>
        <div>
          <h2>Operator details &amp; hosting</h2>
          <p class="muted small">Shown in the footer and legal pages.</p>
        </div>
      </header>
      <div class="kvs">
        <div class="kv"><span>Company</span><strong>{{ data.brand.company || '— (COMPANY_NAME)' }}</strong></div>
        <div class="kv"><span>BCLB licence</span><strong>{{ data.brand.licence || '— (BCLB_LICENCE_NUMBER)' }}</strong></div>
        <div class="kv"><span>Support phone / email</span><strong>{{ data.brand.supportPhone || '—' }} / {{ data.brand.supportEmail || '—' }}</strong></div>
        <div class="kv"><span>Public URL</span><strong>{{ data.publicBaseUrl || '— (PUBLIC_BASE_URL)' }} <button v-if="data.publicBaseUrl" class="link" @click="copy(data.publicBaseUrl)">Copy</button></strong></div>
        <div class="kv"><span>Behind proxy (TRUST_PROXY)</span><strong>{{ data.trustProxy ? 'Yes' : 'No' }}</strong></div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.int {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  align-items: start;
}
.block {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.bh {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.bh > div {
  flex: 1;
}
.bh h2 {
  font-size: var(--fs-md);
}
.bh p {
  margin: 2px 0 0;
}
.ico {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 12px;
  background: var(--coral-soft);
  color: var(--coral);
}
.ico.mpesa {
  background: #3aa53a;
  color: #fff;
  font-weight: 800;
}
.mono {
  font-family: ui-monospace, monospace;
  font-size: 11px;
  word-break: break-all;
  text-align: right;
}
.todo {
  padding: 12px 14px;
  border-radius: var(--r);
  background: var(--surface-2);
  font-size: var(--fs-sm);
}
.todo strong {
  display: flex;
  align-items: center;
  gap: 6px;
}
.todo ul {
  margin: 8px 0 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
code {
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--surface-3);
}
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.link {
  border: 0;
  background: none;
  color: var(--coral);
  font-weight: 700;
  padding: 0;
  margin-left: 6px;
}
@media (max-width: 1000px) {
  .int {
    grid-template-columns: 1fr;
  }
}
.sim .input {
  max-width: 200px;
}
.steps {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
