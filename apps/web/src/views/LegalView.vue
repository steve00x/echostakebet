<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';

const route = useRoute();
const ui = useUi();

const company = computed(() => ui.brand.company || 'EchoStake');
const about = computed(() => {
  const operator = ui.brand.licence
    ? `${company.value} operates EchoStake under licence no. ${ui.brand.licence} issued by the Betting Control and Licensing Board of Kenya.`
    : `EchoStake is operated by ${company.value}.`;
  const test = ui.testPayments ? ' Deposits and withdrawals are currently simulated and have no monetary value.' : '';
  const data = ui.realData ? '' : ' Fixtures and teams shown are generated for testing.';
  return operator + test + data;
});
const contact = computed(() =>
  [ui.brand.supportPhone && `phone ${ui.brand.supportPhone}`, ui.brand.supportEmail && `email ${ui.brand.supportEmail}`].filter(Boolean).join(' or ') || 'our support team',
);

const PAGES = computed<Record<string, { title: string; sections: { h: string; p: string[] }[] }>>(() => ({
  terms: {
    title: 'Terms & Conditions',
    sections: [
      { h: '1. About this service', p: [about.value] },
      { h: '2. Eligibility', p: ['You must be 18 years or older to register. One account per person and phone number. We may ask you to verify your identity before withdrawals.', 'Betting, casino and other money games, deposits and withdrawals are only available to accounts with a Kenyan phone number, where EchoStake is licensed. Accounts from other countries can use the free features (live scores, statistics, the match centre and chat) but cannot stake or move money. Do not use EchoStake to bet where online betting is against the law.'] },
      { h: '3. Your account', p: ['Keep your password secret. You are responsible for activity on your account. We may suspend accounts that abuse the service, use multiple accounts or are involved in fraud.'] },
      { h: '4. Bets', p: [
        'A bet is accepted once it appears in My Bets. Odds may change before acceptance; you will be asked to confirm changed odds unless you have chosen to accept any change.',
        `Only one selection per match is allowed in a multi bet. Stakes from KES ${ui.config.stake.min} to KES ${ui.config.stake.max.toLocaleString()}; maximum payout per bet is ${formatKES(ui.config.stake.maxPayout)}.`,
      ] },
      { h: '5. Deposits & withdrawals', p: ['Deposits and withdrawals are made by M-Pesa to the phone number registered on your account. Withdrawals are paid only to that number.'] },
      { h: '6. Taxes', p: [`Excise duty (${Math.round(ui.config.tax.excise * 1000) / 10}%) is deducted from stakes and withholding tax (${Math.round(ui.config.tax.wht * 1000) / 10}%) from net winnings, as required by Kenyan law. The amounts are shown on your betslip.`] },
      { h: '7. Contact', p: [`Questions or complaints: contact ${contact.value}.`] },
      { h: '8. Changes', p: ['We may update these terms. Continued use means you accept the updated terms.'] },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    sections: [
      { h: 'Who we are', p: [`${company.value} is responsible for your personal data on EchoStake. Contact ${contact.value} about your data.`] },
      { h: 'What we store', p: ['Your phone number, a salted password hash, your bets, wallet and M-Pesa transactions, and basic security logs (such as login attempts and IP address).'] },
      { h: 'Why', p: ['To run your account, keep it secure, settle bets and enforce responsible-gaming limits.'] },
      { h: 'Chat', p: ['Chat messages and groups are stored so they can be shown to the people in them. Chats are moderated: to stop bullying, threats and scams, EchoStake moderators can read group and private chats and act on reports. Messages you delete are hidden from other players but kept for moderation.', 'Other players can find you in chat by your username, or by typing your full phone number, even before you have set up chat. They see your username (or, if you have none, a hidden number like 072****002), never your full number. You can turn off being found by number in Account > Security or on the Chat page.'] },
      { h: 'Cookies & storage', p: ['We use one httpOnly cookie to keep you signed in, and your browser storage for your betslip and theme. No advertising trackers are used.'] },
      { h: 'Your choices', p: ['You can delete your account from Password & account. This removes your phone number and signs you out everywhere.'] },
    ],
  },
  'responsible-gaming': {
    title: 'Responsible Gaming',
    sections: [
      { h: 'Stay in control', p: ['Only bet what you can afford to lose. Never chase losses. Gambling is entertainment, not a way to make money.'] },
      { h: 'Tools', p: ['Set a daily deposit limit or take a break of 24 hours up to 180 days from your account. During a break you cannot bet or deposit.'] },
      { h: 'Get help', p: ['If gambling is causing you harm, reach out to a counsellor or a gambling-support organisation in your area.'] },
    ],
  },
  rules: {
    title: 'Betting Rules',
    sections: [
      { h: 'Markets', p: ['1X2: home win, draw or away win at full time. Double Chance covers two of the three outcomes. Totals are settled on the combined score. Both Teams To Score requires each side to score at least once.', 'Two-way sports (basketball, tennis, rugby) include any tie-break needed to produce a winner.'] },
      { h: 'Handicaps, Draw No Bet and totals', p: ['Handicap: the line is applied to the home team’s score. If the adjusted result is level (only possible on whole-number lines) the bet is void and the stake returned.', 'Draw No Bet: if the match is drawn, the stake is returned.', 'Totals: if the total exactly equals a whole-number line, the bet is void and the stake returned.', 'All markets are settled on the final result including any extra time or overtime where the sport counts it (e.g. NBA, NHL); football markets are settled on 90 minutes plus stoppage time.'] },
      { h: 'Live betting', p: ['Markets are suspended briefly after a goal and when an outcome is effectively decided. On real fixtures, markets close at kick-off unless in-play betting is enabled.'] },
      { h: 'Goals, points and score markets', p: [
        'Correct score: the final score must match exactly; "Any other" wins if either team scores more than the highest score listed.',
        'Exact total, team totals, odd/even, clean sheet, winning margin and result & both teams to score are all settled on the final score. Team totals on a whole-number line that land exactly are void.',
        'Ice hockey and basketball final scores include overtime and, in ice hockey, the shoot-out winner, so those matches are never settled as a draw.',
      ] },
      { h: 'Postponed or abandoned matches', p: ['If a real fixture has no official result within 3 days of the scheduled kick-off, selections on it are void and stakes returned (multis continue without that leg).'] },
      { h: 'Cash out', p: ['Cash out offers are based on current odds and may change or become unavailable at any time.'] },
      { h: 'Jackpot', p: ['Predict all matches correctly to win the jackpot prize. Bonus prizes are paid for the stated number of correct picks.'] },
      { h: 'Crash', p: ['Each round has a crash point derived from a pre-committed seed. Cashing out before the crash pays stake × multiplier, less tax.'] },
    ],
  },
}));

const key = computed(() => (route.params.page as string) || 'terms');
const page = computed(() => PAGES.value[key.value]);
</script>

<template>
  <div class="page narrow">
    <nav class="chips">
      <RouterLink v-for="(p, k) in PAGES" :key="k" :to="`/legal/${k}`" class="chip" :class="{ active: k === key }">{{ p.title }}</RouterLink>
    </nav>
    <article v-if="page" class="card card-pad doc">
      <h1>{{ page.title }}</h1>
      <section v-for="s in page.sections" :key="s.h">
        <h2>{{ s.h }}</h2>
        <p v-for="(t, i) in s.p" :key="i" class="muted">{{ t }}</p>
      </section>
    </article>
    <div v-else class="card empty">Page not found.</div>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 760px;
  margin: 0 auto;
}
.chips {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
}
.doc h1 {
  margin-bottom: 14px;
}
.doc h2 {
  margin: 18px 0 6px;
}
</style>
