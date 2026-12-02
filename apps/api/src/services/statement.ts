// Account statements: every wallet movement in a date range with running
// balance, as a PDF or CSV the player can download.
import { all, one, type DB } from '../db.ts';
import { badRequest } from '../lib/errors.ts';
import { PdfDoc } from '../lib/pdf.ts';
import { config } from '../config.ts';
import { getActiveUser } from './users.ts';
import { formatKESExact } from '../../../../packages/shared/money.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';

const DAY = 86_400_000;
const EAT = 3 * 3600_000;
export const STATEMENT_MAX_DAYS = 366;

/** "2026-12-01" (Nairobi) -> start of that day as a UTC timestamp. */
const dayStartOf = (d: string) => Date.parse(`${d}T00:00:00Z`) - EAT;
const dateTime = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' });
const dateOnly = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Nairobi' });

const GROUP: Record<string, 'deposits' | 'withdrawals' | 'stakes' | 'returns' | 'other'> = {
  deposit: 'deposits', deposit_reversal: 'deposits', withdrawal: 'withdrawals', withdrawal_reversal: 'withdrawals',
  bet_stake: 'stakes', crash_stake: 'stakes', virtual_stake: 'stakes', casino_stake: 'stakes',
  bet_payout: 'returns', cashout: 'returns', crash_payout: 'returns', virtual_payout: 'returns', casino_payout: 'returns', bet_refund: 'returns',
};

export function statementData(db: DB, userId: number, from: string, to: string, now = Date.now()) {
  const user = getActiveUser(db, userId);
  const start = dayStartOf(from);
  const end = dayStartOf(to) + DAY;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw badRequest('BAD_RANGE', 'Choose a start date on or before the end date');
  if ((end - start) / DAY > STATEMENT_MAX_DAYS) throw badRequest('BAD_RANGE', `A statement can cover up to ${STATEMENT_MAX_DAYS} days`);
  const opening = Number(one(db, 'SELECT COALESCE(SUM(amount), 0) AS b FROM ledger WHERE user_id = ? AND created_at < ?', userId, start)!.b);
  const rows = all(db, 'SELECT amount, kind, description, created_at FROM ledger WHERE user_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at, id LIMIT 20000', userId, start, end);
  let bal = opening;
  const totals = { deposits: 0, withdrawals: 0, stakes: 0, returns: 0, other: 0 };
  const lines = rows.map((r) => {
    bal += r.amount;
    totals[GROUP[r.kind] ?? 'other'] += r.amount;
    return { at: r.created_at as number, description: r.description as string, amount: r.amount as number, balance: bal };
  });
  return {
    company: config.brand.company || 'EchoStake',
    phone: localPhone(user.phone),
    from, to, generatedAt: now,
    opening, closing: bal,
    moneyIn: lines.filter((l) => l.amount > 0).reduce((a, l) => a + l.amount, 0),
    moneyOut: -lines.filter((l) => l.amount < 0).reduce((a, l) => a + l.amount, 0),
    totals,
    lines,
  };
}

export type StatementData = ReturnType<typeof statementData>;

const csvCell = (v: string | number) => {
  const s = String(v);
  // Quote, and stop spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function statementCsv(d: StatementData): string {
  const kes = (c: number) => (c / 100).toFixed(2);
  const out = [['Date', 'Description', 'Money in (KES)', 'Money out (KES)', 'Balance (KES)']];
  out.push([d.from, 'Opening balance', '', '', kes(d.opening)]);
  for (const l of d.lines) out.push([new Date(l.at + EAT).toISOString().replace('T', ' ').slice(0, 16), l.description, l.amount > 0 ? kes(l.amount) : '', l.amount < 0 ? kes(-l.amount) : '', kes(l.balance)]);
  out.push([d.to, 'Closing balance', '', '', kes(d.closing)]);
  return '﻿' + out.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function statementPdf(d: StatementData): Buffer {
  const doc = new PdfDoc();
  const M = 42;
  const right = doc.width - M;
  const ink = '#1a1526';
  const muted = '#6b6478';
  const coral = '#e5502a';
  const cols = { date: M, desc: M + 104, inn: 405, out: 470, bal: right };
  const period = `${dateOnly.format(dayStartOf(d.from) + 1)} - ${dateOnly.format(dayStartOf(d.to) + 1)}`;

  const header = (first: boolean) => {
    doc.addPage();
    doc.rect(0, 0, doc.width, 6, coral);
    doc.text(M, 44, d.company, { size: 18, bold: true, color: ink });
    doc.text(right, 40, 'Account statement', { size: 12, bold: true, align: 'right', color: ink });
    doc.text(right, 56, period, { size: 9, align: 'right', color: muted });
    if (first) {
      doc.text(M, 62, `Account: ${d.phone}`, { size: 9, color: muted });
      doc.text(M, 75, `Generated: ${dateTime.format(d.generatedAt)} (Nairobi time)`, { size: 9, color: muted });
    }
  };
  const tableHead = (y: number) => {
    doc.rect(M, y - 12, right - M, 18, '#f1eef7');
    doc.text(cols.date + 6, y, 'Date', { size: 8.5, bold: true, color: muted });
    doc.text(cols.desc, y, 'Description', { size: 8.5, bold: true, color: muted });
    doc.text(cols.inn, y, 'Money in', { size: 8.5, bold: true, color: muted, align: 'right' });
    doc.text(cols.out, y, 'Money out', { size: 8.5, bold: true, color: muted, align: 'right' });
    doc.text(cols.bal - 6, y, 'Balance', { size: 8.5, bold: true, color: muted, align: 'right' });
    return y + 20;
  };

  header(true);
  // Summary
  let y = 100;
  doc.rect(M, y, right - M, 74, '#f6f4fa');
  const sum: [string, number][] = [
    ['Opening balance', d.opening], ['Deposits', d.totals.deposits], ['Withdrawals', d.totals.withdrawals],
    ['Stakes', d.totals.stakes], ['Winnings & refunds', d.totals.returns], ['Closing balance', d.closing],
  ];
  const colW = (right - M) / 3;
  sum.forEach(([label, v], i) => {
    const x = M + 12 + (i % 3) * colW;
    const yy = y + 22 + Math.floor(i / 3) * 32;
    doc.text(x, yy - 9, label, { size: 8, color: muted });
    doc.text(x, yy + 4, formatKESExact(v), { size: 11, bold: true, color: ink });
  });
  y += 100;
  y = tableHead(y);

  const fit = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}...` : s);
  const row = (date: string, desc: string, amount: number | null, bal: number, bold = false) => {
    if (y > doc.height - 60) {
      header(false);
      y = tableHead(100);
    }
    doc.text(cols.date + 6, y, date, { size: 8.5, color: muted, bold });
    doc.text(cols.desc, y, fit(desc, 44), { size: 8.5, color: ink, bold });
    if (amount != null && amount > 0) doc.text(cols.inn, y, formatKESExact(amount).slice(4), { size: 8.5, color: '#13995c', align: 'right' });
    if (amount != null && amount < 0) doc.text(cols.out, y, formatKESExact(-amount).slice(4), { size: 8.5, color: ink, align: 'right' });
    doc.text(cols.bal - 6, y, formatKESExact(bal).slice(4), { size: 8.5, color: ink, align: 'right', bold });
    doc.line(M, y + 6, right, y + 6, { color: '#ece8f2', width: 0.5 });
    y += 17;
  };
  row(dateOnly.format(dayStartOf(d.from) + 1), 'Opening balance', null, d.opening, true);
  for (const l of d.lines) row(dateTime.format(l.at), l.description, l.amount, l.balance);
  row(dateOnly.format(dayStartOf(d.to) + 1), 'Closing balance', null, d.closing, true);
  if (!d.lines.length) {
    y += 6;
    doc.text(M + 6, y, 'No wallet activity in this period.', { size: 9, color: muted });
  }

  // Footer on every page.
  const total = doc.pageCount;
  for (let p = 0; p < total; p++) {
    doc.text(M, doc.height - 28, 'All amounts in Kenya shillings (KES). Taxes are deducted as shown on each bet.', { size: 7.5, color: muted, page: p });
    doc.text(right, doc.height - 28, `Page ${p + 1} of ${total}`, { size: 7.5, color: muted, align: 'right', page: p });
  }
  return doc.toBuffer({ title: `Account statement ${d.from} to ${d.to}`, author: d.company });
}
