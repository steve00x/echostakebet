<script setup lang="ts">
import { computed, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import PageHeader from '@/components/ui/PageHeader.vue';
import { useUi } from '@/stores/ui';
import { formatKES } from '@/utils/format';
import { t as tr } from '@/i18n';

const ui = useUi();
const q = ref('');
const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
const kes = (v: number) => formatKES(v * 100);

interface Faq { q: string; a: string }
// Questions and answers go through tr() so they show in the chosen language;
// amounts and limits come from the live config.
const TOPICS = computed<{ id: string; title: string; icon: string; items: Faq[] }[]>(() => {
  const c = ui.config;
  return [
    {
      id: 'account', title: tr('Account'), icon: 'user', items: [
        { q: tr('How do I open an account?'), a: tr('Tap Join, enter your Safaricom number and a password, confirm you are 18 or older, then enter the 6-digit code we send by SMS.') },
        { q: tr('I forgot my password'), a: tr('Use "Forgot password" on the log-in page. We send a code by SMS to your registered number so you can set a new password.') },
        { q: tr('Can I change my phone number?'), a: tr('Your phone number is your M-Pesa wallet, so it cannot be changed on the site. Contact support and we will help after verifying your identity.') },
        { q: tr('How do I close my account?'), a: tr('Go to Account → Password & account → Delete account. Any balance should be withdrawn first.') },
      ],
    },
    {
      id: 'payments', title: tr('Deposits & withdrawals'), icon: 'wallet', items: [
        { q: tr('How do I deposit?'), a: tr('Go to Deposit, enter an amount between {min} and {max} and confirm. An M-Pesa prompt appears on your phone; enter your PIN and the money is in your wallet within seconds.', { min: kes(c.payments.depositMinKes), max: kes(c.payments.depositMaxKes) }) },
        { q: tr('My deposit has not arrived'), a: tr('If you entered your PIN and received an M-Pesa confirmation SMS, the deposit is credited automatically, even if the page timed out. If it is still missing after 10 minutes, contact support with the M-Pesa code.') },
        { q: tr('How do I withdraw?'), a: tr('Go to Withdraw and enter between {min} and {max}. Winnings are sent by M-Pesa to your registered number only.', { min: kes(c.payments.withdrawMinKes), max: kes(c.payments.withdrawMaxKes) }) },
        { q: tr('Are there fees?'), a: tr('We do not charge deposit or withdrawal fees. Standard M-Pesa charges from Safaricom may apply.') },
      ],
    },
    {
      id: 'betting', title: tr('Betting'), icon: 'ticket', items: [
        { q: tr('How do I place a bet?'), a: tr('Tap the odds you want to add them to your betslip, enter a stake ({min} to {max}) and tap Place bet. You can combine up to {n} matches in one multi bet.', { min: kes(c.stake.min), max: kes(c.stake.max), n: c.stake.maxSelections }) },
        { q: tr('What taxes apply?'), a: tr('As required by Kenyan law, excise duty of {excise} is deducted from your stake and withholding tax of {wht} from net winnings. Both are shown on the betslip before you place a bet.', { excise: pct(c.tax.excise), wht: pct(c.tax.wht) }) },
        { q: tr('What is cash out?'), a: tr('Cash out lets you settle a bet early for the amount offered, based on current odds. You can also cash out part of a bet and leave the rest riding. Offers change with the game and may be unavailable at times.') },
        { q: tr('What is a bet builder?'), a: tr('A bet builder combines several selections from the same match, such as a team to win and over 2.5 goals, into one bet. We price them together because they are linked, so the odds can differ from a normal multi.') },
        { q: tr('A match was postponed'), a: tr('If a match has no official result within 14 hours of kick-off, selections on it are void. Single bets are refunded; multi bets continue without that match.') },
        { q: tr('How are markets settled?'), a: tr('All markets are settled on the official final result. Full rules for every market are on the Betting rules page.') },
      ],
    },
    {
      id: 'bonuses', title: tr('Free bets & bonuses'), icon: 'gift', items: [
        { q: tr('How do free bets work?'), a: tr('Choose a free bet in your betslip instead of a stake. If it wins, you get the winnings; the free bet amount itself is not paid out. Free bets have a minimum total odds and an expiry date.') },
        { q: tr('How do I invite friends?'), a: tr('Open Refer a friend in your account, share your link, and you get a free bet when a friend joins and makes a qualifying first deposit.') },
      ],
    },
    {
      id: 'games', title: tr('Jackpot & Crash'), icon: 'rocket', items: [
        { q: tr('How does the jackpot work?'), a: tr('Predict the result of every match in the jackpot. Getting them all right wins the main prize; bonus prizes are paid for the number of correct picks stated on the jackpot.') },
        { q: tr('How does Crash work?'), a: tr('Place up to two bets before take-off. The multiplier rises until the round crashes; cash out before then to win stake × multiplier.') },
        { q: tr('Is Crash fair?'), a: tr('Every crash point is fixed before betting opens and published as a hash. After the round you can check it yourself with the fairness check on the Crash page.') },
      ],
    },
    {
      id: 'safer', title: tr('Safer gambling'), icon: 'shield', items: [
        { q: tr('How can I limit my spending?'), a: tr('Set a daily deposit limit under Account → Responsible gaming. Lowering a limit takes effect immediately.') },
        { q: tr('Can I take a break?'), a: tr('Yes. Choose a break from 24 hours up to 180 days under Responsible gaming. During a break you cannot deposit or bet.') },
        { q: tr('Who can play?'), a: tr('Only adults aged 18 and over. Underage accounts are closed and any balance is refunded.') },
      ],
    },
  ];
});

const filtered = computed(() => {
  const term = q.value.trim().toLowerCase();
  if (!term) return TOPICS.value;
  return TOPICS.value
    .map((t) => ({ ...t, items: t.items.filter((f) => `${f.q} ${f.a}`.toLowerCase().includes(term)) }))
    .filter((t) => t.items.length);
});
const total = computed(() => filtered.value.reduce((n, t) => n + t.items.length, 0));

const wa = computed(() => (ui.brand.whatsapp ? `https://wa.me/${ui.brand.whatsapp}?text=${encodeURIComponent(tr('Hello EchoStake support, I need help with '))}` : ''));
const tel = computed(() => (ui.brand.supportPhone ? `tel:${ui.brand.supportPhone.replace(/\s/g, '')}` : ''));
</script>

<template>
  <div class="page help">
    <PageHeader :eyebrow="$t('Support')" :title="$t('Help & FAQ')" icon="help" :subtitle="$t('Answers to common questions, and how to reach us.')" />

    <div class="search">
      <AppIcon name="search" :size="18" />
      <input v-model="q" type="search" :placeholder="$t('Search help, e.g. deposit, cash out, jackpot')" :aria-label="$t('Search help')" />
    </div>

    <nav v-if="!q" class="topics" :aria-label="$t('Help topics')">
      <a v-for="t in TOPICS" :key="t.id" :href="`#${t.id}`" class="topic card">
        <span class="ti"><AppIcon :name="t.icon" :size="20" /></span>
        <strong>{{ t.title }}</strong>
        <span class="small muted">{{ $t('{n} answers', { n: t.items.length }) }}</span>
      </a>
    </nav>

    <p v-if="q && !total" class="card card-pad muted">{{ $t('No answers match “{q}”. Try another word, or contact us below.', { q }) }}</p>

    <section v-for="t in filtered" :id="t.id" :key="t.id" class="group">
      <h2><AppIcon :name="t.icon" :size="18" /> {{ t.title }}</h2>
      <div class="card faqs">
        <details v-for="f in t.items" :key="f.q" :open="!!q">
          <summary>{{ f.q }}</summary>
          <p class="muted">{{ f.a }}</p>
        </details>
      </div>
    </section>

    <section class="contact card card-pad">
      <div>
        <h2>{{ $t('Still need help?') }}</h2>
        <p class="muted small">{{ $t('Our team replies fastest on WhatsApp. Have your phone number and any M-Pesa code ready.') }}</p>
      </div>
      <div class="ways">
        <button type="button" class="btn btn-primary way" @click="ui.chatOpen = true"><AppIcon name="chat" :size="18" /> {{ $t('Ask the assistant') }}</button>
        <a v-if="wa" :href="wa" target="_blank" rel="noopener" class="btn way wa"><AppIcon name="chat" :size="18" /> {{ $t('Chat on WhatsApp') }}</a>
        <a v-if="tel" :href="tel" class="btn btn-ghost way"><AppIcon name="phone" :size="18" /> {{ $t('Call') }} {{ ui.brand.supportPhone }}</a>
        <a v-if="ui.brand.supportEmail" :href="`mailto:${ui.brand.supportEmail}`" class="btn btn-ghost way"><AppIcon name="info" :size="18" /> {{ ui.brand.supportEmail }}</a>
        <RouterLink to="/legal/rules" class="btn btn-ghost way"><AppIcon name="list" :size="18" /> {{ $t('Betting rules') }}</RouterLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.help {
  max-width: 900px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.search {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  min-height: 50px;
  border-radius: var(--pill);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--muted);
}
.search:focus-within {
  border-color: var(--coral);
}
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  outline: none;
}
.topics {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 10px;
}
.topic {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px;
  color: var(--text);
  transition: border-color 0.15s var(--ease), transform 0.15s var(--ease);
}
.topic:hover {
  border-color: var(--coral);
  transform: translateY(-2px);
}
.ti {
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  margin-bottom: 6px;
  background: var(--coral-soft);
  color: var(--coral);
}
.group {
  scroll-margin-top: calc(var(--topbar-h) + 12px);
}
.group h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-md);
  margin-bottom: 8px;
}
.faqs details {
  border-bottom: 1px solid var(--border);
}
.faqs details:last-child {
  border-bottom: 0;
}
summary {
  cursor: pointer;
  list-style: none;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  font-weight: 700;
}
summary::-webkit-details-marker {
  display: none;
}
summary::after {
  content: '+';
  color: var(--muted);
  font-size: 18px;
  line-height: 1;
}
details[open] summary::after {
  content: '−';
}
details p {
  margin: 0;
  padding: 0 16px 14px;
}
.contact {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 16px;
  align-items: center;
}
.contact h2 {
  font-size: var(--fs-lg);
  margin-bottom: 4px;
}
.contact p {
  margin: 0;
}
.ways {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
}
.way {
  gap: 8px;
}
.wa {
  background: #25d366;
  color: #06290f;
}
.wa:hover {
  background: #25d366 !important;
  filter: brightness(1.06);
}
@media (max-width: 700px) {
  .contact {
    grid-template-columns: 1fr;
  }
  .ways {
    justify-content: stretch;
  }
  .way {
    flex: 1 1 100%;
  }
}
</style>
