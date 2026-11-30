const env = process.env;
const isProd = env.NODE_ENV === 'production';

const DEV_JWT = 'dev-only-jwt-secret-change-me-0123456789abcdef';
const DEV_CB = 'dev-only-callback-secret';

export const config = {
  isProd,
  port: Number(env.PORT ?? 4000),
  host: env.HOST ?? '127.0.0.1',
  dbFile: env.DB_FILE ?? 'data/echostake.db',
  jwtSecret: env.JWT_SECRET ?? DEV_JWT,
  accessTokenTtlSec: 15 * 60,
  refreshTokenTtlMs: 30 * 24 * 3600 * 1000,
  corsOrigin: env.CORS_ORIGIN ?? 'http://localhost:5173',
  mpesaMode: (env.MPESA_MODE ?? 'simulated') as 'simulated' | 'daraja',
  mpesaCallbackSecret: env.MPESA_CALLBACK_SECRET ?? DEV_CB,
  tax: { excise: Number(env.TAX_EXCISE ?? 0.125), wht: Number(env.TAX_WHT ?? 0.2) },
  /** Real milliseconds per simulated match minute. */
  msPerSimMinute: Number(env.MS_PER_SIM_MINUTE ?? 4000),
  engineTickMs: 2000,
  webDist: env.WEB_DIST ?? '../web/dist',
  /** "simulated" = fictional world; "oddsapi" = real fixtures/odds/scores from The Odds API. */
  dataSource: (env.DATA_SOURCE ?? 'simulated') as 'simulated' | 'oddsapi',
  oddsApi: {
    key: env.ODDS_API_KEY ?? '',
    baseUrl: env.ODDS_API_URL ?? 'https://api.the-odds-api.com/v4',
    region: env.ODDS_API_REGION ?? 'eu',
    /** Comma-separated league keys; empty = the default set in feed-leagues.ts. */
    leagues: (env.ODDS_API_LEAGUES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  },
  /** Requests per minute per IP across the API. */
  apiRateLimit: Number(env.API_RATE_LIMIT ?? 600),
  /** Requests per minute per IP on login/register/OTP routes. */
  authRateLimit: Number(env.AUTH_RATE_LIMIT ?? 10),
  /** Comma-separated local numbers promoted to admin when they log in (bootstrap only). */
  adminPhones: (env.ADMIN_PHONES ?? '').split(',').map((p) => p.trim()).filter(Boolean),
};

export function assertProductionConfig(): void {
  if (!config.isProd) return;
  const problems: string[] = [];
  if (config.jwtSecret === DEV_JWT || config.jwtSecret.length < 32) problems.push('JWT_SECRET');
  if (config.mpesaCallbackSecret === DEV_CB) problems.push('MPESA_CALLBACK_SECRET');
  if (config.mpesaMode !== 'simulated') problems.push('MPESA_MODE (only "simulated" is implemented)');
  if (problems.length) throw new Error(`Refusing to start in production with insecure config: ${problems.join(', ')}`);
}
