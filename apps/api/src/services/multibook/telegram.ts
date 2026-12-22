// Telegram remote control for Bet Bot. Each person links their chat to their EchoStake account with a
// six-digit code from the website (Bet Bot → Settings → Telegram); unlinked chats can only link.
// Uses the Telegram Bot API over HTTPS (long polling), so no extra package is needed.
import type { DB } from '../../db.ts';
import { AppError } from '../../lib/errors.ts';
import { betLabel } from './execution.ts';
import { MODES, toBets } from './strategy.ts';
import {
  batchSummary, chatForUser, formatSummary, getBotSettings, goLive, onBatchDone, onLoginChange, previewGoLive, requestLogin, scan, setUserBook,
  unlinkTelegram, updateBotSettings, useLinkCode, userBooks, userForChat, userSurebets, betSurebets, type BotEnv,
} from './service.ts';
import { liveFeedFor } from './livefeed.ts';

export interface TelegramApi {
  sendMessage(chatId: string, text: string, extra?: Record<string, unknown>): Promise<unknown>;
  editMessageReplyMarkup(chatId: string, messageId: number, markup: unknown): Promise<unknown>;
  answerCallbackQuery(id: string, text?: string): Promise<unknown>;
}

/** Thin Bot API client. */
export function telegramHttp(token: string, fetchImpl: typeof fetch = fetch) {
  const call = async (method: string, body: Record<string, unknown>) => {
    const r = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(65_000),
    });
    const j = (await r.json()) as { ok: boolean; result?: unknown; description?: string };
    if (!j.ok) throw new Error(`Telegram ${method}: ${j.description ?? r.status}`);
    return j.result;
  };
  const api: TelegramApi & { getUpdates(offset: number): Promise<any[]> } = {
    sendMessage: (chatId, text, extra = {}) => call('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra }),
    editMessageReplyMarkup: (chatId, messageId, markup) => call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: markup }),
    answerCallbackQuery: (id, text) => call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) }),
    getUpdates: (offset) => call('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }) as Promise<any[]>,
  };
  return api;
}

const HELP = `Bet Bot commands
/surebets – live surebets across all bookmakers (bet the ones you can)
/autobet on|off – bet new surebets by themselves, within your limits
/scan – find bets with your bookmakers and mode
/golive – run the last scan (asks to confirm)
/books – turn your bookmakers on/off
/logins – are you still logged in at each bookmaker?
/login <book> – open that bookmaker's login window on your agent's computer
/mode banker|arb|value
/stake <book> <KES|default>
/dryrun on|off – off places real bets through your agent
/status – your settings
/unlink – disconnect this chat`;

export class BotTelegram {
  private lastScan = new Map<number, number>(); // userId -> scanId
  private lastSure = new Map<number, string[]>(); // userId -> surebet keys shown with a Bet button
  private db: DB;
  private api: TelegramApi;
  private env: BotEnv;
  private site: string;
  constructor(db: DB, api: TelegramApi, env: BotEnv, site: string) {
    this.db = db;
    this.api = api;
    this.env = env;
    this.site = site;
  }

  /** Tells the owner when their agent finds them logged out of a bookmaker, with a button to log in again. */
  followLogins(): void {
    onLoginChange((db, userId, bookId, name, change) => {
      const chat = chatForUser(db, userId);
      if (!chat) return;
      if (change === 'back') { void this.api.sendMessage(chat, `🟢 Logged in to ${name}. Bets there can go ahead.`).catch(() => {}); return; }
      void this.api.sendMessage(chat, `🔴 Logged out of ${name}. Bets there are paused until you log in again.`,
        { reply_markup: { inline_keyboard: [[{ text: `🔑 Open ${name} login window`, callback_data: `login:${bookId}` }]] } }).catch(() => {});
    });
  }

  private openLogin(userId: number, bookId: string): string {
    const r = requestLogin(this.db, userId, bookId, this.env);
    return `🔑 The ${r.name} login window is opening on the computer running your agent. Log in there; I'll confirm here when it's done.`;
  }

  /** Sends each finished batch's summary to the owner's linked chat. */
  followBatches(): void {
    onBatchDone((db, userId, text) => {
      const chat = chatForUser(db, userId);
      if (chat) void this.api.sendMessage(chat, text).catch(() => {});
    });
  }

  private send = (chatId: string, text: string, extra?: Record<string, unknown>) => this.api.sendMessage(chatId, text, extra);

  async onMessage(msg: { chat: { id: number | string }; text?: string }): Promise<void> {
    const chatId = String(msg.chat.id);
    const text = (msg.text ?? '').trim();
    if (!text.startsWith('/')) return;
    const [raw = '', ...args] = text.split(/\s+/);
    const cmd = raw.split('@')[0]!.toLowerCase();
    if (cmd === '/link' || (cmd === '/start' && args[0])) {
      const userId = useLinkCode(this.db, args[0] ?? '', chatId);
      await this.send(chatId, userId ? '✅ Linked to your EchoStake account. Send /help for commands.' : 'That code is wrong or expired. Get a new one on the website: Bet Bot → Settings → Telegram.');
      return;
    }
    const userId = userForChat(this.db, chatId);
    if (!userId) {
      await this.send(chatId, `This chat isn't linked yet. On ${this.site}/bot open Settings → Telegram, get a code and send /link <code> here.`);
      return;
    }
    try {
      await this.command(chatId, userId, cmd, args);
    } catch (e) {
      await this.send(chatId, `⚠️ ${e instanceof AppError ? e.message : 'Something went wrong. Try again.'}`);
      if (!(e instanceof AppError)) console.error('[bot] telegram command failed', e);
    }
  }

  private async command(chatId: string, userId: number, cmd: string, args: string[]): Promise<void> {
    const s = getBotSettings(this.db, userId);
    switch (cmd) {
      case '/start': case '/help': await this.send(chatId, HELP); return;
      case '/unlink': unlinkTelegram(this.db, userId); await this.send(chatId, 'Unlinked. This chat no longer controls your account.'); return;
      case '/status': {
        const on = userBooks(this.db, userId, this.env).filter((b) => b.role === 'betting' && b.enabled).map((b) => b.name);
        await this.send(chatId, `Mode: ${s.mode} · ${s.dryRun ? '🧪 DRY RUN' : '🚀 LIVE'}\nBooks: ${on.join(', ') || 'none'}\nStake KES ${s.defaultStakeKes} · max ${s.maxBetsPerBatch}/batch · stop after ${s.maxConsecutiveErrors} errors`);
        return;
      }
      case '/surebets': {
        const list = userSurebets(this.db, userId, this.env, liveFeedFor(this.db));
        const f = list.feed;
        const head = `${list.total} surebets (${list.canBet} you can bet) · ${f.bookmakers} bookmakers · ${f.fixtures} matches · prices ~${f.avgAgeS ?? '–'}s old`;
        const top = list.surebets.slice(0, 8).map((x) => `${x.canBet ? '✅' : '▫️'} ${x.edgePct}%${s.tax.whtRate || s.tax.exciseRate ? ` (after tax ${x.taxedEdgePct}%)` : ''} ${x.home} v ${x.away} · ${x.marketType}${x.line ? ` ${x.line}` : ''}\n   `
          + x.legs.map((l) => `${l.outcome} @ ${l.odds} ${x.bookNames[l.bookId] ?? l.bookId} KES ${l.stakeKes}`).join(' | '));
        const bettable = list.surebets.filter((x) => x.canBet).slice(0, Math.max(1, Math.floor(s.maxBetsPerBatch / 2)));
        this.lastSure.set(userId, bettable.map((x) => x.key));
        await this.send(chatId, [head, ...top].join('\n\n'), bettable.length ? { reply_markup: { inline_keyboard: [[
          { text: `${s.dryRun ? '🧪 Check' : '🚀 Bet'} top ${bettable.length} (KES ${bettable.reduce((t, x) => t + x.totalStakeKes, 0)})`, callback_data: 'sure:go' },
          { text: 'Cancel', callback_data: 'sure:cancel' }]] } } : undefined);
        return;
      }
      case '/autobet': {
        const on = args[0] === 'on' ? true : args[0] === 'off' ? false : null;
        if (on === null) { await this.send(chatId, `Auto-bet is ${s.surebets.auto.enabled ? 'ON' : 'OFF'}. Send /autobet on or /autobet off.`); return; }
        const n = updateBotSettings(this.db, userId, { surebets: { auto: { enabled: on } } });
        const a = n.surebets.auto;
        await this.send(chatId, on ? `Auto-bet ON: surebets from ${a.minEdgePct}%${n.surebets.countTax && (n.tax.whtRate || n.tax.exciseRate) ? ' after tax' : ''}, at most ${a.maxPerHour}/hour and KES ${a.maxStakePerDayKes}/day.${n.dryRun ? ' Dry run: nothing is sent.' : ''}` : 'Auto-bet OFF.');
        return;
      }
      case '/logins': {
        const ICON: Record<string, string> = { in: '🟢 logged in', out: '🔴 logged out', offline: '⚪ agent offline', unknown: '… not checked yet' };
        const rows = userBooks(this.db, userId, this.env).filter((b) => b.login !== null).map((b) => `${b.name}: ${ICON[b.login!]}`);
        await this.send(chatId, rows.length ? rows.join('\n') : 'Your agent cannot bet anywhere yet, so there are no logins to keep.');
        return;
      }
      case '/login': {
        const want = (args[0] ?? '').toLowerCase();
        const book = userBooks(this.db, userId, this.env).find((b) => b.id === want || b.name.toLowerCase() === want);
        if (!book) { await this.send(chatId, 'Usage: /login <bookmaker>, e.g. /login betika'); return; }
        await this.send(chatId, this.openLogin(userId, book.id));
        return;
      }
      case '/books': await this.send(chatId, 'Tap to turn a bookmaker on or off.', { reply_markup: this.booksKeyboard(userId) }); return;
      case '/mode': {
        const m = args[0] as (typeof MODES)[number] | undefined;
        if (!m || !MODES.includes(m)) { await this.send(chatId, `Mode is ${s.mode}. Use /mode ${MODES.join('|')}`); return; }
        updateBotSettings(this.db, userId, { mode: m });
        await this.send(chatId, `Mode set to ${m}. Run /scan.`);
        return;
      }
      case '/dryrun': {
        if (args[0] !== 'on' && args[0] !== 'off') { await this.send(chatId, `Dry run is ${s.dryRun ? 'on' : 'off'}. Use /dryrun on|off.`); return; }
        updateBotSettings(this.db, userId, { dryRun: args[0] === 'on' });
        await this.send(chatId, args[0] === 'on' ? '🧪 Dry run ON: nothing is sent to bookmakers.' : '🚀 Dry run OFF: /golive sends real bets to your agent.');
        return;
      }
      case '/stake': {
        const [book, amount] = args;
        if (!book || !amount) { await this.send(chatId, 'Usage: /stake <book> <KES|default>, e.g. /stake betika 100'); return; }
        const r = setUserBook(this.db, userId, book, { stakeOverrideKes: amount === 'default' ? null : Number(amount) });
        await this.send(chatId, `${book}: stake KES ${r.stakeOverrideKes ?? s.defaultStakeKes}`);
        return;
      }
      case '/scan': {
        const r = await scan(this.db, userId, this.env);
        this.lastScan.set(userId, r.scanId);
        const items = r.result.mode === 'arb' ? r.result.arbs : r.result.picks;
        const lines = [`🔎 ${r.mode}: ${items.length} found in ${r.fixtures} matches (virtual/SRL removed)`];
        if (r.result.mode === 'arb') for (const a of r.result.arbs.slice(0, 8)) lines.push(`• ${a.home} v ${a.away} · ${a.marketType} · edge ${a.edgePct}%`);
        else for (const p of r.result.picks.slice(0, 8)) lines.push(`• ${betLabel(p)}${p.evPct !== undefined ? ` · EV ${p.evPct}%` : ''}`);
        if (items.length > 8) lines.push(`…and ${items.length - 8} more on the website`);
        if (r.errors.length) lines.push('', 'No odds from:', ...r.errors.slice(0, 6).map((e) => `– ${e}`));
        if (items.length) lines.push('', 'Send /golive to run it.');
        await this.send(chatId, lines.join('\n'));
        return;
      }
      case '/golive': {
        const scanId = this.lastScan.get(userId);
        if (!scanId) { await this.send(chatId, 'Run /scan first.'); return; }
        const p = previewGoLive(this.db, userId, scanId, this.env);
        await this.send(chatId, `${p.dryRun ? '🧪 DRY RUN' : '🚀 LIVE'}: ${p.taken} of ${p.bets} bets, KES ${p.totalKes}. Go?`, {
          reply_markup: { inline_keyboard: [[{ text: 'Confirm', callback_data: `go:${scanId}` }, { text: 'Cancel', callback_data: 'go:cancel' }]] },
        });
        return;
      }
      default: await this.send(chatId, `Unknown command.\n\n${HELP}`);
    }
  }

  private booksKeyboard(userId: number) {
    const books = userBooks(this.db, userId, this.env).filter((b) => b.role === 'betting');
    const rows: { text: string; callback_data: string }[][] = [];
    for (let i = 0; i < books.length; i += 2) {
      rows.push(books.slice(i, i + 2).map((b) => ({ text: `${b.enabled ? '✅' : '⬜'} ${b.name}`, callback_data: `book:${b.id}` })));
    }
    return { inline_keyboard: rows };
  }

  async onCallback(q: { id: string; data?: string; message?: { chat: { id: number | string }; message_id: number } }): Promise<void> {
    const chatId = String(q.message?.chat.id ?? '');
    const userId = userForChat(this.db, chatId);
    if (!userId) { await this.api.answerCallbackQuery(q.id, 'Link this chat first'); return; }
    const [kind, arg = ''] = String(q.data ?? '').split(':');
    try {
      if (kind === 'book') {
        const cur = userBooks(this.db, userId, this.env).find((b) => b.id === arg);
        const r = setUserBook(this.db, userId, arg, { enabled: !cur?.enabled });
        await this.api.answerCallbackQuery(q.id, `${cur?.name ?? arg}: ${r.enabled ? 'ON' : 'OFF'}`);
        if (q.message) await this.api.editMessageReplyMarkup(chatId, q.message.message_id, this.booksKeyboard(userId)).catch(() => {});
        if (r.warning) await this.send(chatId, `⚠️ ${r.warning}`);
        return;
      }
      if (kind === 'login') {
        if (q.message) await this.api.editMessageReplyMarkup(chatId, q.message.message_id, { inline_keyboard: [] }).catch(() => {});
        const text = this.openLogin(userId, arg);
        await this.api.answerCallbackQuery(q.id, 'Opening…');
        await this.send(chatId, text);
        return;
      }
      if (kind === 'sure') {
        if (q.message) await this.api.editMessageReplyMarkup(chatId, q.message.message_id, { inline_keyboard: [] }).catch(() => {});
        const keys = this.lastSure.get(userId) ?? [];
        this.lastSure.delete(userId);
        if (arg !== 'go' || !keys.length) { await this.api.answerCallbackQuery(q.id, 'Cancelled'); return; }
        await this.api.answerCallbackQuery(q.id, 'Running…');
        const r = betSurebets(this.db, userId, this.env, liveFeedFor(this.db), keys);
        const sum = batchSummary(this.db, userId, r.batchId)!;
        if (sum.status === 'running') await this.send(chatId, `Batch #${r.batchId}: ${sum.pending} bets sent to your agent${r.gone ? ` (${r.gone} surebets had gone)` : ''}. You'll get one summary when it's done.`);
        return;
      }
      if (kind === 'go') {
        if (q.message) await this.api.editMessageReplyMarkup(chatId, q.message.message_id, { inline_keyboard: [] }).catch(() => {});
        if (arg === 'cancel') { await this.api.answerCallbackQuery(q.id, 'Cancelled'); return; }
        await this.api.answerCallbackQuery(q.id, 'Running…');
        this.lastScan.delete(userId);
        const batchId = goLive(this.db, userId, Number(arg), this.env);
        const sum = batchSummary(this.db, userId, batchId)!;
        // A dry run (or a fully skipped batch) finishes at once and its summary comes via onBatchDone.
        if (sum.status === 'running') await this.send(chatId, `Batch #${batchId}: ${sum.pending} bets sent to your agent. You'll get one summary when it's done.`);
        return;
      }
      await this.api.answerCallbackQuery(q.id, 'Unknown action');
    } catch (e) {
      await this.send(chatId, `⚠️ ${e instanceof AppError ? e.message : 'Something went wrong.'}`);
    }
  }
}

/** Long-polls Telegram until stopped. */
export function startTelegram(db: DB, env: BotEnv, site: string): { stop(): void } | null {
  if (!env.telegramToken) return null;
  const api = telegramHttp(env.telegramToken);
  const bot = new BotTelegram(db, api, env, site);
  bot.followBatches();
  bot.followLogins();
  let stopped = false;
  let offset = 0;
  void (async () => {
    while (!stopped) {
      try {
        for (const u of await api.getUpdates(offset)) {
          offset = u.update_id + 1;
          if (u.message) await bot.onMessage(u.message);
          else if (u.callback_query) await bot.onCallback(u.callback_query);
        }
      } catch (e) {
        console.error('[bot] telegram polling:', (e as Error).message);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
  return { stop: () => { stopped = true; } };
}

export { toBets, formatSummary };
