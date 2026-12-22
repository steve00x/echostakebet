# EchoStake

An original sports-betting demo platform: live odds, an accumulator betslip with taxes, cash out, a jackpot, an original provably-fair crash game, and a simulated M-Pesa wallet. **All money is simulated and all fixtures, leagues and teams are fictional.**

## Quick start

```bash
npm install
npm run dev          # API on :4000 + web on http://localhost:5173
```

The database (`apps/api/data/echostake.db`) is created and seeded on first start. A background engine kicks off matches every few minutes. Each match plays out in about 6 real minutes (configurable), then bets are settled automatically.

To play: register with any valid Kenyan number such as `0712345678`. The SMS code is shown on screen in demo mode. Then go to **Deposit** and approve the payment in the **M-Pesa simulator** panel.

Production-style single server:

```bash
npm run build && npm start   # API serves the built SPA on http://127.0.0.1:4000
```

**Your own server (24/7, HTTPS, backups, one-command updates):** see [deploy/README.md](deploy/README.md).
One script sets up a fresh Ubuntu 24.04 server: `sudo bash deploy/setup.sh your-domain.co.ke`.

## Bet Bot (multi-bookmaker bot) and the sportsbook switch

EchoStake also runs **Bet Bot**: each user's own bot across Kenyan bookmakers. Users pick their
bookmakers, scan with value, arb or banker strategies (Pinnacle and bet365 as read-only references), and
approve batches, or bet live surebets found across every bookmaker in the shared odds feed (by hand or with auto-bet). Bets are placed by the user's own agent on their own computer and accounts. It's
controlled from the website and Telegram. The sportsbook itself has a master switch in Admin → Settings,
and is **off on a new site**. See [docs/bet-bot.md](docs/bet-bot.md).

## Brand

- **Concept**: *resonance*: ripples, pulses and echoes. Live states use an expanding ripple instead of a blinking dot.
- **Mark**: three stacked bars forming an "E". The short middle bar is the "echo", followed by a pulse arc, all on a coral-to-rose tile. The wordmark is lowercase **echo**stake. Source: `apps/web/src/components/BrandLogo.vue`, `apps/web/public/favicon.svg`.
- **Colours**: ink-violet surfaces (`#0f0c17` / `#181325`), **Signal Coral** `#ff6a3d` for brand and action, **Pulse Violet** `#9b7bff` for live, **Prize Gold** `#ffc24b` for the jackpot. There is a light theme too. Chart series colours are validated for colour-blind separation and contrast.
- **Type**: Space Grotesk for display text and all numbers and odds; Manrope for interface text. Both are self-hosted.
- **Layout**: a left navigation rail on desktop, and on mobile a bottom bar with a floating betslip button in the middle. Pages include a Sports hub, matches grouped by league with generated team crests, and a betslip styled as a ticket stub.

## Going live checklist

Everything is switched by `apps/api/.env` (see `.env.example`). No code changes are needed.

1. **Operator details:** set `COMPANY_NAME`, `BCLB_LICENCE_NUMBER`, `SUPPORT_PHONE`, `SUPPORT_EMAIL`, `SUPPORT_WHATSAPP` (digits only, e.g. 254712345678) and `COMPANY_ADDRESS`. They appear in the footer, the Help page (WhatsApp chat button) and the legal pages. `PUBLIC_BASE_URL` also makes link previews (WhatsApp, Facebook, X) use full image URLs.
2. **M-Pesa (Daraja):**
   - Set `MPESA_MODE=daraja`, `MPESA_ENV=sandbox`, the consumer key and secret, shortcode and passkey (STK Push), the B2C shortcode, initiator name and security credential, plus `PUBLIC_BASE_URL` (https) and a long `MPESA_CALLBACK_SECRET`.
   - Restart, then use **Admin → Integrations → Test connection**.
   - Make a small sandbox deposit and withdrawal, then switch `MPESA_ENV=production` with your production keys.
   - Safaricom must be able to reach `PUBLIC_BASE_URL`; for local sandbox testing use a tunnel such as ngrok or cloudflared.
3. **SMS:** set `SMS_PROVIDER=africastalking` with `AT_USERNAME`, `AT_API_KEY` and an optional `AT_SENDER_ID`. Use `AT_USERNAME=sandbox` to test.
4. **Hosting:** set `NODE_ENV=production`, a strong `JWT_SECRET`, `TRUST_PROXY=true` behind a proxy, and `CORS_ORIGIN` to your domain. Then run `npm run build && npm start`.

The server refuses to start if a real integration is enabled but its settings are incomplete. While payments are simulated, the deposit page and footer note that payments are simulated.

**How real M-Pesa behaves**
- **Deposits** use STK Push. If Safaricom's callback is lost, the deposit is confirmed by an STK query after 60 seconds, and a late success is still credited.
- **Withdrawals** use B2C v3. The funds are held first and refunded automatically if Safaricom rejects the request. Queue timeouts are flagged for manual review, never auto-refunded, which avoids paying twice.

## Real sports data (The Odds API)

Set these in `apps/api/.env` and restart:

```
DATA_SOURCE=oddsapi
ODDS_API_KEY=...            # never commit this
DB_FILE=data/echostake-live.db
```

- **What it imports:** real fixtures, bookmaker odds and final scores for 14 leagues: the Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Champions League, Europa League, Championship, League One, FA Cup, EFL Cup, NBA, EuroLeague and NHL. Change the set with `ODDS_API_LEAGUES`.
- **Pricing:** each bookmaker's price has its margin removed, the results are averaged, and EchoStake's own margin is applied (Admin → Settings). Markets offered are 1X2 / Winner, Double Chance and the main totals line.
- **Bets:** in-play markets close at kick-off unless in-play betting is switched on. Bets settle automatically from final scores. Matches with no final score 14 hours after kick-off are voided and refunded.
- **Credits:** fixture lists are free. Odds refresh more often as kick-off approaches. Score checks for live leagues get priority. Spending stays within the daily budget (Admin → Settings), and Admin → Data feed shows credits, per-league sync status and a "Sync now" button.
- **Limits:** this feed has no match events, line-ups or player stats. Real matches show "LIVE" without a minute, and real league tables are built from results recorded since you started.

## Player features

- **Bonuses (free bets):** welcome bonus on the first deposit, first-bet refund, refer-a-friend rewards and manual free bets from the admin user page. Every reward is a free bet that pays winnings only, is awarded at most once per reason, and is configured in Admin → Settings.
- **Refer a friend:** each player gets a link (`/register?ref=CODE`) with WhatsApp sharing; the referrer is rewarded when the friend's first deposit qualifies.
- **Alerts:** browser push notifications (bet results, kick-off reminders 15 minutes before followed teams play, offers) and an optional SMS when a bet wins. VAPID keys are generated automatically, or set `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`. On iPhone, push works once the site is added to the Home Screen.
- **Kiswahili:** an English / Kiswahili switch in the top bar, menu and footer, covering the player-facing site (admin pages stay in English).
- **Bet builder:** same-match combinations for football and ice hockey before kick-off, priced as one event from the score model (correlated legs are not simply multiplied; redundant legs are refused).
- **Partial cash out:** cash out 10–100% of a bet and leave the rest riding.
- **Live streams:** attach a licensed provider's embed link to a fixture in Admin → Fixtures. Only origins listed in `STREAM_ALLOWED_ORIGINS` can be attached or embedded; the Watch tab is for players with a funded account.

## Sports Centre & analytics

- **Scores & fixtures** (`/centre`): live scores, a 7-day fixtures and results date strip, and filters by sport and status.
- **Leagues** (`/centre/league/:slug`): table (with form), fixtures, results, top scorers and league stats.
- **Teams** (`/centre/team/:slug`): position, form, season numbers, next and recent matches, and the squad with player stats.
- **Players** (`/centre/player/:id`): appearances, goals, assists, cards and every contribution.
- **Match pages** (`/m/:id`): markets plus timeline (goals with scorer and assist, cards, periods), live football stats, form and head-to-head, line-ups, and the league table.
- **Statistics** (`/centre/stats`): football leaderboards (scorers, assists, discipline) and a sortable team stats table.
- **Compare** (`/centre/compare`): two teams side by side with head-to-head.
- **Where the data comes from:** every team has a stable strength rating. Football teams have 16-player fictional squads. A season of past results is generated on first start, and live matches record events and stats as they play.

**Personal features**
- Follow teams and leagues (stars throughout).
- A personalised dashboard feed of your teams' matches.
- Recently viewed matches, stored per device.
- Search across teams, leagues, players and matches.
- Notifications: bet results, wallet activity, kick-off and full-time alerts for followed teams, and admin broadcasts. They're stored on the server and pushed live over Socket.IO to the logged-in user's private room.

## Dashboards

- **Player** (`/account`): wallet, staked, returned and net totals, win rate, best payout, a 14-day chart of staked vs returned (with a table view), recent bets and shortcuts.
- **Admin** (`/admin`):
  - **Overview**: gross gaming revenue and hold, liability, balances, deposits and withdrawals, players, daily charts, and stake by sport.
  - **Users**: search, then open a user to see stats and audit history, adjust their balance (with a reason) or suspend and reinstate them.
  - **Bets** and **Payments**: filterable lists.
  - **Sports & leagues**: enable or hide sports and leagues, feature leagues, rename leagues, create a league with its teams, and add teams. Football teams get squads automatically.
  - **Fixtures**: schedule fixtures (priced automatically from team ratings, with a 3-hour clash guard), reschedule, suspend and resume markets, or void and refund.
  - **Notifications**: broadcast to all players, depositors, bettors or a team's followers, and track read rates.
  - **Settings**: betting, crash and registration kill-switches; stake and payout limits; tax rates; and a site-wide announcement banner. All of these apply at runtime.
  - **Audit log**.
- **Access**: every admin API call re-checks the role in the database, and every admin action is written to the audit log.
- **Granting admin**: `npm run make-admin -- 0712345678` (use `--revoke` to undo), or list numbers in `ADMIN_PHONES` so they are promoted when they verify or log in. That env option is a bootstrap convenience only; prefer the CLI.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API (watch mode) + Vite dev server |
| `npm test` | API unit and integration tests, plus web unit tests (Vitest) |
| `npm run test:e2e` | Playwright tests on desktop and mobile; screenshots land in `e2e/screenshots/` |
| `npm run typecheck` | `tsc` (API) + `vue-tsc` (web) |
| `npm run seed -- --reset` | Wipe and reseed the database |
| `npm run make-admin -- <phone>` | Grant the admin role to a verified account |

## Architecture

```
apps/api      Fastify 5 + TypeScript run directly by Node (type stripping), node:sqlite, Socket.IO
  src/lib       auth (scrypt, JWT), odds/simulation model, validation, events
  src/services  catalog, bets/settlement/cashout, jackpots, payments (M-Pesa), crash, engine, auth
  src/routes    public, auth, private (bets, wallet, account, crash, payment callbacks)
apps/web      Vue 3 + Vite + Pinia + Vue Router, hand-written CSS design tokens (dark/light)
packages/shared  money/tax maths, phone normalisation, crash curve, DTO types (used by both)
e2e/          Playwright tests
```

- **Wallet**: append-only `ledger`; balance = `SUM(amount)`. All debits and credits happen inside transactions.
- **Bets**: the server re-prices every selection. Placement fails with `ODDS_CHANGED` unless the user accepts the new odds. Idempotency keys prevent double submits. Rules: one selection per match, stake and payout limits.
- **Odds**: Poisson model for soccer and hockey, normal approximation for basketball, tennis and rugby, with a 6% margin. Live prices update every 2 seconds over Socket.IO. Markets are suspended after goals and once decided.
- **Payments**: `PaymentProvider` interface shaped like Safaricom Daraja (STK Push, B2C). `SimulatedMpesa` is the only implementation. Callback routes (`/payments/mpesa/*/:secret`) accept Daraja-format payloads and are idempotent.
- **Crash**: the round seed's SHA-256 hash is published before betting. The crash point comes from an HMAC of the seed (3% edge), and the seed is revealed after the round.

## Security

- **Passwords**: scrypt hashes. Accounts lock for 15 minutes after 5 failed logins.
- **SMS codes**: hashed, expire after 5 minutes, 5 attempts each, and at most 3 sends per 10 minutes.
- **Sessions**: 15-minute access tokens kept in memory. Rotating refresh tokens live in an httpOnly `SameSite=Strict` cookie; reusing an old one revokes every session for that user.
- **CSRF**: cookie endpoints require the `x-echostake` header.
- **Headers and limits**: Helmet with a strict CSP (no inline scripts), strict CORS, rate limits (global plus auth and payment routes), 64 KB body limit.
- **Input and responses**: Zod validation on every input, uniform error envelope, and server errors never leak internals.
- **Payment callbacks**: compared against the secret in constant time.
- **Production**: refuses to start with default secrets. Wallet and auth events go to an audit log.
- **Responsible gaming**: daily deposit limits, take-a-break (self-exclusion), and an 18+ confirmation at sign-up.

## Going live would additionally require

A gaming licence for the target market (in Kenya, from the Betting Control and Licensing Board), a real Daraja integration and SMS gateway, KYC, Postgres instead of SQLite, a real odds feed, and current tax rates set via `TAX_EXCISE` / `TAX_WHT`. See `apps/api/.env.example`.
