import Fastify, { type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { registerCompression } from './lib/compress.ts';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from './config.ts';
import { AppError, forbidden } from './lib/errors.ts';
import { MONEY_COUNTRIES } from '../../../packages/shared/phone.ts';
import { linkBase, pageMeta, renderIndex } from './lib/seo.ts';
import type { AppContext } from './context.ts';
import { authRoutes } from './routes/auth.ts';
import { publicRoutes } from './routes/public.ts';
import { privateRoutes } from './routes/private.ts';
import { adminRoutes } from './routes/admin.ts';
import { adminManageRoutes } from './routes/admin-manage.ts';
import { adminTeamRoutes } from './routes/admin-team.ts';
import { adminOpsRoutes } from './routes/admin-ops.ts';
import { chatRoutes } from './routes/chat.ts';
import { poolRoutes } from './routes/pool.ts';
import { multibookRoutes } from './routes/multibook.ts';
import { followMpesaWithEchoStakeSms } from './services/payout-queue.ts';
import { followAdminAlerts } from './services/admin-alerts.ts';
import { requireUser } from './lib/http.ts';
import { requirePermission } from './services/users.ts';
import { permissionFor } from '../../../packages/shared/roles.ts';

export interface BuildOptions {
  logger?: boolean;
  rateLimit?: boolean;
}

export async function buildApp(ctx: AppContext, opts: BuildOptions = {}) {
  const app = Fastify({
    logger: opts.logger ? { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] } : false,
    bodyLimit: 64 * 1024,
    // Behind a host/reverse proxy, use X-Forwarded-For so rate limits and audit logs see real client IPs.
    trustProxy: config.trustProxy,
  });

  // Smaller downloads for phones on slow links.
  registerCompression(app);

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        // blob: = files the app fetched with the login token (chat photos, your own
        // profile photo) and shows from memory; without it the browser blocks them.
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'], // chat voice notes
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameAncestors: ["'none'"],
        // Live-stream embeds from the licensed provider(s) only.
        frameSrc: ["'self'", ...config.streamOrigins],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(cors, { origin: config.corsOrigin.split(','), credentials: true });
  await app.register(cookie);

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const status = (err as FastifyError).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    const message = status >= 500 ? 'Something went wrong. Please try again.' : err.message;
    return reply.status(status).send({ error: { code: status === 429 ? 'TOO_MANY' : 'ERROR', message } });
  });

  await app.register(
    async (api) => {
      // Rate limiting applies to the API only - never to the static site
      // assets, or a busy shared IP could be locked out of the app itself.
      if (opts.rateLimit !== false) await api.register(rateLimit, { max: config.apiRateLimit, timeWindow: '1 minute' });
      // One gate for the whole back office: every /admin route needs the right role.
      // Where the visitor is connecting from, when the site runs behind Cloudflare
      // (it adds CF-IPCountry; ngrok doesn't, so then only the phone's country counts).
      // Staking and moving money are refused from outside Kenya, even on a Kenyan account.
      const MONEY = /^\/(bets$|casino\/(dice|twodice|wheel|mines)|crash\/bets|ludo\/start|virtuals\/bets|jackpots\/\d+\/bets|wallet\/(deposits|withdrawals))/;
      api.addHook('onRequest', async (req) => {
        const country = String(req.headers['cf-ipcountry'] ?? '').toUpperCase();
        const path = req.url.replace(/^\/api\/v1/, '').split('?')[0]!;
        if (country && country !== 'XX' && country !== 'T1' && !MONEY_COUNTRIES.includes(country) && req.method === 'POST' && MONEY.test(path)) {
          throw forbidden('NOT_IN_YOUR_COUNTRY', 'Betting and payments are only available in Kenya. You can still use live scores, stats and chat.');
        }
      });
      api.addHook('onRequest', async (req) => {
        const path = req.url.replace(/^\/api\/v1/, '');
        if (!path.startsWith('/admin')) return;
        const userId = await requireUser(req);
        requirePermission(ctx.db, userId, permissionFor(req.method, path));
      });
      publicRoutes(api, ctx);
      authRoutes(api, ctx);
      privateRoutes(api, ctx);
      adminRoutes(api, ctx);
      adminManageRoutes(api, ctx);
      adminTeamRoutes(api, ctx);
      adminOpsRoutes(api, ctx);
      chatRoutes(api, ctx);
      poolRoutes(api, ctx);
      multibookRoutes(api, ctx);
    },
    { prefix: '/api/v1' },
  );

  // Serve the built SPA when present (production / `npm start`).
  const dist = resolve(process.cwd(), config.webDist);
  if (existsSync(resolve(dist, 'index.html'))) {
    // index: false so every page, including "/", goes through the handler below
    // and gets its own link-preview tags.
    await app.register(fastifyStatic, {
      root: dist,
      // Look files up on every request: a new web build must be served without
      // restarting the API (with wildcard: false only files present at start-up
      // were routed, and newer ones got the HTML page instead of the script).
      wildcard: true,
      maxAge: '1h',
      index: false,
      setHeaders: (res, path) => {
        // Hashed bundles never change; the service worker must always be re-checked.
        if (/[\\/]assets[\\/]/.test(path)) res.header('cache-control', 'public, max-age=31536000, immutable');
        else if (/sw\.js$|manifest\.webmanifest$/.test(path)) res.header('cache-control', 'no-cache');
      },
    });
    const indexFile = resolve(dist, 'index.html');
    let template = { mtime: 0, html: '' };
    const page = () => {
      const mtime = statSync(indexFile).mtimeMs;
      if (mtime !== template.mtime) template = { mtime, html: readFileSync(indexFile, 'utf8') };
      return template.html;
    };
    // "/" is a folder to the file server, so the home page has its own route.
    app.get('/', (req, reply) =>
      reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(renderIndex(page(), pageMeta(ctx.db, req.url), req.url, linkBase(req.headers, config.publicBaseUrl))),
    );
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.method !== 'GET') {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
      }
      // A missing file (an old build's script, an icon) is a real 404, never the
      // app page: HTML in place of a script breaks the app and gets cached as it.
      const path = req.url.split('?')[0]!;
      if (path.startsWith('/assets/') || /\.[a-z0-9]{1,8}$/i.test(path)) {
        return reply.status(404).header('cache-control', 'no-store').type('text/plain; charset=utf-8').send('Not found');
      }
      const html = renderIndex(page(), pageMeta(ctx.db, req.url), req.url, linkBase(req.headers, config.publicBaseUrl));
      return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(html);
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
  }

  // The EchoStake SMS that follows each paid withdrawal.
  const stopWithdrawalSms = followMpesaWithEchoStakeSms(ctx.db, ctx.sms);
  const stopAdminAlerts = followAdminAlerts(ctx.db, ctx.sms);
  app.addHook('onClose', async () => {
    stopWithdrawalSms();
    stopAdminAlerts();
  });
  return app;
}
