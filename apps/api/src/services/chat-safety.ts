// Automatic chat safety checks.
//  - flagReasons: messages that look like threats, slurs, or requests for money,
//    PINs or crypto go to the moderators' queue before anyone has to report them.
//    The message is still delivered: a moderator decides.
//  - New accounts (their first hour by default) can't send photos, voice notes or
//    links, and send fewer messages a minute: most spam and scam accounts are new.

const THREAT = /\b(i('?ll| will) (kill|hurt|find|finish) you|kill you|you('?re| are) (dead|finished)|watch your back|nitakuua|nitakuchinja|nitakumaliza|nitakupata|utaona moto|utajua hujui)\b/i;
const MONEY = /\b(send (me )?(money|cash|ksh|kes|pesa)|tuma (pesa|hela|doo)|nitumie (pesa|hela)|pin yako|your (m-?pesa )?pin|fixed match(es)?|sure odds|guaranteed win|loan|mkopo|usdt|bitcoin|btc|binance|crypto|trc20|erc20)\b/i;
const WALLET = /\b(0x[0-9a-f]{40}|T[1-9A-HJ-NP-Za-km-z]{33}|bc1[0-9a-z]{20,})\b/i;
const PHONE = /(\+?254|\b0)[17]\d{8}\b/;
// Slurs and abuse (English and Swahili), matched as whole words.
const SLURS = ['nigger', 'nigga', 'faggot', 'retard', 'malaya', 'msenge', 'shoga', 'mbwa wewe', 'kumamako', 'fuck you', 'son of a bitch'];

export const LINK = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|ke|me|xyz|link|app|bet|site|top|click|info|biz)\b|t\.me\/|wa\.me\/|bit\.ly)/i;

/** Why a message should be looked at by a moderator (empty: nothing found). */
export function flagReasons(text: string): string[] {
  const t = text.toLowerCase();
  const out: string[] = [];
  if (THREAT.test(t)) out.push('Possible threat');
  if (SLURS.some((w) => new RegExp(`(^|[^a-z])${w.replace(/ /g, '\\s+')}([^a-z]|$)`).test(t))) out.push('Abusive language');
  if (MONEY.test(t)) out.push('Asks for money, a PIN or crypto');
  if (WALLET.test(text)) out.push('Crypto wallet address');
  if (PHONE.test(text) && MONEY.test(t)) out.push('Phone number with a money request');
  return out;
}

/** A new account (by default its first hour) has tighter chat limits. */
export const isNewAccount = (createdAt: number, minutes: number, now: number) => minutes > 0 && now - createdAt < minutes * 60_000;
