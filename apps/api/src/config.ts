const env = process.env;
const isProd = env.NODE_ENV === 'production';

const DEV_JWT = 'dev-only-jwt-secret-change-me-0123456789abcdef';
const DEV_CB = 'dev-only-callback-secret';

export const config = {
  isProd,
  port: Number(env.PORT ?? 4000),
  host: env.HOST ?? '127.0.0.1',
  /** Public https origin of this site (used to build M-Pesa callback URLs). */
  publicBaseUrl: (env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, ''),
  /** Set when running behind a reverse proxy / host load balancer so client IPs are correct. */
  trustProxy: env.TRUST_PROXY === 'true',
  dbFile: env.DB_FILE ?? 'data/echostake.db',
  jwtSecret: env.JWT_SECRET ?? DEV_JWT,
  accessTokenTtlSec: 15 * 60,
  /** "Keep me logged in": each visit pushes the expiry back, so it lasts until logout (or 6 months unused). */
  refreshTokenTtlMs: 180 * 24 * 3600 * 1000,
  /** Not remembered: the cookie ends with the browser session, and the login with 12 hours at most. */
  shortSessionTtlMs: 12 * 3600 * 1000,
  corsOrigin: env.CORS_ORIGIN ?? 'http://localhost:5173',

  mpesaMode: (env.MPESA_MODE ?? 'simulated') as 'simulated' | 'daraja',
  mpesaCallbackSecret: env.MPESA_CALLBACK_SECRET ?? DEV_CB,
  /** Secret in the URL the business phone's SMS forwarder posts to (empty = SMS deposits can't be received). */
  smsWebhookSecret: env.SMS_WEBHOOK_SECRET ?? '',
  /** Safaricom Daraja (used when MPESA_MODE=daraja). */
  daraja: {
    env: (env.MPESA_ENV ?? 'sandbox') as 'sandbox' | 'production',
    consumerKey: env.MPESA_CONSUMER_KEY ?? '',
    consumerSecret: env.MPESA_CONSUMER_SECRET ?? '',
    /** STK Push: paybill (CustomerPayBillOnline) or till (CustomerBuyGoodsOnline). */
    shortcode: env.MPESA_SHORTCODE ?? '',
    passkey: env.MPESA_PASSKEY ?? '',
    transactionType: (env.MPESA_TRANSACTION_TYPE ?? 'CustomerPayBillOnline') as 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline',
    /** For till numbers the receiving party differs from the store/head-office shortcode. */
    partyB: env.MPESA_PARTY_B ?? '',
    /** B2C (withdrawals). */
    b2cShortcode: env.MPESA_B2C_SHORTCODE ?? '',
    /**
     * Paybill players can pay from the M-Pesa menu (C2B). Set MPESA_C2B_SHORTCODE, or in
     * production it defaults to the STK paybill. Never the sandbox test paybill: players
     * would see it as ours and could send real money to it.
     */
    c2bShortcode: env.MPESA_C2B_SHORTCODE?.trim() || ((env.MPESA_ENV ?? 'sandbox') === 'production' && (env.MPESA_TRANSACTION_TYPE ?? 'CustomerPayBillOnline') === 'CustomerPayBillOnline' ? env.MPESA_SHORTCODE ?? '' : ''),
    initiatorName: env.MPESA_INITIATOR_NAME ?? '',
    /** Encrypted initiator password, generated in the Daraja portal. */
    securityCredential: env.MPESA_SECURITY_CREDENTIAL ?? '',
  },

  /** SMS: "console" logs codes (and shows them on screen); "africastalking" sends real SMS. */
  /** Origins allowed to be embedded as live streams (e.g. https://player.provider.com). */
  streamOrigins: (env.STREAM_ALLOWED_ORIGINS ?? '').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter((x) => /^https:\/\/[^/]+$/.test(x)),
  /** Web push (VAPID). Leave empty to let the server generate and store a key pair once. */
  push: {
    publicKey: env.VAPID_PUBLIC_KEY ?? '',
    privateKey: env.VAPID_PRIVATE_KEY ?? '',
  },
  sms: {
    provider: (env.SMS_PROVIDER ?? 'console') as 'console' | 'africastalking',
    username: env.AT_USERNAME ?? '',
    apiKey: env.AT_API_KEY ?? '',
    senderId: env.AT_SENDER_ID ?? '',
  },

  /** Operator details shown in the site footer and legal pages. */
  brand: {
    company: env.COMPANY_NAME ?? '',
    licence: env.BCLB_LICENCE_NUMBER ?? '',
    supportPhone: env.SUPPORT_PHONE ?? '',
    supportEmail: env.SUPPORT_EMAIL ?? '',
    /** WhatsApp number for the chat button, e.g. 254712345678 (digits only). */
    whatsapp: (env.SUPPORT_WHATSAPP ?? '').replace(/\D/g, ''),
    address: env.COMPANY_ADDRESS ?? '',
  },

  tax: { excise: Number(env.TAX_EXCISE ?? 0.125), wht: Number(env.TAX_WHT ?? 0.2) },
  /** Real milliseconds per simulated match minute. */
  msPerSimMinute: Number(env.MS_PER_SIM_MINUTE ?? 4000),
  engineTickMs: 2000,
  webDist: env.WEB_DIST ?? '../web/dist',
  /** "simulated" = fictional world; "oddsapi" = real fixtures/odds/scores from The Odds API. */
  /** Register the Paybill (C2B) URLs with Safaricom at startup when they change. */
  c2bAutoRegister: env.MPESA_C2B_AUTO_REGISTER !== 'false',
  /** Admins must use two-step login (authenticator app) to reach the admin area. */
  admin2faRequired: env.ADMIN_2FA_REQUIRED !== 'false',
  /** A demo server may keep the M-Pesa simulator in production (anyone can then make wallet money). */
  allowSimulatedPayments: env.ALLOW_SIMULATED_PAYMENTS === 'true',
  /** Daily database backups. BACKUP_COPY_DIR is an optional second place (e.g. a synced cloud folder). */
  backup: {
    dir: env.BACKUP_DIR ?? 'data/backups',
    copyDir: env.BACKUP_COPY_DIR ?? '',
    keep: Number(env.BACKUP_KEEP ?? 14),
  },
  dataSource: (env.DATA_SOURCE ?? 'simulated') as 'simulated' | 'oddsapi',
  oddsApi: {
    key: env.ODDS_API_KEY ?? '',
    baseUrl: env.ODDS_API_URL ?? 'https://api.the-odds-api.com/v4',
    region: env.ODDS_API_REGION ?? 'eu',
    /** Comma-separated league keys; empty = the default set in feed.ts. */
    leagues: (env.ODDS_API_LEAGUES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  },
  /** Requests per minute per IP across the API. */
  apiRateLimit: Number(env.API_RATE_LIMIT ?? 600),
  /** Requests per minute per IP on login/register/OTP routes. */
  authRateLimit: Number(env.AUTH_RATE_LIMIT ?? 10),
  /** Comma-separated local numbers promoted to admin when they log in (bootstrap only). */
  adminPhones: (env.ADMIN_PHONES ?? '').split(',').map((p) => p.trim()).filter(Boolean),
};

/** Which Daraja settings are missing for real M-Pesa (deposits and withdrawals). */
export function missingDarajaConfig(): string[] {
  const d = config.daraja;
  const need: [string, string][] = [
    ['MPESA_CONSUMER_KEY', d.consumerKey], ['MPESA_CONSUMER_SECRET', d.consumerSecret], ['MPESA_SHORTCODE', d.shortcode],
    ['MPESA_PASSKEY', d.passkey], ['MPESA_B2C_SHORTCODE', d.b2cShortcode], ['MPESA_INITIATOR_NAME', d.initiatorName],
    ['MPESA_SECURITY_CREDENTIAL', d.securityCredential], ['PUBLIC_BASE_URL', config.publicBaseUrl],
  ];
  return need.filter(([, v]) => !v).map(([k]) => k);
}

export function missingSmsConfig(): string[] {
  if (config.sms.provider !== 'africastalking') return [];
  return [['AT_USERNAME', config.sms.username], ['AT_API_KEY', config.sms.apiKey]].filter(([, v]) => !v).map(([k]) => k!);
}

/** Startup checks. Real integrations must be fully configured in any environment. */
export function assertConfig(): void {
  const problems: string[] = [];
  if (config.mpesaMode === 'daraja') {
    const missing = missingDarajaConfig();
    if (missing.length) problems.push(`MPESA_MODE=daraja but missing: ${missing.join(', ')}`);
    if (config.publicBaseUrl && !config.publicBaseUrl.startsWith('https://')) problems.push('PUBLIC_BASE_URL must be https:// for M-Pesa callbacks');
    if (config.mpesaCallbackSecret === DEV_CB || config.mpesaCallbackSecret.length < 24) problems.push('MPESA_CALLBACK_SECRET (set a long random value)');
  }
  // Never advertise Safaricom's public test number as our Paybill: players could send real money to it.
  if (config.daraja.c2bShortcode === '174379') problems.push("MPESA_C2B_SHORTCODE=174379 is Safaricom's public test number, not your Paybill. Leave it empty until you have your own.");
  const sms = missingSmsConfig();
  if (sms.length) problems.push(`SMS_PROVIDER=africastalking but missing: ${sms.join(', ')}`);
  if (config.isProd) {
    if (config.jwtSecret === DEV_JWT || config.jwtSecret.length < 32) problems.push('JWT_SECRET');
    if (config.mpesaCallbackSecret === DEV_CB) problems.push('MPESA_CALLBACK_SECRET');
  }
  if (problems.length) throw new Error(`Refusing to start - configuration problems:\n  - ${problems.join('\n  - ')}`);
}

/** Kept for existing imports. */
export const assertProductionConfig = assertConfig;
