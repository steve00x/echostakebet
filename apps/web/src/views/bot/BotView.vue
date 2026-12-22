<script setup lang="ts">
// Bet Bot: each user's own multi-bookmaker bot. Pick bookmakers, scan, go live through your own agent,
// and follow batches. Telegram controls the same thing (Settings → Telegram).
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, del, get, post, put } from '@/api/client';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';

type Mode = 'banker' | 'arb' | 'value';
interface Book {
  id: string; name: string; tier: number; role: 'betting' | 'reference'; url: string; licenseStatus: string;
  enabled: boolean; stakeOverrideKes: number | null; canOdds: boolean; agentCanBet: boolean; warning: string | null;
}
interface Settings {
  mode: Mode; dryRun: boolean; defaultStakeKes: number; maxBetsPerBatch: number; maxConsecutiveErrors: number;
  tax: { whtRate: number; exciseRate: number };
  strategies: {
    banker: { minImpliedProb: number; minOdds: number; maxOdds: number };
    arb: { minEdgePct: number; totalStakeKes: number; applyTax: boolean };
    value: { referenceMode: 'primary' | 'consensus' | 'fallback'; minEvPct: number; fallbackExtraEvPct: number; applyTax: boolean };
  };
}
interface Agent { id: number; name: string; capabilities: { odds?: string[]; bets?: string[]; version?: string }; lastSeen: number | null }
interface BotData {
  enabled: boolean; settings: Settings; books: Book[]; agents: Agent[];
  telegram: { available: boolean; linked: boolean; username: string | null }; server: { oddspapi: boolean; tournaments: number };
}
interface Pick { pickId: string; home: string; away: string; league: string; startTime: string; marketType: string; line: number; outcome: string; bookId: string; odds: number; impliedProb: number; evPct?: number; fairOdds?: number; references?: string[] }
interface Arb { arbId: string; home: string; away: string; startTime: string; marketType: string; line: number; edgePct: number; totalStakeKes: number; guaranteedReturnKes: number; legs: { outcome: string; bookId: string; odds: number; stakeKes: number }[] }
interface ScanResult { scanId: number; mode: Mode; fixtures: number; result: { mode: Mode; picks?: Pick[]; arbs?: Arb[] }; used: Record<string, string>; errors: string[] }
interface Batch {
  batchId: number; dryRun: boolean; status: string; requested: number; attempted: number; deferred: number; placed: number; errors: number;
  skipped: number; dryRunCount: number; pending: number; stakedKes: number; halted: string | null; incompleteGroups: string[]; createdAt: number;
  bets: { id: number; bookId: string; stake: number; status: string; detail: string | null; label: string }[];
}

const ui = useUi();
const route = useRoute();
const router = useRouter();
const TABS = [
  { id: 'books', label: 'Bookmakers', icon: 'layers' },
  { id: 'scan', label: 'Scan', icon: 'target' },
  { id: 'batches', label: 'Batches', icon: 'history' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
] as const;
const tab = computed(() => (TABS.some((x) => x.id === route.query.tab) ? String(route.query.tab) : 'books'));
const setTab = (id: string) => router.replace({ query: { ...route.query, tab: id } });

const data = ref<BotData | null>(null);
const error = ref('');
const msg = (e: unknown) => (e instanceof ApiError ? e.message : t('Something went wrong. Please try again.'));

async function load() {
  try {
    data.value = await get<BotData>('/bot');
    error.value = '';
  } catch (e) {
    error.value = msg(e);
  }
}

// ---- bookmakers ----
const betting = computed(() => (data.value?.books ?? []).filter((b) => b.role === 'betting'));
const references = computed(() => (data.value?.books ?? []).filter((b) => b.role === 'reference'));
const tiers = computed(() => [1, 2, 3].map((tier) => ({ tier, books: betting.value.filter((b) => b.tier === tier) })).filter((g) => g.books.length));
const enabledCount = computed(() => betting.value.filter((b) => b.enabled).length);
const TIER_NAMES: Record<number, string> = { 1: 'Main Kenyan bookmakers', 2: 'More Kenyan bookmakers', 3: 'International, used in Kenya' };
const LICENCE: Record<string, string> = { listed: 'On licence list', not_listed: 'Not on latest list', unknown: 'Licence unknown' };

async function toggleBook(b: Book) {
  try {
    const r = await put<{ enabled: boolean; warning: string | null }>(`/bot/books/${b.id}`, { enabled: !b.enabled });
    b.enabled = r.enabled;
    if (r.warning) ui.toast(r.warning, 'info');
  } catch (e) {
    ui.toast(msg(e), 'error');
  }
}
async function saveStake(b: Book, value: string) {
  const v = value.trim() === '' ? null : Number(value);
  try {
    const r = await put<{ stakeOverrideKes: number | null }>(`/bot/books/${b.id}`, { stakeOverrideKes: v });
    b.stakeOverrideKes = r.stakeOverrideKes;
    ui.toast(t('Stake saved'), 'success');
  } catch (e) {
    ui.toast(msg(e), 'error');
  }
}

// ---- scan / go live ----
const scanning = ref(false);
const last = ref<ScanResult | null>(null);
const confirm = ref<{ dryRun: boolean; bets: number; taken: number; totalKes: number } | null>(null);
const going = ref(false);

async function setMode(m: Mode) {
  if (!data.value) return;
  await saveSettings({ mode: m });
}
async function runScan() {
  scanning.value = true;
  confirm.value = null;
  try {
    last.value = await post<ScanResult>('/bot/scan');
  } catch (e) {
    ui.toast(msg(e), 'error');
  } finally {
    scanning.value = false;
  }
}
async function askGoLive() {
  if (!last.value) return;
  try {
    confirm.value = (await get<{ preview: NonNullable<typeof confirm.value> }>(`/bot/scans/${last.value.scanId}/preview`)).preview;
  } catch (e) {
    ui.toast(msg(e), 'error');
  }
}
async function goLive() {
  if (!last.value) return;
  going.value = true;
  try {
    await post(`/bot/scans/${last.value.scanId}/golive`, { confirm: true });
    confirm.value = null;
    last.value = null;
    ui.toast(t('Batch started'), 'success');
    setTab('batches');
  } catch (e) {
    ui.toast(msg(e), 'error');
  } finally {
    going.value = false;
  }
}
const items = computed(() => (last.value ? (last.value.result.arbs ?? last.value.result.picks ?? []) : []));
const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const bookName = (id: string) => data.value?.books.find((b) => b.id === id)?.name ?? id;
const market = (x: { marketType: string; line: number }) => `${x.marketType.toUpperCase()}${x.line ? ` ${x.line > 0 ? '+' : ''}${x.line}` : ''}`;

// ---- batches ----
const batches = ref<Batch[] | null>(null);
const open = ref<number | null>(null);
async function loadBatches() {
  try {
    batches.value = (await get<{ batches: Batch[] }>('/bot/batches')).batches;
  } catch (e) {
    ui.toast(msg(e), 'error');
  }
}
async function cancel(b: Batch) {
  try {
    await post(`/bot/batches/${b.batchId}/cancel`);
    await loadBatches();
  } catch (e) {
    ui.toast(msg(e), 'error');
  }
}
const STATUS: Record<string, string> = { running: 'Running', done: 'Done', halted: 'Stopped' };
let timer: ReturnType<typeof setInterval> | null = null;
watch(tab, (v) => {
  if (v === 'batches') void loadBatches();
}, { immediate: true });

// ---- settings ----
const form = reactive({ defaultStakeKes: 50, maxBetsPerBatch: 10, maxConsecutiveErrors: 3, whtPct: 20, excisePct: 0,
  bankerProb: 75, bankerMin: 1.15, bankerMax: 1.33, arbEdge: 1, arbStake: 1000, arbTax: true,
  refMode: 'fallback' as Settings['strategies']['value']['referenceMode'], minEv: 3, fallbackExtra: 2, valueTax: true });
watch(data, (d) => {
  if (!d) return;
  const s = d.settings;
  Object.assign(form, { defaultStakeKes: s.defaultStakeKes, maxBetsPerBatch: s.maxBetsPerBatch, maxConsecutiveErrors: s.maxConsecutiveErrors,
    whtPct: Math.round(s.tax.whtRate * 100), excisePct: Math.round(s.tax.exciseRate * 1000) / 10,
    bankerProb: Math.round(s.strategies.banker.minImpliedProb * 100), bankerMin: s.strategies.banker.minOdds, bankerMax: s.strategies.banker.maxOdds,
    arbEdge: s.strategies.arb.minEdgePct, arbStake: s.strategies.arb.totalStakeKes, arbTax: s.strategies.arb.applyTax,
    refMode: s.strategies.value.referenceMode, minEv: s.strategies.value.minEvPct, fallbackExtra: s.strategies.value.fallbackExtraEvPct, valueTax: s.strategies.value.applyTax });
});
async function saveSettings(patch: Record<string, unknown>) {
  try {
    const r = await put<{ settings: Settings }>('/bot/settings', patch);
    if (data.value) data.value.settings = r.settings;
    return true;
  } catch (e) {
    ui.toast(msg(e), 'error');
    return false;
  }
}
async function saveForm() {
  const ok = await saveSettings({
    defaultStakeKes: form.defaultStakeKes, maxBetsPerBatch: form.maxBetsPerBatch, maxConsecutiveErrors: form.maxConsecutiveErrors,
    tax: { whtRate: form.whtPct / 100, exciseRate: form.excisePct / 100 },
    strategies: {
      banker: { minImpliedProb: form.bankerProb / 100, minOdds: form.bankerMin, maxOdds: form.bankerMax },
      arb: { minEdgePct: form.arbEdge, totalStakeKes: form.arbStake, applyTax: form.arbTax },
      value: { referenceMode: form.refMode, minEvPct: form.minEv, fallbackExtraEvPct: form.fallbackExtra, applyTax: form.valueTax },
    },
  });
  if (ok) ui.toast(t('Settings saved'), 'success');
}
async function setDryRun(on: boolean) {
  if (!on && !window.confirm(t('Turn dry run off? Go live will then send real bets to your agent, with your own bookmaker accounts.'))) return;
  await saveSettings({ dryRun: on });
}

// Telegram
const linkCode = ref<string | null>(null);
async function getCode() {
  try {
    linkCode.value = (await post<{ code: string }>('/bot/telegram/code')).code;
  } catch (e) {
    ui.toast(msg(e), 'error');
  }
}
async function unlink() {
  await del('/bot/telegram');
  await load();
}

// Agents
const agentName = ref('');
const newToken = ref<string | null>(null);
async function addAgent() {
  try {
    newToken.value = (await post<{ token: string }>('/bot/agents', { name: agentName.value.trim() || 'my computer' })).token;
    agentName.value = '';
    await load();
  } catch (e) {
    ui.toast(msg(e), 'error');
  }
}
async function removeAgent(a: Agent) {
  if (!window.confirm(t('Remove {name}? It will stop working at once.', { name: a.name }))) return;
  await del(`/bot/agents/${a.id}`);
  await load();
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    ui.toast(t('Copied'), 'success');
  } catch {
    /* clipboard blocked: the text is on screen */
  }
}
const ago = (ms: number | null) => {
  if (!ms) return t('never');
  const m = Math.round((Date.now() - ms) / 60e3);
  return m < 1 ? t('just now') : m < 60 ? t('{n} min ago', { n: m }) : t('{n} h ago', { n: Math.round(m / 60) });
};

onMounted(() => {
  void load();
  timer = setInterval(() => {
    if (tab.value === 'batches' && batches.value?.some((b) => b.status === 'running')) void loadBatches();
  }, 5000);
});
onBeforeUnmount(() => timer && clearInterval(timer));
</script>

<template>
  <div class="page bot">
    <div class="page-title">
      <h1><AppIcon name="bolt" /> {{ $t('Bet Bot') }}</h1>
      <p class="muted">{{ $t('Your own bot across Kenyan bookmakers. You choose the bookmakers; bets go through your own agent and accounts.') }}</p>
    </div>

    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <template v-else-if="!data"><SkeletonBlock :height="56" /><SkeletonBlock :height="320" /></template>
    <template v-else>
      <div v-if="!data.enabled" class="alert alert-warn">{{ $t('Bet Bot is switched off on this site right now.') }}</div>
      <div class="status card card-pad">
        <span class="chip" :class="data.settings.dryRun ? 'dry' : 'live'">{{ data.settings.dryRun ? $t('🧪 Dry run') : $t('🚀 Live') }}</span>
        <span>{{ $t('Mode') }}: <b>{{ data.settings.mode }}</b></span>
        <span>{{ $t('{n} bookmakers on', { n: enabledCount }) }}</span>
        <span>{{ data.agents.length ? $t('Agent seen {when}', { when: ago(data.agents.map((a) => a.lastSeen ?? 0).reduce((x, y) => Math.max(x, y), 0) || null) }) : $t('No agent yet') }}</span>
        <span v-if="data.telegram.linked"><AppIcon name="chat" :size="14" /> {{ $t('Telegram linked') }}</span>
      </div>

      <nav class="tabs" role="tablist">
        <button v-for="x in TABS" :key="x.id" role="tab" :aria-selected="tab === x.id" :class="{ on: tab === x.id }" @click="setTab(x.id)">
          <AppIcon :name="x.icon" :size="16" /> {{ $t(x.label) }}
        </button>
      </nav>

      <!-- Bookmakers -->
      <section v-if="tab === 'books'">
        <p class="muted small">{{ $t('Turn on the bookmakers you have accounts with. Each one needs odds (from the server feed or your agent) and, for real bets, your agent.') }}</p>
        <div v-for="g in tiers" :key="g.tier" class="group">
          <h2>{{ $t(TIER_NAMES[g.tier] ?? '') }}</h2>
          <div class="books">
            <div v-for="b in g.books" :key="b.id" class="book card" :class="{ on: b.enabled }">
              <div class="top">
                <div>
                  <div class="name">{{ b.name }}</div>
                  <a v-if="b.url" :href="b.url" target="_blank" rel="noopener noreferrer" class="muted small">{{ b.url.replace(/^https?:\/\//, '').replace(/\/$/, '') }}</a>
                </div>
                <label class="switch" :aria-label="$t('Use {name}', { name: b.name })"><input type="checkbox" :checked="b.enabled" @change="toggleBook(b)" /><span /></label>
              </div>
              <div class="tags">
                <span class="tag" :class="b.canOdds ? 'ok' : 'off'">{{ b.canOdds ? $t('Odds ✓') : $t('No odds yet') }}</span>
                <span class="tag" :class="b.agentCanBet ? 'ok' : 'off'">{{ b.agentCanBet ? $t('Agent can bet') : $t('No bet adapter') }}</span>
                <span class="tag" :class="b.licenseStatus === 'listed' ? 'ok' : 'warn'">{{ $t(LICENCE[b.licenseStatus] ?? b.licenseStatus) }}</span>
              </div>
              <label v-if="b.enabled" class="stake small">
                {{ $t('Stake KES') }}
                <input class="input" type="number" min="10" step="10" :placeholder="String(data.settings.defaultStakeKes)" :value="b.stakeOverrideKes ?? ''" @change="saveStake(b, ($event.target as HTMLInputElement).value)" />
              </label>
            </div>
          </div>
        </div>
        <div class="group">
          <h2>{{ $t('Reference prices (read-only)') }}</h2>
          <p class="muted small">{{ $t('Used to judge value. Never bet on, and always on.') }}</p>
          <div class="books">
            <div v-for="b in references" :key="b.id" class="book card ref">
              <div class="top"><div class="name">📊 {{ b.name }}</div><span class="tag" :class="b.canOdds ? 'ok' : 'off'">{{ b.canOdds ? $t('Odds ✓') : $t('No odds yet') }}</span></div>
            </div>
          </div>
        </div>
      </section>

      <!-- Scan -->
      <section v-else-if="tab === 'scan'">
        <div class="card card-pad modes">
          <div class="seg" role="radiogroup" :aria-label="$t('Mode')">
            <button v-for="m in (['value', 'arb', 'banker'] as const)" :key="m" role="radio" :aria-checked="data.settings.mode === m" :class="{ on: data.settings.mode === m }" @click="setMode(m)">{{ m }}</button>
          </div>
          <p class="muted small">
            <template v-if="data.settings.mode === 'value'">{{ $t('Prices better than the fair price from Pinnacle (bet365 as a back-up), after tax.') }}</template>
            <template v-else-if="data.settings.mode === 'arb'">{{ $t('Both sides of a two-way market at different bookmakers for a guaranteed return. Tax removes most of them.') }}</template>
            <template v-else>{{ $t('Short prices with a high implied probability. A high hit rate is not the same as profit.') }}</template>
          </p>
          <button class="btn btn-primary" :disabled="scanning || !enabledCount" @click="runScan">{{ scanning ? $t('Scanning…') : $t('Scan now') }}</button>
          <p v-if="!enabledCount" class="muted small">{{ $t('Turn on at least one bookmaker first.') }}</p>
        </div>

        <template v-if="last">
          <div class="card card-pad">
            <div class="row"><b>{{ $t('{n} found in {m} matches', { n: items.length, m: last.fixtures }) }}</b><span class="muted small">{{ $t('SRL and virtual matches removed') }}</span></div>
            <div v-if="last.errors.length" class="alert alert-warn small">
              <div>{{ $t('No odds from:') }}</div>
              <div v-for="e in last.errors" :key="e">– {{ e }}</div>
            </div>
            <div v-if="items.length" class="table-wrap">
              <table class="table">
                <thead v-if="last.result.arbs"><tr><th>{{ $t('Match') }}</th><th>{{ $t('Market') }}</th><th>{{ $t('Legs') }}</th><th class="r">{{ $t('Edge') }}</th></tr></thead>
                <thead v-else><tr><th>{{ $t('Match') }}</th><th>{{ $t('Bet') }}</th><th>{{ $t('Bookmaker') }}</th><th class="r">{{ $t('Odds') }}</th><th class="r">{{ last.mode === 'value' ? $t('EV') : $t('Chance') }}</th></tr></thead>
                <tbody v-if="last.result.arbs">
                  <tr v-for="a in last.result.arbs.slice(0, 50)" :key="a.arbId">
                    <td>{{ a.home }} v {{ a.away }}<div class="muted small">{{ when(a.startTime) }}</div></td>
                    <td>{{ market(a) }}</td>
                    <td><div v-for="l in a.legs" :key="l.outcome" class="small">{{ l.outcome }} @ <b class="num">{{ l.odds }}</b> · {{ bookName(l.bookId) }} · KES {{ l.stakeKes }}</div></td>
                    <td class="r num">{{ a.edgePct }}%</td>
                  </tr>
                </tbody>
                <tbody v-else>
                  <tr v-for="p in (last.result.picks ?? []).slice(0, 50)" :key="p.pickId">
                    <td>{{ p.home }} v {{ p.away }}<div class="muted small">{{ when(p.startTime) }}</div></td>
                    <td>{{ market(p) }} · {{ p.outcome }}</td>
                    <td>{{ bookName(p.bookId) }}</td>
                    <td class="r num">{{ p.odds }}<div v-if="p.fairOdds" class="muted small">{{ $t('fair') }} {{ p.fairOdds }}</div></td>
                    <td class="r num">{{ p.evPct !== undefined ? `${p.evPct}%` : `${Math.round(p.impliedProb * 100)}%` }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="items.length" class="go">
              <button v-if="!confirm" class="btn" :class="data.settings.dryRun ? 'btn-violet' : 'btn-gold'" @click="askGoLive">{{ $t('Go live…') }}</button>
              <div v-else class="confirm card card-pad">
                <b>{{ confirm.dryRun ? $t('🧪 Dry run') : $t('🚀 Real bets') }}: {{ $t('{n} of {m} bets, KES {kes}', { n: confirm.taken, m: confirm.bets, kes: confirm.totalKes }) }}</b>
                <p class="muted small">{{ confirm.dryRun ? $t('Nothing is sent to bookmakers.') : $t('Your agent will place these one at a time on your own accounts, and stop after repeated errors.') }}</p>
                <div class="row"><button class="btn btn-primary" :disabled="going" @click="goLive">{{ $t('Confirm') }}</button><button class="btn btn-ghost" @click="confirm = null">{{ $t('Cancel') }}</button></div>
              </div>
            </div>
          </div>
        </template>
      </section>

      <!-- Batches -->
      <section v-else-if="tab === 'batches'">
        <template v-if="!batches"><SkeletonBlock :height="120" /></template>
        <p v-else-if="!batches.length" class="muted">{{ $t('No batches yet. Run a scan, then Go live.') }}</p>
        <div v-for="b in batches ?? []" :key="b.batchId" class="batch card card-pad">
          <button class="row head" :aria-expanded="open === b.batchId" @click="open = open === b.batchId ? null : b.batchId">
            <span><b>#{{ b.batchId }}</b> · {{ b.dryRun ? $t('Dry run') : $t('Live') }} · {{ $t(STATUS[b.status] ?? b.status) }}</span>
            <span class="muted small">{{ new Date(b.createdAt).toLocaleString() }}</span>
          </button>
          <div class="nums small">
            <span v-if="b.dryRun">{{ $t('{n} checked', { n: b.dryRunCount }) }}</span>
            <template v-else><span>✅ {{ b.placed }}</span><span>❌ {{ b.errors }}</span><span>⏭ {{ b.skipped }}</span><span v-if="b.pending">⏳ {{ b.pending }}</span><span>KES {{ b.stakedKes }}</span></template>
            <span v-if="b.deferred" class="muted">{{ $t('{n} left for next batch', { n: b.deferred }) }}</span>
          </div>
          <div v-if="b.halted" class="alert alert-warn small">⛔ {{ b.halted }}</div>
          <div v-if="b.incompleteGroups.length" class="alert alert-error small">⚠️ {{ $t('An arb was only partly placed: you have a one-sided bet. Check your bookmaker account now.') }}</div>
          <div v-if="open === b.batchId" class="bets">
            <div v-for="x in b.bets" :key="x.id" class="bet small"><span class="st" :class="x.status">{{ x.status }}</span> {{ x.label }} · KES {{ x.stake }}<span v-if="x.detail" class="muted"> · {{ x.detail }}</span></div>
          </div>
          <button v-if="b.status === 'running' && b.pending" class="btn btn-sm btn-ghost" @click="cancel(b)">{{ $t('Cancel the rest') }}</button>
        </div>
      </section>

      <!-- Settings -->
      <section v-else class="settings">
        <div class="card card-pad">
          <h2>{{ $t('Safety') }}</h2>
          <div class="row"><div><b>{{ $t('Dry run') }}</b><div class="muted small">{{ $t('On: Go live only checks the bets. Off: real bets through your agent.') }}</div></div>
            <label class="switch"><input type="checkbox" :checked="data.settings.dryRun" @change="setDryRun(($event.target as HTMLInputElement).checked)" /><span /></label></div>
          <div class="grid">
            <label>{{ $t('Default stake (KES)') }}<input v-model.number="form.defaultStakeKes" class="input" type="number" min="10" /></label>
            <label>{{ $t('Most bets per batch') }}<input v-model.number="form.maxBetsPerBatch" class="input" type="number" min="1" max="50" /></label>
            <label>{{ $t('Stop after errors in a row') }}<input v-model.number="form.maxConsecutiveErrors" class="input" type="number" min="1" max="10" /></label>
            <label>{{ $t('Withholding tax %') }}<input v-model.number="form.whtPct" class="input" type="number" min="0" max="50" /></label>
            <label>{{ $t('Excise on stake %') }}<input v-model.number="form.excisePct" class="input" type="number" min="0" max="50" step="0.5" /></label>
          </div>
          <h2>{{ $t('Value') }}</h2>
          <div class="grid">
            <label>{{ $t('References') }}
              <select v-model="form.refMode" class="input">
                <option value="fallback">{{ $t('Pinnacle, else bet365') }}</option>
                <option value="primary">{{ $t('Pinnacle only') }}</option>
                <option value="consensus">{{ $t('Both must agree') }}</option>
              </select></label>
            <label>{{ $t('Minimum EV %') }}<input v-model.number="form.minEv" class="input" type="number" min="0" max="50" step="0.5" /></label>
            <label>{{ $t('Extra EV % with bet365 only') }}<input v-model.number="form.fallbackExtra" class="input" type="number" min="0" max="50" step="0.5" /></label>
            <label class="check"><input v-model="form.valueTax" type="checkbox" /> {{ $t('Count tax') }}</label>
          </div>
          <h2>{{ $t('Arb') }}</h2>
          <div class="grid">
            <label>{{ $t('Minimum edge %') }}<input v-model.number="form.arbEdge" class="input" type="number" min="0" max="50" step="0.5" /></label>
            <label>{{ $t('Total stake per arb (KES)') }}<input v-model.number="form.arbStake" class="input" type="number" min="20" /></label>
            <label class="check"><input v-model="form.arbTax" type="checkbox" /> {{ $t('Count tax') }}</label>
          </div>
          <h2>{{ $t('Banker') }}</h2>
          <div class="grid">
            <label>{{ $t('Minimum chance %') }}<input v-model.number="form.bankerProb" class="input" type="number" min="50" max="99" /></label>
            <label>{{ $t('Minimum odds') }}<input v-model.number="form.bankerMin" class="input" type="number" min="1.01" step="0.01" /></label>
            <label>{{ $t('Maximum odds') }}<input v-model.number="form.bankerMax" class="input" type="number" min="1.01" step="0.01" /></label>
          </div>
          <button class="btn btn-primary" @click="saveForm">{{ $t('Save settings') }}</button>
        </div>

        <div class="card card-pad">
          <h2><AppIcon name="mobile" /> {{ $t('Agents') }}</h2>
          <p class="muted small">{{ $t('The agent runs on your own computer. It opens your bookmakers in your own browser, where you log in yourself, reads odds and places the bets you approve. Your bookmaker passwords never reach this site.') }}</p>
          <div v-for="a in data.agents" :key="a.id" class="row agent">
            <div><b>{{ a.name }}</b><div class="muted small">{{ $t('Last seen {when}', { when: ago(a.lastSeen) }) }} · {{ $t('odds: {o} · bets: {b}', { o: (a.capabilities.odds ?? []).join(', ') || '–', b: (a.capabilities.bets ?? []).join(', ') || '–' }) }}</div></div>
            <button class="btn btn-sm btn-ghost" :aria-label="$t('Remove {name}', { name: a.name })" @click="removeAgent(a)"><AppIcon name="trash" :size="16" /></button>
          </div>
          <div v-if="newToken" class="alert alert-success small">
            <div>{{ $t('Your agent token. It is shown only once: put it in the agent\'s .env as ECHOSTAKE_AGENT_TOKEN.') }}</div>
            <code class="token">{{ newToken }}</code>
            <button class="btn btn-sm" @click="copy(newToken)"><AppIcon name="copy" :size="14" /> {{ $t('Copy') }}</button>
          </div>
          <div class="row"><input v-model="agentName" class="input" maxlength="40" :placeholder="$t('Name, e.g. my laptop')" /><button class="btn" @click="addAgent">{{ $t('Add agent') }}</button></div>
        </div>

        <div class="card card-pad">
          <h2><AppIcon name="chat" /> {{ $t('Telegram') }}</h2>
          <template v-if="!data.telegram.available"><p class="muted small">{{ $t('Telegram is not set up on this site yet.') }}</p></template>
          <template v-else-if="data.telegram.linked">
            <p class="small">{{ $t('Your Telegram is linked. Send /help to the bot for commands.') }}</p>
            <button class="btn btn-sm btn-ghost" @click="unlink">{{ $t('Unlink') }}</button>
          </template>
          <template v-else>
            <p class="muted small">{{ $t('Control the same bot from Telegram: get a code and send it to the bot within 10 minutes.') }}</p>
            <div v-if="linkCode" class="alert alert-success small">
              {{ $t('Send this to') }} <a v-if="data.telegram.username" :href="`https://t.me/${data.telegram.username}`" target="_blank" rel="noopener noreferrer">@{{ data.telegram.username }}</a>:
              <code class="token">/link {{ linkCode }}</code>
            </div>
            <button class="btn" @click="getCode">{{ $t('Get link code') }}</button>
          </template>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.bot { max-width: 1040px; }
.page-title { flex-direction: column; align-items: flex-start; gap: 4px; }
.page-title h1 { display: flex; align-items: center; gap: 8px; }
.status { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; margin-bottom: 14px; font-size: var(--fs-sm); }
.chip.dry { background: var(--violet-soft); }
.chip.live { background: var(--coral-soft); color: var(--coral-ink); }
.tabs { display: flex; gap: 6px; overflow-x: auto; margin-bottom: 14px; }
.tabs button { display: flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: var(--pill); border: 1px solid var(--border); background: var(--surface); color: var(--muted); white-space: nowrap; cursor: pointer; font: inherit; }
.tabs button.on { background: var(--coral); border-color: var(--coral); color: #fff; }
h2 { font-size: var(--fs-md); margin: 16px 0 8px; }
.group h2 { margin-top: 18px; }
.books { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
.book { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.book.on { border-color: var(--coral); }
.book.ref { opacity: 0.9; }
.top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.name { font-weight: 600; }
.tags { display: flex; flex-wrap: wrap; gap: 4px; }
.tag { display: inline-block; padding: 2px 8px; border-radius: var(--pill); font-size: var(--fs-xs); border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); }
.tag.ok { color: var(--success); border-color: color-mix(in srgb, var(--success) 40%, transparent); }
.tag.off { color: var(--faint); }
.tag.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 40%, transparent); }
.stake { display: flex; align-items: center; gap: 8px; }
.stake .input { width: 110px; }
.modes { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; margin-bottom: 12px; }
.seg { display: inline-flex; border: 1px solid var(--border); border-radius: var(--pill); overflow: hidden; }
.seg button { padding: 8px 16px; border: 0; background: transparent; color: var(--muted); cursor: pointer; font: inherit; text-transform: capitalize; }
.seg button.on { background: var(--coral); color: #fff; }
.row { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.r { text-align: right; }
.go { margin-top: 12px; }
.confirm { display: flex; flex-direction: column; gap: 8px; border-color: var(--gold); }
.batch { margin-bottom: 10px; display: flex; flex-direction: column; gap: 8px; }
.batch .head { width: 100%; background: none; border: 0; color: inherit; font: inherit; cursor: pointer; padding: 0; text-align: left; }
.nums { display: flex; gap: 12px; flex-wrap: wrap; }
.bets { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--hairline); padding-top: 8px; }
.st { display: inline-block; min-width: 64px; font-weight: 600; }
.st.placed { color: var(--success); }
.st.error { color: var(--danger); }
.st.skipped, .st.dry_run { color: var(--faint); }
.settings { display: flex; flex-direction: column; gap: 12px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; margin-bottom: 8px; }
.grid label { display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-sm); color: var(--muted); }
.grid label.check { flex-direction: row; align-items: center; gap: 8px; }
.agent { padding: 8px 0; border-bottom: 1px solid var(--hairline); }
.token { display: block; margin: 6px 0; padding: 8px; border-radius: var(--r-sm); background: var(--surface-2); word-break: break-all; font-size: var(--fs-xs); }
</style>
