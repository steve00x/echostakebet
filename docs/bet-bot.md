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
  after Kenyan tax. Reference modes:
  - `fallback`: Pinnacle, else bet365, with an extra EV margin when only bet365 prices it;
  - `primary`: Pinnacle only;
  - `consensus`: both must agree.
  Prices more than `maxEvPct` above fair are dropped as likely errors the bookmaker would void.
- **arb**: the best price for each side of a two-way market across the user's bookmakers, kept when
  `1 − (1/a + 1/b) ≥ minEdgePct`. With tax counted (default), most arbs disappear at 20% WHT.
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

## Telegram

Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_BOT_USERNAME`. Each user links their chat from Bet Bot → Settings →
Telegram (a 6-digit code, valid 10 minutes, sent as `/link <code>`). Commands:

- `/scan`, `/golive` (confirm button)
- `/books` (on/off buttons), `/mode`, `/stake <book> <KES|default>`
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
- Team-name aliases for names that differ completely.
