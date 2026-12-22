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

type Mode = 'banker' | 'arb' | 'value' | 'asian';
interface Book {
  id: string; name: string; tier: number; role: 'betting' | 'reference'; url: string; licenseStatus: string;
  enabled: boolean; stakeOverrideKes: number | null; canOdds: boolean; agentCanBet: boolean; warning: string | null;
  login: 'in' | 'out' | 'offline' | 'unknown' | null; loginCheckedAt: number | null; loginRequested: boolean;
  balanceKes: number | null; balanceAt: number | null;
}
interface Staking { method: 'fixed' | 'kelly'; kellyFraction: number; bankrollKes: number; maxStakePct: number; minStakeKes: number; fitBalances: boolean; useLearning: boolean }
interface Segment { kind: 'league' | 'market' | 'odds' | 'book'; name: string; bets: number; profit: number; roiPct: number; avgClvPct: number | null; verdict: 'boost' | 'normal' | 'avoid' | 'few' }
interface LearnProfile { createdAt: number; books: string[]; matches: number; bets: number; overall: { roiPct: number; avgClvPct: number | null }; segments: Segment[]; suggestedMinEvPct: number | null }
interface Settings {
  staking: Staking;
  session: { keepAlive: boolean; everyMinutes: number; alert: boolean };
  mode: Mode; dryRun: boolean; defaultStakeKes: number; maxBetsPerBatch: number; maxConsecutiveErrors: number;
  tax: { whtRate: number; exciseRate: number };
  strategies: {
    banker: { minImpliedProb: number; minOdds: number; maxOdds: number };
    arb: { minEdgePct: number; totalStakeKes: number; applyTax: boolean };
    value: { referenceMode: 'primary' | 'consensus' | 'fallback'; minEvPct: number; fallbackExtraEvPct: number; applyTax: boolean };
    asian: { minEvPct: number; modelExtraEvPct: number; tolerancePct: number; maxLine: number; totals: boolean; applyTax: boolean; lines: 'all' | 'protection'; heavyFavouriteOdds: number };
  };
  surebets: {
    minEdgePct: number; maxEdgePct: number; scope: 'all' | 'mine'; maxLegAgeS: number; totalStakeKes: number; countTax: boolean; marketTypes: string[];
    auto: { enabled: boolean; minEdgePct: number; maxPerHour: number; maxStakePerDayKes: number };
  };
  filters: { sports: string[]; excludePattern: string; minMinutesToKickoff: number; maxHoursToKickoff: number };
}
interface Via { marketType: string; outcome: string }
interface SureLeg { outcome: string; bookId: string; odds: number; effectiveOdds: number; stakeKes: number; ageS: number | null; via?: Via }
interface Surebet {
  key: string; home: string; away: string; league: string; startTime: string; marketType: string; period: string; line: number; ways: number; sport?: string;
  edgePct: number; taxedEdgePct: number; totalStakeKes: number; guaranteedReturnKes: number; profitKes: number;
  legs: SureLeg[]; canBet: boolean; problems: string[]; bookNames: Record<string, string>; fittedTo?: number | null;
}
interface SureList {
  feed: { running: boolean; oddspapi: boolean; theOddsApi: boolean; fixtures: number; bookmakers: number; avgAgeS: number | null; avgRefreshS: number | null; lastUpdateAt: number | null; requestsPerMinute: number };
  total: number; canBet: number; surebets: Surebet[]; generatedAt: number;
}
interface Agent { id: number; name: string; capabilities: { odds?: string[]; bets?: string[]; version?: string }; lastSeen: number | null }
interface BotData {
  enabled: boolean; settings: Settings; books: Book[]; agents: Agent[];
  telegram: { available: boolean; linked: boolean; username: string | null }; server: { oddspapi: boolean; tournaments: number };
  tokens: Tokens;
}
interface Tokens { enabled: boolean; balance: number; perBet: number; packs: { kes: number; tokens: number }[]; history: { delta: number; kind: string; note: string; at: number }[] }
interface Pick { pickId: string; home: string; away: string; league: string; startTime: string; sport?: string; marketType: string; line: number; outcome: string; bookId: string; odds: number; impliedProb: number; evPct?: number; fairOdds?: number; references?: string[]; via?: Via; note?: string }
interface Arb { arbId: string; home: string; away: string; startTime: string; sport?: string; marketType: string; line: number; edgePct: number; totalStakeKes: number; guaranteedReturnKes: number; legs: { outcome: string; bookId: string; odds: number; stakeKes: number; via?: Via }[] }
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
  { id: 'surebets', label: 'Surebets', icon: 'bolt' },
  { id: 'books', label: 'Bookmakers', icon: 'layers' },
  { id: 'scan', label: 'Scan', icon: 'target' },
  { id: 'batches', label: 'Batches', icon: 'history' },
  { id: 'money', label: 'Money', icon: 'wallet' },
  { id: 'predict', label: 'Predictions', icon: 'sparkle' },
  { id: 'lines', label: 'Asian lines', icon: 'shield' },
  { id: 'backtest', label: 'Backtest', icon: 'chart' },
  { id: 'tokens', label: 'Tokens', icon: 'coin' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
] as const;
const tab = computed(() => (TABS.some((x) => x.id === route.query.tab) ? String(route.query.tab) : 'surebets'));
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
const tiers = computed(() => [1, 2, 3, 4].map((tier) => ({ tier, books: betting.value.filter((b) => b.tier === tier) })).filter((g) => g.books.length));
const enabledCount = computed(() => betting.value.filter((b) => b.enabled).length);
const TIER_NAMES: Record<number, string> = { 1: 'Main Kenyan bookmakers', 2: 'More Kenyan bookmakers', 3: 'International, used in Kenya', 4: 'More bookmakers in the odds feed' };
// The feed can add hundreds of bookmakers: that group is folded, with a search.
const showAllFeedBooks = ref(false);
const feedBookQuery = ref('');
const shownBooks = (tier: number, books: Book[]) => {
  if (tier !== 4) return books;
  const q = feedBookQuery.value.trim().toLowerCase();
  const list = q ? books.filter((b) => b.name.toLowerCase().includes(q) || b.id.includes(q)) : [...books].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  return showAllFeedBooks.value || q ? list : list.slice(0, 8);
};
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
const LOGIN: Record<string, [string, string]> = {
  in: ['ok', '🟢 Logged in'], out: ['warn', '🔴 Logged out'], offline: ['off', '⚪ Agent offline'], unknown: ['off', '… Login not checked yet'],
};
const loggedOut = computed(() => (data.value?.books ?? []).filter((b) => b.enabled && b.login === 'out'));
async function logIn(b: Book) {
  try {
    const r = await post<{ message: string }>(`/bot/books/${b.id}/login`, {});
    b.loginRequested = true;
    ui.toast(r.message, 'info');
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
const confirm = ref<{ dryRun: boolean; bets: number; taken: number; totalKes: number; method: string; bankroll: { kes: number | null; from: 'setting' | 'balances' | null };
  stakes: { match: string; pick: string; bookId: string; odds: number; stakeKes: number; why: string[] }[]; skipped: { match: string; pick: string; bookId: string; why: string }[] } | null>(null);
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
    if (e instanceof ApiError && e.code === 'NO_TOKENS') { confirm.value = null; setTab('tokens'); }
  } finally {
    going.value = false;
  }
}
// ---- money: balances, the bet journal and calculators ----
interface MSum { bets: number; staked: number; returned: number; profit: number; roiPct: number }
interface JBet { id: number; source: 'bot' | 'manual'; bookId: string; match: string; market: string; pick: string; odds: number; stake: number; placedAt: number; result: string | null; returned: number | null; settledBy: 'auto' | 'user' | null; score: string | null; finalScore: string | null }
interface Money {
  balances: { bookId: string; balanceKes: number; readAt: number; fresh: boolean }[]; totalBalanceKes: number; openStakeKes: number;
  summary: MSum; bot: MSum; manual: MSum; byBook: (MSum & { name: string })[]; byMonth: (MSum & { name: string })[]; bets: JBet[];
}
const money = ref<Money | null>(null);
const RESULT_NAMES: Record<string, string> = { won: 'Won', lost: 'Lost', void: 'Void', half_won: 'Half won', half_lost: 'Half lost', cashout: 'Cashed out' };
const newBet = reactive({ bookId: '', match: '', market: '', pick: '', odds: null as number | null, stake: null as number | null });
const cashouts = reactive<Record<number, number | null>>({});
const journalFilter = ref<'all' | 'open' | 'settled'>('all');
async function loadMoney() { try { money.value = (await get<{ money: Money }>('/bot/money')).money; } catch (e) { ui.toast(msg(e), 'error'); } }
async function addBet() {
  try {
    money.value = (await post<{ money: Money }>('/bot/money/bets', { ...newBet, bookId: newBet.bookId || 'other' })).money;
    Object.assign(newBet, { match: '', market: '', pick: '', odds: null, stake: null });
    ui.toast(t('Bet added'), 'success');
  } catch (e) { ui.toast(msg(e), 'error'); }
}
async function settle(b: JBet, result: string) {
  try {
    const body = result === '' ? { result: null } : result === 'cashout' ? { result, cashoutKes: cashouts[b.id] ?? undefined } : { result };
    money.value = (await put<{ money: Money }>(`/bot/money/bets/${b.id}`, body)).money;
  } catch (e) { ui.toast(msg(e), 'error'); await loadMoney(); }
}
async function removeBet(b: JBet) {
  try { money.value = (await del<{ money: Money }>(`/bot/money/bets/${b.id}`)).money; } catch (e) { ui.toast(msg(e), 'error'); }
}
const journal = computed(() => (money.value?.bets ?? []).filter((b) => journalFilter.value === 'all' || (journalFilter.value === 'open' ? b.result === null : b.result !== null)));
// Calculators.
const conv = reactive({ decimal: 2.5 });
const convOut = computed(() => {
  const d = conv.decimal;
  if (!(d > 1)) return null;
  const f = d - 1;
  let num = Math.round(f * 100); let den = 100;
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
  const k = g(num, den); num /= k; den /= k;
  return { fractional: `${num}/${den}`, american: d >= 2 ? `+${Math.round(f * 100)}` : `${Math.round(-100 / f)}`, impliedPct: (100 / d).toFixed(1) };
});
const split = reactive({ total: 1000, odds: '2.20, 2.15' });
const splitOut = computed(() => {
  const odds = split.odds.split(',').map((x) => Number(x.trim())).filter((x) => x > 1);
  if (odds.length < 2 || !(split.total > 0)) return null;
  const inv = odds.reduce((a, o) => a + 1 / o, 0);
  const stakes = odds.map((o) => Math.round(((split.total * (1 / o)) / inv)));
  const back = Math.min(...odds.map((o, i) => o * stakes[i]!));
  return { stakes, back: Math.round(back), profit: Math.round(back - stakes.reduce((a, b) => a + b, 0)), edgePct: ((1 / inv - 1) * 100).toFixed(2) };
});
const kelly = reactive({ odds: 2.3, chancePct: 48, bankroll: 10000, fraction: 0.25 });
const kellyOut = computed(() => {
  const p = kelly.chancePct / 100; const b = kelly.odds - 1;
  if (!(b > 0) || !(p > 0 && p < 1)) return null;
  const full = (b * p - (1 - p)) / b;
  return { evPct: ((kelly.odds * p - 1) * 100).toFixed(1), fullPct: (full * 100).toFixed(1), stake: Math.max(0, Math.round(kelly.bankroll * full * kelly.fraction)) };
});

// ---- backtest: the value rule replayed on past matches (free) ----
interface Grp { name: string; bets: number; staked: number; profit: number; wins: number; roiPct: number }
interface BtData { matches: number; ready: number; from: number | null; to: number | null; leagues: { name: string; matches: number }[]; books: { id: string; matches: number }[] }
interface BtResult {
  matches: number;
  summary: { bets: number; staked: number; profit: number; wins: number; roiPct: number; avgOdds: number; avgEvPct: number; avgClvPct: number | null; beatClosingPct: number | null; maxDropKes: number; longestLosingRun: number; endBankrollKes: number | null };
  halves: Grp[]; curve: { at: number; profit: number }[]; byBook: Grp[]; byLeague: Grp[]; byMarket: Grp[]; byEv: Grp[];
  surebets: { count: number; avgEdgePct: number; examples: { match: string; market: string; edgePct: number; legs: { outcome: string; book: string; odds: number }[] }[] };
  books: { avgSpreadPct: number; each: { id: string; quotes: number; bestPricePct: number; payoutVsFairPct: number }[] };
  accuracy: { outcomes: number; brierReference: number | null; brierBookmakers: number | null; buckets: { from: number; n: number; predictedPct: number; actualPct: number }[] };
  bets: { at: number; match: string; market: string; outcome: string; book: string; odds: number; fair: number; evPct: number; clvPct: number | null; stake: number; result: string; profit: number }[];
}
const bt = ref<BtData | null>(null);
const btRes = ref<BtResult | null>(null);
const btBusy = ref(false);
const btForm = reactive({ books: [] as string[], leagues: [] as string[], markets: ['1x2', 'totals', 'btts'], reference: 'pinnacle', hoursBefore: 2, minEvPct: 3, maxOdds: 6, staking: 'flat', stakeKes: 100, bankrollKes: 10000, kellyFraction: 0.25, from: '', to: '' });
const learned = ref<LearnProfile | null>(null);
const learning = ref(false);
const KIND_NAMES: Record<Segment['kind'], string> = { league: 'League', market: 'Market', odds: 'Odds', book: 'Bookmaker' };
const VERDICT_NAMES: Record<Segment['verdict'], string> = { boost: 'Stake ×1.5', avoid: 'Leave out', normal: 'Normal', few: 'Too few bets' };
async function learnNow() {
  learning.value = true;
  try {
    learned.value = (await post<{ profile: LearnProfile }>('/bot/learn')).profile;
    ui.toast(t('Learned from {n} past bets', { n: learned.value.bets.toLocaleString() }), 'success');
  } catch (e) { ui.toast(msg(e), 'error'); } finally { learning.value = false; }
}
async function useLearning(on: boolean) {
  if (await saveSettings({ staking: { useLearning: on } })) ui.toast(on ? t('Stakes now follow what the backtest learned') : t('Stakes no longer follow the backtest'), 'success');
}
async function useSuggestedEv(v: number) {
  if (await saveSettings({ strategies: { value: { minEvPct: v } } })) { form.minEv = v; ui.toast(t('Minimum EV set to {v}%', { v }), 'success'); }
}
async function loadBacktest() {
  try {
    learned.value = (await get<{ profile: LearnProfile | null }>('/bot/learn')).profile;
    bt.value = (await get<{ data: BtData }>('/bot/backtest')).data;
    if (!btForm.books.length) btForm.books = bt.value.books.map((b) => b.id).filter((id) => id !== 'pinnacle' && id !== 'bet365');
  } catch (e) { ui.toast(msg(e), 'error'); }
}
async function runBt() {
  btBusy.value = true;
  try {
    const { from, to, ...rest } = btForm;
    btRes.value = (await post<{ result: BtResult }>('/bot/backtest/run', { ...rest, ...(from ? { from } : {}), ...(to ? { to } : {}) })).result;
  } catch (e) { ui.toast(msg(e), 'error'); } finally { btBusy.value = false; }
}
const curveRange = computed(() => { const ys = (btRes.value?.curve ?? []).map((p) => p.profit); const lo = Math.min(0, ...ys); const hi = Math.max(0, ...ys); return { lo, span: hi - lo || 1 }; });
const curvePath = computed(() => {
  const c = btRes.value?.curve ?? [];
  if (c.length < 2) return '';
  const { lo, span } = curveRange.value;
  return c.map((p, i) => `${i ? 'L' : 'M'}${((i / (c.length - 1)) * 300).toFixed(1)},${(100 - ((p.profit - lo) / span) * 100).toFixed(1)}`).join(' ');
});
const zeroY = computed(() => 100 - ((0 - curveRange.value.lo) / curveRange.value.span) * 100);
const day = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const kes = (n: number) => `${n < 0 ? '−' : ''}KES ${Math.abs(n).toLocaleString()}`;
const MARKET_NAMES: Record<string, string> = { '1x2': 'Match result', totals: 'Over/under', btts: 'Both teams to score' };
const OUTCOME_NAMES: Record<string, string> = { '1': 'Home', x: 'Draw', '2': 'Away', over: 'Over', under: 'Under', yes: 'Yes', no: 'No' };
const marketLabel = (mk: string) => { const [type, , line] = mk.split('|'); return `${t(MARKET_NAMES[type!] ?? type!)}${type === 'totals' ? ` ${line}` : ''}`; };
const GROUPS = [['By bookmaker', 'byBook'], ['By market', 'byMarket'], ['By EV', 'byEv'], ['By league', 'byLeague']] as const;
const groupName = (kind: string, name: string) => (kind === 'byBook' ? bookName(name) : kind === 'byMarket' ? t(MARKET_NAMES[name] ?? name) : name);

// ---- predictions: chances for upcoming matches ----
interface Prediction { key: string; league: string; home: string; away: string; startTime: string;
  markets: { type: string; line: number; likely: string; value: string[]; picks: { outcome: string; chancePct: number; fairOdds: number; best: { book: string; odds: number } | null; evPct: number | null }[] }[] }
const preds = ref<{ learnedFrom: number; predictions: Prediction[] } | null>(null);
const predValueOnly = ref(false);
async function loadPredictions() {
  try { preds.value = await get('/bot/predictions'); } catch (e) { ui.toast(msg(e), 'error'); }
}
const shownPreds = computed(() => (preds.value?.predictions ?? []).filter((p) => !predValueOnly.value || p.markets.some((m) => m.value.length)));

// ---- Asian lines: every protection line of a match, what it pays per result, and the line that suits it ----
interface LineRow { line: number; note: string; best: { bookId: string; odds: number; via?: Via } | null; fairOdds: number | null; evPct: number | null; fromModel: boolean; pays: number[] | null }
interface MatchLines {
  key: string; league: string; home: string; away: string; startTime: string; chances: number[]; winOdds: { home: number; away: number };
  shape: 'heavy' | 'even' | 'clear'; sides: { side: 'home' | 'away'; team: string; favourite: boolean; lines: LineRow[]; suggested: number | null; why: string }[];
}
const lines = ref<{ matches: MatchLines[]; heavyFavouriteOdds: number; books: string[] } | null>(null);
const linesValueOnly = ref(false);
async function loadLines() {
  try { lines.value = await get('/bot/asian/lines'); } catch (e) { ui.toast(msg(e), 'error'); }
}
const SHAPE_NAMES: Record<string, string> = { heavy: 'Heavy favourite', even: 'Evenly matched', clear: 'Clear favourite' };
const AH_RESULTS = ['Win by 2+', 'Win by 1', 'Draw', 'Lose by 1', 'Lose by 2+'];
const signed = (l: number) => (l > 0 ? `+${l}` : l === 0 ? '0' : `${l}`);
const minAsianEv = computed(() => data.value?.settings.strategies.asian.minEvPct ?? 3);
const isValue = (r: LineRow) => r.evPct !== null && r.evPct >= minAsianEv.value + (r.fromModel ? data.value?.settings.strategies.asian.modelExtraEvPct ?? 2 : 0);
const shownLines = computed(() => (lines.value?.matches ?? []).filter((m) => !linesValueOnly.value || m.sides.some((s) => s.lines.some(isValue))));
/** "returns 1.95" / "stake back" / "half back" / "loses", for one stake. */
const payText = (x: number) => (x === 0 ? t('loses') : x === 1 ? t('stake back') : x === 0.5 ? t('half back') : `×${x.toFixed(2)}`);

// ---- tokens: real bets cost tokens, bought in packs from the wallet ----
const buying = ref<number | null>(null);
const tokens = computed(() => data.value?.tokens ?? null);
const lowTokens = computed(() => !!tokens.value?.enabled && !data.value?.settings.dryRun && tokens.value.balance < tokens.value.perBet * 2);
async function buyPack(i: number) {
  buying.value = i;
  try {
    const r = await post<{ tokens: Tokens }>('/bot/tokens/buy', { pack: i });
    if (data.value) data.value.tokens = r.tokens;
    ui.toast(t('Tokens added'), 'success');
  } catch (e) {
    ui.toast(msg(e), 'error');
  } finally {
    buying.value = null;
  }
}
const KIND_LABEL: Record<string, string> = { purchase: 'Bought', hold: 'Bets started', refund: 'Back: bets not placed', grant: 'Bonus', remove: 'Removed' };

const items = computed(() => (last.value ? (last.value.result.arbs ?? last.value.result.picks ?? []) : []));
const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const bookName = (id: string) => data.value?.books.find((b) => b.id === id)?.name ?? id;
// Basketball: 'fulltime' markets include overtime, 'regular' ones (1X2, plain totals) don't.
const MARKET_SHORT: Record<string, string> = { '1x2': '1X2', totals: 'Over/under', ah: 'Handicap', btts: 'Both teams to score', dnb: 'Draw no bet', ml: 'Winner (with overtime)', dc: 'Double chance' };
// Tennis: handicaps and totals are in games, and the winner has no overtime.
const TENNIS_SHORT: Record<string, string> = { ml: 'Winner', ah: 'Game handicap', sh: 'Set handicap', totals: 'Total games' };
const market = (x: { marketType: string; line: number; period?: string; sport?: string }) =>
  `${t((x.sport === 'tennis' ? TENNIS_SHORT[x.marketType] : undefined) ?? MARKET_SHORT[x.marketType] ?? x.marketType.toUpperCase())}${x.line ? ` ${(x.marketType === 'ah' || x.marketType === 'sh') && x.line > 0 ? '+' : ''}${x.line}` : ''}`
  + (x.period === 'regular' ? ` ${t('(no overtime)')}` : x.period && x.period !== 'fulltime' ? ` (${x.period})` : '');
const SPORT_ICONS: Record<string, string> = { basketball: '🏀 ', tennis: '🎾 ' };
/** A surebet leg bet on an equivalent market: e.g. "bet as 1X2: Arsenal". */
const viaName = (x: { home: string; away: string }, v: Via) =>
  t('bet as {m}: {o}', { m: t(MARKET_SHORT[v.marketType] ?? v.marketType.toUpperCase()), o: ({ '1': x.home, '2': x.away, '1x': t('{t} or draw', { t: x.home }), x2: t('draw or {t}', { t: x.away }), '12': t('either team') } as Record<string, string>)[v.outcome] ?? v.outcome });
const sportIcon = (x: { home: string; sport?: string }) => SPORT_ICONS[x.sport ?? ''] ?? '';
const SPORT_NAMES: Record<string, string> = { football: 'Football', basketball: 'Basketball', tennis: 'Tennis' };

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
function loadTab(v: string) {
  if (v === 'batches') void loadBatches();
  if (v === 'backtest') void loadBacktest();
  if (v === 'money') void loadMoney();
  if (v === 'predict') void loadPredictions();
  if (v === 'lines') void loadLines();
  if (v === 'surebets') void loadSure();
}
watch(tab, loadTab);
// The tab the page opened on loads once everything below is set up (not during setup, where it ran too early).
onMounted(() => loadTab(tab.value));

// ---- live surebets ----
const sure = ref<SureList | null>(null);
const sureError = ref('');
const onlyBettable = ref(false);
const paused = ref(false);
const picked = ref<Set<string>>(new Set());
const betting2 = ref(false);
let sureBusy = false;
async function loadSure() {
  if (sureBusy) return;
  sureBusy = true;
  try {
    sure.value = await get<SureList>('/bot/surebets?limit=300');
    sureError.value = '';
    const keys = new Set(sure.value.surebets.filter((x) => x.canBet).map((x) => x.key));
    picked.value = new Set([...picked.value].filter((k) => keys.has(k)));
  } catch (e) {
    sureError.value = msg(e);
  } finally {
    sureBusy = false;
  }
}
// Tax is 0 unless the user sets it: then nothing about tax is shown.
const hasTax = computed(() => !!data.value && (data.value.settings.tax.whtRate > 0 || data.value.settings.tax.exciseRate > 0));
const shownSure = computed(() => (sure.value?.surebets ?? []).filter((x) => !onlyBettable.value || x.canBet));
const pickedTotal = computed(() => (sure.value?.surebets ?? []).filter((x) => picked.value.has(x.key)).reduce((t, x) => t + x.totalStakeKes, 0));
function togglePick(x: Surebet) {
  const next = new Set(picked.value);
  if (next.has(x.key)) next.delete(x.key); else next.add(x.key);
  picked.value = next;
}
const pickAll = () => { picked.value = new Set(shownSure.value.filter((x) => x.canBet).map((x) => x.key).slice(0, 50)); };
async function betPicked() {
  if (!data.value || !picked.value.size) return;
  const dry = data.value.settings.dryRun;
  const text = dry
    ? t('Dry run: check {n} surebets (KES {kes}) without betting?', { n: picked.value.size, kes: pickedTotal.value })
    : t('Send {n} surebets (KES {kes} in total) to your agent to bet now, at the current prices?', { n: picked.value.size, kes: pickedTotal.value });
  if (!window.confirm(text)) return;
  betting2.value = true;
  try {
    const r = await post<{ batchId: number; taken: number; gone: number }>('/bot/surebets/bet', { keys: [...picked.value].slice(0, 50), confirm: true });
    ui.toast(r.gone ? t('Batch #{id} started. {n} had already gone.', { id: r.batchId, n: r.gone }) : t('Batch #{id} started', { id: r.batchId }), 'success');
    picked.value = new Set();
    setTab('batches');
  } catch (e) {
    ui.toast(msg(e), 'error');
    void loadSure();
  } finally {
    betting2.value = false;
  }
}
const sureForm = reactive({ scope: 'all' as 'all' | 'mine', minEdge: 0.2, maxEdge: 15, maxAge: 120, stake: 1000, countTax: true,
  autoOn: false, autoEdge: 1, autoPerHour: 10, autoPerDay: 10000 });
watch(data, (d) => {
  const x = d?.settings.surebets;
  if (!x) return;
  Object.assign(sureForm, { scope: x.scope, minEdge: x.minEdgePct, maxEdge: x.maxEdgePct, maxAge: x.maxLegAgeS, stake: x.totalStakeKes, countTax: x.countTax,
    autoOn: x.auto.enabled, autoEdge: x.auto.minEdgePct, autoPerHour: x.auto.maxPerHour, autoPerDay: x.auto.maxStakePerDayKes });
});
async function saveSure(extra: Record<string, unknown> = {}) {
  const ok = await saveSettings({ surebets: { scope: sureForm.scope, minEdgePct: sureForm.minEdge, maxEdgePct: sureForm.maxEdge, maxLegAgeS: sureForm.maxAge,
    totalStakeKes: sureForm.stake, countTax: sureForm.countTax,
    auto: { enabled: sureForm.autoOn, minEdgePct: sureForm.autoEdge, maxPerHour: sureForm.autoPerHour, maxStakePerDayKes: sureForm.autoPerDay }, ...extra } });
  if (ok) void loadSure();
  return ok;
}
async function setScope(v: 'all' | 'mine') { sureForm.scope = v; await saveSure(); }
async function setAuto(on: boolean) {
  if (on) {
    const dry = data.value?.settings.dryRun;
    const text = dry
      ? t('Turn on auto-bet? In dry run it only records each new surebet; nothing is sent.')
      : t('Turn on auto-bet? New surebets at or above {edge}% will be sent to your agent and bet with your own accounts, up to {n} an hour and KES {kes} a day.', { edge: sureForm.autoEdge, n: sureForm.autoPerHour, kes: sureForm.autoPerDay });
    if (!window.confirm(text)) { sureForm.autoOn = false; return; }
  }
  sureForm.autoOn = on;
  if (await saveSure()) ui.toast(on ? t('Auto-bet is on') : t('Auto-bet is off'), 'success');
}
const age = (s: number | null) => (s === null ? '–' : s < 60 ? `${s}s` : `${Math.round(s / 60)}m`);
const outcomeName = (x: Surebet, o: string) => ({ '1': x.home, x: t('Draw'), '2': x.away, home: x.home, away: x.away, over: t('Over'), under: t('Under'), yes: t('Yes'), no: t('No') } as Record<string, string>)[o] ?? o;

// ---- settings ----
const form = reactive({ defaultStakeKes: 50, maxBetsPerBatch: 10, maxConsecutiveErrors: 3, whtPct: 20, excisePct: 0,
  bankerProb: 75, bankerMin: 1.15, bankerMax: 1.33, arbEdge: 1, arbStake: 1000, arbTax: true,
  refMode: 'fallback' as Settings['strategies']['value']['referenceMode'], minEv: 3, fallbackExtra: 2, valueTax: true,
  ahMinEv: 3, ahModelExtra: 2, ahTolerance: 2, ahMaxLine: 2.5, ahTotals: true, ahTax: true, ahLines: 'all' as 'all' | 'protection', ahHeavy: 1.35,
  keepAlive: true, keepEvery: 10, loginAlert: true,
  stMethod: 'fixed' as Staking['method'], stFraction: 25, stBankroll: 0, stMaxPct: 5, stMin: 10, stFit: true, sports: ['football', 'basketball'] as string[] });
watch(data, (d) => {
  if (!d) return;
  const s = d.settings;
  Object.assign(form, { defaultStakeKes: s.defaultStakeKes, maxBetsPerBatch: s.maxBetsPerBatch, maxConsecutiveErrors: s.maxConsecutiveErrors,
    whtPct: Math.round(s.tax.whtRate * 100), excisePct: Math.round(s.tax.exciseRate * 1000) / 10,
    bankerProb: Math.round(s.strategies.banker.minImpliedProb * 100), bankerMin: s.strategies.banker.minOdds, bankerMax: s.strategies.banker.maxOdds,
    arbEdge: s.strategies.arb.minEdgePct, arbStake: s.strategies.arb.totalStakeKes, arbTax: s.strategies.arb.applyTax,
    refMode: s.strategies.value.referenceMode, minEv: s.strategies.value.minEvPct, fallbackExtra: s.strategies.value.fallbackExtraEvPct, valueTax: s.strategies.value.applyTax,
    ahMinEv: s.strategies.asian.minEvPct, ahModelExtra: s.strategies.asian.modelExtraEvPct, ahTolerance: s.strategies.asian.tolerancePct, ahMaxLine: s.strategies.asian.maxLine,
    ahTotals: s.strategies.asian.totals, ahTax: s.strategies.asian.applyTax, ahLines: s.strategies.asian.lines, ahHeavy: s.strategies.asian.heavyFavouriteOdds,
    keepAlive: s.session.keepAlive, keepEvery: s.session.everyMinutes, loginAlert: s.session.alert,
    stMethod: s.staking.method, stFraction: Math.round(s.staking.kellyFraction * 100), stBankroll: s.staking.bankrollKes, stMaxPct: s.staking.maxStakePct, stMin: s.staking.minStakeKes, stFit: s.staking.fitBalances, sports: [...s.filters.sports] });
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
      asian: { minEvPct: form.ahMinEv, modelExtraEvPct: form.ahModelExtra, tolerancePct: form.ahTolerance, maxLine: form.ahMaxLine, totals: form.ahTotals, applyTax: form.ahTax, lines: form.ahLines, heavyFavouriteOdds: form.ahHeavy },
    },
    session: { keepAlive: form.keepAlive, everyMinutes: form.keepEvery, alert: form.loginAlert },
    staking: { method: form.stMethod, kellyFraction: form.stFraction / 100, bankrollKes: form.stBankroll || 0, maxStakePct: form.stMaxPct, minStakeKes: form.stMin, fitBalances: form.stFit },
    filters: { sports: form.sports },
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
    // While a login window is open, or someone is logged out, keep the bookmakers' login status current.
    if (document.visibilityState === 'visible' && (data.value?.books.some((b) => b.loginRequested) || loggedOut.value.length)) void load();
  }, 5000);
  sureTimer = setInterval(() => {
    if (tab.value === 'surebets' && !paused.value && document.visibilityState === 'visible') void loadSure();
  }, 3000);
});
let sureTimer: ReturnType<typeof setInterval> | null = null;
onBeforeUnmount(() => { if (timer) clearInterval(timer); if (sureTimer) clearInterval(sureTimer); });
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
      <div v-for="b in loggedOut" :key="'lo' + b.id" class="alert alert-warn small login-alert">
        <span>{{ b.loginRequested ? $t('Log in to {name} in the window that opened on your agent\'s computer.', { name: b.name })
          : $t('Logged out of {name}: bets there are paused.', { name: b.name }) }}</span>
        <button v-if="!b.loginRequested" class="btn btn-sm btn-gold" @click="logIn(b)">{{ $t('Log in') }}</button>
      </div>
      <div class="status card card-pad">
        <span class="chip" :class="data.settings.dryRun ? 'dry' : 'live'">{{ data.settings.dryRun ? $t('🧪 Dry run') : $t('🚀 Live') }}</span>
        <span>{{ $t('Mode') }}: <b>{{ data.settings.mode }}</b></span>
        <span>{{ $t('{n} bookmakers on', { n: enabledCount }) }}</span>
        <span>{{ data.agents.length ? $t('Agent seen {when}', { when: ago(data.agents.map((a) => a.lastSeen ?? 0).reduce((x, y) => Math.max(x, y), 0) || null) }) : $t('No agent yet') }}</span>
        <span v-if="data.telegram.linked"><AppIcon name="chat" :size="14" /> {{ $t('Telegram linked') }}</span>
      </div>

      <div v-if="lowTokens" class="token-low card card-pad">
        <AppIcon name="coin" :size="18" />
        <span>{{ tokens!.balance < tokens!.perBet ? $t('You are out of Bet Bot tokens: live bets and auto-bet are paused.') : $t('You are running low on Bet Bot tokens.') }}</span>
        <button class="btn btn-sm btn-primary" @click="setTab('tokens')">{{ $t('Buy tokens') }}</button>
      </div>
      <nav class="tabs" role="tablist">
        <button v-for="x in TABS" :key="x.id" role="tab" :aria-selected="tab === x.id" :class="{ on: tab === x.id }" @click="setTab(x.id)">
          <AppIcon :name="x.icon" :size="16" /> {{ $t(x.label) }}
        </button>
      </nav>

      <!-- Live surebets -->
      <section v-if="tab === 'surebets'" class="sure">
        <div v-if="sureError" class="alert alert-error">{{ sureError }}</div>
        <template v-else-if="!sure"><SkeletonBlock :height="56" /><SkeletonBlock :height="320" /></template>
        <template v-else>
          <div class="card card-pad feed">
            <span class="live-dot" :class="{ on: sure.feed.running && !paused }" aria-hidden="true" />
            <span><b>{{ sure.feed.bookmakers }}</b> {{ $t('bookmakers') }}</span>
            <span><b>{{ sure.feed.fixtures }}</b> {{ $t('matches') }}</span>
            <span>{{ $t('Prices on average') }} <b>{{ sure.feed.avgAgeS ?? '–' }}s</b> {{ $t('old') }}</span>
            <span v-if="sure.feed.avgRefreshS !== null">{{ $t('Each match refreshed every') }} <b>~{{ sure.feed.avgRefreshS }}s</b></span>
            <span class="muted small">{{ $t('Updated {when}', { when: new Date(sure.generatedAt).toLocaleTimeString() }) }}</span>
            <button class="btn btn-sm btn-ghost" @click="paused = !paused">{{ paused ? $t('▶ Resume') : $t('⏸ Pause') }}</button>
          </div>
          <div v-if="!sure.feed.oddspapi && !sure.feed.theOddsApi" class="alert alert-warn small">{{ $t('This server has no odds provider key (OddsPapi or The Odds API), so surebets only use the admin JSON feeds and your own agent\'s odds.') }}</div>

          <div class="card card-pad controls">
            <div class="seg" role="radiogroup" :aria-label="$t('Bookmakers')">
              <button role="radio" :aria-checked="sureForm.scope === 'all'" :class="{ on: sureForm.scope === 'all' }" @click="setScope('all')">{{ $t('All bookmakers') }}</button>
              <button role="radio" :aria-checked="sureForm.scope === 'mine'" :class="{ on: sureForm.scope === 'mine' }" @click="setScope('mine')">{{ $t('My bookmakers') }}</button>
            </div>
            <label>{{ $t('Edge from %') }}<input v-model.number="sureForm.minEdge" class="input" type="number" min="0" max="50" step="0.1" @change="saveSure()" /></label>
            <label>{{ $t('to %') }}<input v-model.number="sureForm.maxEdge" class="input" type="number" min="0.1" max="100" step="0.5" @change="saveSure()" /></label>
            <label>{{ $t('Total stake (KES)') }}<input v-model.number="sureForm.stake" class="input" type="number" min="20" step="50" @change="saveSure()" /></label>
            <label>{{ $t('Prices at most (s) old') }}<input v-model.number="sureForm.maxAge" class="input" type="number" min="5" max="3600" @change="saveSure()" /></label>
            <label v-if="hasTax" class="check"><input v-model="sureForm.countTax" type="checkbox" @change="saveSure()" /> {{ $t('Split stakes after tax') }}</label>
            <label class="check"><input v-model="onlyBettable" type="checkbox" /> {{ $t('Only ones I can bet') }}</label>
          </div>

          <div class="card card-pad auto" :class="{ on: sureForm.autoOn }">
            <div class="row">
              <div><b>{{ $t('Auto-bet') }}</b>
                <div class="muted small">{{ $t('Bets each new surebet by itself when every leg is at a bookmaker you turned on and your agent can bet there. One batch at a time, each match and market once.') }}</div></div>
              <label class="switch" :aria-label="$t('Auto-bet')"><input type="checkbox" :checked="sureForm.autoOn" @change="setAuto(($event.target as HTMLInputElement).checked)" /><span /></label>
            </div>
            <div class="grid">
              <label>{{ $t('Only at edge from %') }}<input v-model.number="sureForm.autoEdge" class="input" type="number" min="0" max="50" step="0.1" @change="saveSure()" /></label>
              <label>{{ $t('At most per hour') }}<input v-model.number="sureForm.autoPerHour" class="input" type="number" min="1" max="120" @change="saveSure()" /></label>
              <label>{{ $t('At most KES per day') }}<input v-model.number="sureForm.autoPerDay" class="input" type="number" min="0" step="500" @change="saveSure()" /></label>
            </div>
            <p class="muted small"><template v-if="hasTax">{{ sureForm.countTax ? $t('The edge is counted after your tax.') : $t('The edge is counted before your tax, which can turn it into a loss.') }}</template> {{ data.settings.dryRun ? $t('Dry run is on: nothing is sent.') : '' }}</p>
          </div>

          <div class="row listhead">
            <b>{{ $t('{n} surebets', { n: sure.total }) }}<span class="muted small"> · {{ $t('{n} you can bet', { n: sure.canBet }) }}</span></b>
            <div class="row">
              <button class="btn btn-sm btn-ghost" :disabled="!shownSure.some((x) => x.canBet)" @click="pickAll">{{ $t('Pick all I can bet') }}</button>
              <button class="btn btn-primary" :disabled="!picked.size || betting2" @click="betPicked">
                {{ picked.size ? $t('Bet {n} selected · KES {kes}', { n: picked.size, kes: pickedTotal }) : $t('Bet selected') }}</button>
            </div>
          </div>
          <p v-if="!shownSure.length" class="muted">{{ $t('No surebets right now. The list updates every 3 seconds.') }}</p>
          <div class="surelist">
            <div v-for="x in shownSure" :key="x.key" class="sb card" :class="{ picked: picked.has(x.key), blocked: !x.canBet }">
              <label class="pick" :title="x.canBet ? $t('Pick') : x.problems.join('\n')">
                <input type="checkbox" :disabled="!x.canBet" :checked="picked.has(x.key)" @change="togglePick(x)" :aria-label="$t('Pick {m}', { m: `${x.home} v ${x.away}` })" />
              </label>
              <div class="match">
                <div><b>{{ sportIcon(x) }}{{ x.home }} v {{ x.away }}</b></div>
                <div class="muted small">{{ when(x.startTime) }} · {{ x.league }} · {{ market(x) }}</div>
              </div>
              <div class="legs small">
                <div v-for="l in x.legs" :key="l.outcome" class="leg">
                  <span class="o">{{ outcomeName(x, l.outcome) }}<span v-if="l.via" class="muted"> · {{ viaName(x, l.via) }}</span></span>
                  <b class="num">{{ l.odds }}</b>
                  <span class="bk">{{ x.bookNames[l.bookId] ?? l.bookId }}</span>
                  <span class="num">KES {{ l.stakeKes }}</span>
                  <span class="muted">{{ age(l.ageS) }}</span>
                </div>
              </div>
              <div class="edge">
                <b class="num">{{ x.edgePct }}%</b>
                <span v-if="hasTax" class="muted small">{{ $t('after tax {p}%', { p: x.taxedEdgePct }) }}</span>
                <span class="small" :class="x.profitKes >= 0 ? 'pos' : 'neg'">{{ x.profitKes >= 0 ? '+' : '' }}KES {{ x.profitKes }}</span>
              </div>
              <div v-if="x.problems.length" class="problems muted small">{{ x.problems.join(' · ') }}</div>
              <div v-else-if="x.fittedTo" class="problems muted small">{{ $t('Stake lowered to KES {k} to fit your balances', { k: x.fittedTo.toLocaleString() }) }}</div>
            </div>
          </div>
          <p v-if="sure.total > sure.surebets.length" class="muted small">{{ $t('Showing the best {n}.', { n: sure.surebets.length }) }}</p>
        </template>
      </section>

      <!-- Bookmakers -->
      <section v-else-if="tab === 'books'">
        <p class="muted small">{{ $t('Turn on the bookmakers you have accounts with. Each one needs odds (from the server feed or your agent) and, for real bets, your agent.') }}</p>
        <div v-for="g in tiers" :key="g.tier" class="group">
          <h2>{{ $t(TIER_NAMES[g.tier] ?? '') }}<span v-if="g.tier === 4" class="muted small"> ({{ g.books.length }})</span></h2>
          <div v-if="g.tier === 4" class="row feedbooks">
            <p class="muted small">{{ $t('Found by the live odds feed. Their prices count in surebets; to bet there you need an account and an agent site file.') }}</p>
            <input v-model="feedBookQuery" class="input" :placeholder="$t('Search bookmakers')" />
          </div>
          <div class="books">
            <div v-for="b in shownBooks(g.tier, g.books)" :key="b.id" class="book card" :class="{ on: b.enabled }">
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
                <span v-if="b.balanceKes !== null" class="tag" :title="b.balanceAt ? $t('Read {when}', { when: ago(b.balanceAt) }) : ''">KES {{ Math.floor(b.balanceKes).toLocaleString() }}</span>
                <span v-if="b.login" class="tag" :class="LOGIN[b.login]![0]" :title="b.loginCheckedAt ? $t('Checked {when}', { when: ago(b.loginCheckedAt) }) : ''">{{ $t(LOGIN[b.login]![1]) }}</span>
              </div>
              <div v-if="b.login && b.login !== 'offline'" class="login small">
                <span v-if="b.loginRequested" class="muted">{{ $t('Login window open on your agent\'s computer…') }}</span>
                <button v-else class="btn btn-sm" :class="b.login === 'out' ? 'btn-gold' : 'btn-ghost'" @click="logIn(b)">{{ b.login === 'out' ? $t('Log in') : $t('Open login window') }}</button>
              </div>
              <label v-if="b.enabled" class="stake small">
                {{ $t('Stake KES') }}
                <input class="input" type="number" min="10" step="10" :placeholder="String(data.settings.defaultStakeKes)" :value="b.stakeOverrideKes ?? ''" @change="saveStake(b, ($event.target as HTMLInputElement).value)" />
              </label>
            </div>
          </div>
          <button v-if="g.tier === 4 && g.books.length > 8 && !feedBookQuery" class="btn btn-sm btn-ghost more" @click="showAllFeedBooks = !showAllFeedBooks">
            {{ showAllFeedBooks ? $t('Show fewer') : $t('Show all {n}', { n: g.books.length }) }}</button>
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
            <button v-for="m in (['value', 'asian', 'arb', 'banker'] as const)" :key="m" role="radio" :aria-checked="data.settings.mode === m" :class="{ on: data.settings.mode === m }" @click="setMode(m)">{{ m === 'asian' ? $t('asian handicap') : m }}</button>
          </div>
          <p class="muted small">
            <template v-if="data.settings.mode === 'value'">{{ $t('Prices better than the fair price from Pinnacle (bet365 as a back-up).') }}</template>
            <template v-else-if="data.settings.mode === 'asian'">{{ $t('Handicap and goal lines priced from Pinnacle\'s odds by a goal model, so every line can be judged, quarter lines and pushes included. Football only.') }}</template>
            <template v-else-if="data.settings.mode === 'arb'">{{ $t('Both sides of a two-way market at different bookmakers for a guaranteed return.') }}</template>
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
                <thead v-else><tr><th>{{ $t('Match') }}</th><th>{{ $t('Bet') }}</th><th>{{ $t('Bookmaker') }}</th><th class="r">{{ $t('Odds') }}</th><th class="r">{{ last.mode === 'value' || last.mode === 'asian' ? $t('EV') : $t('Chance') }}</th></tr></thead>
                <tbody v-if="last.result.arbs">
                  <tr v-for="a in last.result.arbs.slice(0, 50)" :key="a.arbId">
                    <td>{{ sportIcon(a) }}{{ a.home }} v {{ a.away }}<div class="muted small">{{ when(a.startTime) }}</div></td>
                    <td>{{ market(a) }}</td>
                    <td><div v-for="l in a.legs" :key="l.outcome" class="small">{{ l.outcome }}<span v-if="l.via" class="muted"> ({{ viaName(a, l.via) }})</span> @ <b class="num">{{ l.odds }}</b> · {{ bookName(l.bookId) }} · KES {{ l.stakeKes }}</div></td>
                    <td class="r num">{{ a.edgePct }}%</td>
                  </tr>
                </tbody>
                <tbody v-else>
                  <tr v-for="p in (last.result.picks ?? []).slice(0, 50)" :key="p.pickId">
                    <td>{{ sportIcon(p) }}{{ p.home }} v {{ p.away }}<div class="muted small">{{ when(p.startTime) }}</div></td>
                    <td>{{ market(p) }} · {{ p.outcome }}<div v-if="p.note || p.via" class="muted small">{{ p.note ? $t(p.note) : '' }}{{ p.note && p.via ? ' · ' : '' }}{{ p.via ? viaName(p, p.via) : '' }}</div></td>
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
                <p class="muted small">{{ confirm.method === 'kelly' ? (confirm.bankroll.kes ? $t('Kelly stakes from a bankroll of KES {k} ({from}).', { k: Math.round(confirm.bankroll.kes).toLocaleString(), from: confirm.bankroll.from === 'balances' ? $t('your bookmaker balances') : $t('your setting') }) : $t('Kelly needs a bankroll: fixed stakes used.')) : confirm.method === 'surebet' ? $t('Surebet stakes split so every result returns the same.') : $t('Fixed stakes.') }}</p>
                <div v-if="confirm.stakes.length" class="tablewrap"><table class="table small">
                  <thead><tr><th>{{ $t('Match') }}</th><th>{{ $t('Bookmaker') }}</th><th class="num">{{ $t('Odds') }}</th><th class="num">{{ $t('Stake') }}</th><th>{{ $t('Why') }}</th></tr></thead>
                  <tbody><tr v-for="(x, i) in confirm.stakes" :key="i"><td>{{ x.match }}</td><td>{{ bookName(x.bookId) }}</td><td class="num">{{ x.odds.toFixed(2) }}</td><td class="num"><b>{{ x.stakeKes.toLocaleString() }}</b></td><td class="muted">{{ x.why.join(' · ') }}</td></tr></tbody>
                </table></div>
                <details v-if="confirm.skipped.length" class="small"><summary>{{ $t('{n} left out', { n: confirm.skipped.length }) }}</summary>
                  <ul><li v-for="(x, i) in confirm.skipped" :key="i">{{ x.match }} ({{ bookName(x.bookId) }}): {{ x.why }}</li></ul>
                </details>
                <div class="row"><button class="btn btn-primary" :disabled="going" @click="goLive">{{ $t('Confirm') }}</button><button class="btn btn-ghost" @click="confirm = null">{{ $t('Cancel') }}</button></div>
              </div>
            </div>
          </div>
        </template>
      </section>

      <!-- Money -->
      <section v-else-if="tab === 'money'" class="bt">
        <template v-if="!money"><SkeletonBlock :height="120" /></template>
        <template v-else>
          <div class="stats">
            <div class="card card-pad"><span class="muted small">{{ $t('At your bookmakers') }}</span><b>{{ kes(money.totalBalanceKes) }}</b><span class="muted small">{{ $t('{n} in open bets', { n: kes(money.openStakeKes) }) }}</span></div>
            <div class="card card-pad"><span class="muted small">{{ $t('Profit') }}</span><b :class="money.summary.profit >= 0 ? 'pos' : 'neg'">{{ kes(money.summary.profit) }}</b><span class="muted small">{{ $t('{n} settled bets', { n: money.summary.bets }) }}</span></div>
            <div class="card card-pad"><span class="muted small">{{ $t('Return') }}</span><b :class="money.summary.roiPct >= 0 ? 'pos' : 'neg'">{{ money.summary.roiPct }}%</b><span class="muted small">{{ $t('on {s} staked', { s: kes(money.summary.staked) }) }}</span></div>
            <div class="card card-pad"><span class="muted small">{{ $t('Bot / by hand') }}</span><b><span :class="money.bot.profit >= 0 ? 'pos' : 'neg'">{{ money.bot.roiPct }}%</span> / <span :class="money.manual.profit >= 0 ? 'pos' : 'neg'">{{ money.manual.roiPct }}%</span></b><span class="muted small">{{ money.bot.bets }} / {{ money.manual.bets }} {{ $t('bets') }}</span></div>
          </div>

          <div class="card card-pad">
            <b class="small">{{ $t('Balances') }}</b>
            <p v-if="!money.balances.length" class="muted small">{{ $t('Your agent reads each account\'s balance when it checks you are logged in (if that bookmaker\'s site file says where the balance is). Bets an account can\'t cover are then skipped instead of failing.') }}</p>
            <div v-for="b in money.balances" :key="b.bookId" class="tk-row small"><span>{{ bookName(b.bookId) }} <span class="muted">· {{ $t('read {when}', { when: ago(b.readAt) }) }}<template v-if="!b.fresh"> ({{ $t('old') }})</template></span></span><b>{{ kes(Math.floor(b.balanceKes)) }}</b></div>
          </div>

          <div v-if="money.byBook.length" class="groups">
            <div class="card card-pad"><b class="small">{{ $t('By bookmaker') }}</b>
              <div v-for="g in money.byBook" :key="g.name" class="tk-row small"><span>{{ bookName(g.name) }} <span class="muted">· {{ g.bets }}</span></span><span :class="g.profit >= 0 ? 'pos' : 'neg'">{{ kes(g.profit) }} · {{ g.roiPct }}%</span></div></div>
            <div class="card card-pad"><b class="small">{{ $t('By month') }}</b>
              <div v-for="g in money.byMonth" :key="g.name" class="tk-row small"><span>{{ g.name }} <span class="muted">· {{ g.bets }}</span></span><span :class="g.profit >= 0 ? 'pos' : 'neg'">{{ kes(g.profit) }} · {{ g.roiPct }}%</span></div></div>
          </div>

          <div class="card card-pad bt-form">
            <b class="small">{{ $t('Add a bet you placed yourself') }}</b>
            <div class="grid">
              <label>{{ $t('Bookmaker') }}<select v-model="newBet.bookId" class="input"><option value="">{{ $t('Other') }}</option><option v-for="b in (data?.books ?? []).filter((x) => x.role === 'betting')" :key="b.id" :value="b.id">{{ b.name }}</option></select></label>
              <label>{{ $t('Match') }}<input v-model="newBet.match" class="input" maxlength="120" placeholder="Gor Mahia v AFC Leopards" /></label>
              <label>{{ $t('Market') }}<input v-model="newBet.market" class="input" maxlength="60" :placeholder="$t('Match result')" /></label>
              <label>{{ $t('Pick') }}<input v-model="newBet.pick" class="input" maxlength="60" :placeholder="$t('Home')" /></label>
              <label>{{ $t('Odds') }}<input v-model.number="newBet.odds" class="input" type="number" min="1.01" step="0.01" /></label>
              <label>{{ $t('Stake (KES)') }}<input v-model.number="newBet.stake" class="input" type="number" min="1" /></label>
            </div>
            <button class="btn btn-sm btn-primary" :disabled="!newBet.match || !newBet.pick || !newBet.odds || !newBet.stake" @click="addBet">{{ $t('Add bet') }}</button>
          </div>

          <div class="card card-pad">
            <div class="pred-head"><b class="small">{{ $t('Bet journal') }}</b>
              <select v-model="journalFilter" class="input jf"><option value="all">{{ $t('All') }}</option><option value="open">{{ $t('Open') }}</option><option value="settled">{{ $t('Settled') }}</option></select></div>
            <p class="muted small">{{ $t('Bets the bot places are added here by themselves, and settled from the final score a few hours after kick-off (full-time match result, over/under, handicap, both teams to score). Mark the others yourself; you can also change an automatic result.') }}</p>
            <p v-if="!journal.length" class="muted small">{{ $t('No bets yet.') }}</p>
            <div v-for="b in journal" :key="b.id" class="jrow">
              <div><b class="small">{{ b.match }}</b><div class="muted small">{{ day(b.placedAt) }} · {{ bookName(b.bookId) }} · {{ b.market.includes('|') ? marketLabel(b.market) : b.market }} {{ $t(OUTCOME_NAMES[b.pick] ?? b.pick) }} @ {{ b.odds }} · KES {{ b.stake.toLocaleString() }}<template v-if="b.source === 'bot'"> · {{ $t('bot') }}</template><template v-if="b.score && b.finalScore"> · {{ $t('90 minutes {s}', { s: b.score }) }} · {{ $t('final {f}', { f: b.finalScore }) }}</template><template v-else-if="b.score"> · {{ $t('final score {s}', { s: b.score }) }}</template><template v-if="b.settledBy === 'auto'"> · <span class="tag">{{ $t('settled automatically') }}</span></template></div></div>
              <div class="jctl">
                <span v-if="b.returned !== null" :class="b.returned - b.stake >= 0 ? 'pos' : 'neg'" class="small">{{ b.returned - b.stake >= 0 ? '+' : '' }}{{ Math.round(b.returned - b.stake).toLocaleString() }}</span>
                <input v-if="b.result === null || b.result === 'cashout'" v-model.number="cashouts[b.id]" class="input num" type="number" min="0" :placeholder="$t('Cash-out KES')" />
                <select class="input" :value="b.result ?? ''" @change="settle(b, ($event.target as HTMLSelectElement).value)">
                  <option value="">{{ $t('Open') }}</option>
                  <option v-for="(name, id) in RESULT_NAMES" :key="id" :value="id">{{ $t(name) }}</option>
                </select>
                <button v-if="b.source === 'manual'" class="btn btn-sm" :title="$t('Delete')" @click="removeBet(b)"><AppIcon name="trash" :size="14" /></button>
              </div>
            </div>
          </div>

          <div class="groups">
            <div class="card card-pad bt-form">
              <b class="small">{{ $t('Odds converter') }}</b>
              <label>{{ $t('Decimal odds') }}<input v-model.number="conv.decimal" class="input" type="number" min="1.01" step="0.01" /></label>
              <div v-if="convOut" class="small">{{ $t('Fractional') }} <b>{{ convOut.fractional }}</b> · {{ $t('American') }} <b>{{ convOut.american }}</b> · {{ $t('Chance') }} <b>{{ convOut.impliedPct }}%</b></div>
            </div>
            <div class="card card-pad bt-form">
              <b class="small">{{ $t('Surebet stakes') }}</b>
              <label>{{ $t('Total stake (KES)') }}<input v-model.number="split.total" class="input" type="number" min="1" /></label>
              <label>{{ $t('Odds of each outcome, comma separated') }}<input v-model="split.odds" class="input" /></label>
              <div v-if="splitOut" class="small">{{ $t('Stakes') }} <b>{{ splitOut.stakes.map((x) => x.toLocaleString()).join(' / ') }}</b> · {{ $t('pays back') }} <b>{{ splitOut.back.toLocaleString() }}</b> · <span :class="splitOut.profit >= 0 ? 'pos' : 'neg'">{{ splitOut.profit >= 0 ? '+' : '' }}{{ splitOut.profit }} ({{ splitOut.edgePct }}%)</span></div>
            </div>
            <div class="card card-pad bt-form">
              <b class="small">{{ $t('Kelly stake') }}</b>
              <div class="grid">
                <label>{{ $t('Odds') }}<input v-model.number="kelly.odds" class="input" type="number" min="1.01" step="0.01" /></label>
                <label>{{ $t('Real chance %') }}<input v-model.number="kelly.chancePct" class="input" type="number" min="1" max="99" /></label>
                <label>{{ $t('Bankroll (KES)') }}<input v-model.number="kelly.bankroll" class="input" type="number" min="1" /></label>
                <label>{{ $t('Kelly fraction') }}<input v-model.number="kelly.fraction" class="input" type="number" min="0.05" max="1" step="0.05" /></label>
              </div>
              <div v-if="kellyOut" class="small">EV <b :class="+kellyOut.evPct >= 0 ? 'pos' : 'neg'">{{ kellyOut.evPct }}%</b> · {{ $t('stake') }} <b>KES {{ kellyOut.stake.toLocaleString() }}</b><template v-if="+kellyOut.fullPct <= 0"> · {{ $t('no edge: don\'t bet') }}</template></div>
            </div>
          </div>
        </template>
      </section>

      <!-- Predictions -->
      <section v-else-if="tab === 'predict'" class="preds">
        <p class="muted small">{{ $t('Chances come from the sharpest bookmaker\'s prices (Pinnacle) with its margin taken out, then corrected by how accurate those chances were on past matches. They are chances, not certainties: a 60% favourite still loses 4 times in 10.') }}
          <template v-if="preds"> {{ preds.learnedFrom ? $t('Corrected using {n} past results.', { n: preds.learnedFrom.toLocaleString() }) : $t('No past results collected yet, so no correction.') }}</template></p>
        <label class="check"><input v-model="predValueOnly" type="checkbox" /> {{ $t('Only matches with value at my bookmakers') }}</label>
        <template v-if="!preds"><SkeletonBlock :height="120" /></template>
        <p v-else-if="!shownPreds.length" class="muted">{{ $t('No upcoming matches with Pinnacle prices right now.') }}</p>
        <div v-for="p in shownPreds" :key="p.key" class="card card-pad pred">
          <div class="pred-head"><b>{{ p.home }} v {{ p.away }}</b><span class="muted small">{{ p.league }} · {{ when(p.startTime) }}</span></div>
          <div v-for="m in p.markets" :key="m.type + m.line" class="pred-mkt">
            <span class="muted small">{{ $t(MARKET_NAMES[m.type] ?? m.type) }}{{ m.type === 'totals' ? ` ${m.line}` : '' }}</span>
            <div class="pred-picks">
              <div v-for="x in m.picks" :key="x.outcome" class="pred-pick" :class="{ likely: x.outcome === m.likely, value: m.value.includes(x.outcome) }">
                <span>{{ $t(OUTCOME_NAMES[x.outcome] ?? x.outcome) }}</span>
                <b>{{ x.chancePct.toFixed(0) }}%</b>
                <span class="muted small">{{ $t('fair') }} {{ x.fairOdds.toFixed(2) }}</span>
                <span v-if="x.best" class="small">{{ bookName(x.best.book) }} {{ x.best.odds.toFixed(2) }}<template v-if="x.evPct !== null"> · <span :class="x.evPct > 0 ? 'pos' : 'neg'">{{ x.evPct > 0 ? '+' : '' }}{{ x.evPct.toFixed(1) }}%</span></template></span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-else-if="tab === 'lines'" class="preds">
        <p class="muted small">{{ $t('Asian handicap lines insure against a draw or a narrow result. 0 is draw no bet (stake back on a draw); +0.25 half-wins on a draw; +0.5 is double chance; −1 refunds a 1-goal win, for favourites too short to back to win. Fair prices come from Pinnacle\'s odds through a goal model; the bot takes draw no bet, double chance or 1X2 prices where they pay more than the handicap.') }}</p>
        <label class="check"><input v-model="linesValueOnly" type="checkbox" /> {{ $t('Only matches with value at my bookmakers') }}</label>
        <template v-if="!lines"><SkeletonBlock :height="120" /></template>
        <p v-else-if="!shownLines.length" class="muted">{{ $t('No upcoming football matches with Pinnacle 1X2 and goal-line prices right now.') }}</p>
        <div v-for="m in shownLines" :key="m.key" class="card card-pad pred">
          <div class="pred-head"><b>{{ m.home }} v {{ m.away }}</b><span class="muted small">{{ m.league }} · {{ when(m.startTime) }} · {{ $t(SHAPE_NAMES[m.shape]!) }} ({{ m.winOdds.home.toFixed(2) }} / {{ m.winOdds.away.toFixed(2) }})</span></div>
          <div class="muted small">{{ $t('Chances for {t}', { t: m.home }) }}: <template v-for="(c, i) in m.chances" :key="i">{{ $t(AH_RESULTS[i]!) }} {{ Math.round(c * 100) }}%{{ i < 4 ? ' · ' : '' }}</template></div>
          <div v-for="sd in m.sides" :key="sd.side" class="ah-side">
            <div class="small"><b>{{ sd.team }}</b>{{ sd.favourite ? ` · ${$t('favourite')}` : '' }} — <span class="muted">{{ $t(sd.why) }}</span>
              <template v-if="sd.suggested !== null"> · {{ $t('suggested') }} <b>{{ signed(sd.suggested) }}</b>
                <span v-if="!sd.lines.some((r) => r.line === sd.suggested && isValue(r))" class="muted"> ({{ $t('no edge at these prices: wait or skip') }})</span></template></div>
            <div class="table-wrap"><table class="table small">
              <thead><tr><th>{{ $t('Line') }}</th><th>{{ $t('Best price') }}</th><th class="r">{{ $t('Fair') }}</th><th class="r">EV</th>
                <th v-for="r in AH_RESULTS" :key="r" class="r">{{ $t(r) }}</th></tr></thead>
              <tbody>
                <tr v-for="r in sd.lines.filter((x) => x.best)" :key="r.line" :class="{ sug: r.line === sd.suggested, val: isValue(r) }">
                  <td><b>{{ signed(r.line) }}</b><div class="muted">{{ $t(r.note) }}</div></td>
                  <td><template v-if="r.best">{{ r.best.odds.toFixed(2) }} · {{ bookName(r.best.bookId) }}<div v-if="r.best.via" class="muted">{{ viaName(m, r.best.via) }}</div></template><span v-else class="muted">—</span></td>
                  <td class="r num">{{ r.fairOdds?.toFixed(2) ?? '—' }}<div v-if="r.fairOdds && r.fromModel" class="muted">{{ $t('model') }}</div></td>
                  <td class="r num"><span v-if="r.evPct !== null" :class="r.evPct > 0 ? 'pos' : 'neg'">{{ r.evPct > 0 ? '+' : '' }}{{ r.evPct.toFixed(1) }}%</span><span v-else class="muted">—</span></td>
                  <td v-for="(x, i) in (r.pays ?? [null, null, null, null, null])" :key="i" class="r num">{{ x === null ? '—' : payText(x) }}</td>
                </tr>
              </tbody>
            </table></div>
          </div>
        </div>
      </section>

      <!-- Backtest -->
      <section v-else-if="tab === 'backtest'" class="bt">
        <template v-if="!bt"><SkeletonBlock :height="120" /></template>
        <p v-else-if="!bt.ready" class="muted">{{ $t('No past matches collected yet. An admin collects them from OddsPapi (Admin → Bet Bot → Backtest data).') }}</p>
        <template v-else>
          <p class="muted small">{{ $t('{n} past matches from {a} to {b}. The bot\'s value rule is replayed at the time you choose before kick-off: Pinnacle\'s prices give the fair chance, and the best price at your bookmakers is a bet when it beats it by your minimum EV. Each bet is settled with the real result. Free: no tokens.', { n: bt.ready.toLocaleString(), a: day(bt.from), b: day(bt.to) }) }}</p>
          <div class="card card-pad learn">
            <div class="row"><div><b>{{ $t('What the backtest learned') }}</b><div class="muted small">{{ $t('Every value bet on past matches at your bookmakers, grouped by league, market, odds and bookmaker. A group needs 30 bets to be judged. "Leave out": it lost and its odds were worse than the closing odds. "Stake ×1.5": it beat the closing odds by 2% or more and made money in both halves of the period.') }}</div></div>
              <button class="btn btn-ghost" :disabled="learning" @click="learnNow">{{ learning ? $t('Learning…') : learned ? $t('Learn again') : $t('Learn now') }}</button></div>
            <template v-if="learned">
              <p class="small">{{ $t('{b} past bets on {m} matches: return {roi}%, odds vs closing {clv}%.', { b: learned.bets.toLocaleString(), m: learned.matches.toLocaleString(), roi: learned.overall.roiPct, clv: learned.overall.avgClvPct ?? '–' }) }}
                <span class="muted">{{ $t('Learned {d}.', { d: day(learned.createdAt) }) }}</span></p>
              <p v-if="learned.suggestedMinEvPct !== null" class="small">{{ $t('Suggested minimum EV: {v}% (bets from there beat the closing odds on average and made money). Yours: {y}%.', { v: learned.suggestedMinEvPct, y: data.settings.strategies.value.minEvPct }) }}
                <button v-if="learned.suggestedMinEvPct !== data.settings.strategies.value.minEvPct" class="btn btn-ghost btn-sm" @click="useSuggestedEv(learned.suggestedMinEvPct)">{{ $t('Use it') }}</button></p>
              <p v-else class="small muted">{{ $t('No minimum EV both beat the closing odds and made money yet: collect more past matches.') }}</p>
              <div class="tablewrap"><table class="table small">
                <thead><tr><th>{{ $t('Group') }}</th><th class="num">{{ $t('Bets') }}</th><th class="num">{{ $t('Return') }}</th><th class="num">{{ $t('vs closing') }}</th><th>{{ $t('Advice') }}</th></tr></thead>
                <tbody><tr v-for="g in learned.segments.filter((x) => x.verdict !== 'few').slice(0, 30)" :key="g.kind + g.name">
                  <td><span class="muted">{{ $t(KIND_NAMES[g.kind]) }}:</span> {{ g.kind === 'book' ? bookName(g.name) : g.kind === 'market' ? $t(MARKET_NAMES[g.name] ?? g.name) : g.name }}</td><td class="num">{{ g.bets }}</td>
                  <td class="num" :class="g.roiPct >= 0 ? 'pos' : 'neg'">{{ g.roiPct }}%</td><td class="num" :class="(g.avgClvPct ?? 0) >= 0 ? 'pos' : 'neg'">{{ g.avgClvPct ?? '–' }}%</td>
                  <td><span class="tag" :class="'v-' + g.verdict">{{ $t(VERDICT_NAMES[g.verdict]) }}</span></td></tr></tbody>
              </table></div>
              <p class="muted small">{{ $t('{n} groups have too few bets to judge yet.', { n: learned.segments.filter((x) => x.verdict === 'few').length }) }}</p>
              <div class="row"><div><b>{{ $t('Use this for my stakes') }}</b><div class="muted small">{{ $t('Value and banker bets in "Leave out" groups are skipped and "Stake ×1.5" groups get more (still within your caps). Refreshed every day.') }}</div></div>
                <label class="switch"><input type="checkbox" :checked="data.settings.staking.useLearning" @change="useLearning(($event.target as HTMLInputElement).checked)" /><span /></label></div>
            </template>
          </div>
          <div class="card card-pad bt-form">
            <div class="chips">
              <span class="muted small">{{ $t('Bookmakers') }}</span>
              <label v-for="b in bt.books.filter((x) => x.id !== 'pinnacle' && x.id !== 'bet365')" :key="b.id" class="check"><input v-model="btForm.books" type="checkbox" :value="b.id" /> {{ bookName(b.id) }}</label>
            </div>
            <div class="chips">
              <span class="muted small">{{ $t('Markets') }}</span>
              <label v-for="(name, id) in MARKET_NAMES" :key="id" class="check"><input v-model="btForm.markets" type="checkbox" :value="id" /> {{ $t(name) }}</label>
            </div>
            <div v-if="bt.leagues.length > 1" class="chips">
              <span class="muted small">{{ $t('Leagues (none ticked: all)') }}</span>
              <label v-for="l in bt.leagues" :key="l.name" class="check"><input v-model="btForm.leagues" type="checkbox" :value="l.name" /> {{ l.name }} <span class="muted small">({{ l.matches }})</span></label>
            </div>
            <div class="grid">
              <label>{{ $t('Hours before kick-off') }}<input v-model.number="btForm.hoursBefore" class="input" type="number" min="0" max="72" step="0.5" /></label>
              <label>{{ $t('Minimum EV %') }}<input v-model.number="btForm.minEvPct" class="input" type="number" min="0" max="50" step="0.5" /></label>
              <label>{{ $t('Highest odds') }}<input v-model.number="btForm.maxOdds" class="input" type="number" min="1.1" max="50" step="0.5" /></label>
              <label>{{ $t('Stakes') }}<select v-model="btForm.staking" class="input"><option value="flat">{{ $t('Same stake each bet') }}</option><option value="kelly">{{ $t('Kelly (share of bankroll)') }}</option></select></label>
              <label v-if="btForm.staking === 'flat'">{{ $t('Stake (KES)') }}<input v-model.number="btForm.stakeKes" class="input" type="number" min="10" /></label>
              <template v-else>
                <label>{{ $t('Bankroll (KES)') }}<input v-model.number="btForm.bankrollKes" class="input" type="number" min="100" /></label>
                <label>{{ $t('Kelly fraction') }}<input v-model.number="btForm.kellyFraction" class="input" type="number" min="0.05" max="1" step="0.05" /></label>
              </template>
              <label>{{ $t('From') }}<input v-model="btForm.from" class="input" type="date" /></label>
              <label>{{ $t('To') }}<input v-model="btForm.to" class="input" type="date" /></label>
            </div>
            <button class="btn btn-primary" :disabled="btBusy || !btForm.books.length || !btForm.markets.length" @click="runBt">{{ btBusy ? $t('Running…') : $t('Run backtest') }}</button>
          </div>

          <template v-if="btRes">
            <div class="stats">
              <div class="card card-pad"><span class="muted small">{{ $t('Bets') }}</span><b>{{ btRes.summary.bets }}</b><span class="muted small">{{ $t('{n} won', { n: btRes.summary.wins }) }}</span></div>
              <div class="card card-pad"><span class="muted small">{{ $t('Profit') }}</span><b :class="btRes.summary.profit >= 0 ? 'pos' : 'neg'">{{ kes(btRes.summary.profit) }}</b><span class="muted small">{{ $t('on {s} staked', { s: kes(btRes.summary.staked) }) }}</span></div>
              <div class="card card-pad"><span class="muted small">{{ $t('Return') }}</span><b :class="btRes.summary.roiPct >= 0 ? 'pos' : 'neg'">{{ btRes.summary.roiPct }}%</b><span class="muted small">{{ $t('expected {e}%', { e: btRes.summary.avgEvPct }) }}</span></div>
              <div class="card card-pad"><span class="muted small">{{ $t('Beat the closing price') }}</span><b>{{ btRes.summary.beatClosingPct ?? '–' }}%</b><span class="muted small">{{ $t('average {c}%', { c: btRes.summary.avgClvPct ?? '–' }) }}</span></div>
              <div class="card card-pad"><span class="muted small">{{ $t('Deepest drop') }}</span><b>{{ kes(btRes.summary.maxDropKes) }}</b><span class="muted small">{{ $t('longest losing run {n}', { n: btRes.summary.longestLosingRun }) }}</span></div>
            </div>
            <p v-if="!btRes.summary.bets" class="muted small">{{ $t('No bets: none of your bookmakers beat the fair price by your minimum EV at that time. Try a lower minimum EV or an earlier time.') }}</p>
            <p v-else-if="btRes.summary.bets < 200" class="muted small warn">{{ $t('Fewer than 200 bets: luck can still swing this a lot. Beating the closing price is the better sign of a real edge.') }}</p>
            <div v-if="curvePath" class="card card-pad">
              <span class="muted small">{{ $t('Profit over time') }}</span>
              <svg viewBox="0 0 300 100" preserveAspectRatio="none" class="curve"><line x1="0" x2="300" :y1="zeroY" :y2="zeroY" class="zero" /><path :d="curvePath" /></svg>
              <span class="muted small">{{ $t('First half: {a}% return on {n} bets. Second half: {b}% on {m}. A real edge shows in both.', { a: btRes.halves[0]!.roiPct, n: btRes.halves[0]!.bets, b: btRes.halves[1]!.roiPct, m: btRes.halves[1]!.bets }) }}</span>
            </div>
            <div v-if="btRes.summary.bets" class="groups">
              <div v-for="[title, kind] in GROUPS" :key="kind" class="card card-pad">
                <b class="small">{{ $t(title) }}</b>
                <div v-for="g in btRes[kind]" :key="g.name" class="tk-row small"><span>{{ groupName(kind, g.name) }} <span class="muted">· {{ g.bets }}</span></span><span :class="g.roiPct >= 0 ? 'pos' : 'neg'">{{ g.roiPct }}%</span></div>
              </div>
            </div>
            <div class="card card-pad">
              <b class="small">{{ $t('How the bookmakers compare') }}</b>
              <p class="muted small">{{ $t('Prices for the same pick differ by {p}% on average between your bookmakers. "Pays" is what each pays against the fair price: under 100% is their margin.', { p: btRes.books.avgSpreadPct }) }}</p>
              <div v-for="b in btRes.books.each" :key="b.id" class="tk-row small"><span>{{ bookName(b.id) }}</span><span>{{ $t('pays {p}% · best price {b}% of the time', { p: b.payoutVsFairPct, b: b.bestPricePct }) }}</span></div>
            </div>
            <div class="card card-pad">
              <b class="small">{{ $t('Surebets found: {n}', { n: btRes.surebets.count }) }}<template v-if="btRes.surebets.count"> · {{ $t('average +{e}%', { e: btRes.surebets.avgEdgePct }) }}</template></b>
              <div v-for="(x, i) in btRes.surebets.examples" :key="i" class="small">{{ x.match }} · {{ marketLabel(x.market) }} · +{{ x.edgePct }}%: <span v-for="l in x.legs" :key="l.outcome">{{ $t(OUTCOME_NAMES[l.outcome] ?? l.outcome) }} {{ l.odds }} ({{ bookName(l.book) }}) </span></div>
            </div>
            <div v-if="btRes.accuracy.buckets.length" class="card card-pad">
              <b class="small">{{ $t('How accurate were the chances?') }}</b>
              <p class="muted small">{{ $t('Pinnacle\'s closing chances against what happened, over {n} outcomes. Error score (lower is better): Pinnacle {r}, your bookmakers {k}.', { n: btRes.accuracy.outcomes, r: btRes.accuracy.brierReference ?? '–', k: btRes.accuracy.brierBookmakers ?? '–' }) }}</p>
              <div v-for="c in btRes.accuracy.buckets" :key="c.from" class="tk-row small"><span>{{ $t('Said {p}%', { p: c.predictedPct.toFixed(0) }) }} <span class="muted">· {{ c.n }}</span></span><span>{{ $t('happened {a}%', { a: c.actualPct.toFixed(0) }) }}</span></div>
            </div>
            <div v-if="btRes.bets.length" class="card card-pad">
              <b class="small">{{ $t('Latest bets') }}</b>
              <div v-for="(b, i) in btRes.bets.slice(0, 50)" :key="i" class="tk-row small">
                <span>{{ day(b.at) }} · {{ b.match }} · {{ marketLabel(b.market) }} {{ $t(OUTCOME_NAMES[b.outcome] ?? b.outcome) }} @ {{ b.odds }} ({{ bookName(b.book) }}) <span class="muted">EV {{ b.evPct }}%</span></span>
                <span :class="b.profit > 0 ? 'pos' : b.profit < 0 ? 'neg' : 'muted'">{{ b.profit > 0 ? '+' : '' }}{{ b.profit }}</span>
              </div>
            </div>
          </template>
        </template>
      </section>

      <!-- Tokens -->
      <section v-else-if="tab === 'tokens' && tokens" class="tokens">
        <div class="card card-pad">
          <div class="tk-balance"><b>{{ tokens.balance.toLocaleString() }}</b> {{ $t('tokens') }}</div>
          <p v-if="tokens.enabled" class="muted small">{{ $t('Each real bet the bot places costs {n} tokens. Tokens are set aside when a batch starts and come back for any bet that is not placed. Looking at surebets and EV picks, scans and dry runs are free.', { n: tokens.perBet }) }}</p>
          <p v-else class="muted small">{{ $t('Bet Bot is free for your account right now.') }}</p>
        </div>
        <div class="packs">
          <button v-for="(p, i) in tokens.packs" :key="i" class="pack card card-pad" :disabled="buying !== null" @click="buyPack(i)">
            <span class="pack-tokens">{{ p.tokens.toLocaleString() }}</span>
            <span class="muted small">{{ $t('tokens') }} · {{ $t('about {n} bets', { n: Math.floor(p.tokens / Math.max(1, tokens.perBet)) }) }}</span>
            <span class="btn btn-sm btn-primary">{{ buying === i ? $t('Buying…') : `KES ${p.kes}` }}</span>
          </button>
        </div>
        <p class="muted small">{{ $t('Paid from your EchoStake wallet. Top it up with M-Pesa on the Wallet page.') }}</p>
        <h2 v-if="tokens.history.length">{{ $t('History') }}</h2>
        <div v-for="(h, i) in tokens.history" :key="i" class="tk-row">
          <span>{{ $t(KIND_LABEL[h.kind] ?? h.kind) }}<span class="muted small"> · {{ h.note }}</span></span>
          <span :class="h.delta > 0 ? 'pos' : h.delta < 0 ? 'neg' : 'muted'">{{ h.delta > 0 ? '+' : '' }}{{ h.delta }}</span>
        </div>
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
            <label>{{ $t('Tax on winnings % (0 = none)') }}<input v-model.number="form.whtPct" class="input" type="number" min="0" max="50" /></label>
            <label>{{ $t('Tax on stake % (0 = none)') }}<input v-model.number="form.excisePct" class="input" type="number" min="0" max="50" step="0.5" /></label>
          </div>
          <h2>{{ $t('Sports') }}</h2>
          <div class="grid">
            <label v-for="(name, id) in SPORT_NAMES" :key="id" class="check"><input v-model="form.sports" type="checkbox" :value="id" /> {{ $t(name) }}</label>
          </div>
          <p class="muted small">{{ $t('Surebets, value bets and bankers from these sports. Basketball: the winner, handicap and totals include overtime; 1X2 and totals marked "no overtime" are regular time only (1X2 can be a draw). The two are never mixed.') }}</p>
          <h2>{{ $t('Stake sizing') }}</h2>
          <div class="grid">
            <label>{{ $t('Value and banker bets') }}<select v-model="form.stMethod" class="input"><option value="fixed">{{ $t('Fixed stake') }}</option><option value="kelly">{{ $t('Kelly (from the edge)') }}</option></select></label>
            <label>{{ $t('Kelly fraction %') }}<input v-model.number="form.stFraction" class="input" type="number" min="5" max="100" step="5" :disabled="form.stMethod !== 'kelly'" /></label>
            <label>{{ $t('Bankroll (KES, 0 = my bookmaker balances)') }}<input v-model.number="form.stBankroll" class="input" type="number" min="0" step="500" /></label>
            <label>{{ $t('Most on one bet (% of bankroll)') }}<input v-model.number="form.stMaxPct" class="input" type="number" min="0.1" max="25" step="0.5" /></label>
            <label>{{ $t('Smallest stake (KES)') }}<input v-model.number="form.stMin" class="input" type="number" min="1" /></label>
            <label class="check"><input v-model="form.stFit" type="checkbox" /> {{ $t('Fit stakes to the money in each account') }}</label>
          </div>
          <p class="muted small">{{ $t('Kelly stakes more when the edge is bigger: a quarter of Kelly (25%) is the usual choice, because edges are estimates and full Kelly swings hard. Banker bets have no edge estimate and keep the fixed stake. With fitting on, a bet is lowered to the money left at that bookmaker and surebets are scaled down so every result still pays the same (balances read in the last hour). Learning from the backtest is on the Backtest tab.') }}</p>
          <h2>{{ $t('Stay logged in') }}</h2>
          <div class="row"><div><b>{{ $t('Keep my bookmaker logins alive') }}</b><div class="muted small">{{ $t('Your agent refreshes each bookmaker\'s page now and then so you stay logged in, and checks that you are.') }}</div></div>
            <label class="switch"><input v-model="form.keepAlive" type="checkbox" /><span /></label></div>
          <div class="grid">
            <label>{{ $t('Refresh every (minutes)') }}<input v-model.number="form.keepEvery" class="input" type="number" min="2" max="60" :disabled="!form.keepAlive" /></label>
            <label class="check"><input v-model="form.loginAlert" type="checkbox" /> {{ $t('Tell me when I\'m logged out (here and on Telegram)') }}</label>
          </div>
          <p class="muted small">{{ $t('If a bookmaker logs you out, bets there pause. Press "Log in" on the Bookmakers tab: the login window opens on the computer running your agent, you log in there, and betting carries on. Your password is never sent to this site.') }}</p>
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
            <label v-if="hasTax" class="check"><input v-model="form.valueTax" type="checkbox" /> {{ $t('Count tax') }}</label>
          </div>
          <h2>{{ $t('Asian handicap') }}</h2>
          <div class="grid">
            <label>{{ $t('Lines') }}
              <select v-model="form.ahLines" class="input">
                <option value="all">{{ $t('Every line') }}</option>
                <option value="protection">{{ $t('Protection only: 0, +0.25, +0.5, and −1 for heavy favourites') }}</option>
              </select></label>
            <label>{{ $t('Heavy favourite: win price at or under') }}<input v-model.number="form.ahHeavy" class="input" type="number" min="1.05" max="2" step="0.05" /></label>
            <label>{{ $t('Minimum EV %') }}<input v-model.number="form.ahMinEv" class="input" type="number" min="0" max="50" step="0.5" /></label>
            <label>{{ $t('Extra EV % for lines Pinnacle doesn\'t price') }}<input v-model.number="form.ahModelExtra" class="input" type="number" min="0" max="50" step="0.5" /></label>
            <label>{{ $t('Skip a match if the model misses Pinnacle\'s lines by more than (%)') }}<input v-model.number="form.ahTolerance" class="input" type="number" min="0.5" max="10" step="0.5" /></label>
            <label>{{ $t('Largest line') }}<input v-model.number="form.ahMaxLine" class="input" type="number" min="0.5" max="5" step="0.25" /></label>
            <label class="check"><input v-model="form.ahTotals" type="checkbox" /> {{ $t('Goal lines (over/under) too') }}</label>
            <label v-if="hasTax" class="check"><input v-model="form.ahTax" type="checkbox" /> {{ $t('Count tax') }}</label>
          </div>
          <p class="muted small">{{ $t('A whole line (−1) gives the stake back on a one-goal win; a quarter line (−0.75) is half the stake on −0.5 and half on −1. The bot counts both, so the EV shown is what you can expect to make.') }}</p>
          <h2>{{ $t('Arb') }}</h2>
          <div class="grid">
            <label>{{ $t('Minimum edge %') }}<input v-model.number="form.arbEdge" class="input" type="number" min="0" max="50" step="0.5" /></label>
            <label>{{ $t('Total stake per arb (KES)') }}<input v-model.number="form.arbStake" class="input" type="number" min="20" /></label>
            <label v-if="hasTax" class="check"><input v-model="form.arbTax" type="checkbox" /> {{ $t('Count tax') }}</label>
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
.jrow { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 8px 0; border-top: 1px solid var(--border); flex-wrap: wrap; }
.jctl { display: flex; gap: 6px; align-items: center; }
.jctl .input { width: auto; padding: 4px 8px; }
.jctl .num { width: 110px; }
.jf { width: auto; padding: 4px 8px; }
.bt, .preds { display: grid; gap: 12px; }
.preds > * { min-width: 0; }
.ah-side { margin-top: 10px; min-width: 0; }
.ah-side .table-wrap { overflow-x: auto; }
.ah-side td .muted { font-size: 12px; }
.ah-side tr.sug td { background: color-mix(in srgb, var(--gold, #d4a017) 12%, transparent); }
.ah-side tr.val td:first-child b { color: var(--success); }
.bt-form { display: grid; gap: 10px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
.stats > div { display: grid; gap: 2px; }
.stats b { font-size: 1.3rem; }
.groups { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.curve { width: 100%; height: 120px; display: block; margin: 6px 0; }
.curve path { fill: none; stroke: var(--gold); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
.curve .zero { stroke: var(--border); stroke-dasharray: 3 3; vector-effect: non-scaling-stroke; }
.warn { color: var(--gold); }
.pos { color: var(--success); } .neg { color: var(--danger); }
.pred { display: grid; gap: 8px; }
.pred-head { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.pred-picks { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 6px; margin-top: 4px; }
.pred-pick { display: grid; gap: 1px; padding: 6px 8px; border: 1px solid var(--border); border-radius: 8px; }
.pred-pick.likely { border-color: var(--gold); }
.pred-pick.value { background: color-mix(in srgb, var(--success) 12%, transparent); }
.token-low { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; border-color: var(--gold); }
.token-low span { flex: 1; }
.tokens { display: grid; gap: 12px; }
.tk-balance { font-size: var(--fs-md); }
.tk-balance b { font-size: 2rem; }
.packs { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.pack { display: grid; gap: 6px; justify-items: center; text-align: center; cursor: pointer; font: inherit; color: inherit; }
.pack:disabled { opacity: 0.6; cursor: default; }
.pack-tokens { font-size: 1.6rem; font-weight: 700; }
.tk-row { display: flex; justify-content: space-between; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--border); }
.tk-row .pos { color: var(--success); } .tk-row .neg { color: var(--danger); }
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
.login { margin-top: 8px; }
.login-alert { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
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
.sure { display: flex; flex-direction: column; gap: 10px; }
.feed { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; font-size: var(--fs-sm); }
.live-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--faint); }
.live-dot.on { background: var(--success); box-shadow: 0 0 0 0 color-mix(in srgb, var(--success) 60%, transparent); animation: pulse 1.6s infinite; }
@keyframes pulse { 70% { box-shadow: 0 0 0 8px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
@media (prefers-reduced-motion: reduce) { .live-dot.on { animation: none; } }
.controls .seg button { text-transform: none; }
.controls { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: flex-end; }
.controls label { display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-sm); color: var(--muted); }
.controls label .input { width: 120px; }
.controls label.check { flex-direction: row; align-items: center; gap: 6px; padding-bottom: 10px; }
.auto { display: flex; flex-direction: column; gap: 8px; }
.auto.on { border-color: var(--coral); }
.listhead { margin-top: 4px; }
.surelist { display: flex; flex-direction: column; gap: 8px; }
.sb { display: grid; grid-template-columns: 28px minmax(160px, 1.2fr) minmax(260px, 2fr) 110px; gap: 10px; align-items: center; padding: 10px 12px; }
.sb.picked { border-color: var(--coral); }
.sb.blocked { opacity: 0.85; }
.sb .pick input { width: 18px; height: 18px; }
.legs { display: flex; flex-direction: column; gap: 2px; }
.leg { display: grid; grid-template-columns: minmax(70px, 1fr) 48px minmax(80px, 1fr) 80px 34px; gap: 8px; align-items: baseline; }
.leg .o { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.leg .bk { color: var(--gold); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.edge { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
.edge > b { font-size: var(--fs-lg); color: var(--success); }
.pos { color: var(--success); }
.neg { color: var(--danger); }
.problems { grid-column: 2 / -1; }
.learn { display: grid; gap: 10px; margin-bottom: 14px; }
.learn .row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.tag.v-boost { color: var(--success); border-color: var(--success); }
.tag.v-avoid { color: var(--danger); border-color: var(--danger); }
.confirm .table, .learn .table { width: 100%; }
.tablewrap { overflow-x: auto; }
.feedbooks { align-items: flex-start; }
.feedbooks .input { max-width: 240px; }
.more { margin-top: 8px; }
@media (max-width: 720px) {
  .sb { grid-template-columns: 28px 1fr auto; }
  .legs { grid-column: 1 / -1; }
  .leg { grid-template-columns: minmax(60px, 1fr) 44px minmax(70px, 1fr) 72px 30px; }
}
.token { display: block; margin: 6px 0; padding: 8px; border-radius: var(--r-sm); background: var(--surface-2); word-break: break-all; font-size: var(--fs-xs); }
</style>
