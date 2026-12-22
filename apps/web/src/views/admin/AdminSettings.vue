<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import SkeletonBlock from '@/components/ui/SkeletonBlock.vue';
import { ApiError, get, put } from '@/api/client';
import { useAsync } from '@/composables/useAsync';
import { useUi } from '@/stores/ui';

interface Settings {
  sportsbookEnabled: boolean; botEnabled: boolean; bettingEnabled: boolean; crashEnabled: boolean; registrationsEnabled: boolean; internationalSignups: boolean;
  minStakeKes: number; maxStakeKes: number; maxPayoutKes: number; exciseRate: number; whtRate: number;
  announcement: string; announcementLevel: 'info' | 'warning';
  oddsMargin: number; derivedExtraMargin: number; feedDailyBudget: number; feedInPlay: boolean;
  welcomeBonusEnabled: boolean; welcomeBonusPct: number; welcomeBonusMaxKes: number; welcomeMinDepositKes: number;
  firstBetRefundEnabled: boolean; firstBetRefundMaxKes: number;
  referralEnabled: boolean; referralRewardKes: number; referralMinDepositKes: number;
  freeBetMinOdds: number; freeBetDays: number;
  builderEnabled: boolean; builderMargin: number; partialCashoutEnabled: boolean;
  withdrawReviewKes: number; withdrawDailyCount: number; withdrawReviewNewAccountHours: number; withdrawReviewPlaythrough: boolean; withdrawReviewSharedIp: number;
  crashTournamentEnabled: boolean; crashTournamentMinStakeKes: number; crashTournamentPrizesKes: number[];
  virtualsEnabled: boolean; virtualsMargin: number; casinoEnabled: boolean; casinoEdge: number; ludoEnabled: boolean; ludoMultiplier: number; adminPayoutDailyKes: number;
  dualApprovalKes: number; bigBetKes: number; maxOutcomeLiabilityKes: number;
  smsDepositsEnabled: boolean; smsSenderIds: string; smsDepositFeeKes: number; smsAutoCreditMaxKes: number;
  darajaEnabled: boolean; manualPayType: 'phone' | 'till' | 'paybill'; manualPayNumber: string; manualPayName: string;
  payoutHoursStart: number; payoutHoursEnd: number; payoutLateMinutes: number; withdrawCancelEnabled: boolean; smsWithdrawalAlerts: boolean;
  smsDailyPerPlayerKes: number; smsMaxPerHour: number; mpesaLines: string; lineDailyLimitKes: number; adminAlertsSms: boolean; lowFloatKes: number; forwarderQuietHours: number; oddsCreditsAlert: number; chatNewAccountMinutes: number;
  crashHouseEdge: number; crashMaxWinKes: number; crashMaxRoundPayoutKes: number;
  vipEnabled: boolean; vipPriceKes: number;
}

const ui = useUi();
const { data, loading } = useAsync(() => get<{ settings: Settings }>('/admin/settings'));
const form = reactive<Partial<Settings>>({});
const saving = ref(false);

// Tournament prizes are edited as a comma-separated list: 1st, 2nd, 3rd...
const prizesText = ref('');
const prizesInvalid = computed(() => !/^\s*(\d+\s*(,\s*\d+\s*)*)?$/.test(prizesText.value) || prizesText.value.split(',').filter((x) => x.trim()).length > 20);

watch(data, (d) => {
  if (!d) return;
  Object.assign(form, d.settings);
  prizesText.value = (d.settings.crashTournamentPrizesKes ?? []).join(', ');
}, { immediate: true });
watch(prizesText, (v) => {
  if (prizesInvalid.value || !data.value) return;
  const arr = v.split(',').map((x) => x.trim()).filter(Boolean).map(Number);
  const cur = data.value.settings.crashTournamentPrizesKes ?? [];
  form.crashTournamentPrizesKes = arr.length === cur.length && arr.every((x, i) => x === cur[i]) ? cur : arr;
});

const dirty = computed(() => !!data.value && (Object.keys(form) as (keyof Settings)[]).some((k) => form[k] !== data.value!.settings[k]));
const invalid = computed(() => (form.minStakeKes ?? 0) > (form.maxStakeKes ?? 0) || prizesInvalid.value);

const TOGGLES = [
  { key: 'sportsbookEnabled', label: 'Sportsbook (the betting part)', hint: 'Off: sports betting, jackpots, virtuals, Auto Bet and offers are hidden and refused. Bets already placed still settle. Games, chat, scores and the bot keep working.' },
  { key: 'botEnabled', label: 'Bet Bot', hint: "Users' own multi-bookmaker bot (dashboard, Telegram and their agent). Off: scans and new bets are refused." },
  { key: 'bettingEnabled', label: 'Sports betting', hint: 'Turn off to pause all new bets (cash outs and settlement continue).' },
  { key: 'crashEnabled', label: 'Crash game', hint: 'Turn off to stop new crash bets.' },
  { key: 'virtualsEnabled', label: 'Virtual football', hint: 'Turn off to stop new virtual bets (rounds already bet on still settle).' },
  { key: 'ludoEnabled', label: 'Ludo', hint: 'Turn off to stop new Ludo games (games in progress can still be finished).' },
  { key: 'casinoEnabled', label: 'Casino (Dice, Mines)', hint: 'Turn off to stop new casino games (a Mines game in progress can still be finished).' },
  { key: 'registrationsEnabled', label: 'New registrations', hint: 'Turn off to temporarily close sign-ups.' },
  { key: 'internationalSignups', label: 'Sign-ups from other countries', hint: 'Numbers outside Kenya get scores, stats and chat only (no betting or payments). Each costs an international SMS code.' },
] as const;

async function save() {
  if (!data.value) return;
  const patch = Object.fromEntries((Object.keys(form) as (keyof Settings)[]).filter((k) => form[k] !== data.value!.settings[k]).map((k) => [k, form[k]]));
  saving.value = true;
  try {
    const r = await put<{ settings: Settings }>('/admin/settings', patch);
    data.value = r;
    ui.toast('Settings saved', 'success');
    ui.loadConfig();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Failed to save', 'error');
  } finally {
    saving.value = false;
  }
}

function reset() {
  if (!data.value) return;
  Object.assign(form, data.value.settings);
  prizesText.value = (data.value.settings.crashTournamentPrizesKes ?? []).join(', ');
}
</script>

<template>
  <SkeletonBlock v-if="loading" :rows="6" :height="48" />
  <form v-else class="st" @submit.prevent="save">
    <section class="card card-pad">
      <h2><AppIcon name="settings" :size="18" /> Features</h2>
      <label v-for="t in TOGGLES" :key="t.key" class="tg">
        <span><strong>{{ t.label }}</strong><span class="muted small">{{ t.hint }}</span></span>
        <span class="switch"><input v-model="form[t.key]" type="checkbox" :aria-label="t.label" /><span /></span>
      </label>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="ticket" :size="18" /> Betting limits &amp; tax</h2>
      <div class="grid">
        <div class="field"><label for="s-min">Minimum stake (KES)</label><input id="s-min" v-model.number="form.minStakeKes" class="input" type="number" min="1" :aria-invalid="invalid" /></div>
        <div class="field"><label for="s-max">Maximum stake (KES)</label><input id="s-max" v-model.number="form.maxStakeKes" class="input" type="number" min="10" :aria-invalid="invalid" /></div>
        <div class="field"><label for="s-pay">Maximum payout (KES)</label><input id="s-pay" v-model.number="form.maxPayoutKes" class="input" type="number" min="1000" /></div>
        <div class="field"><label for="s-ex">Excise duty (0–0.5)</label><input id="s-ex" v-model.number="form.exciseRate" class="input" type="number" step="0.005" min="0" max="0.5" /></div>
        <div class="field"><label for="s-wht">Withholding tax (0–0.5)</label><input id="s-wht" v-model.number="form.whtRate" class="input" type="number" step="0.005" min="0" max="0.5" /></div>
      </div>
      <p v-if="invalid" class="field-error">Minimum stake cannot exceed maximum stake.</p>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="trend" :size="18" /> Real-data feed</h2>
      <p class="muted small">Applies when the server runs with DATA_SOURCE=oddsapi.</p>
      <div class="grid">
        <div class="field"><label for="s-margin">Odds margin (0–0.25)</label><input id="s-margin" v-model.number="form.oddsMargin" class="input" type="number" step="0.005" min="0" max="0.25" /></div>
        <div class="field"><label for="s-dmargin">Extra margin on derived markets</label><input id="s-dmargin" v-model.number="form.derivedExtraMargin" class="input" type="number" step="0.005" min="0" max="0.25" /></div>
        <div class="field"><label for="s-budget">Daily credit budget</label><input id="s-budget" v-model.number="form.feedDailyBudget" class="input" type="number" min="0" step="10" /></div>
        <div class="field"><label for="s-credits">Warn when credits left drop below (0 = off)</label><input id="s-credits" v-model.number="form.oddsCreditsAlert" class="input" type="number" min="0" step="100" /></div>
      </div>
      <label class="tg">
        <span><strong>In-play betting on real matches</strong><span class="muted small">Keeps markets open during play and refreshes odds every 10 minutes per league (much higher credit use). Off: markets close at kick-off.</span></span>
        <span class="switch"><input v-model="form.feedInPlay" type="checkbox" aria-label="In-play betting on real matches" /><span /></span>
      </label>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="gift" :size="18" /> Bonuses (paid as free bets)</h2>
      <label class="tg">
        <span><strong>Welcome bonus</strong><span class="muted small">Free bet on the first deposit.</span></span>
        <span class="switch"><input v-model="form.welcomeBonusEnabled" type="checkbox" aria-label="Welcome bonus" /><span /></span>
      </label>
      <div class="grid">
        <div class="field"><label for="s-wpct">Share of first deposit (1 = 100%)</label><input id="s-wpct" v-model.number="form.welcomeBonusPct" class="input" type="number" step="0.05" min="0" max="2" /></div>
        <div class="field"><label for="s-wmax">Maximum free bet (KES)</label><input id="s-wmax" v-model.number="form.welcomeBonusMaxKes" class="input" type="number" min="0" /></div>
        <div class="field"><label for="s-wmin">Minimum first deposit (KES)</label><input id="s-wmin" v-model.number="form.welcomeMinDepositKes" class="input" type="number" min="1" /></div>
      </div>
      <label class="tg">
        <span><strong>First bet refund</strong><span class="muted small">If a player's first sports bet loses, refund the stake as a free bet.</span></span>
        <span class="switch"><input v-model="form.firstBetRefundEnabled" type="checkbox" aria-label="First bet refund" /><span /></span>
      </label>
      <div class="grid">
        <div class="field"><label for="s-rmax">Maximum refund (KES)</label><input id="s-rmax" v-model.number="form.firstBetRefundMaxKes" class="input" type="number" min="0" /></div>
      </div>
      <label class="tg">
        <span><strong>Refer a friend</strong><span class="muted small">Free bet for the referrer when the friend's first deposit qualifies.</span></span>
        <span class="switch"><input v-model="form.referralEnabled" type="checkbox" aria-label="Refer a friend" /><span /></span>
      </label>
      <div class="grid">
        <div class="field"><label for="s-refr">Reward (KES)</label><input id="s-refr" v-model.number="form.referralRewardKes" class="input" type="number" min="0" /></div>
        <div class="field"><label for="s-refm">Friend's minimum deposit (KES)</label><input id="s-refm" v-model.number="form.referralMinDepositKes" class="input" type="number" min="1" /></div>
      </div>
      <div class="grid">
        <div class="field"><label for="s-fbo">Free bet minimum odds</label><input id="s-fbo" v-model.number="form.freeBetMinOdds" class="input" type="number" step="0.05" min="1" /></div>
        <div class="field"><label for="s-fbd">Free bet valid for (days)</label><input id="s-fbd" v-model.number="form.freeBetDays" class="input" type="number" min="1" max="365" /></div>
      </div>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="layers" :size="18" /> Bet features</h2>
      <label class="tg">
        <span><strong>Bet builder</strong><span class="muted small">Same-match combinations priced from the score model (football and ice hockey, before kick-off).</span></span>
        <span class="switch"><input v-model="form.builderEnabled" type="checkbox" aria-label="Bet builder" /><span /></span>
      </label>
      <div class="grid">
        <div class="field"><label for="s-bbm">Bet builder margin (0–0.5)</label><input id="s-bbm" v-model.number="form.builderMargin" class="input" type="number" step="0.01" min="0" max="0.5" /></div>
      </div>
      <label class="tg">
        <span><strong>Partial cash out</strong><span class="muted small">Let players cash out part of a bet and leave the rest riding.</span></span>
        <span class="switch"><input v-model="form.partialCashoutEnabled" type="checkbox" aria-label="Partial cash out" /><span /></span>
      </label>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="shield" :size="18" /> Withdrawal safety checks</h2>
      <p class="muted small">A withdrawal that matches any check is held for your approval under Payments → Needs review. The money is held, not lost.</p>
      <div class="grid">
        <div class="field"><label for="s-wrk">Review withdrawals from (KES)</label><input id="s-wrk" v-model.number="form.withdrawReviewKes" class="input" type="number" min="50" /></div>
        <div class="field"><label for="s-apd">Admin M-Pesa sends per day, all admins (KES, 0 = off)</label><input id="s-apd" v-model.number="form.adminPayoutDailyKes" class="input" type="number" min="0" step="1000" /></div>
        <div class="field"><label for="s-dual">Two approvals from (KES, 0 = off)</label><input id="s-dual" v-model.number="form.dualApprovalKes" class="input" type="number" min="0" step="1000" /></div>
        <div class="field"><label for="s-big">Big-bet alert from stake (KES)</label><input id="s-big" v-model.number="form.bigBetKes" class="input" type="number" min="10" step="10" /></div>
        <div class="field"><label for="s-exp">Most we may pay on one outcome (KES, 0 = off)</label><input id="s-exp" v-model.number="form.maxOutcomeLiabilityKes" class="input" type="number" min="0" step="10000" /></div>
        <div class="field"><label for="s-wdc">Most withdrawals per day</label><input id="s-wdc" v-model.number="form.withdrawDailyCount" class="input" type="number" min="1" max="100" /></div>
        <div class="field"><label for="s-wna">Review accounts younger than (hours, 0 = off)</label><input id="s-wna" v-model.number="form.withdrawReviewNewAccountHours" class="input" type="number" min="0" /></div>
        <div class="field"><label for="s-wip">Review when this many other accounts share the IP (0 = off)</label><input id="s-wip" v-model.number="form.withdrawReviewSharedIp" class="input" type="number" min="0" max="100" /></div>
      </div>
      <label class="tg">
        <span><strong>Review unplayed deposits</strong><span class="muted small">Hold when a player has staked less than they deposited (money in and straight out).</span></span>
        <span class="switch"><input v-model="form.withdrawReviewPlaythrough" type="checkbox" aria-label="Review unplayed deposits" /><span /></span>
      </label>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="phone" :size="18" /> M-PESA: Daraja and SMS deposits</h2>
      <label class="tg">
        <span><strong>Use Daraja</strong><span class="muted small">STK prompts, automatic payouts and Safaricom checks. Off = nothing is sent to Safaricom: players send money to the number below, and withdrawals wait for you to send them from the business phone and enter the M-PESA code.</span></span>
        <span class="switch"><input v-model="form.darajaEnabled" type="checkbox" aria-label="Use Daraja" /><span /></span>
      </label>
      <div v-if="ui.config.payments.simulatorLocked" class="alert alert-info small">This server has no Daraja keys (MPESA_MODE=simulated), so Daraja stays off whatever this switch says: players send money to the number below and you send withdrawals from the business phone. The simulator is off on a live server.</div>
      <div v-if="form.darajaEnabled === false && !form.smsDepositsEnabled" class="alert alert-warn small">Daraja is off and SMS deposits are off: players have no way to deposit. Turn on "Read deposits from SMS" below.</div>
      <div class="grid">
        <div class="field">
          <label for="s-mpt">Players send money to</label>
          <select id="s-mpt" v-model="form.manualPayType" class="input">
            <option value="phone">A phone number (Send Money)</option>
            <option value="till">A Till (Buy Goods)</option>
            <option value="paybill">A Paybill</option>
          </select>
        </div>
        <div class="field"><label for="s-mpn">Number</label><input id="s-mpn" v-model="form.manualPayNumber" class="input num" maxlength="20" inputmode="numeric" placeholder="e.g. 0711 222 333" /></div>
        <div class="field"><label for="s-mpname">Name M-PESA shows to the payer</label><input id="s-mpname" v-model="form.manualPayName" class="input" maxlength="60" placeholder="So players can check before paying" /></div>
      </div>
      <p class="muted small">This number appears on the Deposit page when SMS deposits are on. It must be the phone, Till or Paybill whose M-PESA SMS the business phone receives.</p>
      <h3 class="sub-h">Limits per player (SMS deposits)</h3>
      <div class="grid">
        <div class="field"><label for="s-sdp">Most per player per day before holding (KES, 0 = off)</label><input id="s-sdp" v-model.number="form.smsDailyPerPlayerKes" class="input" type="number" min="0" step="1000" /></div>
        <div class="field"><label for="s-smh">Most deposits per player per hour (0 = off)</label><input id="s-smh" v-model.number="form.smsMaxPerHour" class="input" type="number" min="0" max="100" /></div>
      </div>
      <h3 class="sub-h">Business lines</h3>
      <div class="grid">
        <div class="field wide"><label for="s-lines">Lines, "key:Label" comma separated</label><input id="s-lines" v-model="form.mpesaLines" class="input" maxlength="300" placeholder="A:Line 1 0711…, B:Line 2 0722…" /></div>
        <div class="field"><label for="s-lim">M-PESA daily send limit per line (KES, 0 = off)</label><input id="s-lim" v-model.number="form.lineDailyLimitKes" class="input" type="number" min="0" step="10000" /></div>
      </div>
      <p class="muted small">Each phone's forwarder adds its key to the address, e.g. <code>…/payments/sms/&lt;secret&gt;?line=A</code>. Balances and daily sends are tracked per line, and payouts suggest the line with enough money.</p>
      <h3 class="sub-h">Alerts to the payments team</h3>
      <div class="grid">
        <div class="field"><label for="s-lowf">Warn when a line's balance is below (KES, 0 = off)</label><input id="s-lowf" v-model.number="form.lowFloatKes" class="input" type="number" min="0" step="1000" /></div>
        <div class="field"><label for="s-newchat">New chat accounts: no photos, voice notes or links, and 5 messages a minute, for their first (minutes, 0 = off)</label><input id="s-newchat" v-model.number="form.chatNewAccountMinutes" class="input" type="number" min="0" max="10080" step="5" /></div>
        <div class="field"><label for="s-quiet">Warn when the forwarder phone is quiet for (hours, during payout hours, 0 = off)</label><input id="s-quiet" v-model.number="form.forwarderQuietHours" class="input" type="number" min="0" max="48" step="1" /></div>
      </div>
      <label class="tg">
        <span><strong>Also text admins</strong><span class="muted small">Payments to assign, claims to check, late payouts, low balance. Always shown in the app and as a push notification.</span></span>
        <span class="switch"><input v-model="form.adminAlertsSms" type="checkbox" aria-label="Also text admins" /><span /></span>
      </label>
      <h3 class="sub-h">Withdrawals sent from the business phone</h3>
      <div class="grid">
        <div class="field"><label for="s-phs">Payout hours from (0–23)</label><input id="s-phs" v-model.number="form.payoutHoursStart" class="input" type="number" min="0" max="23" /></div>
        <div class="field"><label for="s-phe">Payout hours until (0–23, same = 24 hours)</label><input id="s-phe" v-model.number="form.payoutHoursEnd" class="input" type="number" min="0" max="23" /></div>
        <div class="field"><label for="s-plm">Flag as late after (minutes)</label><input id="s-plm" v-model.number="form.payoutLateMinutes" class="input" type="number" min="5" max="2880" /></div>
      </div>
      <label class="tg">
        <span><strong>Text the player from EchoStake when a withdrawal is sent</strong><span class="muted small">Follows M-PESA's own message automatically. You can also send it from Payouts to send.</span></span>
        <span class="switch"><input v-model="form.smsWithdrawalAlerts" type="checkbox" aria-label="Text the player when a withdrawal is sent" /><span /></span>
      </label>
      <label class="tg">
        <span><strong>VIP membership</strong><span class="muted small">Players can buy the gold crown for 30 days from their wallet. It never renews by itself.</span></span>
        <span class="switch"><input v-model="form.vipEnabled" type="checkbox" aria-label="VIP membership" /><span /></span>
      </label>
      <div class="grid">
        <div class="field"><label for="s-vipp">VIP price per 30 days (KES)</label><input id="s-vipp" v-model.number="form.vipPriceKes" class="input" type="number" min="1" max="100000" /></div>
      </div>
      <label class="tg">
        <span><strong>Players can cancel a waiting withdrawal</strong><span class="muted small">Only before anyone starts sending it; the money goes straight back to their wallet.</span></span>
        <span class="switch"><input v-model="form.withdrawCancelEnabled" type="checkbox" aria-label="Players can cancel a waiting withdrawal" /><span /></span>
      </label>
      <label class="tg">
        <span><strong>Read deposits from SMS</strong><span class="muted small">Only messages from the senders below are read; everything else is dropped unread.</span></span>
        <span class="switch"><input v-model="form.smsDepositsEnabled" type="checkbox" aria-label="Read deposits from SMS" /><span /></span>
      </label>
      <div class="grid">
        <div class="field"><label for="s-smss">Allowed senders (comma separated)</label><input id="s-smss" v-model="form.smsSenderIds" class="input" maxlength="120" /></div>
        <div class="field"><label for="s-smsf">Fee kept per SMS deposit (KES)</label><input id="s-smsf" v-model.number="form.smsDepositFeeKes" class="input" type="number" min="0" max="1000" /></div>
        <div class="field"><label for="s-smsm">Credit straight away up to (KES)</label><input id="s-smsm" v-model.number="form.smsAutoCreditMaxKes" class="input" type="number" min="10" step="10" /></div>
      </div>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="rocket" :size="18" /> Crash: house edge and payout limits</h2>
      <p class="muted small">The edge applies to new rounds; each round keeps the edge it was played with, so the fairness check still works. The limits are shown to players in the game rules.</p>
      <div class="grid">
        <div class="field"><label for="s-che">House edge (0.06 = 6%)</label><input id="s-che" v-model.number="form.crashHouseEdge" class="input" type="number" min="0.01" max="0.15" step="0.01" /></div>
        <div class="field"><label for="s-cmw">Most one bet can win (KES, 0 = no limit)</label><input id="s-cmw" v-model.number="form.crashMaxWinKes" class="input" type="number" min="0" step="1000" /></div>
        <div class="field"><label for="s-cmr">Most one round can pay in total (KES, 0 = no limit)</label><input id="s-cmr" v-model.number="form.crashMaxRoundPayoutKes" class="input" type="number" min="0" step="10000" /></div>
      </div>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="rocket" :size="18" /> Crash weekly tournament</h2>
      <label class="tg">
        <span><strong>Weekly tournament</strong><span class="muted small">Ranks players by their best cash-out each week (Monday to Sunday). Prizes are paid as free bets every Monday.</span></span>
        <span class="switch"><input v-model="form.crashTournamentEnabled" type="checkbox" aria-label="Weekly tournament" /><span /></span>
      </label>
      <div class="grid">
        <div class="field"><label for="s-tms">Minimum stake to count (KES)</label><input id="s-tms" v-model.number="form.crashTournamentMinStakeKes" class="input" type="number" min="1" /></div>
        <div class="field wide"><label for="s-tp">Prizes in KES: 1st, 2nd, 3rd… (up to 20)</label><input id="s-tp" v-model="prizesText" class="input" inputmode="numeric" :aria-invalid="prizesInvalid" placeholder="1000, 500, 300" /></div>
      </div>
      <p v-if="prizesInvalid" class="field-error">Enter whole numbers separated by commas, up to 20 prizes.</p>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="gamepad" :size="18" /> Virtual football &amp; casino</h2>
      <div class="grid">
        <div class="field"><label for="s-vm">Virtual football margin (0–0.3)</label><input id="s-vm" v-model.number="form.virtualsMargin" class="input" type="number" step="0.01" min="0" max="0.3" /></div>
        <div class="field"><label for="s-ce">Casino house edge (0.005–0.1)</label><input id="s-ce" v-model.number="form.casinoEdge" class="input" type="number" step="0.005" min="0.005" max="0.1" /></div>
        <div class="field"><label for="s-lm">Ludo win multiplier (1.2–1.98)</label><input id="s-lm" v-model.number="form.ludoMultiplier" class="input" type="number" step="0.01" min="1.2" max="1.98" /></div>
      </div>
      <p class="muted small">A new virtual margin applies to rounds created after you save (about 9 minutes ahead). The Ludo multiplier applies to new games; skilled players can beat the computer more than half the time, so watch Ludo on the Finance page.</p>
    </section>

    <section class="card card-pad">
      <h2><AppIcon name="megaphone" :size="18" /> Site announcement</h2>
      <div class="field">
        <label for="s-ann">Banner text (leave empty to hide) · {{ form.announcement?.length ?? 0 }}/240</label>
        <input id="s-ann" v-model="form.announcement" class="input" maxlength="240" placeholder="e.g. Scheduled maintenance tonight at 23:00 EAT" />
      </div>
      <div class="field">
        <label for="s-lvl">Style</label>
        <select id="s-lvl" v-model="form.announcementLevel" class="input"><option value="info">Information</option><option value="warning">Warning</option></select>
      </div>
    </section>

    <div class="actions">
      <span v-if="dirty" class="muted small">You have unsaved changes</span>
      <button type="button" class="btn btn-ghost btn-sm" :disabled="!dirty || saving" @click="reset">Discard</button>
      <button class="btn btn-primary btn-sm" :disabled="!dirty || invalid || saving">{{ saving ? 'Saving…' : 'Save settings' }}</button>
    </div>
  </form>
</template>

<style scoped>
.sub-h {
  margin: 14px 0 0;
  font-size: var(--fs-md, 1rem);
}
.st {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 900px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-md);
  margin-bottom: 12px;
}
.tg {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
  cursor: pointer;
}
.tg strong {
  display: block;
}
.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.actions {
  position: sticky;
  bottom: 12px;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  padding: 12px;
  border-radius: var(--r-lg);
  background: color-mix(in srgb, var(--surface) 90%, transparent);
  backdrop-filter: blur(10px);
  border: 1px solid var(--border);
}
.actions .muted {
  margin-right: auto;
}
@media (max-width: 700px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
<style scoped>
.field.wide {
  grid-column: span 2;
}
@media (max-width: 760px) {
  .field.wide {
    grid-column: auto;
  }
}
.warnline {
  margin: 4px 0 10px;
  color: var(--warn);
  font-weight: 700;
}
</style>
