// Reads the M-PESA "money received" SMS the business phone gets, e.g.
//   QGH7AB12CD Confirmed. Ksh1,500.00 received from 254798765432 JANE SMITH 0712345678 on 2/12/26 at 11:02 AM. New M-PESA balance is ...
//   QGH7AB12CD Confirmed. You have received Ksh100.00 from JOHN DOE 0712***678 on 2/12/26 at 10:45 AM ...
//   QGH7AB12CD Confirmed. Ksh500.00 received from JANE SMITH 254712345678 for account 0798765432 on 2/12/26 at 9:05 PM ...
// Never throws: anything it can't read comes back as { ok: false } so the raw
// text can be kept for a person to look at.

export interface ParsedMpesaSms {
  code: string;
  /** Cents. */
  amount: number;
  /** 2547XXXXXXXX, or a masked number like 254712***678 when Safaricom hides digits. */
  payerPhone: string | null;
  payerName: string | null;
  /** Account number typed by the payer (Paybill), or a second number in the message. */
  account: string | null;
  /** True when the message says "for account X" (Paybill); false when it's just a second number in the text. */
  accountExplicit: boolean;
  /** Epoch ms (Nairobi time in the message), or null if the date couldn't be read. */
  timestamp: number | null;
}

export type SmsParse =
  | { ok: true; kind: 'received'; data: ParsedMpesaSms }
  | { ok: false; kind: 'not_payment' | 'unreadable'; reason: string };

const AMOUNT = String.raw`(?:Ksh|KES|Kshs)\.?\s?([\d,]+(?:\.\d{1,2})?)`;
const PHONE = /^(?:\+?254|0)?[17]\d{8}$/;
const MASKED = /^(?:\+?254|0)[17][\d*]{8}$/;

/** "0712345678" / "254712345678" -> "254712345678"; masked numbers keep their stars. */
function normPhone(t: string): string {
  const d = t.replace(/^\+/, '');
  if (d.startsWith('254')) return d;
  if (d.startsWith('0')) return '254' + d.slice(1);
  return '254' + d;
}

/** d/m/yy (or d/m/yyyy) at h:mm AM, Nairobi time -> epoch ms. */
function parseWhen(date: string, time: string): number | null {
  const dm = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(date);
  const tm = /^(\d{1,2}):(\d{2})\s*([AP]M)?$/i.exec(time.trim());
  if (!dm || !tm) return null;
  const day = Number(dm[1]);
  const month = Number(dm[2]);
  const year = dm[3]!.length === 2 ? 2000 + Number(dm[3]) : Number(dm[3]);
  let hour = Number(tm[1]);
  const min = Number(tm[2]);
  const ap = tm[3]?.toUpperCase();
  if (ap === 'PM' && hour < 12) hour += 12;
  if (ap === 'AM' && hour === 12) hour = 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59) return null;
  return Date.UTC(year, month - 1, day, hour, min) - 3 * 3600_000;
}

export function parseMpesaSms(raw: string): SmsParse {
  try {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return { ok: false, kind: 'unreadable', reason: 'Empty message' };
    const head = /^([A-Z0-9]{8,12})\s+Confirmed\b/i.exec(text);
    // Money that left the account, reversals, airtime etc. are not deposits.
    const received = /\breceived\b/i.test(text) && /\bfrom\b/i.test(text);
    if (!received) {
      return { ok: false, kind: head ? 'not_payment' : 'unreadable', reason: head ? 'Not a "money received" message' : 'Does not look like an M-PESA confirmation' };
    }
    if (!head) return { ok: false, kind: 'unreadable', reason: 'No M-PESA transaction code at the start' };
    if (/\breversed\b|\breversal\b/i.test(text)) return { ok: false, kind: 'not_payment', reason: 'Reversal message: check it by hand' };

    const m = new RegExp(String.raw`(?:received\s+${AMOUNT}\s+from|${AMOUNT}\s+received\s+from)\s+(.+?)\s+on\s+(\d{1,2}/\d{1,2}/\d{2,4})\s+at\s+(\d{1,2}:\d{2}\s*[AP]M)`, 'i').exec(text);
    if (!m) return { ok: false, kind: 'unreadable', reason: 'Could not find the amount, payer and date' };
    const amountText = (m[1] ?? m[2])!;
    const amount = Math.round(Number(amountText.replace(/,/g, '')) * 100);
    if (!(amount > 0)) return { ok: false, kind: 'unreadable', reason: 'Amount is not a number' };

    // The payer part: phone numbers, the name, and maybe "for account X" / "Account Number X".
    let who = m[3]!.replace(/[.,]$/, '');
    let account: string | null = null;
    let accountExplicit = false;
    const acc = /\s+(?:for\s+account|account\s+(?:number|no\.?)|acc(?:ount)?\.?)\s*:?\s*([A-Za-z0-9-]+)\s*$/i.exec(who);
    if (acc) {
      account = acc[1]!;
      accountExplicit = true;
      who = who.slice(0, acc.index);
    } else {
      // Some Paybill messages put "Account Number X" elsewhere (e.g. after the date).
      const anywhere = /\b(?:for\s+account|account\s+(?:number|no\.?))\s*:?\s*([A-Za-z0-9-]{3,20})/i.exec(text);
      if (anywhere) {
        account = anywhere[1]!;
        accountExplicit = true;
      }
    }
    const phones: string[] = [];
    const words: string[] = [];
    for (const tok of who.split(' ')) {
      const t = tok.replace(/[.,;]$/, '');
      if (PHONE.test(t) || MASKED.test(t)) phones.push(normPhone(t));
      else if (t) words.push(tok.replace(/[,;]$/, ''));
    }
    const payerPhone = phones[0] ?? null;
    if (!account && phones[1]) account = phones[1];
    const name = words.join(' ').trim();
    return {
      ok: true,
      kind: 'received',
      data: {
        code: head[1]!.toUpperCase(),
        amount,
        payerPhone,
        payerName: name || null,
        account,
        accountExplicit,
        timestamp: parseWhen(m[4]!, m[5]!),
      },
    };
  } catch {
    return { ok: false, kind: 'unreadable', reason: 'Could not read the message' };
  }
}

/** "254712***678" -> SQL LIKE pattern "254712%678" (null if the number isn't masked). */
export function maskedPattern(phone: string): string | null {
  if (!phone.includes('*')) return null;
  const m = /^(254[17]\d*)\*+(\d+)$/.exec(phone);
  return m && m[1]!.length + m[2]!.length >= 7 ? `${m[1]}%${m[2]}` : null;
}

// ---------- Money the business phone SENT (withdrawals paid by hand) ----------

export interface ParsedSentSms {
  code: string;
  /** Cents. */
  amount: number;
  /** 2547XXXXXXXX of the person who received the money (masked numbers keep their stars). */
  phone: string | null;
  name: string | null;
  /** M-PESA's charge for sending, cents (null if not in the message). */
  cost: number | null;
  timestamp: number | null;
}

const money = (s: string | undefined) => (s == null ? null : Math.round(Number(s.replace(/,/g, '')) * 100));

/**
 *   QXY12AB34C Confirmed. Ksh500.00 sent to JOHN DOE 0712345678 on 2/12/26 at 10:45 AM. New M-PESA balance is Ksh4,500.00. Transaction cost, Ksh7.00.
 * Payments to a Paybill/Till ("paid to", "sent to X for account Y") are not withdrawals and return null.
 */
export function parseSentSms(raw: string): ParsedSentSms | null {
  try {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    const m = new RegExp(String.raw`^([A-Z0-9]{8,12})\s+Confirmed\.?\s+${AMOUNT}\s+sent\s+to\s+(.+?)\s+on\s+(\d{1,2}/\d{1,2}/\d{2,4})\s+at\s+(\d{1,2}:\d{2}\s*[AP]M)`, 'i').exec(text);
    if (!m || /\bfor\s+account\b/i.test(m[3]!)) return null;
    const amount = money(m[2]);
    if (!amount || amount <= 0) return null;
    const phones: string[] = [];
    const words: string[] = [];
    for (const tok of m[3]!.split(' ')) {
      const t = tok.replace(/[.,;]$/, '');
      if (PHONE.test(t) || MASKED.test(t)) phones.push(normPhone(t));
      else if (t) words.push(tok.replace(/[,;]$/, ''));
    }
    const cost = /Transaction cost,?\s*(?:Ksh|KES)\.?\s?([\d,]+(?:\.\d{1,2})?)/i.exec(text);
    return {
      code: m[1]!.toUpperCase(),
      amount,
      phone: phones[0] ?? null,
      name: words.join(' ').trim() || null,
      cost: cost ? money(cost[1]) : null,
      timestamp: parseWhen(m[4]!, m[5]!),
    };
  } catch {
    return null;
  }
}

/** "New M-PESA balance is Ksh4,500.00" (in most M-PESA messages) -> cents, or null. */
export function parseMpesaBalance(raw: string): number | null {
  // "New M-PESA balance", "New Account balance", "New Utility balance", "New Working Account balance"...
  const m = /New\s+(?:[A-Za-z-]+\s+){0,2}balance\s+is\s+(?:Ksh|KES)\.?\s?([\d,]+(?:\.\d{1,2})?)/i.exec(String(raw ?? ''));
  return m ? money(m[1]) : null;
}
