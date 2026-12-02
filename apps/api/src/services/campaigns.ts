// Bonus campaigns: free bets to a group of players, and promo codes players
// type in under Bonuses. Both give free bets (winnings only, no cash), and
// never reach players who are self-excluded, suspended or staff.
import { all, one, run, tx, type DB, type Param } from '../db.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { awardFreeBet } from './bonuses.ts';
import { audit, assertNotExcluded, getActiveUser } from './users.ts';
import { formatKES } from '../../../../packages/shared/money.ts';

const DAY = 86_400_000;

export type Segment =
  | { type: 'all' }
  | { type: 'deposited'; days: number }
  | { type: 'inactive'; days: number }
  | { type: 'never_deposited' }
  | { type: 'tag'; tag: string };

export function describeSegment(s: Segment): string {
  switch (s.type) {
    case 'all': return 'All players';
    case 'deposited': return `Deposited in the last ${s.days} days`;
    case 'inactive': return `No bets in the last ${s.days} days`;
    case 'never_deposited': return 'Never deposited';
    case 'tag': return `Tagged "${s.tag}"`;
  }
}

/** Ids of players in a segment who may receive offers. */
export function segmentUsers(db: DB, s: Segment, now = Date.now()): number[] {
  const base = `SELECT u.id FROM users u WHERE u.role = 'user' AND u.verified = 1 AND u.deleted_at IS NULL AND u.suspended_at IS NULL
                  AND (u.excluded_until IS NULL OR u.excluded_until < ?)`;
  let sql = base;
  const args: Param[] = [now];
  if (s.type === 'deposited') {
    sql += " AND EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.direction = 'deposit' AND p.status = 'completed' AND p.completed_at >= ?)";
    args.push(now - s.days * DAY);
  } else if (s.type === 'inactive') {
    sql += " AND u.created_at < ? AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.user_id = u.id AND l.kind LIKE '%stake' AND l.created_at >= ?)";
    args.push(now - s.days * DAY, now - s.days * DAY);
  } else if (s.type === 'never_deposited') {
    sql += " AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.direction = 'deposit' AND p.status = 'completed')";
  } else if (s.type === 'tag') {
    sql += ' AND EXISTS (SELECT 1 FROM json_each(COALESCE(u.tags, \'[]\')) j WHERE j.value = ?)';
    args.push(s.tag);
  }
  return all(db, sql, ...args).map((r) => r.id as number);
}

export function previewSegment(db: DB, s: Segment, now = Date.now()) {
  return { count: segmentUsers(db, s, now).length, label: describeSegment(s) };
}

export function runCampaign(
  db: DB,
  adminId: number,
  input: { name: string; segment: Segment; amountKes: number; minOdds: number; daysValid: number; message?: string },
  ip: string | null,
  now = Date.now(),
) {
  const users = segmentUsers(db, input.segment, now);
  if (!users.length) throw badRequest('EMPTY_SEGMENT', 'No players match that group');
  const amount = input.amountKes * 100;
  const { id } = run(
    db,
    'INSERT INTO campaigns (name, segment, amount, min_odds, days_valid, message, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    input.name, JSON.stringify(input.segment), amount, input.minOdds, input.daysValid, input.message ?? null, adminId, now,
  );
  let given = 0;
  tx(db, () => {
    for (const u of users) {
      if (awardFreeBet(db, u, amount, input.message || input.name, `campaign:${id}:${u}`, now, { days: input.daysValid, minOdds: input.minOdds })) given++;
    }
    run(db, 'UPDATE campaigns SET recipients = ? WHERE id = ?', given, id);
  });
  audit(db, adminId, 'campaign_sent', { campaignId: id, name: input.name, segment: input.segment, amount, recipients: given, cost: given * amount }, ip, now);
  return { id, recipients: given };
}

export function listCampaigns(db: DB) {
  return all(
    db,
    `SELECT c.*, u.phone AS by_phone,
            (SELECT COUNT(*) FROM free_bets f WHERE f.source_key LIKE 'campaign:' || c.id || ':%' AND f.status = 'used') AS used
       FROM campaigns c JOIN users u ON u.id = c.created_by ORDER BY c.id DESC LIMIT 50`,
  ).map((c) => ({
    id: c.id as number, name: c.name as string, segment: describeSegment(JSON.parse(c.segment)), amount: c.amount as number,
    minOdds: c.min_odds as number, daysValid: c.days_valid as number, recipients: c.recipients as number, used: Number(c.used), createdAt: c.created_at as number,
  }));
}

// ---------- Promo codes ----------

export const normalizeCode = (c: string) => c.trim().toUpperCase().replace(/\s+/g, '');

export function createPromoCode(
  db: DB,
  adminId: number,
  input: { code: string; amountKes: number; minOdds: number; daysValid: number; maxUses: number; expiresInDays: number },
  ip: string | null,
  now = Date.now(),
) {
  const code = normalizeCode(input.code);
  if (!/^[A-Z0-9]{4,20}$/.test(code)) throw badRequest('INVALID_CODE', 'Codes are 4 to 20 letters and numbers');
  if (one(db, 'SELECT id FROM promo_codes WHERE code = ?', code)) throw conflict('CODE_TAKEN', 'That code already exists');
  const { id } = run(
    db,
    'INSERT INTO promo_codes (code, amount, min_odds, days_valid, max_uses, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    code, input.amountKes * 100, input.minOdds, input.daysValid, input.maxUses, now + input.expiresInDays * DAY, adminId, now,
  );
  audit(db, adminId, 'promo_code_created', { id, code, amount: input.amountKes * 100, maxUses: input.maxUses }, ip, now);
  return { id, code };
}

export function listPromoCodes(db: DB, now = Date.now()) {
  return all(db, 'SELECT * FROM promo_codes ORDER BY id DESC LIMIT 100').map((p) => ({
    id: p.id as number, code: p.code as string, amount: p.amount as number, minOdds: p.min_odds as number, daysValid: p.days_valid as number,
    maxUses: p.max_uses as number, uses: p.uses as number, expiresAt: p.expires_at as number, active: !!p.active && p.expires_at > now && p.uses < p.max_uses,
    stopped: !p.active,
  }));
}

export function stopPromoCode(db: DB, adminId: number, id: number, ip: string | null) {
  const r = run(db, 'UPDATE promo_codes SET active = 0 WHERE id = ? AND active = 1', id);
  if (r.changes !== 1) throw notFound('Code not found or already stopped');
  audit(db, adminId, 'promo_code_stopped', { id }, ip);
}

/** A player types a code under Bonuses and gets the free bet. */
export function redeemPromoCode(db: DB, userId: number, raw: string, ip: string | null, now = Date.now()) {
  const user = getActiveUser(db, userId);
  assertNotExcluded(user, now);
  const code = normalizeCode(raw);
  const p = one(db, 'SELECT * FROM promo_codes WHERE code = ?', code);
  if (!p || !p.active) throw badRequest('CODE_INVALID', 'That code is not valid');
  if (p.expires_at <= now) throw badRequest('CODE_EXPIRED', 'That code has expired');
  return tx(db, () => {
    if (one(db, 'SELECT 1 AS x FROM promo_redemptions WHERE code_id = ? AND user_id = ?', p.id, userId)) throw conflict('CODE_USED', 'You have already used this code');
    const took = run(db, 'UPDATE promo_codes SET uses = uses + 1 WHERE id = ? AND uses < max_uses', p.id);
    if (took.changes !== 1) throw badRequest('CODE_USED_UP', 'This code has been used up');
    run(db, 'INSERT INTO promo_redemptions (code_id, user_id, created_at) VALUES (?, ?, ?)', p.id, userId, now);
    const fb = awardFreeBet(db, userId, p.amount, `Promo code ${code}`, `promo:${p.id}:${userId}`, now, { days: p.days_valid, minOdds: p.min_odds });
    if (!fb) throw conflict('CODE_USED', 'You have already used this code');
    audit(db, userId, 'promo_code_redeemed', { code, amount: p.amount }, ip, now);
    return { amount: p.amount as number, minOdds: p.min_odds as number, days: p.days_valid as number, message: `${formatKES(p.amount)} free bet added to your Bonuses` };
  });
}

