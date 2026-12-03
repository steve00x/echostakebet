import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { authRateLimit, clearRefreshCookie, REFRESH_COOKIE, requireCsrfHeader, setRefreshCookie } from '../lib/http.ts';
import { config } from '../config.ts';
import * as auth from '../services/auth.ts';
import { audit, profile } from '../services/users.ts';
import { isKenyanPhone, maskPhone, normalizePhone } from '../../../../packages/shared/phone.ts';
import { getSettings } from '../services/settings.ts';
import { forbidden } from '../lib/errors.ts';

const phone = z.string().transform((v, ctx) => {
  const n = normalizePhone(v);
  if (!n) {
    ctx.addIssue({ code: 'custom', message: 'Enter your mobile number: 0712345678 in Kenya, or with your country code, e.g. +44 7700 900123' });
    return z.NEVER;
  }
  return n;
});
const password = z.string().min(8, 'Password must be at least 8 characters').max(128);
const code = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

export function authRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, sms } = ctx;
  // Codes are shown on screen only while SMS is not actually being sent.
  // Login history: which browser or phone each new session came from.
  const device = (req: FastifyRequest, userId: number) => audit(db, userId, 'session_started', { device: String(req.headers['user-agent'] ?? 'unknown').slice(0, 180) }, req.ip);
  const dev = (devCode: string | null) => (sms.live || !devCode ? {} : { devCode });

  app.post('/auth/register', { config: authRateLimit }, async (req) => {
    const body = parse(
      z.object({
        phone, password,
        acceptTerms: z.literal(true, { message: 'You must accept the terms' }),
        confirmAge: z.literal(true, { message: 'You must be 18 or older' }),
        ref: z.string().trim().regex(/^[A-Za-z0-9]{4,12}$/).optional().catch(undefined),
      }),
      req.body,
    );
    if (!isKenyanPhone(body.phone) && !getSettings(db).internationalSignups) {
      throw forbidden('NOT_AVAILABLE', 'Sign-up is open to Kenyan numbers only right now.');
    }
    const devCode = await auth.register(db, sms, body.phone, body.password, Date.now(), body.ref);
    return { phone: maskPhone(body.phone), otpSent: true, ...dev(devCode) };
  });

  app.post('/auth/verify', { config: authRateLimit }, async (req, reply) => {
    const body = parse(z.object({ phone, code }), req.body);
    const s = await auth.verifyAccount(db, body.phone, body.code, req.ip);
    device(req, s.userId);
    setRefreshCookie(reply, s.refreshToken);
    return { accessToken: s.accessToken, user: profile(db, s.userId) };
  });

  app.post('/auth/resend', { config: authRateLimit }, async (req) => {
    const body = parse(z.object({ phone, purpose: z.enum(['verify', 'reset']) }), req.body);
    const devCode = body.purpose === 'reset' ? auth.requestReset(db, sms, body.phone) : auth.issueOtp(db, sms, body.phone, 'verify');
    return { otpSent: true, ...dev(devCode) };
  });

  app.post('/auth/login', { config: authRateLimit }, async (req, reply) => {
    const body = parse(z.object({ phone, password: z.string().min(1).max(128), remember: z.boolean().default(true) }), req.body);
    const s = await auth.login(db, sms, body.phone, body.password, req.ip, Date.now(), body.remember);
    if ('mfaToken' in s) return { mfaRequired: true, mfaToken: s.mfaToken };
    device(req, s.userId);
    setRefreshCookie(reply, s.refreshToken, s.remember);
    return { accessToken: s.accessToken, user: profile(db, s.userId) };
  });

  // Second step of a two-step login: the code from the authenticator app.
  app.post('/auth/mfa', { config: authRateLimit }, async (req, reply) => {
    const body = parse(z.object({ mfaToken: z.string().min(20).max(200), code }), req.body);
    const s = await auth.completeMfaLogin(db, body.mfaToken, body.code, req.ip);
    device(req, s.userId);
    setRefreshCookie(reply, s.refreshToken, s.remember);
    return { accessToken: s.accessToken, user: profile(db, s.userId) };
  });

  app.post('/auth/refresh', async (req, reply) => {
    requireCsrfHeader(req);
    const token = req.cookies[REFRESH_COOKIE];
    // Guests have no session; answer quietly rather than with an error status.
    if (!token) return reply.code(204).send();
    try {
      const s = await auth.refresh(db, token);
      setRefreshCookie(reply, s.refreshToken, s.remember);
      return { accessToken: s.accessToken, user: profile(db, s.userId) };
    } catch (e) {
      clearRefreshCookie(reply);
      throw e;
    }
  });

  app.post('/auth/logout', async (req, reply) => {
    requireCsrfHeader(req);
    auth.logout(db, req.cookies[REFRESH_COOKIE]);
    clearRefreshCookie(reply);
    return { ok: true };
  });

  app.post('/auth/forgot', { config: authRateLimit }, async (req) => {
    const body = parse(z.object({ phone }), req.body);
    const devCode = auth.requestReset(db, sms, body.phone);
    return { otpSent: true, message: 'If an account exists for this number, we sent a reset code.', ...dev(devCode) };
  });

  app.post('/auth/reset', { config: authRateLimit }, async (req) => {
    const body = parse(z.object({ phone, code, password }), req.body);
    await auth.resetPassword(db, body.phone, body.code, body.password, req.ip);
    return { ok: true };
  });
}
