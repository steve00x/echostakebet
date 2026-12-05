<script setup lang="ts">
import { askConfirm } from '@/utils/dialog';
// Bonus campaigns (free bets to a group of players) and promo codes.
// Self-excluded, suspended and staff accounts never receive offers.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, get, post } from '@/api/client';
import { dateTime, formatKES } from '@/utils/format';
import { useUi } from '@/stores/ui';

type SegType = 'all' | 'deposited' | 'inactive' | 'never_deposited' | 'tag';
interface Campaign { id: number; name: string; segment: string; amount: number; minOdds: number; daysValid: number; recipients: number; used: number; createdAt: number }
interface Code { id: number; code: string; amount: number; minOdds: number; daysValid: number; maxUses: number; uses: number; expiresAt: number; active: boolean; stopped: boolean }

const ui = useUi();
const campaigns = ref<Campaign[]>([]);
const tags = ref<{ tag: string; count: number }[]>([]);
const codes = ref<Code[]>([]);
const busy = ref(false);
const error = ref<string | null>(null);

const c = reactive({ name: '', type: 'inactive' as SegType, days: 30, tag: '', amountKes: 50, minOdds: 1.5, daysValid: 7, message: '' });
const preview = ref<{ count: number; label: string } | null>(null);
const pc = reactive({ code: '', amountKes: 50, minOdds: 1.5, daysValid: 7, maxUses: 100, expiresInDays: 14 });

const segment = computed(() =>
  c.type === 'deposited' || c.type === 'inactive' ? { type: c.type, days: c.days } : c.type === 'tag' ? { type: 'tag', tag: c.tag } : { type: c.type },
);
const cost = computed(() => (preview.value ? preview.value.count * c.amountKes * 100 : 0));

async function load() {
  try {
    const [a, b] = await Promise.all([get<{ campaigns: Campaign[]; tags: typeof tags.value }>('/admin/campaigns'), get<{ codes: Code[] }>('/admin/promo-codes')]);
    campaigns.value = a.campaigns;
    tags.value = a.tags;
    codes.value = b.codes;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
let t: ReturnType<typeof setTimeout> | undefined;
watch(segment, () => {
  clearTimeout(t);
  preview.value = null;
  if (c.type === 'tag' && c.tag.trim().length < 2) return;
  t = setTimeout(async () => {
    try {
      preview.value = await post<{ count: number; label: string }>('/admin/campaigns/preview', { segment: segment.value });
    } catch {
      preview.value = null;
    }
  }, 300);
}, { immediate: true, deep: true });

async function sendCampaign() {
  if (!preview.value?.count) return;
  if (!await askConfirm(`Give a ${formatKES(c.amountKes * 100)} free bet to ${preview.value.count} players (${preview.value.label})?\n\nMost it can cost: ${formatKES(cost.value)}.`)) return;
  busy.value = true;
  try {
    const r = await post<{ recipients: number }>('/admin/campaigns', { name: c.name.trim(), segment: segment.value, amountKes: c.amountKes, minOdds: c.minOdds, daysValid: c.daysValid, ...(c.message.trim() ? { message: c.message.trim() } : {}) });
    ui.toast(`Sent to ${r.recipients} players`, 'success');
    c.name = '';
    c.message = '';
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not send', 'error');
  } finally {
    busy.value = false;
  }
}
async function createCode() {
  busy.value = true;
  try {
    const r = await post<{ code: string }>('/admin/promo-codes', { ...pc });
    ui.toast(`Code ${r.code} is live`, 'success');
    pc.code = '';
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not create', 'error');
  } finally {
    busy.value = false;
  }
}
async function stop(code: Code) {
  if (!await askConfirm(`Stop ${code.code}? Players who already used it keep their free bet.`)) return;
  await post(`/admin/promo-codes/${code.id}/stop`).catch((e) => ui.toast(e instanceof ApiError ? e.message : 'Failed', 'error'));
  await load();
}
onMounted(load);
</script>

<template>
  <div class="camp">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <p class="muted small">Offers are free bets: players keep only the winnings. Players on a break (self-excluded), suspended accounts and staff never get them.</p>

    <section class="card card-pad">
      <h2><AppIcon name="gift" :size="18" /> Free bets to a group</h2>
      <form class="grid" @submit.prevent="sendCampaign">
        <div class="field wide"><label for="c-name">Campaign name (for you)</label><input id="c-name" v-model="c.name" class="input" maxlength="80" placeholder="e.g. Come back, March" required /></div>
        <div class="field">
          <label for="c-seg">Who</label>
          <select id="c-seg" v-model="c.type" class="input">
            <option value="inactive">No bets in the last … days</option>
            <option value="deposited">Deposited in the last … days</option>
            <option value="never_deposited">Never deposited</option>
            <option value="tag">Players with a tag</option>
            <option value="all">All players</option>
          </select>
        </div>
        <div v-if="c.type === 'inactive' || c.type === 'deposited'" class="field"><label for="c-days">Days</label><input id="c-days" v-model.number="c.days" class="input" type="number" min="1" max="365" /></div>
        <div v-if="c.type === 'tag'" class="field">
          <label for="c-tag">Tag</label>
          <input id="c-tag" v-model="c.tag" class="input" list="c-tags" maxlength="24" />
          <datalist id="c-tags"><option v-for="tg in tags" :key="tg.tag" :value="tg.tag">{{ tg.count }}</option></datalist>
        </div>
        <div class="field"><label for="c-amt">Free bet (KES)</label><input id="c-amt" v-model.number="c.amountKes" class="input" type="number" min="10" max="10000" /></div>
        <div class="field"><label for="c-odds">Minimum odds</label><input id="c-odds" v-model.number="c.minOdds" class="input" type="number" min="1.01" max="100" step="0.05" /></div>
        <div class="field"><label for="c-dv">Valid for (days)</label><input id="c-dv" v-model.number="c.daysValid" class="input" type="number" min="1" max="60" /></div>
        <div class="field wide"><label for="c-msg">Message players see (optional)</label><input id="c-msg" v-model="c.message" class="input" maxlength="160" placeholder="e.g. We miss you: here's a free bet for the weekend" /></div>
        <div class="sum">
          <span v-if="preview"><strong class="num">{{ preview.count }}</strong> players · most it can cost <strong class="num">{{ formatKES(cost) }}</strong></span>
          <span v-else class="muted small">Counting…</span>
          <button class="btn btn-primary" type="submit" :disabled="busy || !preview?.count || c.name.trim().length < 3">Send free bets</button>
        </div>
      </form>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="ticket" :size="18" /> Promo codes</h2>
      <p class="muted small">Players type the code under Bonuses. Each player can use a code once.</p>
      <form class="grid" @submit.prevent="createCode">
        <div class="field"><label for="p-code">Code</label><input id="p-code" v-model="pc.code" class="input num" maxlength="20" placeholder="DERBY50" required @input="pc.code = pc.code.toUpperCase().replace(/[^A-Z0-9]/g, '')" /></div>
        <div class="field"><label for="p-amt">Free bet (KES)</label><input id="p-amt" v-model.number="pc.amountKes" class="input" type="number" min="10" max="10000" /></div>
        <div class="field"><label for="p-odds">Minimum odds</label><input id="p-odds" v-model.number="pc.minOdds" class="input" type="number" min="1.01" max="100" step="0.05" /></div>
        <div class="field"><label for="p-dv">Free bet valid (days)</label><input id="p-dv" v-model.number="pc.daysValid" class="input" type="number" min="1" max="60" /></div>
        <div class="field"><label for="p-max">How many players</label><input id="p-max" v-model.number="pc.maxUses" class="input" type="number" min="1" /></div>
        <div class="field"><label for="p-exp">Code works for (days)</label><input id="p-exp" v-model.number="pc.expiresInDays" class="input" type="number" min="1" max="365" /></div>
        <div class="sum"><span class="small muted">Most it can cost: <strong class="num">{{ formatKES(pc.amountKes * pc.maxUses * 100) }}</strong></span><button class="btn btn-primary" type="submit" :disabled="busy || pc.code.length < 4">Create code</button></div>
      </form>
      <div v-if="codes.length" class="table-wrap">
        <table class="table">
          <thead><tr><th>Code</th><th class="r">Free bet</th><th class="r">Used</th><th>Until</th><th>Status</th><th></th></tr></thead>
          <tbody>
            <tr v-for="k in codes" :key="k.id">
              <td class="num"><strong>{{ k.code }}</strong></td>
              <td class="r num">{{ formatKES(k.amount) }} @ {{ k.minOdds.toFixed(2) }}+</td>
              <td class="r num">{{ k.uses }} / {{ k.maxUses }}</td>
              <td class="muted">{{ dateTime(k.expiresAt) }}</td>
              <td><span class="status-pill" :class="k.active ? 'completed' : 'failed'">{{ k.active ? 'Live' : k.stopped ? 'Stopped' : 'Ended' }}</span></td>
              <td><button v-if="k.active" class="btn btn-ghost btn-sm" @click="stop(k)">Stop</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-if="campaigns.length" class="card">
      <h2 class="th">Past campaigns</h2>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>When</th><th>Name</th><th>Who</th><th class="r">Free bet</th><th class="r">Players</th><th class="r">Used</th></tr></thead>
          <tbody>
            <tr v-for="x in campaigns" :key="x.id">
              <td class="muted">{{ dateTime(x.createdAt) }}</td><td>{{ x.name }}</td><td>{{ x.segment }}</td>
              <td class="r num">{{ formatKES(x.amount) }}</td><td class="r num">{{ x.recipients }}</td>
              <td class="r num">{{ x.used }} <span class="muted small">({{ x.recipients ? Math.round((x.used / x.recipients) * 100) : 0 }}%)</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.camp {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 6px;
}
.th {
  padding: 14px 16px 0;
}
.grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  align-items: end;
  margin: 10px 0;
}
.grid .field {
  margin: 0;
}
.field.wide {
  grid-column: span 2;
}
.sum {
  grid-column: 1 / -1;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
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
