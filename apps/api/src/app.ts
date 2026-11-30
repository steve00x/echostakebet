import Fastify, { type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from './config.ts';
import { AppError } from './lib/errors.ts';
import type { AppContext } from './context.ts';
import { authRoutes } from './routes/auth.ts';
import { publicRoutes } from './routes/public.ts';
import { privateRoutes } from './routes/private.ts';
import { adminRoutes } from './routes/admin.ts';
import { adminManageRoutes } from './routes/admin-manage.ts';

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

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameAncestors: ["'none'"],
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
      publicRoutes(api, ctx);
      authRoutes(api, ctx);
      privateRoutes(api, ctx);
      adminRoutes(api, ctx);
      adminManageRoutes(api, ctx);
    },
    { prefix: '/api/v1' },
  );

  // Serve the built SPA when present (production / `npm start`).
  const dist = resolve(process.cwd(), config.webDist);
  if (existsSync(resolve(dist, 'index.html'))) {
    await app.register(fastifyStatic, { root: dist, wildcard: false, maxAge: '1h' });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.method !== 'GET') {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
      }
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
  }

  return app;
}
