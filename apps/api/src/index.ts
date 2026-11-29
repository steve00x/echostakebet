import { Server as SocketServer } from 'socket.io';
import { assertProductionConfig, config } from './config.ts';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';
import { bus } from './lib/events.ts';
import { consoleSms } from './services/auth.ts';
import { handleB2CResult, SimulatedMpesa } from './services/payments.ts';
import { CrashGame } from './services/crash.ts';
import { Engine, seed } from './services/engine.ts';
import { verifyAccessToken } from './lib/auth.ts';

assertProductionConfig();

const db = openDb(config.dbFile);
if (seed(db)) console.log('[seed] created demo sports data');

const payments = new SimulatedMpesa();
payments.onB2CResult = (r) => handleB2CResult(db, r);

const crash = new CrashGame(db);
const app = await buildApp({ db, sms: consoleSms, payments, crash }, { logger: true });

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
bus.on('notify', ({ userId, notification }) => io.to(`user:${userId}`).emit('notification', notification));
bus.on('odds', (u) => io.emit('odds', u));
bus.on('matches', (u) => io.emit('matches', u));
bus.on('crash:state', (s) => io.emit('crash:state', s));
bus.on('crash:players', (p) => io.emit('crash:players', p));

const engine = new Engine(db);
engine.start();
crash.start();

const shutdown = async () => {
  engine.stop();
  crash.stop();
  io.close();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
