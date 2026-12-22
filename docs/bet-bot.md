# Bet Bot

Bet Bot is each user's own bot across Kenyan bookmakers, on top of EchoStake. A user picks the
bookmakers they have accounts with, scans for bets, and approves a batch. Their own **agent**, running on
their own computer, places the bets in their own logged-in browser. EchoStake never holds bookmaker
passwords and never logs in to a bookmaker for anyone.

The same bot is controlled from the website (**Bet Bot** in the menu) and from Telegram.

```
odds sources ─► normalize (one format, SRL/virtual removed, same match across books)
   │              └─► strategy: value | arb | banker ─► scan result
   │                                                       │ Go live (confirm)
   │                                                       ▼
   │              batch: ≤ maxBetsPerBatch, arb legs kept together, circuit breaker
   │                                                       │ one bet at a time
   └── agent (user's PC) ◄── claim / report ──────────────┘ ─► one summary (site + Telegram)
```

## Live surebets (Bet Bot → Surebets)

The server runs one **live odds feed** for everyone. It holds the latest prices of every bookmaker it can read and
finds surebets across all of them. In a surebet, the best price for each outcome of one market, taken from different
bookmakers, adds up to less than 100%, so the right stakes return the same whatever happens.

**Where prices come from:**

- **OddsPapi** (`ODDSPAPI_API_KEY`): one `/v4/odds` call per match returns every bookmaker on your OddsPapi plan
  (often 100+). The feed lists upcoming soccer matches (`BOT_FEED_HOURS`, at most `BOT_FEED_MAX_FIXTURES`) and
  refreshes them one by one.
  - First: matches it hasn't read yet, then the stalest.
  - Matches with a surebet now count four times as stale, so they are re-checked first.
  - Matches kicking off within 2 hours count twice.
  - Bookmakers the site doesn't know yet are added to the catalogue (tier 4, "More bookmakers in the odds feed"), so
    users can turn them on.
  - A provider's bookmaker is never filed under a Kenyan bookmaker with the same name. An international Betway gets
    its own entry, `betway-intl`, because its prices are not Betway Kenya's. If they really are the same site, an
    admin can add the provider key to that bookmaker's sources: `oddspapi:<slug>` or `theoddsapi:<key>`.
  - Exchanges (Betfair Exchange, Polymarket, Kalshi…) are skipped: their commission makes the prices not comparable.
- **The Odds API** (`THE_ODDS_API_KEY`, optional): a second provider of international prices.
  - One call per league returns every bookmaker of `BOT_TOA_REGIONS` (default `uk,eu`) for all its upcoming matches.
  - Each call costs regions × markets credits (2 with the defaults: `uk,eu` and match result only).
  - Leagues are refreshed stalest first; leagues with a surebet count four times as stale.
  - Credits are spread over what is left of the month unless `BOT_TOA_CREDITS_PER_MINUTE` fixes the rate.
  - Leagues: by default the top 10 soccer competitions and every basketball league (`basketball_*`). These are the
    EPL, La Liga, Serie A, Bundesliga, Ligue 1, Champions League, Europa League, EFL Championship, Eredivisie and
    Primeira Liga, plus NBA, EuroLeague, NBL and US college. Set `BOT_TOA_SPORTS` to change them.
  - Basketball's match result has no draw (overtime decides it), so it is a two-way **money line** (`ml`).
  - Markets: match result by default. Asian handicap (`spreads`) and totals can be added in `BOT_TOA_MARKETS`, but
    its docs say those are mainly for US sports, so for soccer they mostly cost credits for nothing.
  - Its matches are joined with OddsPapi's by kick-off time and team names. Where both providers carry the same
    bookmaker, the OddsPapi price is used.
  - It helps with international breadth, a second opinion and a backup. As far as we know it carries no Kenyan
    bookmakers.
- **Readers** (`reader:<site>` sources): the server reads a bookmaker's own public odds list, the one its website
  loads for any visitor, with no login and no browser.
  - Available: **SportyBet** (match result, totals, Asian handicap, both teams to score, draw no bet; soccer).
  - Page by page, `BOT_READER_GAP_SECONDS` (6) apart, a full round at most every `BOT_READER_SECONDS` (60). SportyBet's
    592 matches take about 11 pages, so a round takes about a minute.
  - The reader names itself (`EchoStakeOddsReader/1.0`) and never pretends to be a browser. If a site rate-limits
    it, refuses it, or answers with a web page (a bot check), it leaves that site alone for 5–60 minutes and the
    admin page says why. Such a bookmaker stays with users' agents.
  - Tested from a server outside Kenya (December 2026): SportyBet answers. Odibets sends readers an empty page, so
    it has no reader. Betika's odds list shows a Cloudflare check, SportPesa, Mozzart, Betway, betPawa, iLotBet and
    Betlion refuse or don't connect: probably because the server isn't in Kenya; to be tested from Kenya.
- **Kenya readers in the agent:** sites that refuse servers abroad are read by the agent on a computer in Kenya,
  with the same readers and rules.
  - Readers: **Betika** (match result, totals, both teams to score) and **SportPesa** (match result).
  - Set `AGENT_READERS=betika,sportpesa` in `apps/agent/.env`. Rounds go to the site about once a minute
    (`AGENT_READER_SECONDS`, `AGENT_READER_GAP_SECONDS`).
  - **An admin's agent feeds the shared live feed that every user sees.** Anyone else's agent only feeds their
    own surebets, so no user can put prices in front of others. An admin agent's prices stop being used 5
    minutes after its last round. The admin page lists them as "betika (admin agent)".
  - **Check first:** `npm run reader:test` (in `apps/agent`) reads page 1 of each reader once and says ✅
    works, ⚠️ answered but not understood, or ⛔ refused/bot check. It also checks whether the other Kenyan sites
    answer at all (○ = answers, no reader yet). What each site answered is saved in `apps/agent/reader-samples/`
    (public odds only), so a reader can be fixed or written from it.
  - Not checked against the real sites yet: Betika's format, SportPesa's pages after the first. Run the test
    from Kenya.
- **Admin JSON feeds** (`feed:<url>` sources): fetched every `BOT_FEED_URL_SECONDS`.
- **The user's own agent**: its odds count for that user only. It sends them every `AGENT_ODDS_EVERY_SECONDS`
  (default 15).

**How fresh it is:** every call uses one request of the monthly OddsPapi quota, so the quota decides how fast the feed
can go.

- By default the feed spreads what is left of the quota until it resets (read from the free `/v4/account` call),
  keeping a tenth spare for scans.
- Set `BOT_FEED_REQUESTS_PER_MINUTE` to fix the rate. At most 240 (one call every 0.25 s, OddsPapi's limit).
- Each match is refreshed about every `matches ÷ (requests per minute ÷ 60)` seconds. For example, 200 matches at 240 a
  minute are refreshed every ~50 s, and those with a surebet much more often.
- On top of that, OddsPapi's own delay per bookmaker applies (seconds; Pinnacle is 30 s on self-serve plans).
- The Surebets tab and the admin page show the average price age and the time between refreshes.
- A fixed 240 a minute is about 10 million requests a month: check your plan.

**Markets:** 1X2, totals, Asian handicap, both teams to score and draw no bet, full time and first half. Only full
sets of outcomes count, and there must be at least two different bookmakers. Pinnacle and bet365 are never legs.

**What each user sees:** every surebet, refreshed every 3 seconds, with:

- the stake on each leg for their total stake;
- the edge (and, if the user set a tax rate, the edge after that tax);
- how old each price is;
- whether they can bet it. Every leg must be at a bookmaker they turned on and their agent can bet at (in dry run,
  turned on is enough). Otherwise the list says what is missing.

Filters: all bookmakers or only theirs, edge range (above `maxEdgePct`, 15%, it's most likely a wrong price the
bookmaker will void), and the oldest price allowed (`maxLegAgeS`, 120 s).

**Betting them:**

- **Bet selected**: pick surebets and confirm. They go to the agent as one batch at the current best prices. Both legs
  of a surebet stay together, and the usual batch limits and circuit breaker apply.
- **Auto-bet** (off by default): bets each new surebet on its own when every leg can be bet and the edge is at least
  its minimum (after the user's tax, if they set one). Limits:
  - one batch at a time;
  - each match and market at most once;
  - at most `maxPerHour` an hour and `maxStakePerDayKes` a day;
  - live auto-bet needs an agent seen in the last 2 minutes.

  In dry run it only records them.
- **Telegram**: `/surebets` lists the best ones with a button to bet those you can; `/autobet on|off`.

**The catch:** prices move, and a leg can fail or be refused after the other is placed. The agent checks each price
before placing (never below the price shown), a failed leg cancels the rest of that surebet, and a half-placed one is
flagged in red. Bookmakers also limit or close accounts that take many surebets.

**Tax:** off by default (0%): a payout is stake × odds. If a bookmaker deducts tax from winnings or stakes, set the
rates in Bet Bot → Settings; the edge after tax, and stakes split after tax, then appear everywhere.

## Switches (Admin → Settings)

| Switch | Off means |
|---|---|
| **Sportsbook (the betting part)** | EchoStake's own sports betting, jackpots, virtuals, Auto Bet and offers are hidden and refused. Off on a new site. Bets already placed still settle. |
| **Bet Bot** | Scans and new batches are refused. On by default. |

## Bookmakers (Admin → Bet Bot bookmakers)

Users choose from: Betika, SportPesa, OdiBets, SportyBet, Mozzart Bet, Betway, betPawa, KwikBet, BangBet,
Shabiki, Betlion, iLotBet, BetGr8, BongoBongo, ChezaCash, BetFalme, 1xBet, 22Bet, BetWinner, MelBet and
MegaPari. **Pinnacle** and **bet365** are read-only references: their prices judge value, and they can
never be bet on.

Each bookmaker has:

- **Licence status**: `listed`, `not_listed` or `unknown`. All start as `unknown`, because the roster
  can't know the current list. Check the BCLB list and set each one. Users get a warning when they turn on
  a bookmaker that isn't `listed`; nothing is blocked.
- **Odds sources**, tried in order:
  - `oddspapi:<slug>`: OddsPapi v4, shared by all users. Needs `ODDSPAPI_API_KEY` and
    `BOT_TOURNAMENT_IDS`. OddsPapi covers Betika, Mozzart, 1xBet, 22Bet, BetWinner, MelBet, MegaPari,
    Pinnacle and bet365, but not SportPesa, OdiBets or most local books.
  - `agent`: odds the user's own agent read from the bookmaker's site.
  - `feed:<https url>`: any JSON URL returning `{ "fixtures": [...] }` in the format below.

## Strategies (per user, Bet Bot → Settings)

- **value** (default): a bookmaker's price beats the fair price from Pinnacle after removing its margin,
  after the user's tax rates, if any. Reference modes:
  - `fallback`: Pinnacle, else bet365, with an extra EV margin when only bet365 prices it;
  - `primary`: Pinnacle only;
  - `consensus`: both must agree.
  Prices more than `maxEvPct` above fair are dropped as likely errors the bookmaker would void.
- **asian** (asian handicap): handicap and goal lines, football full time. See "Asian handicap engine" below.
- **arb**: the best price for each side of a two-way market across the user's bookmakers, kept when
  `1 − (1/a + 1/b) ≥ minEdgePct`. With a tax rate set and counted, most arbs disappear.
- **banker**: short prices with an implied probability of at least `minImpliedProb`. A high hit rate is not
  the same as profit.

SRL, simulated, virtual, cyber and esports matches are always removed first.

## Safety

- **Dry run is on** for every new user. Go live then only records the bets.
- A scan can be executed once, and only while it is fresh (`BOT_ODDS_CACHE_SECONDS`).
- **Batch limits**: at most `maxBetsPerBatch` bets per batch (10), and arb legs are never split.
- **One at a time**: bets go to the agent one by one.
- **Circuit breaker**: `maxConsecutiveErrors` errors in a row (3) stop the batch, and a failed arb leg
  cancels its other leg. A half-placed arb is flagged in red.
- **Agent's own checks**: the agent refuses any bet above its own `AGENT_MAX_STAKE_KES`, any match that
  has started, and (in site files) any price below the bet's minimum.
- **Silent agent**: a claimed bet the agent never reports counts as an error after
  `BOT_STALE_CLAIM_SECONDS`.
- **One summary per batch**, in the site's notifications and on Telegram.

## The agent (apps/agent)

On the user's own computer:

```bash
cd apps/agent
cp .env.example .env      # ECHOSTAKE_URL and ECHOSTAKE_AGENT_TOKEN (website: Bet Bot → Settings → Agents)
npm run login -- betika   # opens Betika in the agent's browser profile: log in yourself, then close it
npm start
```

What to click on each bookmaker's site goes in `apps/agent/sites/<book>.json` (see
`apps/agent/sites/README.md`). **No real selectors ship with the code**: they depend on each site's current
pages. A bookmaker without a complete file is not used. To try everything without any bookmaker, set
`AGENT_MOCK_ODDS=./mock-odds.json` (`{ "betika": [fixtures], ... }`): odds come from the file and nothing is
placed.

The agent never types passwords, and never tries to get past logins, CAPTCHAs or bot protection. If a site
asks for any of those, the bet fails with a message. Respect each bookmaker's terms of use.

### Money management

**Bet Bot → Money:**
- **Balances:** when the agent checks a login, it also reads that account's balance (read only), if the
  bookmaker's site file says where the balance is (`balance` in `apps/agent/sites/<book>.json`). The total is
  shown, and each balance on the Bookmakers tab. A placed bet's stake comes off the known balance until the
  next read.
- **Bets an account can't cover are skipped:** with a balance read in the last hour, a live bet bigger than
  what's there is skipped ("not enough money at Betika: KES 300 there, this bet needs KES 494"), and so is the
  rest of its surebet. Legs at the same bookmaker add up. Their tokens come back.
- **Bet journal:** every bet the bot places is written down by itself. Users add bets they placed by hand, and
  mark each one won, lost, void, half won, half lost or cashed out (with the amount). Shows profit and return
  overall, bot against by hand, per bookmaker and per month. Bets added by hand can be deleted.
- **Calculators:** odds converter (fractional, American, chance), surebet stakes, and Kelly stake.
- **Settled by themselves:** every 10 minutes, bot bets that kicked off more than 2.5 hours ago are matched
  (team names and kick-off) to a final score and graded: full-time match result, draw no bet, money line,
  over/under and Asian handicap (quarter lines as two half bets) and both teams to score.
  - Scores come from, in order:
    1. The site's own finished real matches (free): its odds feed's, and its Kenyan leagues once the admins
       have confirmed the score. Never its simulated matches.
    2. **SportyBet's public results list** (free): football and basketball worldwide, the Kenyan Premier
       League and Super League included. Read under the bot's honest name, a page every 3 s, at most once an
       hour while bets wait. Football full time is the two halves added up (SportyBet's own final score
       includes extra time and penalties). The journal shows both: "90 minutes 2-2 · final 6-3 (penalties 4-1)".
       Turn off with `BOT_SETTLE_SPORTYBET=false`.
    3. The Odds API's scores for the bot's leagues (`BOT_TOA_SPORTS`): 2 credits a league, only for bets still
       without a result, each league at most every 2 hours, the last 3 days, at most
       `BOT_SETTLE_CREDITS_PER_DAY` credits a day (default 40).
  - The user gets one notice per pass ("3 Bet Bot bets settled: +KES 510"). Other markets, matches none of
    these list and bets older than 3 days (for The Odds API) stay for the user to mark. A result the user set is never
    changed, and users can change an automatic one.

**Admin → Bet Bot → Bet Bot business** (CEO and Directors):
- Money in from tokens today, 7 and 30 days and all time; a 30-day chart of money in or bets placed.
- Paying users (all time and this month), users with the bot, agents online and today, users on auto-bet.
- Real bets placed today and this week, money staked, how many failed (red above 20%), dry runs.
- Tokens held by users now, sold, used on bets, given free and taken back, and each pack's sales.
- Bookmakers by users and by bets in the last 30 days, and the top 10 buyers.

## Backtest and predictions

**Backtest (Bet Bot → Backtest, free):** replays the bot's value rule on past matches.
- At the time chosen before kick-off (default 2 hours), Pinnacle's prices are devigged into fair chances. The
  best price at the chosen bookmakers is a bet when it beats the fair price by the minimum EV. Each bet is
  settled with the real result.
- Shows bets, profit, return against the expected EV, **beat the closing price** (the strongest sign of a real
  edge), deepest drop, longest losing run, first half against second half, and results by bookmaker, market,
  EV and league.
- Also shows how far the bookmakers' prices differ, what each pays against the fair price (its margin) and how
  often it has the best price, the surebets there were, and how accurate Pinnacle's chances were.
- Markets: match result, over/under 1.5 / 2.5 / 3.5, both teams to score.

**Predictions (Bet Bot → Predictions):** each upcoming match's chances from Pinnacle's current prices, corrected
by how accurate the same chances were on past matches (only once a range has 30+ results, and more with more
data). Each outcome shows its fair price, the best price at the user's bookmakers and the EV there. They are
chances, not certainties.

**Collecting past matches (Admin → Bet Bot → Backtest data):** needs `ODDSPAPI_API_KEY`.
- Give the OddsPapi tournament ids, dates and bookmakers (Pinnacle is always added).
- Past odds are free on OddsPapi and don't use the request quota: one match every 3 s, at most 3 bookmakers a
  call, finished matches only, data since January 2026.
- The match list (1 request per league) and each match's results (1 request per match) do use requests, up to
  "Most requests this run". Run again to carry on; matches already collected are not fetched again.
- Not checked against OddsPapi's real answers yet (written from its documentation): check the first run's
  messages on the admin page.

## Paying for Bet Bot: tokens

Users pay for the bot with **tokens**, bought in packs from their EchoStake wallet (topped up with M-Pesa).

| Pack | Tokens | Per shilling |
|---|---|---|
| KES 50 | 150 | 3.0 |
| KES 150 | 500 | 3.3 |
| KES 200 | 1,000 | 5.0 |

- **Each real bet the bot places costs 10 tokens** (a 2-leg surebet: 20). Looking at surebets and EV picks,
  scans and dry runs are free.
- When a live batch starts, the tokens for all its bets are set aside. When it ends, the bets that weren't
  placed (failed, skipped, cancelled) are refunded, so users only pay for bets that went through.
- Not enough tokens: the batch doesn't start (`NO_TOKENS`) and the app opens the Tokens tab. Auto-bet only takes
  surebets the tokens cover; when it has to stop, the user gets one notice a day.
- Admin accounts never pay.
- **Admin → Bet Bot → Bet Bot tokens:** turn billing off (free for everyone), change the price per bet and the
  packs, find a user and **give** (bonus, free) or **take** tokens with a reason. A gift notifies the user;
  every change is in the audit log and the user's token history.
- Pack purchases are in the wallet ledger as `bot_tokens`.

## Staying logged in

Each bookmaker's login lives in the agent's browser profile (`profiles/<book>`), so it survives restarts.

- **Keep-alive** (Bet Bot → Settings → Stay logged in, on by default): every 10 minutes (2–60) the agent
  reloads each bookmaker's page, which keeps the login from timing out. It also checks that the user is still
  logged in and reports it. With keep-alive off, it only checks every 30 minutes.
- **Status:** each bookmaker card shows 🟢 logged in, 🔴 logged out, ⚪ agent offline or "not checked yet".
- **Logged out:**
  - Live bets at that bookmaker are refused, and so is the rest of any surebet they belong to.
  - The user gets one notice on the site and one Telegram message with an "Open login window" button.
- **Logging in again from the app:** "Log in" on the bookmaker card, the banner at the top of Bet Bot, the
  Telegram button or `/login <book>`. The agent opens that bookmaker in a new window on its computer within a
  few seconds. The user logs in there, by hand, and the agent sees it, closes the window, reports 🟢, and betting
  carries on. The window waits up to 10 minutes. `/logins` on Telegram lists every login.
- `npm run login -- <book>` still works for the first login. Logging in needs someone at the agent's computer:
  passwords and SMS codes are never sent to the site and never typed by the agent.

## Telegram

Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_BOT_USERNAME`. Each user links their chat from Bet Bot → Settings →
Telegram (a 6-digit code, valid 10 minutes, sent as `/link <code>`). Commands:

- `/scan`, `/golive` (confirm button)
- `/books` (on/off buttons), `/mode`, `/stake <book> <KES|default>`
- `/logins` (login status per bookmaker), `/login <book>` (opens its login window on the agent's computer)
- `/dryrun on|off`, `/status`, `/unlink`

Unlinked chats can only link.

## Odds format (agents and feeds)

```json
{ "home": "Gor Mahia", "away": "AFC Leopards", "league": "Kenya Premier League",
  "startTime": "2026-12-22T15:00:00Z", "statusId": 0, "fixtureId": "optional",
  "markets": [
    { "type": "1x2", "outcomes": [{ "key": "1", "odds": 1.9 }, { "key": "x", "odds": 3.3 }, { "key": "2", "odds": 4.2 }] },
    { "type": "totals", "line": 2.5, "outcomes": [{ "key": "over", "odds": 1.95 }, { "key": "under", "odds": 1.85 }] },
    { "type": "ah", "line": -0.5, "outcomes": [{ "key": "home", "odds": 1.9 }, { "key": "away", "odds": 1.95 }] },
    { "type": "btts", "outcomes": [{ "key": "yes", "odds": 1.8 }, { "key": "no", "odds": 2.0 }] } ] }
```

The same match is recognised across bookmakers by kick-off time (within 90 minutes) and similar team names
("Gor Mahia FC" = "Gor Mahia"). Names that differ completely ("Man Utd" vs "Manchester United") won't match.

## Not done yet

- Real site files (selectors) for each bookmaker: they must be filled in from each site's current pages.
- Reading odds from bookmaker sites in the agent. The adapter interface has `readOdds()`, but no site
  reader ships, so `agent` odds today come from a custom adapter or practice mode.
- Team-name aliases for names that differ completely. OddsPapi matches share one id across all its bookmakers, so
  this only matters when joining them with agent or JSON-feed odds.
- Pushing surebets to the browser (WebSocket): the page asks every 3 seconds instead.

## Stake sizing and learning from the backtest

Settings → **Stake sizing**:

- **Fixed** (the default): each bookmaker's own stake if set, otherwise the default stake.
- **Kelly:** value bets are staked from their edge against the fair odds:
  `f = (odds × p − 1) / (odds − 1)` with `p = 1 / fair odds`, and stake = bankroll × fraction × f.
  - A quarter of Kelly (25%) is the default. Edges are estimates and full Kelly swings hard.
  - The bankroll is your own figure, or (0) the sum of the balances the agent read in the last hour. With
    neither, fixed stakes are used.
  - Banker bets have no edge estimate and keep the fixed stake. Bets with no edge left are left out.
- **For every method:**
  - Never more than "Most on one bet" (default 5% of the bankroll), nor more than a bookmaker's own stake.
  - Whole shillings, and nothing under the smallest stake (default KES 10).
- **Fit stakes to the money in each account** (on by default): bets are lowered to what's left at that
  bookmaker, and surebet legs are scaled down together so every result still pays the same. Bets at the same
  bookmaker add up. Only balances read in the last hour count. The surebet list shows "Stake lowered to
  KES …" where that happens. Before, a surebet one account couldn't cover was skipped.
- **Go live** shows every stake and why ("Kelly ×0.25: 2.1% of KES 10,000 (edge 10.0%)", "capped at 5% of
  the bankroll", "scaled to 61% to fit your balances"), and the bets left out with the reason.

Backtest tab → **What the backtest learned** (free):

- Replays every value bet on the collected past matches at the user's bookmakers (minimum edge 0, any odds),
  and groups them by league, market, odds range and bookmaker. A group needs 30 bets to be judged.
- **Leave out:** the group lost money, and its odds were on average 1% or more worse than the reference's
  closing odds.
- **Stake ×1.5:** it beat the closing odds by 2% or more on average, and made money in both halves of the
  period. Closing-line value is used because it shows a real edge long before profit does.
- **Suggested minimum EV:** the lowest edge from which bets both beat the closing odds and made money, with
  "Use it" to set it.
- **Use this for my stakes:** value and banker bets in "Leave out" groups are skipped, "Stake ×1.5" groups get
  more (still within the caps). League names from different feeds are matched loosely. Refreshed every day
  for users who turned it on (`POST /api/v1/bot/learn` refreshes it now).
- The advice is only as good as the past matches collected: with few matches most groups show "Too few
  bets", and nothing changes.

## Platforms: clone bookmakers (Admin → Bet Bot → Platforms)

Many bookmakers rent the same betting software ("white-label" sites) and only change the name, colours and logo.
Bookmakers on one platform share their page layout, bet slip and odds list, so one template covers them all.

- **Find platforms:** reads each bookmaker's home page once, 3 seconds apart, with the readers' honest name (no
  browser, nothing pushed past a bot check). Each page becomes a fingerprint of how it's built:
  - outside hosts its files come from (Google Fonts, analytics and the like left out),
  - the layout of those files with build hashes removed (`.../core.5361234c58.js` → `.../core.js`),
  - odds-API addresses with the site's own domain replaced by `{self}`, and a generator tag if any.
  - Sites sharing at least 3 features and 30% of all their features are grouped, with the shared features
    shown as the evidence. Checked on the real SportyBet Kenya and Nigeria pages: grouped at 100%.
- **A group is a suggestion.** Open the sites and check before pressing **Same platform** (or set the Platform
  column in the bookmaker table).
- **Sites that refuse servers abroad:** an admin runs `npm run platforms` in the agent on a computer in Kenya.
  It prints the groups, saves the fingerprints in `apps/agent/platform-samples/` (how each site is built: no
  odds, no accounts) and, with an admin's agent token, sends them to the website. A result from Kenya isn't
  overwritten by a later refusal from the server.
- **Reader templates:** a reader for one site pointed at another on the same platform, as an odds source:
  - `reader:betika-platform:<odds API host>`, `reader:sportpesa-platform:<website host>`, `reader:sportybet-platform:<country code>`.
  - Only public host names are accepted (no IP addresses, localhost or internal names).
  - In the agent (sites that only answer from Kenya): `AGENT_READERS=newbook=betika-platform:api.newbook.co.ke`,
    so the round is sent under the bookmaker's own id.
- **Bet-slip templates (agent):** `apps/agent/sites/platforms/<platform>.json` holds the selectors once.
  - A bookmaker's file can say `"extends": "<platform>"` and keep only its address and what differs. Templates
    can extend each other (4 deep at most; a loop is refused).
  - A bookmaker the website puts on a platform needs no file at all: the agent uses the template with the address
    from the website (`npm run login -- <book>` too).
  - `{base}` in a template is the bookmaker's own address (`https://www.newbook.co.ke`).
  - No real selectors ship: `example-platform.json` shows the keys. Fill one in from a real site, then every clone
    on that platform works, and one fix covers them all.
- **Add a bookmaker:** id, name, https address, platform and odds sources. Users can choose it straight away.

## Basketball

Basketball works alongside football. Each user chooses their sports in Bet Bot → Settings → **Sports** (both
on by default).

- **Never mixed with football:** every match carries its sport, and a basketball game is never joined with a
  football match of the same clubs, nor settled from its result.
- **Overtime:**
  - The winner (money line), handicap and totals **include overtime**: period `fulltime`.
  - 1X2 (which can be a draw) and plain totals are **regular time only**: period `regular`, shown as "(no overtime)".
  - The two are never paired in a surebet or compared for value. Prices that look like a surebet across them are
    different bets.
- **Odds:**
  - **SportyBet:** `reader:sportybet-basketball`, read by the server. Checked against SportyBet's real list (Dec
    2026: 259 games in EuroLeague, NBA, NCAA and other leagues). Added to SportyBet's sources by itself unless an
    admin changed them.
  - **Betika and SportPesa:** `betika-basketball` and `sportpesa-basketball` are agent readers, because those sites
    only answer from Kenya. Their addresses (Betika sport 30, SportPesa sport 2) are **not checked yet**: run
    `npm run reader:test -- betika-basketball sportpesa-basketball` in Kenya first, then add them to
    `AGENT_READERS`.
  - From market names, only what can't be mistaken is read: 1X2, the two-way winner, and totals whose name says
    whether overtime counts. Handicaps and unlabelled totals are left out.
  - **The Odds API:** already read every basketball league (`basketball_*`); these are now labelled basketball.
- **Value bets** need a reference price for basketball: The Odds API's Pinnacle where it has it. OddsPapi is read
  for football only.
- **Settling:** from SportyBet's results (checked on real ones).
  - Full-time bets use the final score with overtime.
  - 1X2 and regular totals use the score after 4 quarters (2 halves in US college men's games).
  - When that score isn't certain (periods that don't add up, or an extra period that didn't follow a tie), those
    bets are left for the user to settle in Bet Bot → Money.
  - Scores from The Odds API include overtime, so they settle only full-time basketball bets.
- **Not for basketball yet:** backtests and predictions (past matches are football only); "eBasketball"
  (simulated games) is always left out.


## Asian handicap engine (mode `asian`)

Football, full time (`services/multibook/asian.ts`).

1. **A goal model for each match, fitted to the reference** (Pinnacle, else bet365) with its margin removed:
   - expected goals come from its goal line closest to 2.5 (not a quarter line);
   - the split between the teams comes from its 1X2 (home win minus away win);
   - the goal-difference distribution is then rescaled so home win, draw and away win match its 1X2
     exactly, because a plain Poisson model gets the draw wrong.
2. **Exact prices for every line.**
   - A whole line pushes (the stake comes back).
   - A quarter line is half the stake on each neighbouring line: −0.75 is half on −0.5 and half on −1.
   - A bet's fair price is the price at which it returns its stake on average. Its edge is
     `A·odds + B − 1`, where `A` is the chance of a win (half-wins count half) and `B` is the share of the
     stake that comes back. So 9% over the fair price on −1 is less than 9% profit, because a one-goal
     win only returns the stake.
3. **Each match is checked against the reference's own handicap lines.** If the model misses any of
   them by more than `tolerancePct` (in chance), that match only uses the reference's own lines.
4. **Value bets.**
   - Where the reference prices the line itself, its no-margin price is used directly.
   - Otherwise the model's price is used, and the bet needs `modelExtraEvPct` more edge.
   - Without a model, only half lines (.5) are judged, because nothing comes back on them.
   - Settings: `minEvPct`, `maxEvPct`, `maxLine` (handicaps up to this far from 0, goal lines up to this
     far from 2.5), `totals` (goal lines too), `applyTax`.
   - Kelly stakes use the chance of winning when the stake isn't returned, which is the right figure for
     bets that can push.

**Protection lines** (`lines: 'protection'`): only lines that insure against a draw or a narrow result.

| Line (the backed team's) | What it does | When |
|---|---|---|
| 0 | draw no bet: stake back on a draw | evenly matched, or a favourite that isn't heavy |
| +0.25 | half-win on a draw | either side |
| +0.5 | double chance: wins on a win or a draw | the underdog |
| −1 | stake back on a 1-goal win, pays on 2+ | a favourite priced `heavyFavouriteOdds` (1.35) or shorter at the reference |

The bot compares each line with the same bet in other markets and takes the higher price: draw no bet for
AH 0, double chance (1X / X2) for +0.5, the 1X2 win for −0.5. The bet is placed on the market the price came
from, with "bet as Double chance: Arsenal or draw" in its reasons.

**Bet Bot → Asian lines** (`GET /bot/asian/lines`, free, like predictions). For each upcoming football match
with a model, both teams get every line from −1 to +0.5 that a bookmaker prices. Each line shows:
- the best price at the user's bookmakers, and which market it comes from;
- its fair price and edge;
- what a stake returns if the team wins by 2+, wins by 1, draws, loses by 1, or loses by 2+.

The line that suits the match is suggested by the rules above, taking the one with the best edge. When even
that line has no edge, the page says so ("wait or skip").

Double chance is read from SportyBet (market 10: outcomes 9 = 1X, 10 = 12, 11 = X2). If an outcome's label
doesn't match, the market is dropped. It is also read by name ("Double chance") for sites read that way, and
graded in settling. Because SportyBet was rate-limiting this server, the double chance numbers were not yet
checked against its live list.

**Equivalent markets in surebets** (the Surebets tab and the `arb` mode), football full time:

| This bet | Is the same as |
|---|---|
| 1X2 home win | handicap −0.5 home |
| 1X2 away win | handicap +0.5 away (the `ah|fulltime|0.5` market) |
| draw no bet | handicap 0 |
| double chance 1X | handicap +0.5 home |
| double chance X2 | handicap +0.5 away (the `ah|fulltime|-0.5` market) |

So a home win at one bookmaker pairs with "Chelsea +0.5" (draw or away) at another. Each leg keeps its
real market (`via`): the agent bets the 1X2 leg on the 1X2 market, and the journal settles it there. A
bookmaker's own handicap price is used instead when it is at least as good. Basketball is left alone.

## Tennis

- **Odds.**
  - SportyBet's public list (`sportybet-tennis`, sr:sport:5): 186 winner (`ml`), 187 game handicap (`ah`,
    in games), 188 set handicap (`sh`, in sets) and 189 total games (`totals`). For handicaps the line is
    the home player's, as in "Home (−3.5)". Checked from a server abroad (Dec 2026): 92 matches, from ITF
    to the United Cup.
  - The Odds API: every active tennis tournament (`tennis_*`, part of the default leagues). Its winner
    market (`h2h`) is read as `ml`, so Pinnacle's tennis prices are the reference for value bets.
  - Betika and SportPesa tennis are not added yet: their tennis lists haven't been checked.
- **Surebets** pair the winner, the game handicap and the set handicap across bookmakers. Matches are
  never joined with another sport.
- **Results** come from SportyBet's results list only. The Odds API's tennis scores don't say how a match
  ended.
  - Sets settle the winner and set handicaps. Games settle game handicaps and total games; a match
    tie-break in place of the last set counts as one game.
  - Only matches played to the end settle by themselves:
    - every set finished (6–4, 7–5, 7–6, or a match tie-break as the last set);
    - the winner reached 2 sets, or 3 in men's Grand Slam singles.
  - Retirements, walkovers, team ties (United Cup, Davis Cup: country v country) and anything that doesn't
    add up stay open for manual settling, because bookmakers' rules for them differ.
- Users choose tennis under Settings → Sports. New users get all three sports. Users who had saved a
  choice of sports keep it, so they turn tennis on themselves.
