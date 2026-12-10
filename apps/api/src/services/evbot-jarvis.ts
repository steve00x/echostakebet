// Jarvis, the owner's Basketball EV bot assistant, as a chat for the CEO and Directors.
// Each admin has a private thread with it. A message goes to the bot running on this PC
// (its local dashboard, http://127.0.0.1:EVBOT_PORT/api/ask); the reply is stored next to
// it. Nothing else crosses over: no EchoStake keys or player data go to the bot, and the bot's
// logins stay in its own .env. Bets can't be placed from here - a bet command only gets
// its preview, and placing it stays on the bot's own dashboard with its confirm button.
import { all, run, type DB } from '../db.ts';
import { badRequest, tooMany } from '../lib/errors.ts';
import { evBotDir } from './evbot.ts';

export const JARVIS_LIMITS = { body: 500, keep: 200, page: 60, perMinute: 12, waitMs: 90_000 };

const port = () => Number(process.env.EVBOT_PORT) || 3000;

interface Ask {
  title?: string;
  lines?: string[];
  noted?: string[];
  confirm?: unknown;
}
type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const dto = (r: Record<string, any>) => ({ id: Number(r.id), fromMe: !!r.from_me, body: String(r.body), at: Number(r.created_at) });

/** The admin's thread with Jarvis (oldest first) and whether the bot is set up on this machine. */
export function jarvisThread(db: DB, userId: number) {
  const rows = all(db, 'SELECT * FROM evbot_jarvis WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, JARVIS_LIMITS.page);
  return { configured: !!evBotDir(), messages: rows.reverse().map(dto) };
}

/** Jarvis's answer as chat text: title, then its lines (the AI's own reply has the title "Jarvis"). */
export function replyText(r: Ask): string {
  let lines = (r.lines ?? []).map((l) => String(l).trim()).filter(Boolean);
  let title = r.title;
  if (r.confirm) {
    // a bet preview: shown for information only - the confirm step belongs to the bot's dashboard
    title = 'Bet preview - NOT placed';
    lines = lines.filter((l) => !/^confirm within/i.test(l));
  }
  const head = title && title !== 'Jarvis' && !lines[0]?.startsWith(title) ? [title] : [];
  let text = [...head, ...lines].join('\n');
  for (const n of r.noted ?? []) text += `\nRemembered: ${n}`;
  if (r.confirm) text += '\nBets are never placed from chat. To place it, ask Jarvis the same on the bot dashboard on your PC and confirm there.';
  return text.trim() || 'I have no answer for that.';
}

/** Send one message to Jarvis; stores it and the reply, and returns both. */
export async function askJarvis(db: DB, userId: number, raw: string, { now = Date.now(), fetchFn = fetch as unknown as FetchFn } = {}) {
  const body = String(raw ?? '').trim().slice(0, JARVIS_LIMITS.body);
  if (!body) throw badRequest('EMPTY', 'Type a message for Jarvis.');
  const recent = all(db, 'SELECT id FROM evbot_jarvis WHERE user_id = ? AND from_me = 1 AND created_at > ?', userId, now - 60_000);
  if (recent.length >= JARVIS_LIMITS.perMinute) throw tooMany('Give Jarvis a moment - too many messages this minute.');
  const mine = run(db, 'INSERT INTO evbot_jarvis (user_id, from_me, body, created_at) VALUES (?, 1, ?, ?)', userId, body, now);

  let answer: string;
  if (!evBotDir()) answer = 'The EV bot is not set up on this server, so Jarvis cannot answer here.';
  else {
    try {
      const res = await fetchFn(`http://127.0.0.1:${port()}/api/ask?account=main&q=${encodeURIComponent(body)}`, { signal: AbortSignal.timeout(JARVIS_LIMITS.waitMs) });
      answer = res.ok ? replyText((await res.json()) as Ask) : `The bot answered with an error (${res.status}). Try again in a moment.`;
    } catch (e) {
      answer = e instanceof Error && e.name === 'TimeoutError'
        ? 'I took too long to answer - the internet may be slow right now. Try again in a moment.'
        : 'I can\'t reach the bot right now. Start it from Admin > Basketball EV bot (with its dashboard on), then ask again.';
    }
  }
  const at = Math.max(Date.now(), now + 1);
  const reply = run(db, 'INSERT INTO evbot_jarvis (user_id, from_me, body, created_at) VALUES (?, 0, ?, ?)', userId, answer, at);
  // keep the thread short: only the latest messages
  run(db, 'DELETE FROM evbot_jarvis WHERE user_id = ? AND id NOT IN (SELECT id FROM evbot_jarvis WHERE user_id = ? ORDER BY id DESC LIMIT ?)', userId, userId, JARVIS_LIMITS.keep);
  return {
    sent: dto({ id: mine.id, from_me: 1, body, created_at: now }),
    reply: dto({ id: reply.id, from_me: 0, body: answer, created_at: at }),
  };
}

/** Clear the admin's thread. */
export function clearJarvis(db: DB, userId: number) {
  run(db, 'DELETE FROM evbot_jarvis WHERE user_id = ?', userId);
}
