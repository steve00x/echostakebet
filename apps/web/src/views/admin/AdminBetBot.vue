<script setup lang="ts">
// Bet Bot bookmaker catalogue: what users can choose from, licence status, links and odds sources.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ApiError, get, put } from '@/api/client';
import { useUi } from '@/stores/ui';

interface Source { type: 'oddspapi' | 'theoddsapi' | 'reader' | 'agent' | 'feed'; slug?: string; key?: string; site?: string; url?: string }
interface Book { id: string; name: string; tier: number; role: 'betting' | 'reference'; url: string; licenseStatus: string; sources: Source[]; available: boolean }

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

onMounted(() => { void load(); void loadFeed(); feedTimer = setInterval(loadFeed, 5000); });
onBeforeUnmount(() => feedTimer && clearInterval(feedTimer));
</script>

<template>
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
  <section class="card card-pad">
    <p class="muted small">
      Users choose from these bookmakers on their Bet Bot page. Licence status starts as "unknown": check the current BCLB list and set it.
      Reference bookmakers (Pinnacle, bet365) are read-only benchmarks and can never be bet on.
      Odds sources are tried in order: <code>oddspapi:&lt;slug&gt;</code> (needs ODDSPAPI_API_KEY), <code>theoddsapi:&lt;key&gt;</code> (live feed only, needs THE_ODDS_API_KEY), <code>reader:&lt;site&gt;</code> (live feed only: the bookmaker's own public odds list; sites: sportybet), <code>agent</code> (the user's own agent), <code>feed:&lt;https url&gt;</code>.
    </p>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>Bookmaker</th><th>Role</th><th>Website</th><th>Licence</th><th>Odds sources</th><th>Offered</th></tr></thead>
        <tbody>
          <tr v-for="b in books ?? []" :key="b.id">
            <td><strong>{{ b.name }}</strong><div class="muted small">{{ b.id }} · tier {{ b.tier }}</div></td>
            <td>{{ b.role === 'reference' ? '📊 reference' : 'betting' }}</td>
            <td><input class="input" :value="b.url" placeholder="https://" @change="save(b, { url: ($event.target as HTMLInputElement).value.trim() })" /></td>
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
.feed { margin-bottom: 12px; }
.feed h3 { font-size: var(--fs-sm); margin: 12px 0 6px; }
.feed h2 { display: flex; gap: 8px; align-items: center; font-size: var(--fs-md); margin: 0 0 10px; }
.stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; margin-bottom: 8px; }
.stats div { display: flex; flex-direction: column; }
.stats b { font-size: var(--fs-lg); }
.stats span { color: var(--muted); font-size: var(--fs-xs); }
.input { min-width: 140px; }
td { vertical-align: middle; }
</style>
