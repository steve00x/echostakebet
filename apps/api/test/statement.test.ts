import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/db.ts';
import { post } from '../src/services/wallet.ts';
import { statementCsv, statementData } from '../src/services/statement.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const at = (iso: string) => Date.parse(iso);

describe('account statements', () => {
  it('computes opening, movements and closing balance for the period (Nairobi days)', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    post(t.db, u.userId, 100_000, 'deposit', 'p:1', 'M-Pesa deposit', at('2026-11-30T20:00:00Z')); // 30 Nov 23:00 EAT
    post(t.db, u.userId, -20_000, 'bet_stake', 'b:1', 'Bet #1 stake', at('2026-11-30T21:30:00Z')); // 1 Dec 00:30 EAT
    post(t.db, u.userId, 45_000, 'bet_payout', 'b:1', 'Bet #1 won', at('2026-12-01T10:00:00Z'));
    post(t.db, u.userId, -50_000, 'withdrawal', 'p:2', 'M-Pesa withdrawal', at('2026-12-02T10:00:00Z'));
    const d = statementData(t.db, u.userId, '2026-12-01', '2026-12-01');
    expect(d.opening).toBe(100_000);
    expect(d.lines.map((l) => l.amount)).toEqual([-20_000, 45_000]);
    expect(d.closing).toBe(125_000);
    expect(d.totals).toMatchObject({ stakes: -20_000, returns: 45_000 });
    const csv = statementCsv(d);
    expect(csv).toContain('Opening balance,,,1000.00');
    expect(csv).toContain('Closing balance,,,1250.00');
  });

  it('downloads a valid PDF and CSV, only for the signed-in player', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    for (let i = 0; i < 80; i++) post(t.db, u.userId, 1000 + i, 'deposit', `p:${i}`, `M-Pesa deposit (${i}) "quoted"`, Date.now() - i * 60_000);
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const pdf = await t.app.inject({ url: `/api/v1/me/statement?from=2026-01-01&to=${today}`, headers: auth(u.token) });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(/attachment; filename="echostake-statement-2026-01-01-to-/);
    const body = pdf.rawPayload;
    expect(body.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect(body.subarray(-6).toString('latin1')).toBe('%%EOF\n');
    writeFileSync(join(tmpdir(), 'echostake-statement-test.pdf'), body);
    const pages = Number(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/.exec(body.toString('latin1'))![1]);
    expect(pages).toBeGreaterThan(1); // 80 rows don't fit on one page

    const csv = await t.app.inject({ url: `/api/v1/me/statement?from=2026-01-01&to=${today}&format=csv`, headers: auth(u.token) });
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.body).toContain('"M-Pesa deposit (0) ""quoted"""');

    expect((await t.app.inject({ url: `/api/v1/me/statement?from=2026-01-01&to=${today}` })).statusCode).toBe(401);
    expect((await t.app.inject({ url: '/api/v1/me/statement?from=2024-01-01&to=2026-01-01', headers: auth(u.token) })).statusCode).toBe(400);
    run(t.db, 'SELECT 1');
  });
});
