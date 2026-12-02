import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { forbidden, unauthorized } from './errors.ts';
import { verifyAccessToken } from './auth.ts';

export const REFRESH_COOKIE = 'es_rt';
const REFRESH_PATH = '/api/v1/auth';

export async function requireUser(req: FastifyRequest): Promise<number> {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) throw unauthorized('UNAUTHENTICATED', 'Please log in');
  const id = await verifyAccessToken(h.slice(7));
  if (!id) throw unauthorized('TOKEN_EXPIRED', 'Your session has expired');
  return id;
}

/**
 * Cookie-authenticated endpoints require a custom header. Browsers cannot send
 * it cross-origin without a CORS preflight, which our CORS policy rejects.
 */
export function requireCsrfHeader(req: FastifyRequest): void {
  if (req.headers['x-echostake'] !== '1') throw forbidden('CSRF', 'Missing request header');
}

/** remember = a lasting cookie; otherwise it is deleted when the browser closes. */
export function setRefreshCookie(reply: FastifyReply, token: string, remember = true): void {
  reply.setCookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'strict',
    path: REFRESH_PATH,
    ...(remember ? { maxAge: Math.floor(config.refreshTokenTtlMs / 1000) } : {}),
  });
}

export function clearRefreshCookie(reply: FastifyReply): void {
  reply.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH });
}

export const authRateLimit = { rateLimit: { max: config.authRateLimit, timeWindow: '1 minute' } };
