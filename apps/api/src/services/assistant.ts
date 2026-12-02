// Help assistant: a rule-based support bot. No outside AI service - it matches
// the question to a topic and, when the player is logged in, answers from
// their own account (latest deposit, withdrawals, bets, balance, free bets).
// Replies come in English or Kiswahili. Stateless, so other channels
// (WhatsApp, Telegram) can reuse it later.
import type { DB } from '../db.ts';
import { all, one } from '../db.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { config } from '../config.ts';
import { LIMITS } from './payments.ts';
import { balance } from './wallet.ts';
import { listFreeBets } from './bonuses.ts';
import { getSettings } from './settings.ts';

export type Lang = 'en' | 'sw';
export interface AssistantLink { label: string; to: string }
export interface AssistantReply {
  intent: string;
  text: string;
  links: AssistantLink[];
  chips: string[];
  /** True when the player should talk to a person. */
  handoff: boolean;
}

type Ctx = { db: DB; userId: number | null; lang: Lang; now: number; text: string };
type L = { en: string; sw: string };

const TZ = 'Africa/Nairobi';
const when = (ms: number) =>
  new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(ms);

function say(lang: Lang, s: L, vars: Record<string, string | number> = {}): string {
  return (lang === 'sw' ? s.sw : s.en).replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

// Suggested follow-up questions (sent back as the text of the chip).
const CHIPS: Record<string, L> = {
  deposit: { en: 'My deposit failed', sw: 'Amana yangu imeshindwa' },
  withdraw: { en: 'Where is my withdrawal?', sw: 'Pesa niliyotoa iko wapi?' },
  bet: { en: 'Check my last bet', sw: 'Angalia beti yangu ya mwisho' },
  balance: { en: 'My balance', sw: 'Salio langu' },
  bonus: { en: 'My free bets', sw: 'Beti zangu za bure' },
  howDeposit: { en: 'How do I deposit?', sw: 'Naweka pesa vipi?' },
  tax: { en: 'What taxes apply?', sw: 'Kodi gani zinatozwa?' },
  safer: { en: 'Set a deposit limit', sw: 'Weka kikomo cha amana' },
  human: { en: 'Talk to a person', sw: 'Ongea na mtu' },
};
const chips = (lang: Lang, ...keys: string[]) => keys.map((k) => say(lang, CHIPS[k]!));

/** Lower-case, strip accents and punctuation so matching is forgiving. */
export function normalize(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9#\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

interface Topic {
  id: string;
  /** Words or phrases (normalized); a phrase counts more than a single word. */
  keys: string[];
  /** Ties are broken by priority: higher wins. */
  priority?: number;
  answer: (c: Ctx) => Omit<AssistantReply, 'intent'>;
}

const needLogin = (c: Ctx, what: L): Omit<AssistantReply, 'intent'> => ({
  text: say(c.lang, { en: 'Log in and I can check {what} for you.', sw: 'Ingia kwenye akaunti yako nami nitaangalia {what}.' }, { what: say(c.lang, what) }),
  links: [{ label: say(c.lang, { en: 'Log in', sw: 'Ingia' }), to: '/login' }],
  chips: chips(c.lang, 'howDeposit', 'human'),
  handoff: false,
});

function supportLinks(lang: Lang): AssistantLink[] {
  const b = config.brand;
  // Our own inbox first: the team answers in the app and the player is notified.
  const out: AssistantLink[] = [{ label: say(lang, { en: 'Write to our team', sw: 'Iandikie timu yetu' }), to: '/account/support?new=1' }];
  if (b.whatsapp) out.push({ label: 'WhatsApp', to: `https://wa.me/${b.whatsapp}` });
  if (b.supportPhone) out.push({ label: say(lang, { en: 'Call {n}', sw: 'Piga {n}' }, { n: b.supportPhone }), to: `tel:${b.supportPhone.replace(/\s/g, '')}` });
  if (b.supportEmail) out.push({ label: say(lang, { en: 'Email us', sw: 'Tutumie barua pepe' }), to: `mailto:${b.supportEmail}` });
  out.push({ label: say(lang, { en: 'Help centre', sw: 'Kituo cha msaada' }), to: '/help' });
  return out;
}

const BET_STATUS: Record<string, L> = {
  open: { en: 'still open (waiting for results)', sw: 'bado iko wazi (inasubiri matokeo)' },
  won: { en: 'won', sw: 'imeshinda' },
  lost: { en: 'lost', sw: 'imepoteza' },
  void: { en: 'void (stake refunded)', sw: 'imebatilishwa (dau limerudishwa)' },
  cashed_out: { en: 'cashed out', sw: 'imetolewa mapema (cash out)' },
};

function describeBet(c: Ctx, b: Record<string, unknown>): string {
  const status = say(c.lang, BET_STATUS[String(b.status)] ?? { en: String(b.status), sw: String(b.status) });
  const legs = Number(b.legs ?? 0);
  const open = Number(b.open_legs ?? 0);
  let s = say(c.lang, { en: 'Bet #{id} ({stake}, odds {odds}) is {status}.', sw: 'Beti #{id} ({stake}, odds {odds}) {status}.' }, {
    id: Number(b.id), stake: formatKES(Number(b.stake)), odds: Number(b.total_odds).toFixed(2), status,
  });
  if (b.status === 'open' && legs > 1) {
    s += ' ' + say(c.lang, { en: '{n} of {total} selections are still to play.', sw: 'Chaguo {n} kati ya {total} bado hazijachezwa.' }, { n: open, total: legs });
  }
  if (b.status === 'open') s += ' ' + say(c.lang, { en: 'If it wins you get up to {win}.', sw: 'Ikishinda utapata hadi {win}.' }, { win: formatKES(Number(b.potential_win)) });
  if (b.status === 'won' || b.status === 'cashed_out') s += ' ' + say(c.lang, { en: '{pay} was paid to your wallet.', sw: '{pay} imelipwa kwenye pochi yako.' }, { pay: formatKES(Number(b.payout)) });
  return s;
}

const BET_SQL = `SELECT b.*, (SELECT COUNT(*) FROM bet_selections s WHERE s.bet_id = b.id) AS legs,
  (SELECT COUNT(*) FROM bet_selections s WHERE s.bet_id = b.id AND s.status = 'open') AS open_legs FROM bets b`;

const TOPICS: Topic[] = [
  {
    id: 'safer',
    priority: 10, // always wins: someone struggling must get this answer first
    keys: ['addict', 'addicted', 'addiction', 'cant stop', 'can t stop', 'cannot stop', 'lost everything', 'lost all my money', 'problem gambling', 'gambling problem',
      'self exclude', 'self exclusion', 'take a break', 'deposit limit', 'limit my', 'close my account for', 'responsible', 'nimeshindwa kuacha', 'uraibu', 'nimepoteza kila kitu', 'kikomo', 'pumziko'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'You are not alone, and it is good that you asked. You can set a daily deposit limit, or take a break from 24 hours up to 180 days. During a break you cannot deposit or bet. If gambling is causing you stress, please talk to someone you trust or a counsellor, and only bet what you can afford to lose.',
        sw: 'Hauko peke yako, na ni vizuri umeuliza. Unaweza kuweka kikomo cha amana kwa siku, au kuchukua pumziko la saa 24 hadi siku 180. Wakati wa pumziko huwezi kuweka pesa wala kubeti. Ikiwa kamari inakuletea msongo, tafadhali ongea na mtu unayemwamini au mshauri, na beti tu kiasi unachoweza kupoteza.',
      }),
      links: [{ label: say(c.lang, { en: 'Responsible gaming', sw: 'Michezo ya kuwajibika' }), to: '/account/responsible-gaming' }],
      chips: chips(c.lang, 'human'),
      handoff: false,
    }),
  },
  {
    id: 'human',
    priority: 5,
    keys: ['human', 'person', 'agent', 'customer care', 'customer service', 'support', 'call you', 'talk to someone', 'speak to', 'contact', 'complain', 'complaint', 'mtu', 'huduma kwa wateja', 'ongea na', 'piga simu', 'malalamiko'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'Our support team can help. Send them your phone number and, for payments, the M-Pesa code from your SMS. They will never ask for your PIN or password.',
        sw: 'Timu yetu ya huduma inaweza kukusaidia. Watumie namba yako ya simu na, kwa malipo, msimbo wa M-Pesa kutoka kwenye SMS yako. Hawatawahi kukuomba PIN wala nenosiri lako.',
      }),
      links: supportLinks(c.lang),
      chips: [],
      handoff: true,
    }),
  },
  {
    id: 'deposit_status',
    priority: 3,
    keys: ['deposit failed', 'deposit not', 'deposit pending', 'deposit missing', 'my deposit', 'not reflect', 'not reflected', 'not received', 'didnt receive', 'didn t receive', 'not credited', 'reversed', 'reversal', 'stk', 'prompt', 'pin',
      'amana yangu', 'haijaingia', 'haijafika', 'imeshindwa', 'sijapokea', 'imerudishwa'],
    answer: (c) => {
      if (!c.userId) return needLogin(c, { en: 'your deposits', sw: 'amana zako' });
      const p = one(c.db, "SELECT * FROM payments WHERE user_id = ? AND direction = 'deposit' ORDER BY id DESC LIMIT 1", c.userId);
      const dep = [{ label: say(c.lang, { en: 'Deposit', sw: 'Weka pesa' }), to: '/account/deposit' }, { label: say(c.lang, { en: 'Transactions', sw: 'Miamala' }), to: '/account/transactions' }];
      if (!p) return { text: say(c.lang, { en: 'You have not made a deposit yet.', sw: 'Bado hujaweka pesa.' }), links: dep, chips: chips(c.lang, 'howDeposit'), handoff: false };
      const base = { amount: formatKES(Number(p.amount)), at: when(Number(p.created_at)) };
      if (p.status === 'completed') {
        return {
          text: say(c.lang, { en: 'Your latest deposit of {amount} ({at}) went through and is in your wallet.', sw: 'Amana yako ya mwisho ya {amount} ({at}) imefanikiwa na iko kwenye pochi yako.' }, base)
            + (p.receipt ? ' ' + say(c.lang, { en: 'M-Pesa code: {r}.', sw: 'Msimbo wa M-Pesa: {r}.' }, { r: String(p.receipt) }) : ''),
          links: dep, chips: chips(c.lang, 'balance', 'bet'), handoff: false,
        };
      }
      if (p.status === 'pending') {
        return {
          text: say(c.lang, {
            en: 'Your deposit of {amount} ({at}) is still waiting for M-Pesa. If you entered your PIN, it is credited automatically as soon as Safaricom confirms - usually within a minute. You do not need to pay again.',
            sw: 'Amana yako ya {amount} ({at}) bado inasubiri M-Pesa. Ikiwa uliweka PIN, itaingia yenyewe Safaricom wakithibitisha - kwa kawaida ndani ya dakika moja. Hakuna haja ya kulipa tena.',
          }, base),
          links: dep, chips: chips(c.lang, 'human'), handoff: false,
        };
      }
      return {
        text: say(c.lang, { en: 'Your deposit of {amount} ({at}) did not go through: {reason}', sw: 'Amana yako ya {amount} ({at}) haikufanikiwa: {reason}' }, { ...base, reason: String(p.failure_reason ?? '') })
          + ' ' + say(c.lang, {
            en: 'No money was added to your wallet. If M-Pesa still took the money, Safaricom reverses it automatically; if not, contact support with the M-Pesa code.',
            sw: 'Hakuna pesa iliyoongezwa kwenye pochi yako. Ikiwa M-Pesa ilikata pesa, Safaricom huirudisha yenyewe; la sivyo, wasiliana na huduma ukiwa na msimbo wa M-Pesa.',
          }),
        links: dep, chips: chips(c.lang, 'howDeposit', 'human'), handoff: false,
      };
    },
  },
  {
    id: 'withdraw',
    priority: 3,
    keys: ['withdraw', 'withdrawal', 'withdrew', 'cash out to mpesa', 'payout', 'my winnings', 'kutoa', 'toa pesa', 'nimetoa', 'pesa niliyotoa'],
    answer: (c) => {
      const lim = { min: formatKES(LIMITS.withdrawMinKes * 100), max: formatKES(LIMITS.withdrawMaxKes * 100) };
      const how = say(c.lang, {
        en: 'Withdrawals of {min} to {max} are sent by M-Pesa to your registered number only.',
        sw: 'Unaweza kutoa {min} hadi {max}; pesa hutumwa kwa M-Pesa kwenye namba yako iliyosajiliwa pekee.',
      }, lim);
      const links = [{ label: say(c.lang, { en: 'Withdraw', sw: 'Toa pesa' }), to: '/account/withdraw' }];
      if (!c.userId) return { text: how, links, chips: chips(c.lang, 'human'), handoff: false };
      const p = one(c.db, "SELECT * FROM payments WHERE user_id = ? AND direction = 'withdrawal' ORDER BY id DESC LIMIT 1", c.userId);
      if (!p) return { text: how + ' ' + say(c.lang, { en: 'You have not made a withdrawal yet.', sw: 'Bado hujatoa pesa.' }), links, chips: chips(c.lang, 'balance'), handoff: false };
      const v = { amount: formatKES(Number(p.amount)), at: when(Number(p.created_at)) };
      const text =
        p.status === 'completed'
          ? say(c.lang, { en: 'Your latest withdrawal of {amount} ({at}) was sent to your M-Pesa.', sw: 'Pesa uliyotoa ya mwisho, {amount} ({at}), imetumwa kwa M-Pesa yako.' }, v)
            + (p.receipt ? ' ' + say(c.lang, { en: 'M-Pesa code: {r}.', sw: 'Msimbo wa M-Pesa: {r}.' }, { r: String(p.receipt) }) : '')
          : p.status === 'pending'
            ? say(c.lang, {
              en: 'Your withdrawal of {amount} ({at}) is being processed by M-Pesa. The money is held safely; if M-Pesa cannot pay it, it comes back to your wallet automatically.',
              sw: 'Pesa unayotoa, {amount} ({at}), inashughulikiwa na M-Pesa. Pesa iko salama; M-Pesa wakishindwa kulipa, itarudi kwenye pochi yako yenyewe.',
            }, v)
            : say(c.lang, { en: 'Your withdrawal of {amount} ({at}) failed ({reason}) and the money was returned to your wallet.', sw: 'Kutoa {amount} ({at}) kulishindwa ({reason}) na pesa imerudishwa kwenye pochi yako.' }, { ...v, reason: String(p.failure_reason ?? '') });
      return { text, links, chips: chips(c.lang, 'balance', 'human'), handoff: false };
    },
  },
  {
    id: 'bet_status',
    priority: 2,
    keys: ['my bet', 'last bet', 'bet status', 'bet #', 'ticket', 'settled', 'not settled', 'was my bet', 'did i win', 'did my', 'beti yangu', 'nimeshinda', 'tiketi'],
    answer: (c) => {
      if (!c.userId) return needLogin(c, { en: 'your bets', sw: 'beti zako' });
      const idMatch = c.text.match(/#\s*(\d{1,9})|\bbet\s+(\d{1,9})\b|\bbeti\s+(\d{1,9})\b/);
      const id = idMatch ? Number(idMatch[1] ?? idMatch[2] ?? idMatch[3]) : null;
      const links = [{ label: say(c.lang, { en: 'My bets', sw: 'Beti zangu' }), to: '/mybets' }];
      if (id) {
        const b = one(c.db, `${BET_SQL} WHERE b.id = ? AND b.user_id = ?`, id, c.userId);
        if (!b) return { text: say(c.lang, { en: 'I could not find bet #{id} on your account.', sw: 'Sikupata beti #{id} kwenye akaunti yako.' }, { id }), links, chips: chips(c.lang, 'bet'), handoff: false };
        return { text: describeBet(c, b), links: [{ label: say(c.lang, { en: 'Open bet #{id}', sw: 'Fungua beti #{id}' }, { id }), to: `/mybets/${id}` }], chips: chips(c.lang, 'balance'), handoff: false };
      }
      const bets = all(c.db, `${BET_SQL} WHERE b.user_id = ? ORDER BY b.id DESC LIMIT 3`, c.userId);
      if (!bets.length) return { text: say(c.lang, { en: 'You have not placed any bets yet.', sw: 'Bado hujaweka beti yoyote.' }), links: [{ label: say(c.lang, { en: 'Browse sports', sw: 'Angalia michezo' }), to: '/sports' }], chips: [], handoff: false };
      return { text: bets.map((b) => describeBet(c, b)).join('\n'), links, chips: chips(c.lang, 'balance', 'bonus'), handoff: false };
    },
  },
  {
    id: 'balance',
    priority: 2,
    keys: ['balance', 'how much do i have', 'my wallet', 'my money', 'salio', 'pochi', 'nina pesa ngapi'],
    answer: (c) => {
      if (!c.userId) return needLogin(c, { en: 'your balance', sw: 'salio lako' });
      const fb = listFreeBets(c.db, c.userId, c.now).active;
      let text = say(c.lang, { en: 'Your wallet balance is {b}.', sw: 'Salio la pochi yako ni {b}.' }, { b: formatKES(balance(c.db, c.userId)) });
      if (fb.length) text += ' ' + say(c.lang, { en: 'You also have {n} {fb} to use.', sw: 'Pia una beti {n} za bure za kutumia.' }, { n: fb.length, fb: fb.length === 1 ? 'free bet' : 'free bets' });
      return { text, links: [{ label: say(c.lang, { en: 'Transactions', sw: 'Miamala' }), to: '/account/transactions' }], chips: chips(c.lang, 'bet', 'withdraw'), handoff: false };
    },
  },
  {
    id: 'bonus',
    priority: 1,
    keys: ['free bet', 'freebet', 'bonus', 'promo', 'promotion', 'welcome', 'refer', 'referral', 'invite', 'beti ya bure', 'beti za bure', 'zawadi', 'ofa'],
    answer: (c) => {
      const s = getSettings(c.db);
      let text = say(c.lang, {
        en: 'Free bets pay the winnings only - the free bet amount itself is not paid out. They need total odds of at least {odds} and expire after {days} days.',
        sw: 'Beti za bure hulipa ushindi pekee - kiasi cha beti ya bure hakilipwi. Zinahitaji odds za jumla za angalau {odds} na huisha baada ya siku {days}.',
      }, { odds: s.freeBetMinOdds.toFixed(2), days: s.freeBetDays });
      if (c.userId) {
        const fb = listFreeBets(c.db, c.userId, c.now).active;
        text += ' ' + (fb.length
          ? say(c.lang, { en: 'You have {n} {fb}; the next one expires {at}. Pick one in your betslip instead of a stake.', sw: 'Una beti {n} za bure; inayofuata inaisha {at}. Ichague kwenye betslip badala ya dau.' }, { n: fb.length, fb: fb.length === 1 ? 'free bet' : 'free bets', at: when(Math.min(...fb.map((f) => f.expiresAt))) })
          : say(c.lang, { en: 'You have no free bets right now.', sw: 'Huna beti za bure kwa sasa.' }));
      }
      return {
        text,
        links: [{ label: say(c.lang, { en: 'My bonuses', sw: 'Bonasi zangu' }), to: '/account/bonuses' }, { label: say(c.lang, { en: 'Refer a friend', sw: 'Alika rafiki' }), to: '/account/referrals' }],
        chips: chips(c.lang, 'bet'), handoff: false,
      };
    },
  },
  {
    id: 'deposit_how',
    keys: ['deposit', 'how to deposit', 'how do i deposit', 'top up', 'add money', 'load', 'mpesa', 'm pesa', 'paybill', 'weka pesa', 'naweka', 'kuweka', 'amana'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'Go to Deposit, enter {min} to {max} and confirm. An M-Pesa prompt appears on your phone: enter your PIN within about a minute and the money is in your wallet in seconds. Keep your phone unlocked and make sure your M-Pesa balance covers the amount.',
        sw: 'Nenda kwenye Weka pesa, andika {min} hadi {max} kisha thibitisha. Ujumbe wa M-Pesa utatokea kwenye simu yako: weka PIN ndani ya dakika moja na pesa itaingia kwenye pochi yako papo hapo. Hakikisha simu iko wazi na salio la M-Pesa linatosha.',
      }, { min: formatKES(LIMITS.depositMinKes * 100), max: formatKES(LIMITS.depositMaxKes * 100) }),
      links: [{ label: say(c.lang, { en: 'Deposit now', sw: 'Weka pesa sasa' }), to: '/account/deposit' }],
      chips: chips(c.lang, 'deposit', 'safer'), handoff: false,
    }),
  },
  {
    id: 'tax',
    keys: ['tax', 'taxes', 'excise', 'withholding', 'deducted', 'deduction', 'kodi', 'ushuru', 'makato'],
    answer: (c) => {
      const s = getSettings(c.db);
      const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
      const excise = s.exciseRate;
      const wht = s.whtRate;
      return {
        text: say(c.lang, {
          en: 'Kenyan law requires excise duty of {e} on your stake and withholding tax of {w} on net winnings. Both are shown on the betslip before you place a bet.',
          sw: 'Sheria ya Kenya inataka ushuru wa bidhaa wa {e} kwenye dau lako na kodi ya zuio ya {w} kwenye ushindi halisi. Zote zinaonyeshwa kwenye betslip kabla ya kuweka beti.',
        }, { e: pct(excise), w: pct(wht) }),
        links: [{ label: say(c.lang, { en: 'Betting rules', sw: 'Sheria za kubeti' }), to: '/legal/rules' }],
        chips: chips(c.lang, 'bet'), handoff: false,
      };
    },
  },
  {
    id: 'cashout',
    keys: ['cash out', 'cashout', 'partial'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'Cash out settles a bet early for the amount offered on it in My bets. You can also cash out part of a bet and leave the rest riding. Offers change with the game and may be paused at times. Bet builder bets cannot be cashed out.',
        sw: 'Cash out hufunga beti mapema kwa kiasi kinachotolewa kwenye Beti zangu. Unaweza pia kutoa sehemu ya beti na kuacha iliyobaki iendelee. Ofa hubadilika na mchezo na wakati mwingine husimamishwa. Beti za bet builder haziwezi kufanyiwa cash out.',
      }),
      links: [{ label: say(c.lang, { en: 'My bets', sw: 'Beti zangu' }), to: '/mybets' }],
      chips: chips(c.lang, 'bet'), handoff: false,
    }),
  },
  {
    id: 'builder',
    keys: ['bet builder', 'builder', 'same match'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'A bet builder combines selections from the same match, such as a team to win and over 2.5 goals. Open a match, switch on Bet builder and tap your picks; we price them together because they are linked.',
        sw: 'Bet builder huunganisha chaguo za mechi moja, kama timu kushinda na magoli zaidi ya 2.5. Fungua mechi, washa Bet builder kisha chagua; tunazipa bei pamoja kwa sababu zinahusiana.',
      }),
      links: [{ label: say(c.lang, { en: 'Football', sw: 'Soka' }), to: '/s/soccer' }],
      chips: [], handoff: false,
    }),
  },
  {
    id: 'void',
    keys: ['postponed', 'cancelled match', 'abandoned', 'void', 'refund', 'imeahirishwa', 'imebatilishwa'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'If a match has no official result within 14 hours of kick-off, selections on it are void. A single bet is refunded; a multi bet carries on without that match.',
        sw: 'Mechi isipokuwa na matokeo rasmi ndani ya saa 14 baada ya kuanza, chaguo zake zinabatilishwa. Beti moja hurudishiwa dau; beti ya mchanganyiko huendelea bila mechi hiyo.',
      }),
      links: [{ label: say(c.lang, { en: 'Betting rules', sw: 'Sheria za kubeti' }), to: '/legal/rules' }],
      chips: chips(c.lang, 'bet'), handoff: false,
    }),
  },
  {
    id: 'crash',
    keys: ['crash', 'multiplier', 'plane', 'rocket', 'provably fair', 'fair'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'In Crash you place up to two bets before take-off. The multiplier rises until the round crashes; cash out before then to win stake x multiplier. Every crash point is fixed before betting opens and can be checked with the fairness check on the Crash page.',
        sw: 'Kwenye Crash unaweka hadi beti mbili kabla ya kupaa. Kizidisho hupanda hadi raundi ianguke; toa kabla ya hapo ushinde dau x kizidisho. Kila kiwango cha kuanguka huwekwa kabla ya kubeti na unaweza kukihakiki kwenye ukurasa wa Crash.',
      }),
      links: [{ label: 'Crash', to: '/crash' }],
      chips: [], handoff: false,
    }),
  },
  {
    id: 'jackpot',
    keys: ['jackpot', 'jackpots', 'jakpoti'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'Predict the result of every match in the jackpot. Getting them all right wins the main prize; bonus prizes are paid for the number of correct picks shown on the jackpot.',
        sw: 'Tabiri matokeo ya kila mechi kwenye jackpot. Ukipata zote sawa unashinda zawadi kuu; zawadi za ziada hulipwa kwa idadi ya utabiri sahihi iliyoonyeshwa.',
      }),
      links: [{ label: 'Jackpots', to: '/jackpots' }],
      chips: [], handoff: false,
    }),
  },
  {
    id: 'account',
    keys: ['password', 'forgot', 'reset', 'login', 'log in', 'cant log', 'can t log', 'locked', 'otp', 'code', 'register', 'sign up', 'change number', 'change my number', 'delete account', 'close account',
      'nenosiri', 'nimesahau', 'kuingia', 'kujisajili', 'namba yangu'],
    answer: (c) => ({
      text: say(c.lang, {
        en: 'Forgot your password? Use "Forgot password" on the log-in page and we send a code by SMS. After several wrong attempts the account locks for a short time for your safety. Your phone number is your M-Pesa wallet, so it can only be changed by support after checking your identity.',
        sw: 'Umesahau nenosiri? Tumia "Umesahau nenosiri" kwenye ukurasa wa kuingia nasi tutakutumia msimbo kwa SMS. Baada ya majaribio kadhaa yasiyo sahihi akaunti hufungwa kwa muda mfupi kwa usalama wako. Namba yako ya simu ndiyo pochi yako ya M-Pesa, hivyo inabadilishwa na huduma tu baada ya kuthibitisha utambulisho wako.',
      }),
      links: [{ label: say(c.lang, { en: 'Log in', sw: 'Ingia' }), to: '/login' }, { label: say(c.lang, { en: 'Password & account', sw: 'Nenosiri na akaunti' }), to: '/account/security' }],
      chips: chips(c.lang, 'human'), handoff: false,
    }),
  },
  {
    id: 'place_bet',
    keys: ['place a bet', 'how to bet', 'how do i bet', 'betslip', 'multi bet', 'my stake', 'minimum stake', 'maximum stake', 'kubeti', 'naweka beti', 'dau'],
    answer: (c) => {
      const s = getSettings(c.db);
      return {
        text: say(c.lang, {
          en: 'Tap the odds you want to add them to your betslip, enter a stake of {min} to {max} and tap Place bet. You can combine several matches into one multi bet.',
          sw: 'Gusa odds unazotaka ziingie kwenye betslip, andika dau la {min} hadi {max} kisha gusa Weka beti. Unaweza kuunganisha mechi kadhaa kwenye beti moja.',
        }, { min: formatKES(s.minStakeKes * 100), max: formatKES(s.maxStakeKes * 100) }),
        links: [{ label: say(c.lang, { en: 'Browse sports', sw: 'Angalia michezo' }), to: '/sports' }],
        chips: chips(c.lang, 'tax', 'bonus'), handoff: false,
      };
    },
  },
  {
    id: 'greeting',
    priority: -1,
    keys: ['hi', 'hello', 'hey', 'good morning', 'good evening', 'habari', 'mambo', 'sasa', 'niaje', 'hujambo', 'thanks', 'thank you', 'asante'],
    answer: (c) => ({
      text: /thank|asante/.test(c.text)
        ? say(c.lang, { en: 'You are welcome! Anything else I can help with?', sw: 'Karibu! Kuna kitu kingine naweza kukusaidia?' })
        : say(c.lang, { en: 'Hi! I am the EchoStake assistant. Ask me about deposits, withdrawals, your bets or your account.', sw: 'Habari! Mimi ni msaidizi wa EchoStake. Niulize kuhusu kuweka pesa, kutoa pesa, beti zako au akaunti yako.' }),
      links: [],
      chips: chips(c.lang, 'deposit', 'bet', 'withdraw', 'balance'),
      handoff: false,
    }),
  },
];

function score(text: string, keys: string[]): number {
  let s = 0;
  const padded = ` ${text} `;
  for (const k of keys) {
    if (k.includes(' ') || k.includes('#')) {
      if (text.includes(k)) s += 2 + k.split(' ').length;
    } else if (padded.includes(` ${k} `) || (k.length >= 5 && text.includes(k))) {
      s += 1;
    }
  }
  return s;
}

export function answer(db: DB, input: { message: string; userId: number | null; lang: Lang }, now = Date.now()): AssistantReply {
  const text = normalize(input.message);
  const c: Ctx = { db, userId: input.userId, lang: input.lang, now, text };
  let best: { t: Topic; s: number } | null = null;
  for (const t of TOPICS) {
    const s = score(text, t.keys);
    if (!s) continue;
    if (!best || s + (t.priority ?? 0) * 100 > best.s + (best.t.priority ?? 0) * 100) best = { t, s };
  }
  // A bare bet number ("#123") is a bet lookup.
  if (!best && /#\s*\d+/.test(text)) best = { t: TOPICS.find((t) => t.id === 'bet_status')!, s: 1 };
  if (best) return { intent: best.t.id, ...best.t.answer(c) };
  return {
    intent: 'fallback',
    text: say(c.lang, {
      en: 'Sorry, I did not catch that. Try one of these, or talk to our support team.',
      sw: 'Samahani, sijaelewa. Jaribu mojawapo ya haya, au ongea na timu yetu ya huduma.',
    }),
    links: supportLinks(c.lang),
    chips: chips(c.lang, 'deposit', 'bet', 'withdraw', 'howDeposit'),
    handoff: true,
  };
}
