import { Server as SocketServer } from 'socket.io';
import { assertConfig, config } from './config.ts';
import { one, openDb } from './db.ts';
import { getPrefs, sendPush } from './services/push.ts';
import { buildApp } from './app.ts';
import { bus } from './lib/events.ts';
import { smsFromConfig } from './lib/sms.ts';
import { DarajaMpesa, handleB2CResult, reconcilePending, SimulatedMpesa, type PaymentProvider } from './services/payments.ts';
import { CrashGame } from './services/crash.ts';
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
  reconcileTimer = setInterval(() => reconcilePending(db, payments).catch((e) => console.error('[mpesa] reconcile failed', e)), 15_000);
} else {
  const sim = new SimulatedMpesa();
  sim.onB2CResult = (r) => handleB2CResult(db, r);
  payments = sim;
}
const sms = smsFromConfig();
console.log(`[integrations] payments=${payments.name} sms=${sms.name} data=${config.dataSource}`);

const crash = new CrashGame(db);
const app = await buildApp({ db, sms, payments, crash, feed }, { logger: true });

await app.listen({ port: config.port, host: config.host });

const io = new SocketServer(app.server, { cors: { origin: config.corsOrigin.split(',') }, serveClient: false });

// Optional auth: a valid access token joins the user's private room for
// notifications. Guests still receive public odds/match broadcasts.
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (typeof token === 'string' && token) {
    const userId = await verifyAccessToken(token);
    if (userId) await socket.join(`user:${userId}`);
  }
  next();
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
bus.on('odds', (u) => io.emit('odds', u));
bus.on('matches', (u) => io.emit('matches', u));
bus.on('crash:state', (s) => io.emit('crash:state', s));
bus.on('crash:players', (p) => io.emit('crash:players', p));

const engine = new Engine(db);
engine.start();
crash.start();
feed?.start();

const shutdown = async () => {
  if (reconcileTimer) clearInterval(reconcileTimer);
  feed?.stop();
  engine.stop();
  crash.stop();
  io.close();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
