<script setup lang="ts">
// Auto Bet: the player's own rule that places single bets for them, with hard limits (server: services/autobet.ts).
import { computed, onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { del, get, put } from '@/api/client';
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
interface State {
  rule: Rule | null; active: boolean; expiresAt: number | null; stoppedReason: string | null; houseEnabled: boolean;
  today: { bets: number; openStake: number; net: number; atRisk: number }; recent: Recent[]; limits: Limits;
}
interface Sport { slug: string; name: string; topCompetitions: { slug: string; name: string }[]; popularCompetitions: { slug: string; name: string }[] }

const ui = useUi();
const state = ref<State | null>(null);
const sports = ref<Sport[]>([]);
const busy = ref(false);
const agree = ref(false);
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
    state.value = await put<State>('/me/auto-bet', { ...form.value, line: ou.value ? form.value.line : null });
    agree.value = false;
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
        <div class="today">
          <div><span class="muted small">{{ $t('Bets today') }}</span><strong>{{ state.today.bets }}<span v-if="state.rule"> / {{ state.rule.maxBetsPerDay }}</span></strong></div>
          <div><span class="muted small">{{ $t('Open stakes') }}</span><strong>{{ formatKES(state.today.openStake) }}</strong></div>
          <div><span class="muted small">{{ $t('Settled today') }}</span><strong :class="state.today.net >= 0 ? 'good' : 'bad'">{{ state.today.net >= 0 ? '+' : '−' }}{{ formatKES(Math.abs(state.today.net)) }}</strong></div>
        </div>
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
          <p><AppIcon name="bell" :size="14" /> {{ $t('Every morning you get a message with yesterday\'s Auto Bet results.') }}</p>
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
