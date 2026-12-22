import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { useAuth } from './stores/auth';
import { useUi } from './stores/ui';
import { isSportsbookPath, SPORTSBOOK_OFF_HOME } from './utils/sportsbook';

const routes: RouteRecordRaw[] = [
  { path: '/', name: 'home', component: () => import('./views/HomeView.vue'), meta: { title: 'Sports, live & jackpots' } },
  { path: '/sports', name: 'sports', component: () => import('./views/SportsHubView.vue'), meta: { title: 'Sports' } },
  { path: '/s/:sport', name: 'sport', component: () => import('./views/SportView.vue') },
  { path: '/s/:sport/:competition', name: 'competition', component: () => import('./views/SportView.vue') },
  { path: '/m/:id(\\d+)', name: 'match', component: () => import('./views/MatchView.vue') },
  { path: '/live', name: 'live', component: () => import('./views/LiveView.vue'), meta: { title: 'Live' } },
  { path: '/live/:sport', name: 'live-sport', component: () => import('./views/LiveView.vue'), meta: { title: 'Live' } },
  // Sports Centre
  { path: '/centre', name: 'centre', component: () => import('./views/centre/CentreView.vue'), meta: { title: 'Sports Centre' } },
  { path: '/centre/league/:slug', name: 'league', component: () => import('./views/centre/LeagueView.vue'), meta: { title: 'League' } },
  { path: '/centre/team/:slug', name: 'team', component: () => import('./views/centre/TeamView.vue'), meta: { title: 'Team' } },
  { path: '/centre/player/:id(\\d+)', name: 'player', component: () => import('./views/centre/PlayerView.vue'), meta: { title: 'Player' } },
  { path: '/centre/compare', name: 'compare', component: () => import('./views/centre/CompareView.vue'), meta: { title: 'Compare teams' } },
  { path: '/centre/stats', name: 'stats', component: () => import('./views/centre/StatsView.vue'), meta: { title: 'Football statistics' } },
  { path: '/vip', name: 'vip', component: () => import('./views/VipView.vue'), meta: { title: 'VIP', auth: true } },
  { path: '/notifications', name: 'notifications', component: () => import('./views/NotificationsView.vue'), meta: { title: 'Notifications', auth: true } },
  { path: '/results', name: 'results', component: () => import('./views/ResultsView.vue'), meta: { title: 'Results' } },
  { path: '/search', name: 'search', component: () => import('./views/SearchView.vue'), meta: { title: 'Search' } },
  { path: '/betslip', name: 'betslip', component: () => import('./views/BetslipView.vue'), meta: { title: 'Betslip' } },
  { path: '/share/:code', name: 'share', component: () => import('./views/ShareView.vue') },
  { path: '/jackpots', name: 'jackpots', component: () => import('./views/JackpotsView.vue'), meta: { title: 'Jackpot' } },
  { path: '/games', name: 'games', component: () => import('./views/GamesView.vue'), meta: { title: 'Games' } },
  { path: '/ludo', name: 'ludo', component: () => import('./views/LudoView.vue'), meta: { title: 'Ludo' } },
  { path: '/crash', name: 'crash', component: () => import('./views/CrashView.vue'), meta: { title: 'Crash' } },
  { path: '/casino', name: 'casino', component: () => import('./views/CasinoView.vue'), meta: { title: 'Casino: Dice & Mines' } },
  { path: '/virtuals', name: 'virtuals', component: () => import('./views/VirtualsView.vue'), meta: { title: 'Virtual football' } },
  { path: '/promotions', name: 'promotions', component: () => import('./views/PromotionsView.vue'), meta: { title: 'Promotions' } },
  { path: '/promotions/:slug', name: 'promotion', component: () => import('./views/PromotionDetailView.vue') },
  { path: '/login', name: 'login', component: () => import('./views/auth/LoginView.vue'), meta: { title: 'Log in', guest: true } },
  { path: '/register', name: 'register', component: () => import('./views/auth/RegisterView.vue'), meta: { title: 'Join', guest: true } },
  { path: '/forgot-password', name: 'forgot', component: () => import('./views/auth/ForgotPasswordView.vue'), meta: { title: 'Reset password', guest: true } },
  // EchoStake Pool (free 3D 8-ball)
  { path: '/pool', name: 'pool', component: () => import('./views/pool/PoolLobby.vue'), meta: { title: 'Pool' } },
  { path: '/pool/practice', name: 'pool-practice', component: () => import('./views/pool/PoolPracticeView.vue'), meta: { title: 'Pool practice', immersive: true } },
  { path: '/pool/match/:id(\\d+)', name: 'pool-match', component: () => import('./views/pool/PoolMatchView.vue'), meta: { title: 'Pool match', auth: true, immersive: true } },
  { path: '/pool/:section(tournaments|leaderboard|cues|history)', name: 'pool-section', component: () => import('./views/pool/PoolSectionsView.vue'), meta: { title: 'Pool' } },
  { path: '/chat', name: 'chat', component: () => import('./views/ChatShell.vue'), meta: { title: 'Chat', auth: true } },
  { path: '/chat/join/:code', name: 'chat-join', component: () => import('./views/ChatJoinView.vue'), meta: { title: 'Join group', auth: true } },
  { path: '/chat/jarvis', name: 'chat-jarvis', component: () => import('./views/ChatShell.vue'), meta: { title: 'Jarvis', auth: true, immersive: true, need: 'ev-bot' } },
  { path: '/chat/:id(\\d+)', name: 'chat-room', component: () => import('./views/ChatShell.vue'), meta: { title: 'Chat', auth: true, immersive: true } },
  { path: '/mybets', name: 'mybets', component: () => import('./views/MyBetsView.vue'), meta: { title: 'My bets', auth: true } },
  { path: '/mybets/:id(\\d+)', name: 'bet', component: () => import('./views/BetDetailView.vue'), meta: { title: 'Bet details', auth: true } },

  // Player dashboard
  { path: '/account', name: 'account', component: () => import('./views/account/DashboardView.vue'), meta: { title: 'Dashboard', auth: true } },
  { path: '/account/deposit', name: 'deposit', component: () => import('./views/account/DepositView.vue'), meta: { title: 'Deposit', auth: true } },
  { path: '/account/withdraw', name: 'withdraw', component: () => import('./views/account/WithdrawView.vue'), meta: { title: 'Withdraw', auth: true } },
  { path: '/account/transactions', name: 'transactions', component: () => import('./views/account/TransactionsView.vue'), meta: { title: 'Transactions', auth: true } },
  { path: '/account/auto-bet', name: 'auto-bet', component: () => import('./views/account/AutoBetView.vue'), meta: { title: 'Auto Bet', auth: true } },
  { path: '/account/responsible-gaming', name: 'responsible', component: () => import('./views/account/ResponsibleView.vue'), meta: { title: 'Responsible gaming', auth: true } },
  { path: '/account/bonuses', name: 'bonuses', component: () => import('./views/account/BonusesView.vue'), meta: { title: 'Bonuses', auth: true } },
  { path: '/account/referrals', name: 'referrals', component: () => import('./views/account/ReferralView.vue'), meta: { title: 'Refer a friend', auth: true } },
  { path: '/account/alerts', name: 'alerts', component: () => import('./views/account/AlertsView.vue'), meta: { title: 'Alerts', auth: true } },
  { path: '/account/support/:id(\d+)?', name: 'support', component: () => import('./views/account/SupportView.vue'), meta: { title: 'Support', auth: true } },
  { path: '/account/security', name: 'security', component: () => import('./views/account/SecurityView.vue'), meta: { title: 'Security', auth: true } },
  { path: '/profile/:rest(.*)*', redirect: (to) => `/account/${(to.params.rest as string[] | undefined)?.join('/') ?? ''}` },

  // Back office
  {
    path: '/admin',
    component: () => import('./views/admin/AdminLayout.vue'),
    meta: { auth: true, admin: true, layout: 'admin' },
    children: [
      { path: '', name: 'admin', component: () => import('./views/admin/AdminOverview.vue'), meta: { title: 'Admin overview' } },
      { path: 'users', name: 'admin-users', component: () => import('./views/admin/AdminUsers.vue'), meta: { title: 'Admin · Users' } },
      { path: 'users/:id(\\d+)', name: 'admin-user', component: () => import('./views/admin/AdminUserDetail.vue'), meta: { title: 'Admin · User' } },
      { path: 'bets', name: 'admin-bets', component: () => import('./views/admin/AdminBets.vue'), meta: { title: 'Admin · Bets' } },
      { path: 'catalog', name: 'admin-catalog', component: () => import('./views/admin/AdminCatalog.vue'), meta: { title: 'Admin · Sports & leagues' } },
      { path: 'matches', name: 'admin-matches', component: () => import('./views/admin/AdminMatches.vue'), meta: { title: 'Admin · Fixtures' } },
      { path: 'finance', name: 'admin-finance', component: () => import('./views/admin/AdminFinance.vue'), meta: { title: 'Admin · Finance' } },
      { path: 'backups', name: 'admin-backups', component: () => import('./views/admin/AdminBackups.vue'), meta: { title: 'Admin · Backups' } },
      { path: 'payments', name: 'admin-payments', component: () => import('./views/admin/AdminPayments.vue'), meta: { title: 'Admin · Payments' } },
      { path: 'integrations', name: 'admin-integrations', component: () => import('./views/admin/AdminIntegrations.vue'), meta: { title: 'Admin · Integrations' } },
      { path: 'local-leagues', name: 'admin-local-leagues', component: () => import('./views/admin/AdminLocalLeagues.vue'), meta: { title: 'Admin · Kenyan leagues' } },
      { path: 'feed', name: 'admin-feed', component: () => import('./views/admin/AdminFeed.vue'), meta: { title: 'Admin · Data feed' } },
      { path: 'notifications', name: 'admin-notifications', component: () => import('./views/admin/AdminNotifications.vue'), meta: { title: 'Admin · Notifications' } },
      { path: 'bet-bot', name: 'admin-bet-bot', component: () => import('./views/admin/AdminBetBot.vue'), meta: { title: 'Bet Bot bookmakers' } },
      { path: 'settings', name: 'admin-settings', component: () => import('./views/admin/AdminSettings.vue'), meta: { title: 'Admin · Settings' } },
      { path: 'support', name: 'admin-support', component: () => import('./views/admin/AdminSupport.vue'), meta: { title: 'Admin · Support' } },
      { path: 'campaigns', name: 'admin-campaigns', component: () => import('./views/admin/AdminCampaigns.vue'), meta: { title: 'Admin · Campaigns' } },
      { path: 'risk', name: 'admin-risk', component: () => import('./views/admin/AdminRisk.vue'), meta: { title: 'Admin · Risk' } },
      { path: 'price-check', name: 'admin-price-check', component: () => import('./views/admin/AdminPriceCheck.vue'), meta: { title: 'Admin · Price check' } },
      { path: 'auto-bet', name: 'admin-auto-bet', component: () => import('./views/admin/AdminAutoBet.vue'), meta: { title: 'Admin · Auto Bet' } },
      { path: 'team', name: 'admin-team', component: () => import('./views/admin/AdminTeam.vue'), meta: { title: 'Admin · Team' } },
      { path: 'chat', name: 'admin-chat', component: () => import('./views/admin/AdminChat.vue'), meta: { title: 'Admin · Chat' } },
      { path: 'basketball-ev-bot', name: 'admin-basketball-ev-bot', component: () => import('./views/admin/AdminEvBot.vue'), meta: { title: 'Admin · Basketball EV bot', need: 'ev-bot' } },
      { path: 'audit', name: 'admin-audit', component: () => import('./views/admin/AdminAudit.vue'), meta: { title: 'Admin · Audit log' } },
    ],
  },

  { path: '/bot', name: 'bot', component: () => import('./views/bot/BotView.vue'), meta: { title: 'Bet Bot', auth: true } },
  { path: '/help', name: 'help', component: () => import('./views/HelpView.vue'), meta: { title: 'Help & FAQ' } },
  { path: '/legal/:page?', name: 'legal', component: () => import('./views/LegalView.vue'), meta: { title: 'Legal' } },
  { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('./views/NotFoundView.vue'), meta: { title: 'Not found' } },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: (_to, _from, saved) => saved ?? { top: 0 },
});

router.beforeEach(async (to) => {
  const auth = useAuth();
  const ui = useUi();
  if (!auth.ready) {
    // First load: fetch the page's code while the session is being restored,
    // instead of one after the other.
    for (const r of to.matched) {
      const c = r.components?.default;
      if (typeof c === 'function') void (c as () => Promise<unknown>)()?.catch?.(() => undefined);
    }
    await auth.init();
  }
  if (to.meta.auth && !auth.loggedIn) return { name: 'login', query: { redirect: to.fullPath } };
  if (to.meta.admin && auth.user?.role !== 'admin') return { name: 'not-found', params: { pathMatch: to.path.slice(1).split('/') } };
  // Pages only some admin roles may open (the EV bot: CEO and Directors).
  if (to.meta.need && !auth.user?.permissions?.includes(to.meta.need as never)) return { name: 'not-found', params: { pathMatch: to.path.slice(1).split('/') } };
  if (to.meta.guest && auth.loggedIn) return { path: (to.query.redirect as string) || '/' };
  // Sportsbook switched off by an admin: its pages, and the betting home page, go elsewhere.
  if (to.matched.some((r) => r.meta.layout === 'admin')) return;
  await ui.whenConfig();
  if (!ui.sportsbook && (to.path === '/' || isSportsbookPath(to.path))) return { path: SPORTSBOOK_OFF_HOME, replace: true };
});

router.afterEach((to) => {
  const t = to.meta.title as string | undefined;
  document.title = t ? `${t} · EchoStake` : 'EchoStake';
});
