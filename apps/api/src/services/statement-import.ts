// Upload an M-PESA statement (CSV) to catch payments whose SMS never arrived
// (phone off, forwarder stopped). Two steps: preview (nothing changes) and
// apply. Money in goes through exactly the same matching and safety rules as
// an SMS; money out only closes withdrawals waiting in "Payouts to send".
import { one, type DB } from '../db.ts';
import { badRequest } from '../lib/errors.ts';
import type { ParsedMpesaSms, ParsedSentSms } from '../lib/mpesa-sms.ts';
import { audit } from './users.ts';
import { processDeposit } from './sms-deposits.ts';
import { handleSentSms } from './payout-queue.ts';
import { localPhone, normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';

export interface StatementRow {
  code: string;
  at: number | null;
  /** Cents; positive = money in, negative = money out. */
  amount: number;
  phone: string | null;
  name: string | null;
  account: string | null;
  details: string;
}

/** Splits one CSV line, honouring "quoted, fields". */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

const money = (s: string | undefined) => {
  const v = Number(String(s ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(v) && v !== 0 ? Math.round(Math.abs(v) * 100) : 0;
};

/** "2026-12-02 10:45:12", "02/12/2026 10:45", "2/12/26 10:45 AM" (Nairobi time) -> epoch ms. */
function when(s: string): number | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/.exec(t);
  if (m) return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) - 3 * 3600_000;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i.exec(t);
  if (!m) return null;
  let h = +m[4]!;
  if (m[6]?.toUpperCase() === 'PM' && h < 12) h += 12;
  if (m[6]?.toUpperCase() === 'AM' && h === 12) h = 0;
  const y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
  return Date.UTC(y, +m[2]! - 1, +m[1]!, h, +m[5]!) - 3 * 3600_000;
}

/**
 * Reads the M-PESA business portal / statement CSV. Column names vary, so they
 * are found by meaning: receipt, time, details, status, paid in, withdrawn,
 * other party, account number.
 */
export function parseStatementCsv(text: string): StatementRow[] {
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  const headerAt = lines.findIndex((l) => /receipt|transaction\s*id/i.test(l) && /(paid\s*in|withdrawn|amount|credit|debit)/i.test(l));
  if (headerAt < 0) throw badRequest('BAD_STATEMENT', 'Could not find the statement columns. Export the statement as CSV (with Receipt No., Paid In and Withdrawn columns).');
  const head = cells(lines[headerAt]!).map((h) => h.toLowerCase());
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const c = {
    code: col(/receipt|transaction\s*id/),
    time: col(/completion|date|time/),
    details: col(/details|description|narrative/),
    status: col(/status/),
    paidIn: col(/paid\s*in|credit|money\s*in/),
    out: col(/withdrawn|debit|paid\s*out|money\s*out/),
    amount: col(/^amount$/),
    other: col(/other\s*party|party\s*info|counterparty|opposite/),
    account: col(/a\/c|account/),
  };
  const rows: StatementRow[] = [];
  for (const line of lines.slice(headerAt + 1)) {
    const v = cells(line);
    const code = (v[c.code] ?? '').toUpperCase();
    if (!/^[A-Z0-9]{8,12}$/.test(code)) continue;
    if (c.status >= 0 && v[c.status] && !/complete/i.test(v[c.status]!)) continue; // failed / reversed lines
    const inAmt = c.paidIn >= 0 ? money(v[c.paidIn]) : 0;
    const outAmt = c.out >= 0 ? money(v[c.out]) : 0;
    const signed = inAmt ? inAmt : outAmt ? -outAmt : c.amount >= 0 ? Number(String(v[c.amount]).replace(/[^\d.-]/g, '')) * 100 : 0;
    if (!signed) continue;
    const other = [v[c.other] ?? '', v[c.details] ?? ''].join(' ');
    const phoneTok = /(?:\+?254|\b0)[17][\d*]{8}\b/.exec(other)?.[0] ?? null;
    const phone = phoneTok ? (phoneTok.includes('*') ? phoneTok.replace(/^\+?(?:254|0)/, '254') : normalizeKenyanPhone(phoneTok)) : null;
    const name = (v[c.other] ?? '').replace(/(?:\+?254|\b0)[17][\d*]{8}/, '').replace(/[-–]/g, ' ').trim() || null;
    rows.push({
      code, at: c.time >= 0 ? when(v[c.time] ?? '') : null, amount: Math.round(signed), phone, name,
      account: c.account >= 0 && v[c.account] ? v[c.account]! : null, details: (v[c.details] ?? '').slice(0, 120),
    });
  }
  return rows;
}

const known = (db: DB, code: string) =>
  !!(one(db, 'SELECT 1 AS x FROM payments WHERE receipt = ? OR provider_ref = ?', code, `C2B:${code}`) ||
    one(db, 'SELECT 1 AS x FROM paybill_unmatched WHERE trans_id = ?', code) ||
    one(db, "SELECT 1 AS x FROM sms_inbox WHERE code = ? AND status != 'unreadable'", code) ||
    one(db, 'SELECT 1 AS x FROM mpesa_sent WHERE code = ?', code));

/** Payouts in the statement that match a withdrawal waiting to be sent (same number and amount). */
const queuedFor = (db: DB, r: StatementRow) =>
  r.phone && !r.phone.includes('*')
    ? one(db, "SELECT id FROM payments WHERE direction = 'withdrawal' AND status = 'pending' AND manual_state IS NOT NULL AND phone = ? AND amount = ? ORDER BY id LIMIT 1", r.phone, -r.amount)
    : null;

/** Step 1: what the statement would change. Nothing is saved. */
export function previewStatement(db: DB, text: string) {
  const rows = parseStatementCsv(text);
  const missingIn = rows.filter((r) => r.amount > 0 && !known(db, r.code));
  const missingOut = rows.filter((r) => r.amount < 0 && !known(db, r.code) && queuedFor(db, r));
  return {
    rows: rows.length,
    alreadyHave: rows.filter((r) => known(db, r.code)).length,
    missingDeposits: missingIn.map((r) => ({ code: r.code, amount: r.amount, phone: r.phone ? localPhone(r.phone) : null, name: r.name, account: r.account, at: r.at })),
    missingPayouts: missingOut.map((r) => ({ code: r.code, amount: -r.amount, phone: r.phone ? localPhone(r.phone) : null, at: r.at })),
    ignoredOut: rows.filter((r) => r.amount < 0 && !known(db, r.code) && !queuedFor(db, r)).length,
  };
}

/** Step 2: credit the missing deposits (same rules as SMS) and close the matching payouts. */
export function applyStatement(db: DB, text: string, adminId: number, ip: string | null, now = Date.now()) {
  const rows = parseStatementCsv(text);
  const out = { credited: 0, toAssign: 0, payoutsClosed: 0, skipped: 0 };
  for (const r of rows) {
    if (known(db, r.code)) {
      out.skipped++;
      continue;
    }
    if (r.amount > 0) {
      const d: ParsedMpesaSms = { code: r.code, amount: r.amount, payerPhone: r.phone, payerName: r.name, account: r.account, accountExplicit: !!r.account, timestamp: r.at };
      const res = processDeposit(db, d, { source: 'statement', sender: null, line: 'main', adminId, ip }, now);
      if (res.status === 'credited') out.credited++;
      else if (res.status === 'held' || res.status === 'unmatched') out.toAssign++;
    } else if (queuedFor(db, r)) {
      const s: ParsedSentSms = { code: r.code, amount: -r.amount, phone: r.phone, name: r.name, cost: null, timestamp: r.at };
      if (handleSentSms(db, s, now).status === 'paid') out.payoutsClosed++;
    }
  }
  audit(db, adminId, 'statement_imported', { rows: rows.length, ...out }, ip, now);
  return out;
}
