import { describe, expect, it } from 'vitest';
import { run } from '../src/db.ts';
import { answer } from '../src/services/assistant.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function ask(t: Awaited<ReturnType<typeof makeApp>>, message: string, opts: { token?: string; lang?: 'en' | 'sw' } = {}) {
  const r = await t.app.inject({
    method: 'POST', url: '/api/v1/assistant', payload: { message, lang: opts.lang ?? 'en' },
    headers: opts.token ? auth(opts.token) : {},
  });
  return { status: r.statusCode, reply: r.json().reply };
}

describe('help assistant', () => {
  it('answers guests with general help and asks them to log in for account questions', async () => {
    const t = await makeApp();
    expect((await ask(t, 'How do I deposit?')).reply.intent).toBe('deposit_how');
    const r = await ask(t, 'my deposit failed');
    expect(r.reply.intent).toBe('deposit_status');
    expect(r.reply.links[0].to).toBe('/login');
    expect((await ask(t, 'What tax do you charge?')).reply.text).toMatch(/12\.5%|excise/);
  });

  it('explains the latest deposit from the player account, including the failure reason', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    expect((await ask(t, 'my deposit failed', { token })).reply.text).toMatch(/not made a deposit/);
    run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, status, provider_ref, failure_reason, created_at) VALUES (?, 'deposit', 50000, '254700000000', 'failed', 'ws_x1', 'The M-Pesa PIN was incorrect.', ?)", userId, Date.now());
    const r = await ask(t, 'deposit not reflected', { token });
    expect(r.reply.text).toContain('KES 500');
    expect(r.reply.text).toContain('The M-Pesa PIN was incorrect.');
    // Kiswahili
    const sw = await ask(t, 'amana yangu haijaingia', { token, lang: 'sw' });
    expect(sw.reply.intent).toBe('deposit_status');
    expect(sw.reply.text).toContain('haikufanikiwa');
  });

  it('looks up bets by number and never shows another player\'s bet', async () => {
    const t = await makeApp();
    const a = await registerUser(t);
    const b = await registerUser(t, '0722334455');
    run(t.db, "INSERT INTO bets (user_id, kind, stake, excise, total_odds, potential_win, status, idempotency_key, created_at) VALUES (?, 'sports', 10000, 1111, 2.5, 22000, 'open', 'k-assist', ?)", a.userId, Date.now());
    const id = Number((t.db.prepare('SELECT MAX(id) AS id FROM bets').get() as { id: number }).id);
    expect((await ask(t, `status of bet #${id}`, { token: a.token })).reply.text).toContain(`Bet #${id}`);
    expect((await ask(t, `#${id}`, { token: b.token })).reply.text).toMatch(/could not find/);
    expect((await ask(t, 'what is my balance', { token: a.token })).reply.intent).toBe('balance');
  });

  it('puts safer-gambling help first and hands over to a person when it cannot help', async () => {
    const t = await makeApp();
    expect(answer(t.db, { message: 'I lost everything and cant stop, how do I deposit', userId: null, lang: 'en' }).intent).toBe('safer');
    const f = answer(t.db, { message: 'qwerty zxcv', userId: null, lang: 'en' });
    expect(f.intent).toBe('fallback');
    expect(f.handoff).toBe(true);
    expect(f.links.some((l) => l.to === '/help')).toBe(true);
    expect(answer(t.db, { message: 'hello echostake', userId: null, lang: 'en' }).intent).toBe('greeting');
    expect(answer(t.db, { message: 'I want to talk to a person', userId: null, lang: 'en' }).handoff).toBe(true);
  });

  it('rejects empty or very long messages and expired tokens', async () => {
    const t = await makeApp();
    expect((await ask(t, '')).status).toBe(400);
    expect((await ask(t, 'x'.repeat(301))).status).toBe(400);
    expect((await ask(t, 'my balance', { token: 'bad.token.here' })).status).toBe(401);
  });
});
