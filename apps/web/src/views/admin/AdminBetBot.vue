<script setup lang="ts">
// Bet Bot bookmaker catalogue: what users can choose from, licence status, links and odds sources.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ApiError, get, post, put } from '@/api/client';
import { useUi } from '@/stores/ui';

interface Source { type: 'oddspapi' | 'theoddsapi' | 'reader' | 'agent' | 'feed'; slug?: string; key?: string; site?: string; url?: string }
interface Book { id: string; name: string; tier: number; role: 'betting' | 'reference'; url: string; licenseStatus: string; sources: Source[]; available: boolean; platform: string | null }

const ui = useUi();
const books = ref<Book[] | null>(null);
const sourcesText = ref<Record<string, string>>({});
interface Feed {
  running: boolean; oddspapi: boolean; budget: 'auto' | 'fixed'; requestsPerMinute: number; quota: { limit: number; used: number; resetsAt: string } | null;
  listed: number; fixtures: number; bookmakers: number; surebets: number; avgAgeS: number | null; avgRefreshS: number | null;
  lastUpdateAt: number | null; requests: number; urlFeeds: { bookId: string; ageS: number | null; error: string | null }[]; lastError: string | null;
  readers: { bookId: string; site: string; matches: number; ageS: number | null; roundS: number | null; calls: number; blockedForS: number | null; error: string | null }[];
  theOddsApi: { enabled: boolean; leagues: number; leaguesRead: number; creditsPerMinute: number; creditsPerCall: number; remaining: number | null;
    used: number | null; avgRefreshS: number | null; calls: number; lastError: string | null };
}
const feed = ref<Feed | null>(null);
const loadFeed = async () => { try { feed.value = (await get<{ feed: Feed }>('/admin/bot/feed')).feed; } catch { /* shown as not loaded */ } };
let feedTimer: ReturnType<typeof setInterval> | null = null;
const describe = (s: Source) => (s.type === 'oddspapi' ? `oddspapi:${s.slug}` : s.type === 'theoddsapi' ? `theoddsapi:${s.key}` : s.type === 'reader' ? `reader:${s.site}` : s.type === 'feed' ? `feed:${s.url}` : 'agent');
const parseSources = (text: string): Source[] => text.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
  if (x === 'agent') return { type: 'agent' };
  if (x.startsWith('oddspapi:')) return { type: 'oddspapi', slug: x.slice(9) };
  if (x.startsWith('theoddsapi:')) return { type: 'theoddsapi', key: x.slice(11) };
  if (x.startsWith('reader:')) return { type: 'reader', site: x.slice(7) };
  if (x.startsWith('feed:')) return { type: 'feed', url: x.slice(5) };
  throw new Error(`Unknown source "${x}". Use agent, oddspapi:<slug>, theoddsapi:<key>, reader:<site> or feed:<https url>.`);
});

async function load() {
  books.value = (await get<{ books: Book[] }>('/admin/bot/books')).books;
  sourcesText.value = Object.fromEntries(books.value.map((b) => [b.id, b.sources.map(describe).join(', ')]));
}

async function save(b: Book, patch: Partial<Book>) {
  try {
    const r = await put<{ book: Book }>(`/admin/bot/books/${b.id}`, patch);
    Object.assign(b, r.book);
    ui.toast(`${b.name} saved`, 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : (e as Error).message, 'error');
    await load();
  }
}
function saveSources(b: Book) {
  try {
    void save(b, { sources: parseSources(sourcesText.value[b.id] ?? '') });
  } catch (e) {
    ui.toast((e as Error).message, 'error');
  }
}

// ---- platforms: bookmakers built on the same betting software ----
interface Print { bookId: string; url: string; status: 'ok' | 'blocked' | 'error'; note: string; features: string[]; info: string[]; source: 'server' | 'agent'; readAt: number }
interface Group { sites: string[]; shared: string[]; similarity: number; platform: string | null }
interface Template { id: string; label: string; argument: string; example: string }
interface Platforms { prints: Print[]; groups: Group[]; platforms: { name: string; books: string[] }[]; scanning: boolean; templates: Template[] }
const plat = ref<Platforms | null>(null);
const groupNames = ref<Record<number, string>>({});
const nameOf = (id: string) => books.value?.find((b) => b.id === id)?.name ?? id;
let platTimer: ReturnType<typeof setTimeout> | null = null;
async function loadPlatforms() {
  try {
    plat.value = await get<Platforms>('/admin/bot/platforms');
    if (platTimer) clearTimeout(platTimer);
    if (plat.value.scanning) platTimer = setTimeout(() => { void loadPlatforms().then(() => { if (!plat.value?.scanning) void load(); }); }, 4000);
  } catch { /* shown as not loaded */ }
}
async function scanPlatforms() {
  try { await post('/admin/bot/platforms/scan', {}); ui.toast('Reading home pages, a few seconds apart', 'success'); await loadPlatforms(); } catch (e) { ui.toast(e instanceof ApiError ? e.message : (e as Error).message, 'error'); }
}
async function nameGroup(g: Group, i: number) {
  const name = (groupNames.value[i] ?? g.platform ?? '').trim().toLowerCase();
  if (!name) return;
  for (const id of g.sites) {
    const b = books.value?.find((x) => x.id === id);
    if (b && b.platform !== name) await save(b, { platform: name });
  }
  await loadPlatforms();
}
const notRead = computed(() => (plat.value?.prints ?? []).filter((p) => p.status !== 'ok'));
const newBook = ref({ id: '', name: '', url: 'https://', platform: '', sources: 'agent' });
async function addBook() {
  try {
    const n = newBook.value;
    const r = await post<{ book: Book }>('/admin/bot/books', { id: n.id.trim(), name: n.name.trim(), url: n.url.trim(), platform: n.platform.trim() || undefined, sources: parseSources(n.sources) });
    ui.toast(`${r.book.name} added`, 'success');
    newBook.value = { id: '', name: '', url: 'https://', platform: '', sources: 'agent' };
    await load(); await loadPlatforms();
  } catch (e) { ui.toast(e instanceof ApiError ? e.message : (e as Error).message, 'error'); }
}

// ---- tokens: price per bet and packs (platform settings), and giving or taking tokens per user ----
interface Pack { kes: number; tokens: number }
interface Account { userId: number; phone: string; username: string | null; balance: number; updatedAt: number | null }
const billing = ref<{ botBillingEnabled: boolean; botTokensPerBet: number; botTokenPacks: Pack[] } | null>(null);
const accounts = ref<Account[]>([]);
const q = ref('');
const adjust = ref<Record<number, { n: number | null; note: string }>>({});
async function loadBilling() {
  const s = (await get<{ settings: { botBillingEnabled: boolean; botTokensPerBet: number; botTokenPacks: Pack[] } }>('/admin/settings')).settings;
  billing.value = { botBillingEnabled: s.botBillingEnabled, botTokensPerBet: s.botTokensPerBet, botTokenPacks: s.botTokenPacks.map((p) => ({ ...p })) };
}
async function saveBilling() {
  if (!billing.value) return;
  try {
    await put('/admin/settings', billing.value);
    ui.toast('Token prices saved', 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : (e as Error).message, 'error');
  }
}
async function findAccounts() {
  accounts.value = (await get<{ accounts: Account[] }>(`/admin/bot/tokens?q=${encodeURIComponent(q.value)}`)).accounts;
  for (const a of accounts.value) adjust.value[a.userId] ??= { n: null, note: '' };
}
async function giveTokens(a: Account, sign: 1 | -1) {
  const f = adjust.value[a.userId]!;
  if (!f.n) return;
  try {
    const r = await post<{ balance: number }>(`/admin/bot/tokens/${a.userId}`, { delta: sign * Math.abs(f.n), note: f.note });
    a.balance = r.balance;
    ui.toast(`${sign > 0 ? 'Gave' : 'Took'} ${Math.abs(f.n)} tokens`, 'success');
    adjust.value[a.userId] = { n: null, note: '' };
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : (e as Error).message, 'error');
  }
}

// ---- business: what Bet Bot brings in ----
interface Business {
  revenue: { todayKes: number; weekKes: number; monthKes: number; allKes: number };
  tokens: { owedNow: number; sold: number; given: number; taken: number; spentOnBets: number; packs: { name: string; sold: number }[] };
  users: { withBot: number; agentsOnline: number; agentsToday: number; paying: number; payingThisMonth: number; autoBet: number };
  bets: { placedToday: number; placedWeek: number; failedWeek: number; failRatePct: number; stakedWeekKes: number; dryRunsWeek: number };
  perDay: { day: string; kes: number; packs: number; bets: number }[];
  books: { id: string; name: string; users: number; bets30d: number; staked30dKes: number }[];
  buyers: { userId: number; name: string; spentKes: number; packs: number; lastAt: number }[];
}
const biz = ref<Business | null>(null);
const bizShow = ref<'kes' | 'bets'>('kes');
async function loadBiz() { try { biz.value = (await get<{ business: Business }>('/admin/bot/business')).business; } catch { /* shown as not loaded */ } }
const bizMax = computed(() => Math.max(1, ...(biz.value?.perDay ?? []).map((d) => (bizShow.value === 'kes' ? d.kes : d.bets))));
const kesN = (n: number) => `KES ${Math.round(n).toLocaleString()}`;

// ---- backtest data: past matches collected from OddsPapi ----
interface BtStatus { running: boolean; startedAt: number | null; finishedAt: number | null; step: string; matches: number; oddsDone: number; resultsDone: number; quotaUsed: number; errors: string[] }
interface BtAdmin { status: BtStatus; data: { matches: number; ready: number; from: number | null; to: number | null; leagues: { name: string; matches: number }[]; books: { id: string; matches: number }[] }; oddspapi: boolean; tournamentIds: number[] }
const btA = ref<BtAdmin | null>(null);
const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const btCollect = ref({ tournaments: '', from: monthAgo, to: yesterday, books: 'betika, mozzart, 1xbet', maxQuota: 100 });
let btTimer: ReturnType<typeof setInterval> | undefined;
async function loadBt() {
  try {
    btA.value = await get<BtAdmin>('/admin/bot/backtest');
    if (!btCollect.value.tournaments) btCollect.value.tournaments = btA.value.tournamentIds.join(', ');
    if (!btA.value.status.running && btTimer) { clearInterval(btTimer); btTimer = undefined; }
  } catch { /* shown as not loaded */ }
}
async function startCollect() {
  const c = btCollect.value;
  try {
    await post('/admin/bot/backtest/collect', {
      tournamentIds: c.tournaments.split(',').map((x) => Number(x.trim())).filter((x) => x > 0),
      from: c.from, to: c.to, books: c.books.split(',').map((x) => x.trim()).filter(Boolean), maxQuota: c.maxQuota,
    });
    ui.toast('Collecting past matches', 'success');
    await loadBt();
    btTimer ??= setInterval(loadBt, 3000);
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : (e as Error).message, 'error');
  }
}
onBeforeUnmount(() => btTimer && clearInterval(btTimer));

onMounted(() => { void loadBiz(); void loadBt(); void loadBilling(); void findAccounts(); void load(); void loadPlatforms(); void loadFeed(); feedTimer = setInterval(loadFeed, 5000); });
onBeforeUnmount(() => { if (feedTimer) clearInterval(feedTimer); if (platTimer) clearTimeout(platTimer); });
</script>

<template>
  <section v-if="biz" class="card card-pad tokens biz">
    <h2>Bet Bot business <button class="btn btn-sm" @click="loadBiz">Refresh</button></h2>
    <div class="biz-stats">
      <div><span class="muted small">Tokens sold today</span><b>{{ kesN(biz.revenue.todayKes) }}</b></div>
      <div><span class="muted small">Last 7 days</span><b>{{ kesN(biz.revenue.weekKes) }}</b></div>
      <div><span class="muted small">Last 30 days</span><b>{{ kesN(biz.revenue.monthKes) }}</b></div>
      <div><span class="muted small">All time</span><b>{{ kesN(biz.revenue.allKes) }}</b></div>
      <div><span class="muted small">Paying users</span><b>{{ biz.users.paying }}</b><span class="muted small">{{ biz.users.payingThisMonth }} this month</span></div>
      <div><span class="muted small">Users with the bot</span><b>{{ biz.users.withBot }}</b><span class="muted small">{{ biz.users.agentsOnline }} agents online, {{ biz.users.agentsToday }} today · {{ biz.users.autoBet }} on auto-bet</span></div>
      <div><span class="muted small">Real bets placed</span><b>{{ biz.bets.placedToday }} today</b><span class="muted small">{{ biz.bets.placedWeek }} this week · {{ kesN(biz.bets.stakedWeekKes) }} staked · {{ biz.bets.dryRunsWeek }} dry runs</span></div>
      <div><span class="muted small">Bets that failed (7 days)</span><b :style="biz.bets.failRatePct > 20 ? 'color: var(--danger)' : ''">{{ biz.bets.failRatePct }}%</b><span class="muted small">{{ biz.bets.failedWeek }} failed</span></div>
    </div>
    <div>
      <div class="biz-head"><b class="small">Last 30 days</b>
        <span><button class="btn btn-sm" :class="{ 'btn-primary': bizShow === 'kes' }" @click="bizShow = 'kes'">Money in</button>
        <button class="btn btn-sm" :class="{ 'btn-primary': bizShow === 'bets' }" @click="bizShow = 'bets'">Bets placed</button></span></div>
      <div class="bars">
        <div v-for="d in biz.perDay" :key="d.day" class="bar" :title="`${d.day}: KES ${d.kes.toLocaleString()}, ${d.packs} packs, ${d.bets} bets`">
          <span :style="{ height: `${((bizShow === 'kes' ? d.kes : d.bets) / bizMax) * 100}%` }" />
        </div>
      </div>
      <div class="muted small biz-head"><span>{{ biz.perDay[0]?.day }}</span><span>{{ biz.perDay.at(-1)?.day }}</span></div>
    </div>
    <div class="biz-cols">
      <div>
        <b class="small">Tokens</b>
        <div class="acct small"><span>Held by users now (owed in bets)</span><b>{{ biz.tokens.owedNow.toLocaleString() }}</b></div>
        <div class="acct small"><span>Sold</span><b>{{ biz.tokens.sold.toLocaleString() }}</b></div>
        <div class="acct small"><span>Used on bets</span><b>{{ biz.tokens.spentOnBets.toLocaleString() }}</b></div>
        <div class="acct small"><span>Given free / taken back</span><b>{{ biz.tokens.given.toLocaleString() }} / {{ biz.tokens.taken.toLocaleString() }}</b></div>
        <div v-for="p in biz.tokens.packs" :key="p.name" class="acct small"><span>{{ p.name }}</span><b>{{ p.sold }} sold</b></div>
      </div>
      <div>
        <b class="small">Bookmakers (last 30 days)</b>
        <div v-for="b in biz.books" :key="b.id" class="acct small"><span>{{ b.name }}</span><b>{{ b.users }} users · {{ b.bets30d }} bets · {{ kesN(b.staked30dKes) }}</b></div>
        <p v-if="!biz.books.length" class="muted small">None yet.</p>
      </div>
      <div>
        <b class="small">Top buyers</b>
        <div v-for="u in biz.buyers" :key="u.userId" class="acct small"><span>{{ u.name }}</span><b>{{ kesN(u.spentKes) }} · {{ u.packs }} {{ u.packs === 1 ? 'pack' : 'packs' }}</b></div>
        <p v-if="!biz.buyers.length" class="muted small">No packs sold yet.</p>
      </div>
    </div>
  </section>
  <section v-if="btA" class="card card-pad tokens">
    <h2>Backtest data</h2>
    <p class="muted small">Collects finished matches from OddsPapi for the users' Backtest and to correct Predictions. Past odds are free (one match every 3 s, at most 3 bookmakers a call, since January 2026). The match list (1 request per league) and each match's results (1 request per match) use your OddsPapi requests, up to the limit below. Run it again to carry on where it stopped.</p>
    <p v-if="!btA.oddspapi" class="muted small">Set ODDSPAPI_API_KEY on the server first.</p>
    <p class="small"><b>{{ btA.data.ready.toLocaleString() }}</b> matches ready ({{ btA.data.matches.toLocaleString() }} listed)<template v-if="btA.data.from"> · {{ new Date(btA.data.from).toLocaleDateString() }} – {{ new Date(btA.data.to!).toLocaleDateString() }}</template><template v-if="btA.data.books.length"> · {{ btA.data.books.map((b) => `${b.id} ${b.matches}`).join(', ') }}</template></p>
    <div class="pack">
      <label>Leagues (OddsPapi tournament ids) <input v-model="btCollect.tournaments" class="input" placeholder="17, 8, 23" /></label>
      <label>From <input v-model="btCollect.from" class="input" type="date" /></label>
      <label>To <input v-model="btCollect.to" class="input" type="date" /></label>
    </div>
    <div class="pack">
      <label>Bookmakers (Pinnacle is always added) <input v-model="btCollect.books" class="input" /></label>
      <label>Most requests this run <input v-model.number="btCollect.maxQuota" class="input num" type="number" min="1" max="5000" /></label>
      <button class="btn btn-primary btn-sm" :disabled="btA.status.running || !btA.oddspapi" @click="startCollect">{{ btA.status.running ? 'Collecting…' : 'Collect' }}</button>
    </div>
    <p v-if="btA.status.startedAt" class="small">
      <span class="badge" :class="btA.status.running ? 'badge-success' : ''">{{ btA.status.running ? 'running' : 'last run' }}</span>
      {{ btA.status.step }} · {{ btA.status.matches }} matches listed, {{ btA.status.oddsDone }} with odds, {{ btA.status.resultsDone }} with results · {{ btA.status.quotaUsed }} requests used
    </p>
    <p v-for="(e, i) in btA.status.errors" :key="i" class="small" style="color: var(--danger)">{{ e }}</p>
  </section>
  <section v-if="billing" class="card card-pad tokens">
    <h2>Bet Bot tokens</h2>
    <label class="check"><input v-model="billing.botBillingEnabled" type="checkbox" /> Users pay tokens for real bets (off: Bet Bot is free for everyone). Admin accounts never pay.</label>
    <label>Tokens per real bet <input v-model.number="billing.botTokensPerBet" class="input num" type="number" min="0" max="10000" /></label>
    <div class="packs">
      <div v-for="(p, i) in billing.botTokenPacks" :key="i" class="pack">
        KES <input v-model.number="p.kes" class="input num" type="number" min="10" /> =
        <input v-model.number="p.tokens" class="input num" type="number" min="1" /> tokens
        <span class="muted small">({{ (p.tokens / p.kes).toFixed(1) }}/KES)</span>
        <button v-if="billing.botTokenPacks.length > 1" class="btn btn-sm" @click="billing.botTokenPacks.splice(i, 1)">Remove</button>
      </div>
      <button v-if="billing.botTokenPacks.length < 8" class="btn btn-sm" @click="billing.botTokenPacks.push({ kes: 500, tokens: 3000 })">Add pack</button>
    </div>
    <button class="btn btn-primary btn-sm" @click="saveBilling">Save token prices</button>

    <h3>Give or take tokens</h3>
    <form class="find" @submit.prevent="findAccounts"><input v-model="q" class="input" placeholder="Phone or username (empty: everyone with tokens)" /><button class="btn btn-sm">Find</button></form>
    <p v-if="!accounts.length" class="muted small">No one found.</p>
    <div v-for="a in accounts" :key="a.userId" class="acct">
      <span><b>{{ a.username ?? a.phone }}</b> <span class="muted small">{{ a.username ? a.phone : '' }}</span></span>
      <span class="bal">{{ a.balance.toLocaleString() }} tokens</span>
      <template v-if="adjust[a.userId]">
        <input v-model.number="adjust[a.userId]!.n" class="input num" type="number" min="1" placeholder="Tokens" />
        <input v-model="adjust[a.userId]!.note" class="input" maxlength="200" placeholder="Why (the user sees it for a gift)" />
        <button class="btn btn-sm btn-primary" :disabled="!adjust[a.userId]!.n" @click="giveTokens(a, 1)">Give</button>
        <button class="btn btn-sm" :disabled="!adjust[a.userId]!.n" @click="giveTokens(a, -1)">Take</button>
      </template>
    </div>
  </section>
  <section v-if="feed" class="card card-pad feed">
    <h2>Live odds feed <span class="badge" :class="feed.running ? 'badge-success' : ''">{{ feed.running ? 'running' : 'stopped' }}</span></h2>
    <div class="stats">
      <div><b>{{ feed.bookmakers }}</b><span>bookmakers</span></div>
      <div><b>{{ feed.fixtures }}</b><span>matches with prices (of {{ feed.listed }} listed)</span></div>
      <div><b>{{ feed.surebets }}</b><span>surebets, all bookmakers</span></div>
      <div><b>{{ feed.avgAgeS ?? '–' }}s</b><span>average price age</span></div>
      <div><b>{{ feed.avgRefreshS ?? '–' }}s</b><span>between refreshes of a match</span></div>
      <div><b>{{ feed.requestsPerMinute }}</b><span>OddsPapi requests / min ({{ feed.budget }})</span></div>
    </div>
    <p class="muted small">
      <template v-if="!feed.oddspapi">No ODDSPAPI_API_KEY on this server.</template>
      <template v-else-if="feed.quota">OddsPapi quota: {{ feed.quota.used.toLocaleString() }} of {{ feed.quota.limit.toLocaleString() }} used, resets {{ new Date(feed.quota.resetsAt).toLocaleDateString() }}.
        <template v-if="feed.budget === 'auto'">The feed spreads what is left until then; set BOT_FEED_REQUESTS_PER_MINUTE to fix the rate (at most 240).</template></template>
      {{ feed.requests }} requests since the server started.
    </p>
    <h3>The Odds API</h3>
    <p v-if="!feed.theOddsApi.enabled" class="muted small">No THE_ODDS_API_KEY on this server.</p>
    <template v-else>
      <div class="stats">
        <div><b>{{ feed.theOddsApi.leaguesRead }} / {{ feed.theOddsApi.leagues }}</b><span>leagues read</span></div>
        <div><b>{{ feed.theOddsApi.avgRefreshS ?? '–' }}s</b><span>between refreshes of a league</span></div>
        <div><b>{{ feed.theOddsApi.creditsPerMinute }}</b><span>credits / min ({{ feed.theOddsApi.creditsPerCall }} per call)</span></div>
        <div><b>{{ feed.theOddsApi.remaining?.toLocaleString() ?? '–' }}</b><span>credits left this month</span></div>
      </div>
      <div v-if="feed.theOddsApi.lastError" class="alert alert-warn small">Last error: {{ feed.theOddsApi.lastError }}</div>
    </template>
    <template v-if="feed.readers.length">
      <h3>Readers (bookmakers' own public odds lists)</h3>
      <p v-for="r in feed.readers" :key="r.bookId + r.site" class="small">
        <b>{{ r.bookId }}</b>: {{ r.matches }} matches<template v-if="r.ageS !== null">, last full round {{ r.ageS }}s ago (took {{ r.roundS }}s)</template>
        <span v-if="r.blockedForS" class="warn"> · left alone for {{ Math.ceil(r.blockedForS / 60) }} min: {{ r.error }}</span>
        <span v-else-if="r.error" class="warn"> · {{ r.error }}</span>
      </p>
    </template>
    <p v-for="u in feed.urlFeeds" :key="u.bookId" class="small">JSON feed {{ u.bookId }}: {{ u.error ? `error: ${u.error}` : `${u.ageS}s old` }}</p>
    <div v-if="feed.lastError" class="alert alert-warn small">Last error: {{ feed.lastError }}</div>
  </section>
  <section v-if="plat" class="card card-pad tokens plat">
    <h2>Platforms <button class="btn btn-sm" :disabled="plat.scanning" @click="scanPlatforms">{{ plat.scanning ? 'Reading home pages…' : 'Find platforms' }}</button></h2>
    <p class="muted small">
      Many bookmakers rent the same betting software and only change the name and colours. Bookmakers on one platform can share one
      reader and one bet-slip template. "Find platforms" reads each bookmaker's home page once (a few seconds apart, with the readers' honest name)
      and groups those built the same way: same outside file hosts, same file layout, same odds-API addresses. A group is a suggestion:
      open the sites and check before giving them a platform. Sites that refuse servers abroad show up after an admin runs
      <code>npm run platforms</code> in the agent on a computer in Kenya.
    </p>
    <p v-if="!plat.prints.length" class="muted small">Not scanned yet.</p>
    <template v-else>
      <h3>Look built alike</h3>
      <p v-if="!plat.groups.length" class="muted small">No two bookmakers look built the same way yet ({{ plat.prints.filter((p) => p.status === 'ok').length }} read).</p>
      <div v-for="(g, i) in plat.groups" :key="g.sites.join()" class="group">
        <div class="acct">
          <strong>{{ g.sites.map(nameOf).join(', ') }}</strong>
          <span class="muted small">{{ Math.round(g.similarity * 100) }}% alike</span>
          <span v-if="g.platform" class="badge badge-success">{{ g.platform }}</span>
          <input v-model="groupNames[i]" class="input" :placeholder="g.platform ?? 'platform name, e.g. betplatform'" />
          <button class="btn btn-sm" @click="nameGroup(g, i)">Same platform</button>
        </div>
        <details><summary class="muted small">Why: {{ g.shared.length }} shared features</summary><code v-for="f in g.shared" :key="f" class="feat">{{ f }}</code></details>
      </div>
      <details v-if="notRead.length">
        <summary class="muted small">Not read from here: {{ notRead.length }}</summary>
        <div v-for="p in notRead" :key="p.bookId" class="small">{{ nameOf(p.bookId) }}: {{ p.note }}</div>
      </details>
    </template>
    <template v-if="plat.platforms.length">
      <h3>Confirmed platforms</h3>
      <div v-for="p in plat.platforms" :key="p.name" class="small"><strong>{{ p.name }}</strong>: {{ p.books.map(nameOf).join(', ') }}</div>
    </template>
    <h3>Reader templates</h3>
    <p class="muted small">A reader for one site, pointed at another site on the same platform. Add it as an odds source in the table below:</p>
    <div v-for="tp in plat.templates" :key="tp.id" class="small"><code>{{ tp.example }}</code> {{ tp.label }} (after the second colon: {{ tp.argument }})</div>
    <h3>Add a bookmaker</h3>
    <p class="muted small">For example a clone of one already covered. Users can choose it straight away; it needs an odds source to show prices.</p>
    <div class="find">
      <input v-model="newBook.id" class="input" placeholder="id, e.g. newbook" />
      <input v-model="newBook.name" class="input" placeholder="Name" />
      <input v-model="newBook.url" class="input" placeholder="https://" />
      <input v-model="newBook.platform" class="input" placeholder="platform (optional)" />
      <input v-model="newBook.sources" class="input" placeholder="odds sources, e.g. reader:betika-platform:api.newbook.co.ke, agent" />
      <button class="btn btn-sm btn-primary" :disabled="!newBook.id || !newBook.name" @click="addBook">Add</button>
    </div>
  </section>
  <section class="card card-pad">
    <p class="muted small">
      Users choose from these bookmakers on their Bet Bot page. Licence status starts as "unknown": check the current BCLB list and set it.
      Reference bookmakers (Pinnacle, bet365) are read-only benchmarks and can never be bet on.
      Odds sources are tried in order: <code>oddspapi:&lt;slug&gt;</code> (needs ODDSPAPI_API_KEY), <code>theoddsapi:&lt;key&gt;</code> (live feed only, needs THE_ODDS_API_KEY), <code>reader:&lt;site&gt;</code> (live feed only: the bookmaker's own public odds list; sites: sportybet, or a platform template such as <code>reader:betika-platform:&lt;odds API host&gt;</code>), <code>agent</code> (the user's own agent), <code>feed:&lt;https url&gt;</code>.
    </p>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>Bookmaker</th><th>Role</th><th>Website</th><th>Platform</th><th>Licence</th><th>Odds sources</th><th>Offered</th></tr></thead>
        <tbody>
          <tr v-for="b in books ?? []" :key="b.id">
            <td><strong>{{ b.name }}</strong><div class="muted small">{{ b.id }} · tier {{ b.tier }}</div></td>
            <td>{{ b.role === 'reference' ? '📊 reference' : 'betting' }}</td>
            <td><input class="input" :value="b.url" placeholder="https://" @change="save(b, { url: ($event.target as HTMLInputElement).value.trim() })" /></td>
            <td><input class="input plat-in" :value="b.platform ?? ''" placeholder="unknown" @change="save(b, { platform: ($event.target as HTMLInputElement).value.trim().toLowerCase() || null })" /></td>
            <td>
              <select class="input" :value="b.licenseStatus" @change="save(b, { licenseStatus: ($event.target as HTMLSelectElement).value })">
                <option value="listed">On the licence list</option>
                <option value="not_listed">Not on the latest list</option>
                <option value="unknown">Unknown</option>
              </select>
            </td>
            <td><input v-model="sourcesText[b.id]" class="input" @change="saveSources(b)" /></td>
            <td><label class="switch"><input type="checkbox" :checked="b.available" @change="save(b, { available: !b.available })" /><span /></label></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.biz h2 { display: flex; justify-content: space-between; align-items: center; }
.biz-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
.biz-stats > div { display: grid; gap: 2px; padding: 10px; border: 1px solid var(--border); border-radius: 10px; }
.biz-stats b { font-size: 1.15rem; }
.biz-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.bars { display: flex; gap: 3px; align-items: flex-end; height: 110px; margin: 8px 0 4px; }
.bar { flex: 1; height: 100%; display: flex; align-items: flex-end; }
.bar span { width: 100%; min-height: 1px; background: var(--gold); border-radius: 3px 3px 0 0; }
.biz-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
.biz-cols .acct { justify-content: space-between; }
.tokens { display: grid; gap: 10px; margin-bottom: 12px; }
.tokens h2 { font-size: var(--fs-md); margin: 0; }
.tokens h3 { font-size: var(--fs-sm); margin: 8px 0 0; }
.tokens .num { width: 90px; display: inline-block; }
.tokens .packs { display: grid; gap: 6px; }
.tokens .pack, .tokens .acct, .tokens .find { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.tokens .acct { border-top: 1px solid var(--border); padding-top: 8px; }
.tokens .acct .bal { min-width: 110px; font-weight: 600; }
.tokens .find .input { flex: 1; }
.feed { margin-bottom: 12px; }
.feed h3 { font-size: var(--fs-sm); margin: 12px 0 6px; }
.feed h2 { display: flex; gap: 8px; align-items: center; font-size: var(--fs-md); margin: 0 0 10px; }
.stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; margin-bottom: 8px; }
.stats div { display: flex; flex-direction: column; }
.stats b { font-size: var(--fs-lg); }
.stats span { color: var(--muted); font-size: var(--fs-xs); }
.input { min-width: 140px; }
.plat h2 { display: flex; justify-content: space-between; align-items: center; }
.plat .group { border-top: 1px solid var(--border); padding-top: 8px; display: grid; gap: 4px; }
.plat .group .input { flex: 1; min-width: 160px; }
.plat .feat { display: block; font-size: var(--fs-xs); word-break: break-all; color: var(--muted); }
.plat-in { min-width: 110px; width: 120px; }
td { vertical-align: middle; }
</style>
