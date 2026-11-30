<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();

const PAGES: Record<string, { title: string; sections: { h: string; p: string[] }[] }> = {
  terms: {
    title: 'Terms & Conditions',
    sections: [
      { h: '1. About this service', p: ['EchoStake is a demonstration sports-betting platform. All funds, deposits, withdrawals, bets and winnings are simulated and have no monetary value. Fixtures, teams and players are fictional.'] },
      { h: '2. Eligibility', p: ['You must be 18 years or older to register. One account per person and phone number.'] },
      { h: '3. Your account', p: ['Keep your password secret. You are responsible for activity on your account. We may suspend accounts that abuse the service.'] },
      { h: '4. Bets', p: ['A bet is accepted once it appears in My Bets. Odds may change before acceptance; you will be asked to confirm changed odds unless you have chosen to accept any change.', 'Only one selection per match is allowed in a multi bet. Maximum payout per bet is KES 1,000,000 (simulated).'] },
      { h: '5. Taxes', p: ['For realism, the demo applies configurable excise duty on stakes and withholding tax on net winnings. Rates shown on the betslip are the ones applied.'] },
      { h: '6. Changes', p: ['We may update these terms. Continued use means you accept the updated terms.'] },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    sections: [
      { h: 'What we store', p: ['Your phone number, a salted password hash, your bets, simulated wallet transactions and basic security logs (such as login attempts and IP address).'] },
      { h: 'Why', p: ['To run your account, keep it secure, settle bets and enforce responsible-gaming limits.'] },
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
      { h: 'Postponed or abandoned matches', p: ['If a real fixture has no official result within 14 hours of the scheduled kick-off, selections on it are void and stakes returned (multis continue without that leg).'] },
      { h: 'Cash out', p: ['Cash out offers are based on current odds and may change or become unavailable at any time.'] },
      { h: 'Jackpot', p: ['Predict all matches correctly to win the jackpot prize. Bonus prizes are paid for the stated number of correct picks.'] },
      { h: 'Crash', p: ['Each round has a crash point derived from a pre-committed seed. Cashing out before the crash pays stake × multiplier, less tax.'] },
    ],
  },
};

const key = computed(() => (route.params.page as string) || 'terms');
const page = computed(() => PAGES[key.value]);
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
