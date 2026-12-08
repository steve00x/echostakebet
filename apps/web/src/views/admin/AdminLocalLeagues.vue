<script setup lang="ts">
// Admin-run real leagues (e.g. the Kenyan Premier League; no data feed covers them).
// Fixtures wait here until an admin sets the real kick-off time; then players can bet.
// After the match one admin enters the score and another confirms it; bets settle then.
import { computed, reactive, ref } from 'vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, del, get, post, put } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';
import { askConfirm, askPrompt } from '@/utils/dialog';
import { dateTime } from '@/utils/format';

interface Pending { home: number; away: number; by: string; byId: number }
interface LMatch {
  id: number; home: string; away: string; startTime: number; status: 'upcoming' | 'live' | 'finished'; voided: boolean;
  score: { home: number; away: number } | null; resultOpen: boolean; pending: Pending | null;
  odds: { home: number; draw: number; away: number } | null; manualOdds: boolean;
}
interface League {
  id: number; name: string; active: boolean;
  teams: { name: string; rating: number }[];
  drafts: { id: number; home: string; away: string; date: string }[];
  matches: LMatch[];
  tableBase: { asOf: number; rows: TableRow[] } | null;
  feed: FeedStatus | null;
}
interface FeedReport { at: number; ok: boolean; error?: string; opened: number; moved: number; results: number; postponed: number; table: boolean; problems: string[] }
interface FeedStatus { configured: boolean; lastAt: number | null; lastOkAt: number | null; report: FeedReport | null }
interface TableRow { team: string; won: number; drawn: number; lost: number; gf: number; ga: number }
interface Overview { solo: boolean; leagues: League[] }

const ui = useUi();
const { data, loading, reload } = useAsync(() => get<Overview>('/admin/local-leagues'), { refreshMs: 30_000 });
const busy = ref<string | null>(null);
// Form state, keyed by fixture / match id.
const times = reactive<Record<number, string>>({});
const dates = reactive<Record<number, string>>({});
const scores = reactive<Record<number, { home: string; away: string }>>({});
const ratings = reactive<Record<string, number>>({});
const add = reactive<Record<number, { home: string; away: string; date: string }>>({});
const prices = reactive<Record<number, { home: string; draw: string; away: string }>>({});
const priceOf = (m: LMatch) => (prices[m.id] ??= { home: m.odds?.home.toFixed(2) ?? '', draw: m.odds?.draw.toFixed(2) ?? '', away: m.odds?.away.toFixed(2) ?? '' });

const fmtDate = (d: string) => new Date(`${d}T12:00:00+03:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi' });
const scoreOf = (id: number) => (scores[id] ??= { home: '', away: '' });
const addOf = (id: number) => (add[id] ??= { home: '', away: '', date: '' });

async function act(key: string, fn: () => Promise<unknown>, done: string) {
  busy.value = key;
  try {
    await fn();
    ui.toast(done, 'success');
    await reload();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Something went wrong', 'error');
  } finally {
    busy.value = null;
  }
}

function publish(f: League['drafts'][number]) {
  const time = times[f.id];
  if (!time) return ui.toast('Set the kick-off time first (Kenya time)', 'error');
  const date = dates[f.id] && dates[f.id] !== f.date ? dates[f.id] : undefined;
  void act(`pub${f.id}`, () => post(`/admin/local-leagues/fixtures/${f.id}/publish`, { time, date }), `${f.home} v ${f.away} is open for betting`);
}
async function removeDraft(f: League['drafts'][number]) {
  if (!(await askConfirm(`Remove ${f.home} v ${f.away} from the list?`))) return;
  void act(`rm${f.id}`, () => del(`/admin/local-leagues/fixtures/${f.id}`), 'Fixture removed');
}
function enter(m: LMatch) {
  const s = scoreOf(m.id);
  const home = Number(s.home);
  const away = Number(s.away);
  if (s.home === '' || s.away === '' || !Number.isInteger(home) || !Number.isInteger(away)) return ui.toast('Enter both scores', 'error');
  void act(`res${m.id}`, async () => {
    const r = await post<{ state: 'waiting' | 'settled' }>(`/admin/local-leagues/matches/${m.id}/result`, { home, away });
    if (r.state === 'waiting') ui.toast(data.value?.solo ? 'Saved. Enter the same score once more to confirm.' : 'Saved. Another admin now confirms it.', 'info');
    scores[m.id] = { home: '', away: '' };
  }, m.pending ? 'Confirmed: bets are settled' : 'Score saved');
}
async function clearPending(m: LMatch) {
  if (!(await askConfirm(`Clear the score ${m.pending!.home}–${m.pending!.away} entered by ${m.pending!.by}?`))) return;
  void act(`clr${m.id}`, () => del(`/admin/local-leagues/matches/${m.id}/result`), 'Score cleared');
}
async function voidMatch(m: LMatch) {
  const reason = await askPrompt(`Void ${m.home} v ${m.away}? All bets on it are refunded. Reason (e.g. postponed):`, 'Postponed');
  if (!reason) return;
  void act(`void${m.id}`, () => post(`/admin/matches/${m.id}/void`, { reason }), 'Match voided, stakes refunded');
}
function saveRating(l: League, team: string) {
  const v = ratings[`${l.id}:${team}`];
  if (v == null || !(v >= 1 && v <= 100)) return ui.toast('Ratings go from 1 to 100', 'error');
  void act(`rt${team}`, () => put(`/admin/local-leagues/${l.id}/ratings`, { team, rating: v }), `${team} rated ${v}: prices updated`);
}
async function saveOdds(m: LMatch) {
  const p = priceOf(m);
  const body = { home: Number(p.home), draw: Number(p.draw), away: Number(p.away) };
  if (![body.home, body.draw, body.away].every((x) => x >= 1.01 && x <= 100)) return ui.toast('Odds go from 1.01 to 100', 'error');
  await act(`odds${m.id}`, () => put(`/admin/local-leagues/matches/${m.id}/odds`, body), `${m.home} v ${m.away}: odds updated`);
  delete prices[m.id]; // after the reload: show the prices players now see (with our margin)
}
async function ratingOdds(m: LMatch) {
  await act(`odds${m.id}`, () => del(`/admin/local-leagues/matches/${m.id}/odds`), `${m.home} v ${m.away}: priced from ratings again`);
  delete prices[m.id];
}
function addFixture(l: League) {
  const f = addOf(l.id);
  if (!f.home || !f.away || !f.date) return ui.toast('Pick both clubs and the date', 'error');
  void act(`add${l.id}`, async () => {
    await post(`/admin/local-leagues/${l.id}/fixtures`, f);
    add[l.id] = { home: '', away: '', date: '' };
  }, 'Fixture added: set its kick-off time to open betting');
}

// ---- League table starting point: the real table on a date; later results are added to it ----
type TableForm = { date: string; rows: TableRow[] };
const tables = reactive<Record<number, TableForm>>({});
const kenyaDay = (t: number) => new Date(t + 3 * 3600_000).toISOString().slice(0, 10);
function tableOf(l: League): TableForm {
  return (tables[l.id] ??= {
    date: l.tableBase ? kenyaDay(l.tableBase.asOf) : kenyaDay(Date.now()),
    rows: l.teams
      .map((t) => l.tableBase?.rows.find((r) => r.team === t.name) ?? { team: t.name, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0 })
      .map((r) => ({ ...r })),
  });
}
const pts = (r: TableRow) => r.won * 3 + r.drawn;
function saveTable(l: League) {
  const f = tableOf(l);
  if (!f.date) return ui.toast('Pick the date the table is from', 'error');
  if (f.rows.some((r) => [r.won, r.drawn, r.lost, r.gf, r.ga].some((v) => !Number.isInteger(v) || v < 0))) return ui.toast('Use whole numbers, 0 or more', 'error');
  // The end of that day in Kenya: results from that day are part of the typed table.
  const asOf = Math.min(Date.parse(`${f.date}T23:59:59+03:00`), Date.now());
  void act(`tbl${l.id}`, () => put(`/admin/local-leagues/${l.id}/table`, { asOf, rows: f.rows }), 'League table saved: results after that date are added to it');
}
async function clearTable(l: League) {
  if (!(await askConfirm(`Remove the starting table for ${l.name}? The table will then count only results recorded on EchoStake.`))) return;
  await act(`tbl${l.id}`, () => del(`/admin/local-leagues/${l.id}/table`), 'Starting table removed');
  delete tables[l.id];
}

function syncNow() {
  void act('sync', async () => {
    const { reports } = await post<{ reports: FeedReport[] }>('/admin/local-leagues/sync');
    const r = reports[0];
    if (r && !r.ok) throw new ApiError(502, { code: 'FEED', message: r.error ?? 'The feed did not answer' });
  }, 'Updated from the data feed');
}
const feedLine = (r: FeedReport) =>
  [r.opened && `${r.opened} opened for betting`, r.moved && `${r.moved} kick-off${r.moved === 1 ? '' : 's'} moved`, r.results && `${r.results} result${r.results === 1 ? '' : 's'} to confirm`, r.postponed && `${r.postponed} postponed`, r.table && 'table updated']
    .filter(Boolean)
    .join(' · ') || 'nothing new';

const sections = computed(() =>
  (data.value?.leagues ?? []).map((l) => ({
    l,
    results: l.matches.filter((m) => m.resultOpen && !m.voided),
    open: l.matches.filter((m) => m.status !== 'finished' && !m.resultOpen),
    done: l.matches.filter((m) => m.status === 'finished').reverse(),
  })),
);
</script>

<template>
  <SkeletonBlock v-if="loading && !data" :rows="6" :height="48" />
  <div v-else-if="!data?.leagues.length" class="card card-pad"><EmptyState icon="layers" title="No admin-run leagues" text="Leagues load when the server starts." /></div>
  <div v-else class="ll">
    <p class="muted small intro">
      These leagues have no data feed: fixtures, kick-off times and results come from you. Check times and scores on FKF, Sofascore or the news.
      Betting closes at kick-off. {{ data.solo ? 'You are the only admin: confirm each score by entering it twice.' : 'A second admin confirms each score before bets settle.' }}
    </p>

    <template v-for="{ l, results, open, done } in sections" :key="l.id">
      <h2 class="lname">{{ l.name }}</h2>

      <!-- 0. Data feed -->
      <section v-if="l.feed" class="card card-pad feedbox">
        <h3>
          Data feed
          <span class="pill" :class="!l.feed.configured || l.feed.report?.ok === false ? 'warn' : ''">{{ !l.feed.configured ? 'not set up' : l.feed.report?.ok === false ? 'problem' : l.feed.lastOkAt ? 'working' : 'waiting' }}</span>
        </h3>
        <p v-if="!l.feed.configured" class="muted small">Add <code>APIFOOTBALL_KEY</code> to the server's <code>.env</code> and restart it: fixtures, kick-off times, results and the table then come from apifootball.com every hour.</p>
        <template v-else>
          <p class="muted small">
            Fixtures and kick-off times, results and the table come from apifootball.com every hour. Results still need one admin to enter the same score before bets settle.
            <template v-if="l.feed.report"><br />Last update {{ dateTime(l.feed.report.at) }}: {{ l.feed.report.ok ? feedLine(l.feed.report) : l.feed.report.error }}</template>
          </p>
          <ul v-if="l.feed.report?.problems.length" class="problems small">
            <li v-for="(p, i) in l.feed.report.problems" :key="i">{{ p }}</li>
          </ul>
          <button class="btn btn-ghost btn-sm" :disabled="busy === 'sync'" @click="syncNow">{{ busy === 'sync' ? 'Updating…' : 'Update now' }}</button>
        </template>
      </section>

      <!-- 1. Scores to enter -->
      <section v-if="results.length" class="card card-pad">
        <h3>Results to enter <span class="pill warn">{{ results.length }}</span></h3>
        <div v-for="m in results" :key="m.id" class="row">
          <div class="what"><strong>{{ m.home }} v {{ m.away }}</strong><span class="muted small">{{ dateTime(m.startTime) }}</span></div>
          <div v-if="m.pending" class="pend small">
            {{ m.pending.by }} entered <b class="num">{{ m.pending.home }}–{{ m.pending.away }}</b>. Enter the same score to confirm.
            <button class="link" :disabled="!!busy" @click="clearPending(m)">Clear</button>
          </div>
          <div class="score">
            <input v-model="scoreOf(m.id).home" class="input num" inputmode="numeric" maxlength="2" :aria-label="`${m.home} goals`" />
            <span>–</span>
            <input v-model="scoreOf(m.id).away" class="input num" inputmode="numeric" maxlength="2" :aria-label="`${m.away} goals`" />
            <button class="btn btn-primary btn-sm" :disabled="!!busy" @click="enter(m)">{{ m.pending ? 'Confirm' : 'Save score' }}</button>
            <button class="btn btn-ghost btn-sm" :disabled="!!busy" @click="voidMatch(m)">Void</button>
          </div>
        </div>
      </section>

      <!-- 2. Fixtures waiting for a kick-off time -->
      <section class="card card-pad">
        <h3>Waiting for a kick-off time <span class="pill">{{ l.drafts.length }}</span></h3>
        <p v-if="!l.drafts.length" class="muted small">Nothing waiting. Add next round's fixtures below.</p>
        <div v-for="f in l.drafts" :key="f.id" class="row">
          <div class="what"><strong>{{ f.home }} v {{ f.away }}</strong><span class="muted small">{{ fmtDate(f.date) }}</span></div>
          <div class="score">
            <label class="mv small muted">Moved?<input v-model="dates[f.id]" type="date" class="input" aria-label="New date (only if it moved)" /></label>
            <label class="mv small muted">Kick-off<input v-model="times[f.id]" type="time" class="input" aria-label="Kick-off (Kenya time)" /></label>
            <button class="btn btn-primary btn-sm" :disabled="!!busy" @click="publish(f)">Open betting</button>
            <button class="btn btn-ghost btn-sm" :disabled="!!busy" @click="removeDraft(f)">Remove</button>
          </div>
        </div>
      </section>

      <!-- 3. Open for betting / in play -->
      <section v-if="open.length" class="card card-pad">
        <h3>Open for betting and in play</h3>
        <p class="muted small">To price one match yourself, type its 1 / X / 2 odds and save. Your margin is replaced by ours, so the saved prices can move by a few cents. All its other markets follow, and rating changes no longer move it until you tap Use ratings.</p>
        <div v-for="m in open" :key="m.id" class="row">
          <div class="what">
            <strong>{{ m.home }} v {{ m.away }}</strong>
            <span class="muted small">{{ dateTime(m.startTime) }} · {{ m.status === 'live' ? 'In play: betting closed' : 'Open for betting' }}{{ m.manualOdds ? ' · odds set by hand' : '' }}</span>
          </div>
          <div class="score">
            <template v-if="m.status === 'upcoming' && m.odds">
              <label class="mv small muted">1<input v-model="priceOf(m).home" class="input num odd" inputmode="decimal" :aria-label="`${m.home} win odds`" /></label>
              <label class="mv small muted">X<input v-model="priceOf(m).draw" class="input num odd" inputmode="decimal" aria-label="Draw odds" /></label>
              <label class="mv small muted">2<input v-model="priceOf(m).away" class="input num odd" inputmode="decimal" :aria-label="`${m.away} win odds`" /></label>
              <button class="btn btn-primary btn-sm" :disabled="!!busy" @click="saveOdds(m)">Save odds</button>
              <button v-if="m.manualOdds" class="btn btn-ghost btn-sm" :disabled="!!busy" title="Price it from the club ratings again" @click="ratingOdds(m)">Use ratings</button>
            </template>
            <button class="btn btn-ghost btn-sm" :disabled="!!busy" @click="voidMatch(m)">Void (called off)</button>
          </div>
        </div>
      </section>

      <!-- 4. Add a fixture -->
      <section class="card card-pad">
        <h3>Add a fixture</h3>
        <div class="score addf">
          <select v-model="addOf(l.id).home" class="input" aria-label="Home club"><option value="">Home club</option><option v-for="t in l.teams" :key="t.name">{{ t.name }}</option></select>
          <span>v</span>
          <select v-model="addOf(l.id).away" class="input" aria-label="Away club"><option value="">Away club</option><option v-for="t in l.teams" :key="t.name">{{ t.name }}</option></select>
          <input v-model="addOf(l.id).date" type="date" class="input" aria-label="Date" />
          <button class="btn btn-primary btn-sm" :disabled="!!busy" @click="addFixture(l)">Add</button>
        </div>
      </section>

      <!-- 5. Club ratings -->
      <section class="card card-pad">
        <h3>Club ratings</h3>
        <p class="muted small">1–100. Prices come from the two clubs' ratings plus home advantage. Raise a club in form, lower one that isn't; its open matches re-price straight away.</p>
        <div class="ratings">
          <label v-for="t in l.teams" :key="t.name" class="rt">
            <span>{{ t.name }}</span>
            <input v-model.number="ratings[`${l.id}:${t.name}`]" type="number" min="1" max="100" class="input num" :placeholder="String(t.rating)" @change="saveRating(l, t.name)" />
          </label>
        </div>
      </section>

      <!-- 6. Recent results -->
      <section v-if="done.length" class="card card-pad">
        <h3>Recent results</h3>
        <div v-for="m in done" :key="m.id" class="row">
          <div class="what"><strong>{{ m.home }} <span class="num">{{ m.voided ? 'v' : `${m.score?.home}–${m.score?.away}` }}</span> {{ m.away }}</strong><span class="muted small">{{ dateTime(m.startTime) }}{{ m.voided ? ' · voided' : '' }}</span></div>
        </div>
      </section>

      <!-- 7. League table starting point -->
      <details class="card card-pad tbl" :open="!l.tableBase">
        <summary>
          <h3>League table <span class="pill" :class="{ warn: !l.tableBase }">{{ l.tableBase ? `from ${fmtDate(kenyaDay(l.tableBase.asOf))}` : 'not set' }}</span></h3>
        </summary>
        <p class="muted small">
          Type in the real table once, as it stood on a date (from FKF, Sofascore or the news). Players see it on the league page, and every result you confirm
          after that date is added to it. The table must add up: wins equal losses and goals scored equal goals conceded across all clubs.
        </p>
        <label class="tdate">
          <span>Table as it stood at the end of</span>
          <input v-model="tableOf(l).date" type="date" class="input" :max="kenyaDay(Date.now())" />
        </label>
        <div class="table-wrap">
          <table class="table ttbl">
            <thead>
              <tr><th>Club</th><th title="Won">W</th><th title="Drawn">D</th><th title="Lost">L</th><th title="Goals for">GF</th><th title="Goals against">GA</th><th title="Played">P</th><th title="Points">Pts</th></tr>
            </thead>
            <tbody>
              <tr v-for="r in tableOf(l).rows" :key="r.team">
                <td class="club">{{ r.team }}</td>
                <td v-for="k in (['won', 'drawn', 'lost', 'gf', 'ga'] as const)" :key="k">
                  <input v-model.number="r[k]" type="number" min="0" max="999" class="input num cell" :aria-label="`${r.team} ${k}`" />
                </td>
                <td class="num muted">{{ r.won + r.drawn + r.lost }}</td>
                <td class="num"><strong>{{ pts(r) }}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="tacts">
          <button class="btn btn-primary btn-sm" :disabled="busy === `tbl${l.id}`" @click="saveTable(l)">Save table</button>
          <button v-if="l.tableBase" class="btn btn-ghost btn-sm" :disabled="busy === `tbl${l.id}`" @click="clearTable(l)">Remove</button>
        </div>
      </details>
    </template>
  </div>
</template>

<style scoped>
.ll {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.intro {
  margin: 0;
}
.lname {
  margin: 8px 0 0;
  font-size: 20px;
}
h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 15px;
}
.pill {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--surface-3);
  font-size: 12px;
}
.pill.warn {
  background: var(--warn);
  color: #1a1200;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.what {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 200px;
}
.score {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.score .input {
  width: auto;
}
.score .input.num {
  width: 54px;
  text-align: center;
}
.addf select {
  min-width: 160px;
}
.mv {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.score .input.odd {
  width: 64px;
}
.pend {
  flex-basis: 100%;
  color: var(--warn);
}
.link {
  margin-left: 6px;
  border: 0;
  background: none;
  color: var(--muted);
  text-decoration: underline;
  cursor: pointer;
}
.ratings {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 8px;
}
.rt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.rt .input {
  width: 64px;
  text-align: center;
}
.tbl summary {
  cursor: pointer;
  list-style: none;
}
.tbl summary h3 {
  margin: 0;
}
.tdate {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 10px 0;
}
.tdate .input {
  width: auto;
}
.ttbl th,
.ttbl td {
  text-align: center;
  padding: 4px;
}
.ttbl .club {
  text-align: left;
  white-space: nowrap;
}
.ttbl .cell {
  width: 54px;
  padding: 6px 4px;
  text-align: center;
}
.tacts {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.problems {
  margin: 6px 0 10px;
  padding-left: 18px;
  color: var(--gold, #d97706);
}
.problems li + li {
  margin-top: 4px;
}
</style>
