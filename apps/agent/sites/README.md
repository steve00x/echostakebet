# Bookmaker site files

The agent places bets on a bookmaker's own website, in your own browser profile, after you log in yourself
(`npm run login -- <book>`). What to click is written in `sites/<book>.json`. Copy `example.json` to
`<book>.json` (for example `betika.json`), open the bookmaker in your browser's developer tools and fill
in each selector. A file with a missing value or `TODO` is ignored.

| Key | What it is |
|---|---|
| `url` | The bookmaker's home page |
| `loggedIn` | Something only shown when you are logged in (your balance) |
| `search`, `searchResult` | The search box, and the first match in its results |
| `outcome` | The odds button; `{market}`, `{line}` and `{outcome}` are filled in from the bet |
| `price` | Inside the odds button: the price text |
| `stakeInput`, `placeButton` | The betslip stake box and the "place bet" button |
| `confirmation`, `reference` | What appears once the bet is accepted, and its reference number |
| `balance` (optional) | Where the account balance is shown, e.g. `KES 1,250.00`. Read only: Bet Bot uses it to skip bets the account can't cover |

Bookmakers built on the same betting platform can share one template: put the selectors in
`platforms/<platform>.json` and give each bookmaker a file with `"extends": "<platform>"`, its `url` and anything
that differs. If the website says a bookmaker is on a platform (Admin → Bet Bot → Platforms), it needs no file at
all: the template is used with the bookmaker's address. `{base}` in a template becomes the bookmaker's own address.
`npm run platforms` reads each bookmaker's home page and says which look built alike.

Rules: the agent never types your password, and stops (with an error in your batch) if the site shows a
login, a CAPTCHA or a verification step. Sites change their pages: if bets start failing, check the selectors.
Respect each bookmaker's terms of use.
