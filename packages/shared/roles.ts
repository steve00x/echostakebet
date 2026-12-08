// Admin roles and what each may do. Shared by the server (which enforces it)
// and the admin screens (which only show what a role may use).
export const ADMIN_ROLES = ['ceo', 'director', 'finance', 'support', 'trader'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ROLE_NAMES: Record<AdminRole, string> = {
  ceo: 'CEO',
  director: 'Director',
  finance: 'Finance',
  support: 'Support',
  trader: 'Trader',
};

export const ROLE_INFO: Record<AdminRole, string> = {
  ceo: 'Everything, including appointing Directors. Approves big payouts. Can read player chats.',
  director: 'Everything, including adding, changing and removing admins (Directors too), but never the CEO. Approves big payouts. Can read player chats.',
  finance: 'Payments, withdrawals, sending M-Pesa, finance and reconciliation.',
  support: 'Players (look up, notes, tags) and the support inbox.',
  trader: 'Sports, fixtures, data feed, bets and risk.',
};

export type Permission =
  | 'overview' // dashboard
  | 'finance' // finance dashboard, reconciliation, M-Pesa balance
  | 'players' // view players, notes, tags, linked accounts, timeline
  | 'players.manage' // suspend, adjust balance, give free bets
  | 'bets'
  | 'trading' // sports, leagues, fixtures, data feed, streams
  | 'risk' // liability, big bets, exposure limits
  | 'payments' // payments list, withdrawal review, stuck withdrawals, unmatched Paybill
  | 'payouts' // send M-Pesa
  | 'approve' // second approval for big payouts and withdrawals
  | 'marketing' // broadcasts, campaigns, promo codes
  | 'support' // support inbox
  | 'settings' // settings, integrations, backups
  | 'audit'
  | 'chat' // read any player chat, handle chat reports, ban from chat (CEO and Directors only)
  | 'team' // admins, roles, login history
  | 'ev-bot'; // the owner's own EV bot dashboard, run on their PC (CEO and Directors only)

const ALL: Permission[] = ['overview', 'finance', 'players', 'players.manage', 'bets', 'trading', 'risk', 'payments', 'payouts', 'approve', 'marketing', 'support', 'settings', 'audit', 'team', 'chat', 'ev-bot'];

export const ROLE_PERMISSIONS: Record<AdminRole, Permission[]> = {
  ceo: ALL,
  director: ALL,
  finance: ['overview', 'finance', 'players', 'bets', 'payments', 'payouts', 'audit'],
  support: ['overview', 'players', 'players.manage', 'bets', 'support'],
  trader: ['overview', 'trading', 'risk', 'bets'],
};

export const can = (role: AdminRole | null | undefined, p: Permission) => !!role && ROLE_PERMISSIONS[role].includes(p);

/** Which roles a role may give or take away. Directors manage every admin below the CEO; only the CEO touches the CEO role. */
export function canManageRole(actor: AdminRole, target: AdminRole): boolean {
  if (actor === 'ceo') return true;
  if (actor === 'director') return target !== 'ceo';
  return false;
}

/** The permission an admin API request needs, from its method and path (after /api/v1). */
export function permissionFor(method: string, path: string): Permission {
  const p = path.split('?')[0]!;
  const w = method !== 'GET';
  if (p.startsWith('/admin/overview') || p === '/admin/health') return 'overview';
  if (/^\/admin\/(finance|reconciliation|mpesa\/balance)/.test(p)) return 'finance';
  if (/^\/admin\/users\/\d+\/(suspend|adjust|free-bets|tags|username)/.test(p)) return 'players.manage';
  if (p.startsWith('/admin/users')) return 'players';
  if (p.startsWith('/admin/bets')) return 'bets';
  if (p.startsWith('/admin/risk')) return 'risk';
  if (/^\/admin\/(matches|catalog|sports|competitions|fixtures|feed|local-leagues)/.test(p)) return 'trading';
  if (/^\/admin\/payouts\/\d+\/(approve|reject)/.test(p)) return 'approve';
  if (/^\/admin\/withdrawals\/\d+\/second/.test(p)) return 'approve';
  if (p.startsWith('/admin/payouts')) return 'payouts';
  if (/^\/admin\/(payments|withdrawals|paybill|sms-deposits)/.test(p)) return 'payments';
  if (/^\/admin\/(broadcasts|campaigns|promo-codes)/.test(p)) return 'marketing';
  if (p.startsWith('/admin/support')) return 'support';
  if (p.startsWith('/admin/audit')) return 'audit';
  if (p.startsWith('/admin/ev-bot')) return 'ev-bot';
  if (p.startsWith('/admin/chat')) return 'chat';
  if (p.startsWith('/admin/team')) return 'team';
  if (/^\/admin\/(settings|integrations|backups)/.test(p)) return w ? 'settings' : 'settings';
  return 'settings'; // anything new defaults to the most restricted area
}
