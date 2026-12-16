<script setup lang="ts">
// Auto Bet: the player's own rule that places single bets for them, with hard limits (server: services/autobet.ts).
import { computed, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { del, get, post, put } from '@/api/client';
import { useUi } from '@/stores/ui';
import { t } from '@/i18n';
import { dateTime, formatKES, odds, timeAgo } from '@/utils/format';

type Pick = 'home' | 'away' | 'draw' | 'favourite' | 'home_or_draw' | 'away_or_draw' | 'over' | 'under';
interface Rule {
  pick: Pick; line: number | null; sport: string | null; competitions: string[]; minOdds: number; maxOdds: number;
  stakeKes: number; maxBetsPerDay: number; dailyLossLimitKes: number; minutesBefore: number;
}
interface Limits { minStakeKes: number; maxStakeKes: number; maxBetsPerDay: number; maxDailyLossKes: number; days: number; minOdds: number; maxOdds: number }
interface Recent { id: number; stake: number; odds: number; status: string; payout: number; createdAt: number; match: string; selection: string }
interface Results { bets: number; won: number; lost: number; open: number; staked: number; net: number }
interface State {
  rule: Rule | null; active: boolean; expiresAt: number | null; stoppedReason: string | null; houseEnabled: boolean;
  today: { bets: number; openStake: number; net: number; atRisk: number }; recent: Recent[]; limits: Limits;
  results: { all: Results; week: Results }; renewable: boolean;
}
interface PreviewMatch { matchId: number; match: string; competition: string; startTime: number; betAt: number; selection: string; odds: number; withinDailyCount: boolean }
interface Preview { stakeKes: number; total: number; wouldBet: number; matches: PreviewMatch[] }
interface Sport { slug: string; name: string; topCompetitions: { slug: string; name: string }[]; popularCompetitions: { slug: string; name: string }[] }

const ui = useUi();
const state = ref<State | null>(null);
const sports = ref<Sport[]>([]);
const busy = ref(false);
const agree = ref(false);
const preview = ref<Preview | null>(null);
const previewing = ref(false);
const period = ref<'week' | 'all'>('week');
const shown = computed(() => (state.value ? state.value.results[period.value] : null));
const form = ref<Rule>({
  pick: 'home', line: 2.5, sport: 'soccer', competitions: [], minOdds: 1.3, maxOdds: 2.2,
  stakeKes: 50, maxBetsPerDay: 3, dailyLossLimitKes: 300, minutesBefore: 60,
});

const PICKS: { value: Pick; label: string }[] = [
  { value: 'home', label: 'Home team to win' },
  { value: 'away', label: 'Away team to win' },
  { value: 'favourite', label: 'The favourite to win' },
  { value: 'draw', label: 'Draw' },
  { value: 'home_or_draw', label: 'Home team or draw (double chance)' },
  { value: 'away_or_draw', label: 'Away team or draw (double chance)' },
  { value: 'over', label: 'Over the goals/points line' },
  { value: 'under', label: 'Under the goals/points line' },
];
const WINDOWS = [15, 30, 60, 120, 240, 720];
const ou = computed(() => form.value.pick === 'over' || form.value.pick === 'under');
const leagues = computed(() => {
  const s = sports.value.find((x) => x.slug === form.value.sport);
  if (!s) return [];
  const seen = new Map<string, string>();
  for (const c of [...s.topCompetitions, ...s.popularCompetitions]) seen.set(c.slug, c.name);
  return [...seen].map(([slug, name]) => ({ slug, name }));
});
const stopped = computed(() => ({
  expired: t('It ran for 7 days and switched itself off.'),
  balance: t('Your balance was below the stake.'),
  break: t('Your account is on a break.'),
  account: t('Your account is not active.'),
  admin: t('EchoStake switched it off for your account.'),
  player: t('You switched it off.'),
} as Record<string, string>));
const statusLabel = (s: string) => ({ open: t('Open'), won: t('Won'), lost: t('Lost'), void: t('Void'), cashed_out: t('Cashed out') } as Record<string, string>)[s] ?? s;

async function load() {
  try {
    state.value = await get<State>('/me/auto-bet');
    if (state.value.rule) form.value = { ...state.value.rule, line: state.value.rule.line ?? 2.5 };
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : t('Could not load'), 'error');
  }
}
onMounted(async () => {
  void load();
  sports.value = (await get<{ sports: Sport[] }>('/sports').catch(() => ({ sports: [] }))).sports;
});

function toggleLeague(slug: string) {
  const c = form.value.competitions;
  form.value.competitions = c.includes(slug) ? c.filter((x) => x !== slug) : [...c, slug];
}
function setSport(slug: string | null) {
  form.value.sport = slug;
  form.value.competitions = [];
}

async function save() {
  busy.value = true;
  try {
    state.value = await put<State>('/me/auto-bet', ruleBody());
    agree.value = false;
    ui.toast(t('Auto Bet is on for {days} days', { days: state.value.limits.days }), 'success');
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : t('Could not save'), 'error');
  } finally {
    busy.value = false;
  }
}
function ruleBody() {
  return { ...form.value, line: ou.value ? form.value.line : null };
}
async function showPreview() {
  previewing.value = true;
  try {
    preview.value = await post<Preview>('/me/auto-bet/preview', ruleBody());
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : t('Could not load'), 'error');
  } finally {
    previewing.value = false;
  }
}
async function renew() {
  busy.value = true;
  try {
    state.value = await post<State>('/me/auto-bet/renew', {});
    ui.toast(t('Auto Bet is on for {days} days', { days: state.value.limits.days }), 'success');
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : t('Could not save'), 'error');
  } finally {
    busy.value = false;
  }
}
async function turnOff() {
  busy.value = true;
  try {
    state.value = await del<State>('/me/auto-bet');
    ui.toast(t('Auto Bet is off'), 'success');
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : t('Could not save'), 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="page narrow">
    <div class="page-title"><h1><AppIcon name="bolt" :size="22" /> {{ $t('Auto Bet') }}</h1></div>

    <template v-if="state">
      <div v-if="!state.houseEnabled" class="alert alert-warn">{{ $t('Auto Bet is switched off at the moment.') }}</div>

      <section class="card card-pad status" :class="{ on: state.active }">
        <div class="row between">
          <div>
            <strong>{{ state.active ? $t('Auto Bet is on') : $t('Auto Bet is off') }}</strong>
            <p v-if="state.active && state.expiresAt" class="muted small">{{ $t('Switches itself off on {date}', { date: dateTime(state.expiresAt) }) }}</p>
            <p v-else-if="state.stoppedReason" class="muted small">{{ stopped[state.stoppedReason] ?? '' }}</p>
          </div>
          <button v-if="state.active" class="btn btn-danger btn-sm" :disabled="busy" :aria-busy="busy" @click="turnOff">{{ $t('Turn off') }}</button>
        </div>
        <button v-if="state.renewable && state.houseEnabled" class="btn btn-sm renew" :disabled="busy" :aria-busy="busy" @click="renew">
          {{ $t('Keep the same rule on for {days} more days', { days: state.limits.days }) }}
        </button>
        <div class="today">
          <div><span class="muted small">{{ $t('Bets today') }}</span><strong>{{ state.today.bets }}<span v-if="state.rule"> / {{ state.rule.maxBetsPerDay }}</span></strong></div>
          <div><span class="muted small">{{ $t('Open stakes') }}</span><strong>{{ formatKES(state.today.openStake) }}</strong></div>
          <div><span class="muted small">{{ $t('Settled today') }}</span><strong :class="state.today.net >= 0 ? 'good' : 'bad'">{{ state.today.net >= 0 ? '+' : '−' }}{{ formatKES(Math.abs(state.today.net)) }}</strong></div>
        </div>
      </section>

      <section v-if="shown && state.results.all.bets" class="card card-pad">
        <div class="row between">
          <h2>{{ $t('Results') }}</h2>
          <div class="seg" role="group" :aria-label="$t('Results')">
            <button type="button" class="chip" :class="{ active: period === 'week' }" :aria-pressed="period === 'week'" @click="period = 'week'">{{ $t('Last 7 days') }}</button>
            <button type="button" class="chip" :class="{ active: period === 'all' }" :aria-pressed="period === 'all'" @click="period = 'all'">{{ $t('All time') }}</button>
          </div>
        </div>
        <div class="today">
          <div><span class="muted small">{{ $t('Bets') }}</span><strong>{{ shown.bets }}</strong></div>
          <div><span class="muted small">{{ $t('Won / lost / open') }}</span><strong>{{ shown.won }} / {{ shown.lost }} / {{ shown.open }}</strong></div>
          <div><span class="muted small">{{ $t('Staked') }}</span><strong>{{ formatKES(shown.staked) }}</strong></div>
        </div>
        <p class="net">
          <span class="muted small">{{ $t('Settled result') }}</span>
          <strong :class="shown.net >= 0 ? 'good' : 'bad'">{{ shown.net >= 0 ? '+' : '−' }}{{ formatKES(Math.abs(shown.net)) }}</strong>
        </p>
      </section>

      <form class="card card-pad" @submit.prevent="save">
        <h2>{{ $t('Your rule') }}</h2>
        <div class="field">
          <label for="ab-pick">{{ $t('Bet on') }}</label>
          <select id="ab-pick" v-model="form.pick" class="input">
            <option v-for="p in PICKS" :key="p.value" :value="p.value">{{ $t(p.label) }}</option>
          </select>
        </div>
        <div v-if="ou" class="field">
          <label for="ab-line">{{ $t('Line') }}</label>
          <input id="ab-line" v-model.number="form.line" class="input" type="number" min="0.5" step="1" required />
          <p class="muted small">{{ $t('A line ending in .5, e.g. 2.5 goals. Only matches offering that line are used.') }}</p>
        </div>
        <div class="field">
          <label for="ab-sport">{{ $t('Sport') }}</label>
          <select id="ab-sport" :value="form.sport ?? ''" class="input" @change="setSport(($event.target as HTMLSelectElement).value || null)">
            <option value="">{{ $t('Every sport') }}</option>
            <option v-for="s in sports" :key="s.slug" :value="s.slug">{{ s.name }}</option>
          </select>
        </div>
        <div v-if="leagues.length" class="field">
          <label>{{ $t('Leagues') }} <span class="muted small">{{ form.competitions.length ? $t('{n} chosen', { n: form.competitions.length }) : $t('every league') }}</span></label>
          <div class="chips">
            <button v-for="l in leagues" :key="l.slug" type="button" class="chip" :class="{ active: form.competitions.includes(l.slug) }" @click="toggleLeague(l.slug)">{{ l.name }}</button>
          </div>
        </div>
        <div class="grid">
          <div class="field"><label for="ab-min">{{ $t('Lowest odds') }}</label><input id="ab-min" v-model.number="form.minOdds" class="input" type="number" :min="state.limits.minOdds" :max="state.limits.maxOdds" step="0.05" required /></div>
          <div class="field"><label for="ab-max">{{ $t('Highest odds') }}</label><input id="ab-max" v-model.number="form.maxOdds" class="input" type="number" :min="state.limits.minOdds" :max="state.limits.maxOdds" step="0.05" required /></div>
          <div class="field"><label for="ab-stake">{{ $t('Stake per bet (KES)') }}</label><input id="ab-stake" v-model.number="form.stakeKes" class="input" type="number" :min="state.limits.minStakeKes" :max="state.limits.maxStakeKes" step="1" required /></div>
          <div class="field"><label for="ab-count">{{ $t('Bets a day, at most') }}</label><input id="ab-count" v-model.number="form.maxBetsPerDay" class="input" type="number" min="1" :max="state.limits.maxBetsPerDay" step="1" required /></div>
          <div class="field"><label for="ab-loss">{{ $t('Daily loss limit (KES)') }}</label><input id="ab-loss" v-model.number="form.dailyLossLimitKes" class="input" type="number" :min="form.stakeKes" :max="state.limits.maxDailyLossKes" step="1" required /></div>
          <div class="field">
            <label for="ab-when">{{ $t('Bet before kick-off') }}</label>
            <select id="ab-when" v-model.number="form.minutesBefore" class="input">
              <option v-for="w in WINDOWS" :key="w" :value="w">{{ w < 60 ? $t('{n} minutes', { n: w }) : w === 60 ? $t('1 hour') : $t('{n} hours', { n: w / 60 }) }}</option>
            </select>
          </div>
        </div>

        <div class="rules muted small">
          <p><AppIcon name="shield" :size="14" /> {{ $t('Single bets only, always the same stake - it never bets more to win back a loss.') }}</p>
          <p><AppIcon name="shield" :size="14" /> {{ $t('It stops for the day at your loss limit (open bets count as lost until they settle).') }}</p>
          <p><AppIcon name="shield" :size="14" /> {{ $t('It switches itself off after {days} days, and stops during a break or when your balance is too low.', { days: state.limits.days }) }}</p>
          <p><AppIcon name="bell" :size="14" /> {{ $t('You get a message for each bet it places, and every morning a summary of yesterday.') }}</p>
        </div>
        <button type="button" class="btn btn-sm preview-btn" :disabled="previewing" :aria-busy="previewing" @click="showPreview">
          <AppIcon name="eye" :size="14" /> {{ $t('Preview the next 24 hours') }}
        </button>
        <div v-if="preview" class="preview">
          <p v-if="!preview.total" class="muted small">{{ $t('No match in the next 24 hours fits this rule at today\'s odds.') }}</p>
          <template v-else>
            <p class="small">{{ $t('At today\'s odds it would place {n} bets of KES {stake} ({total} matches fit; the rest are over your daily count).', { n: preview.wouldBet, stake: preview.stakeKes, total: preview.total }) }}</p>
            <ul>
              <li v-for="m in preview.matches" :key="m.matchId" :class="{ skip: !m.withinDailyCount }">
                <div>
                  <div>{{ m.match }}</div>
                  <div class="muted small">{{ m.competition }} · {{ m.selection }} · {{ $t('bets at {time}', { time: dateTime(m.betAt) }) }}</div>
                </div>
                <div class="r">
                  <div>{{ odds(m.odds) }}</div>
                  <div v-if="!m.withinDailyCount" class="muted small">{{ $t('over daily count') }}</div>
                </div>
              </li>
            </ul>
            <p class="muted small">{{ $t('Odds can change before it bets. Nothing has been placed.') }}</p>
          </template>
        </div>
        <label class="agree"><input v-model="agree" type="checkbox" /> {{ $t('I understand Auto Bet places real bets from my balance.') }}</label>
        <button class="btn btn-primary" :disabled="busy || !agree || !state.houseEnabled" :aria-busy="busy">
          {{ state.active ? $t('Save and keep on for {days} days', { days: state.limits.days }) : $t('Turn on for {days} days', { days: state.limits.days }) }}
        </button>
      </form>

      <section v-if="state.recent.length" class="card">
        <h2 class="card-pad head">{{ $t('Recent Auto Bets') }}</h2>
        <RouterLink v-for="b in state.recent" :key="b.id" :to="`/mybets/${b.id}`" class="bet">
          <div>
            <div>{{ b.match }}</div>
            <div class="muted small">{{ b.selection }} · {{ odds(b.odds) }} · {{ timeAgo(b.createdAt) }}</div>
          </div>
          <div class="r">
            <div>{{ formatKES(b.stake) }}</div>
            <div class="small" :class="{ good: b.status === 'won', bad: b.status === 'lost' }">{{ statusLabel(b.status) }}<template v-if="b.status === 'won'"> {{ formatKES(b.payout) }}</template></div>
          </div>
        </RouterLink>
      </section>

      <p class="muted small">
        {{ $t('If betting stops being fun, set a deposit limit or take a break.') }}
        <RouterLink to="/account/responsible-gaming">{{ $t('Responsible gaming') }}</RouterLink>
      </p>
    </template>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 640px;
  margin: 0 auto;
}
h1 {
  display: flex;
  align-items: center;
  gap: 8px;
}
h2 {
  margin-bottom: 10px;
}
.row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.between {
  justify-content: space-between;
}
.status.on {
  border-color: color-mix(in srgb, var(--success) 60%, transparent);
}
.today {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}
.today > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 12px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  cursor: pointer;
}
.rules {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 6px 0 12px;
}
.rules p {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  margin: 0;
}
.renew {
  margin-top: 10px;
}
.seg {
  display: flex;
  gap: 6px;
}
.net {
  display: flex;
  justify-content: space-between;
  margin: 10px 0 0;
}
.preview-btn {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 10px;
}
.preview {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 12px;
}
.preview ul {
  list-style: none;
  margin: 6px 0;
  padding: 0;
  max-height: 320px;
  overflow-y: auto;
}
.preview li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 0;
  border-top: 1px solid var(--border);
}
.preview li.skip {
  opacity: 0.55;
}
.agree {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 12px;
}
.head {
  margin: 0;
  padding-bottom: 6px;
}
.bet {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  color: inherit;
  text-decoration: none;
}
.r {
  text-align: right;
}
.good {
  color: var(--success);
}
.bad {
  color: var(--danger);
}
@media (max-width: 480px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
