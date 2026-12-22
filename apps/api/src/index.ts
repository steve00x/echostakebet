import { Server as SocketServer } from 'socket.io';
import { presenceActive, presenceJoin, presenceLeave } from './services/presence.ts';
import { callsTick, relayTarget } from './services/calls.ts';
import { groupCallsTick, groupRelayOk } from './services/group-calls.ts';
import { ensureLocalLeagues, localLeaguesTick } from './services/local-leagues.ts';
import { evBotTick } from './services/evbot.ts';
import { autoBetTick } from './services/autobet.ts';
import { leagueFeedTick } from './services/league-feed.ts';
import { pruneStatuses } from './services/status.ts';
import { pruneChatVideos } from './services/chat.ts';
import { assertConfig, config } from './config.ts';
import { one, openDb } from './db.ts';
import { getPrefs, sendPush } from './services/push.ts';
import { typingTargets } from './services/chat.ts';
import { poolTick } from './services/pool.ts';
import { buildApp } from './app.ts';
import { bus } from './lib/events.ts';
import { smsFromConfig } from './lib/sms.ts';
import { DarajaMpesa, darajaOn, handleB2CResult, reconcilePending, SimulatedMpesa, type PaymentProvider } from './services/payments.ts';
import { getSettings } from './services/settings.ts';
import { checkStuckWithdrawals, requestBalance } from './services/mpesa-checks.ts';
import { CrashGame } from './services/crash.ts';
import { VirtualLeague } from './services/virtuals.ts';
import { backupIfDue } from './services/backup.ts';
import { awardTournamentIfDue } from './services/tournament.ts';
import { ensurePaybillRegistered } from './services/paybill.ts';
import { startTelegram } from './services/multibook/telegram.ts';
import { autoSurebetPass, botEnv } from './services/multibook/service.ts';
import { relearnDue } from './services/multibook/learn.ts';
import { settlePass } from './services/multibook/settle.ts';
import { liveFeedFor } from './services/multibook/livefeed.ts';
import { Engine, seed } from './services/engine.ts';
import { verifyAccessToken } from './lib/auth.ts';
import { Feed, leaguesFor } from './services/feed.ts';
import { OddsApiClient } from './lib/oddsapi.ts';

try {
  assertConfig();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}

const db = openDb(config.dbFile);
if (seed(db)) console.log(`[seed] created ${config.dataSource === 'oddsapi' ? 'base' : 'demo sports'} data`);
ensureLocalLeagues(db); // admin-run real leagues (Kenyan Premier League); needs the sports from seed()

let feed: Feed | null = null;
if (config.dataSource === 'oddsapi') {
  // Real data only: hide any fictional competitions left in this database.
  db.exec('UPDATE competitions SET active = 0 WHERE external_key IS NULL');
  feed = new Feed(db, new OddsApiClient(), leaguesFor(config.oddsApi.leagues));
  if (!config.oddsApi.key) console.warn('[feed] DATA_SOURCE=oddsapi but ODDS_API_KEY is empty');
}

let payments: PaymentProvider;
let reconcileTimer: NodeJS.Timeout | null = null;
if (config.mpesaMode === 'daraja') {
  payments = new DarajaMpesa();
  // Deposits whose callback never arrived are checked with an STK query.
  reconcileTimer = setInterval(() => reconcilePending(db, payments).catch((e) => console.error("[mpesa] reconcile failed", e)), 5_000);
} else {
  const sim = new SimulatedMpesa();
  sim.onB2CResult = (r) => handleB2CResult(db, r);
  payments = sim;
}
const sms = smsFromConfig();
console.log(`[integrations] payments=${payments.name} sms=${sms.name} data=${config.dataSource}`);

const crash = new CrashGame(db);
const virtuals = new VirtualLeague(db);
const app = await buildApp({ db, sms, payments, crash, feed, virtuals }, { logger: true });

await app.listen({ port: config.port, host: config.host });

// Paybill (C2B): tell Safaricom where to send payments, once per shortcode/address.
if (payments instanceof DarajaMpesa) {
  ensurePaybillRegistered(db, payments.client, { publicBaseUrl: config.publicBaseUrl, enabled: config.c2bAutoRegister })
    .then((r) => r && console.log(`[paybill] ${r.shortcode}: ${r.ok ? 'URLs registered' : `registration failed: ${r.message}`}`))
    .catch((e) => console.error('[paybill] registration failed', e));
}

const io = new SocketServer(app.server, { cors: { origin: config.corsOrigin.split(',') }, serveClient: false });

// Optional auth: a valid access token joins the user's private room for
// notifications. Guests still receive public odds/match broadcasts.
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (typeof token === 'string' && token) {
    const userId = await verifyAccessToken(token);
    if (userId) {
      await socket.join(`user:${userId}`);
      socket.data.userId = userId;
    }
  }
  next();
});
// "Typing…": a signed-in member tells the others in that chat (at most every 2 s).
io.on('connection', (socket) => {
  // Online status: this tab counts while it's connected and in the foreground.
  const uid = socket.data.userId as number | undefined;
  if (uid) {
    presenceJoin(uid, socket.id);
    socket.on('presence:active', (active: unknown) => presenceActive(db, uid, socket.id, active !== false));
    // Voice calls: pass connection messages (offer, answer, network routes) to the other person in the call only.
    socket.on('call:signal', (msg: unknown) => {
      const m = msg as { callId?: unknown; data?: unknown } | null;
      if (!m || typeof m.callId !== 'number' || !Number.isInteger(m.callId)) return;
      if (JSON.stringify(m.data ?? null).length > 20_000) return;
      const to = relayTarget(db, uid, m.callId);
      if (to) io.to(`user:${to}`).emit('call:signal', { callId: m.callId, data: m.data });
    });
    // Group calls: a connection message for one other person in the call (both must be in it).
    socket.on('gcall:signal', (msg: unknown) => {
      const m = msg as { callId?: unknown; to?: unknown; data?: unknown } | null;
      if (!m || !Number.isInteger(m.callId) || !Number.isInteger(m.to)) return;
      if (JSON.stringify(m.data ?? null).length > 20_000) return;
      if (groupRelayOk(db, uid, m.callId as number, m.to as number)) io.to(`user:${m.to}`).emit('gcall:signal', { callId: m.callId, from: uid, data: m.data });
    });
    socket.on('disconnect', () => presenceLeave(db, uid, socket.id));
  }
  let lastTyping = 0;
  socket.on('chat:typing', (convId: unknown) => {
    const userId = socket.data.userId as number | undefined;
    const now = Date.now();
    if (!userId || typeof convId !== 'number' || !Number.isInteger(convId) || now - lastTyping < 2000) return;
    lastTyping = now;
    const t = typingTargets(db, userId, convId, now);
    if (t) for (const id of t.userIds) io.to(`user:${id}`).emit('chat:typing', { conversationId: convId, userId, username: t.username });
  });
});
bus.on('notify', ({ userId, event, notification }) => {
  io.to(`user:${userId}`).emit('notification', notification);
  // Outside the site: browser push (if allowed) and an optional SMS when a bet wins.
  sendPush(db, userId, notification).catch((e) => console.error('[push] failed', e));
  if (event === 'bet_won' && getPrefs(db, userId).smsWins) {
    const u = one(db, 'SELECT phone FROM users WHERE id = ? AND deleted_at IS NULL', userId);
    if (u) Promise.resolve(sms.send(u.phone, `EchoStake: ${notification.title} ${notification.body}`)).catch((e) => console.error('[sms] win alert failed', e));
  }
});
bus.on('chat', ({ userIds, event, payload }) => {
  for (const id of userIds) io.to(`user:${id}`).emit(event, payload);
});
bus.on('gcall', ({ userIds, event, payload }) => {
  for (const id of userIds) io.to(`user:${id}`).emit(event, payload);
});
bus.on('call', ({ userIds, event, payload }) => {
  for (const id of userIds) io.to(`user:${id}`).emit(event, payload);
});
bus.on('pool', ({ userIds, event, payload }) => {
  for (const id of userIds) io.to(`user:${id}`).emit(event, payload);
});
bus.on('odds', (u) => io.emit('odds', u));
bus.on('matches', (u) => io.emit('matches', u));
bus.on('crash:state', (s) => io.emit('crash:state', s));
bus.on('crash:players', (p) => io.emit('crash:players', p));

const engine = new Engine(db);
engine.start();
// Pool: the computer's turns, turn clocks, Quick Match fallbacks and tournaments.
const poolTimer = setInterval(() => {
  try {
    poolTick(db);
    callsTick(db);
    groupCallsTick(db);
    localLeaguesTick(db);
    evBotTick(db);
    autoBetTick(db);
    leagueFeedTick(db);
  } catch (e) {
    console.error('[pool] tick failed', e);
  }
}, 1000);
poolTimer.unref?.();
// Status: clear out old statuses and their photos (hourly).
const statusTimer = setInterval(() => {
  try {
    pruneStatuses(db);
    pruneChatVideos(db);
  } catch (e) {
    console.error('[status] prune failed', e);
  }
}, 3600_000);
statusTimer.unref?.();
crash.start();
virtuals.start();
feed?.start();

// Daily database backup: checked every hour, first check a minute after start.
const runBackup = () => {
  try {
    const b = backupIfDue(db);
    if (b) console.log(`[backup] saved ${b.name}${b.copied ? ' (+ second copy)' : ''}`);
  } catch (e) {
    console.error('[backup] failed', e);
  }
};
const payTournament = () => {
  try {
    const n = awardTournamentIfDue(db);
    if (n) console.log('[crash] weekly tournament prizes paid to ' + n + ' players');
  } catch (e) {
    console.error('[crash] tournament payout failed', e);
  }
};
// Ask Safaricom about stuck withdrawals every 5 minutes, and for the business balance every 6 hours.
const checkStuck = () => checkStuckWithdrawals(db, payments).then((n) => n && console.log(`[mpesa] asked Safaricom about ${n} stuck withdrawal(s)`)).catch((e) => console.error('[mpesa] status check failed', e));
const checkBalance = () => (darajaOn(db) ? requestBalance(db, payments, null) : Promise.resolve()).catch((e) => console.error('[mpesa] balance check failed:', e instanceof Error ? e.message : e));
const backupTimers = [setTimeout(runBackup, 60_000), setInterval(runBackup, 3600_000), setTimeout(payTournament, 30_000), setInterval(payTournament, 60_000)];
if (payments.transactionStatus) backupTimers.push(setTimeout(checkStuck, 90_000), setInterval(checkStuck, 5 * 60_000));
if (payments.accountBalance) backupTimers.push(setTimeout(checkBalance, 120_000), setInterval(checkBalance, 6 * 3600_000));

// Bet Bot over Telegram (optional: TELEGRAM_BOT_TOKEN). Each user links their own chat from the website.
const botTelegram = startTelegram(db, botEnv(), config.publicBaseUrl || `http://localhost:${config.port}`);
if (botTelegram) console.log('[bot] Telegram bot started');
// Bet Bot live odds feed (every bookmaker OddsPapi and the admin JSON feeds carry) and surebet auto-bet.
const botCfg = botEnv();
// Bet Bot bets settled from final scores every 10 minutes (only spends Odds API credits while bets wait).
const settleCfg = { theOddsApiKey: botCfg.feed.theOddsApi.apiKey, sports: botCfg.feed.theOddsApi.sports, creditsPerDay: Number(process.env.BOT_SETTLE_CREDITS_PER_DAY ?? 40), sportybet: process.env.BOT_SETTLE_SPORTYBET !== 'false' };
let settling = false;
const settleBets = async () => {
  if (settling) return;
  settling = true;
  try { await settlePass(db, settleCfg); } catch (e) { console.error('[bot] settling failed', e); } finally { settling = false; }
};
backupTimers.push(setInterval(() => void settleBets(), 10 * 60e3));
setTimeout(() => void settleBets(), 60e3);
// Learning from the backtest: refreshed once a day for users who turned it on.
const relearn = () => { try { const n = relearnDue(db); if (n) console.log(`[bot] relearned stake advice for ${n} user(s)`); } catch (e) { console.error('[bot] relearn failed', e); } };
backupTimers.push(setInterval(relearn, 3 * 3600e3));
setTimeout(relearn, 5 * 60e3);
const liveFeed = botCfg.feed.enabled ? liveFeedFor(db, botCfg.feed) : null;
if (liveFeed) {
  liveFeed.start();
  const providers = [botCfg.feed.apiKey && 'OddsPapi', botCfg.feed.theOddsApi.apiKey && 'The Odds API'].filter(Boolean).join(' + ');
  console.log(`[bot] live odds feed started (${providers || 'JSON feeds only: no ODDSPAPI_API_KEY or THE_ODDS_API_KEY'})`);
  const autoBet = () => { try { autoSurebetPass(db, botCfg, liveFeed); } catch (e) { console.error('[bot] auto-bet pass failed', e); } };
  backupTimers.push(setInterval(autoBet, 2000));
}

const shutdown = async () => {
  botTelegram?.stop();
  liveFeed?.stop();
  backupTimers.forEach((t) => clearTimeout(t));
  if (reconcileTimer) clearInterval(reconcileTimer);
  feed?.stop();
  engine.stop();
  crash.stop();
  virtuals.stop();
  io.close();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
// systemd and other service managers stop programs with SIGTERM.
process.on('SIGTERM', shutdown);
process.on('SIGTERM', shutdown);
