import { expect, test, type Page } from '@playwright/test';
import { stepAt, totpCode, unlockAdmin } from './twostep';

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `e2e/screenshots/${test.info().project.name}-${name}.png`, fullPage: false });

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource.*(401|404)/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'page should not scroll horizontally').toBeLessThanOrEqual(1);
}

const isMobile = () => test.info().project.name === 'mobile';

test('public pages render without errors', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  const routes = [
    ['/', 'home'], ['/sports', 'sports'], ['/live', 'live'], ['/centre', 'centre'], ['/centre/league/savannah-premier-league', 'league'],
    ['/centre/team/kilima-united', 'team'], ['/centre/stats', 'stats'], ['/centre/compare?a=kilima-united&b=mara-lions', 'compare'], ['/s/soccer', 'sport'], ['/s/soccer/savannah-premier-league', 'competition'],
    ['/jackpots', 'jackpots'], ['/crash', 'crash'], ['/casino', 'casino'], ['/promotions', 'promotions'],
    ['/promotions/crash-rocket', 'promo'], ['/results', 'results'], ['/legal/terms', 'legal'], ['/search?q=Rangers', 'search'],
    ['/login', 'login'], ['/register', 'register'], ['/forgot-password', 'forgot'], ['/no-such-page', '404'],
  ] as const;
  for (const [path, name] of routes) {
    await page.goto(path);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('main .skeleton')).toHaveCount(0, { timeout: 10_000 });
    await noHorizontalScroll(page);
    if (['home', 'sports', 'live', 'centre', 'league', 'team', 'stats', 'compare', 'crash', 'sport'].includes(name)) await shot(page, name);
  }
  await page.goto('/mybets');
  await expect(page).toHaveURL(/\/login\?redirect=/);
  expect(errors).toEqual([]);
});

test('match detail lists all markets and odds update the betslip', async ({ page }) => {
  await page.goto('/s/soccer');
  await page.getByRole('tab', { name: 'Upcoming' }).click();
  const firstRow = page.locator('article.row').first();
  await firstRow.locator('.more').click();
  await expect(page.locator('.market')).toHaveCount(4);
  await page.locator('.market').first().locator('button.odds:not([disabled])').first().click();
  await page.locator('.market').nth(2).locator('button.odds:not([disabled])').first().click(); // same match: replaces
  if (isMobile()) {
    await expect(page.locator('.fab .count')).toHaveText('1');
  } else {
    await expect(page.locator('aside.slip-col .item')).toHaveCount(1);
    await expect(page.locator('aside.slip-col .item .pick')).toContainText('Over');
  }
  await shot(page, 'match');
});

test('full journey: register, deposit via M-Pesa simulator, bet, view bet, cash out', async ({ page }) => {
  const errors = trackErrors(page);
  const phone = `07${String(Date.now()).slice(-8)}`;

  await page.goto('/register');
  await page.fill('#phone', phone);
  await page.fill('#password', 'demo-password-1');
  await page.fill('#confirm', 'demo-password-1');
  await page.getByLabel('I am 18 years or older').check();
  await page.locator('label.check', { hasText: 'I accept' }).locator('input').check();
  await page.getByRole('button', { name: 'Register' }).click();
  const code = (await page.locator('.alert-warn strong.num').textContent())!.trim();
  await page.fill('#otp', code);
  await page.getByRole('button', { name: 'Verify' }).click();

  await expect(page).toHaveURL(/\/account\/deposit/, { timeout: 20_000 });
  await page.getByRole('button', { name: '1,000' }).click();
  await page.getByRole('button', { name: /Deposit KES/ }).click();
  await expect(page.getByText('M-Pesa simulator')).toBeVisible();
  await shot(page, 'deposit-pending');
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await expect(page.getByText('Deposit successful')).toBeVisible();
  await expect(page.locator('.topbar .bal')).toContainText('1,000.00');

  // "Starting soon" (default tab) lists upcoming fixtures: stable odds, unlike live matches near full time.
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Starting soon' })).toHaveAttribute('aria-selected', 'true');
  const rows = page.locator('article.row');
  await rows.first().waitFor();
  await rows.nth(0).locator('button.odds:not([disabled])').first().click();
  await rows.nth(1).locator('button.odds:not([disabled])').first().click();

  const slip = isMobile() ? page.locator('[role="dialog"]') : page.locator('aside.slip-col');
  if (isMobile()) await page.locator('.fab').click();
  await expect(slip.locator('.item')).toHaveCount(2);
  await slip.locator('#stake').fill('200');
  await slip.getByLabel('Accept any odds changes').check();
  await shot(page, 'betslip');
  await slip.getByRole('button', { name: /Place bet/ }).click();
  await expect(slip.getByText('Bet placed')).toBeVisible();
  await expect(page.locator('.topbar .bal')).toContainText('800.00');
  // Share the placed bet: one code that loads the same selections for anyone.
  await slip.getByRole('button', { name: 'Get share code' }).click();
  const shareCode = (await slip.locator('.share .code').textContent())!.trim();
  expect(shareCode).toMatch(/^[A-Z2-9]{7}$/);
  const friend = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin });
  const fp = await friend.newPage();
  await fp.goto(`/share/${shareCode}`);
  await expect(fp.getByText('Loaded 2 shared selections')).toBeVisible();
  await friend.close();
  await slip.getByRole('button', { name: 'View my bets' }).click();

  await expect(page).toHaveURL(/\/mybets/);
  await page.locator('a.bet').first().click();
  await expect(page.locator('.sel')).toHaveCount(2);
  await shot(page, 'bet-detail');

  const cash = page.getByRole('button', { name: 'Cash out' });
  if (await cash.isVisible()) {
    await cash.click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.locator('.status-pill')).toHaveText('Cashed out');
  }

  await page.goto('/account/transactions');
  await expect(page.locator('main').getByText(/M-Pesa deposit/).first()).toBeVisible();
  await expect(page.getByText(/Bet #\d+ stake/)).toBeVisible();

  // Player dashboard reflects the activity.
  await page.goto('/account');
  await expect(page.locator('.stat').first()).toContainText('KES 200');
  await expect(page.locator('figure.chart svg')).toBeVisible();
  await page.getByRole('button', { name: 'Table' }).click();
  await expect(page.locator('figure.chart table')).toBeVisible();
  await page.getByRole('button', { name: 'Chart' }).click();
  await noHorizontalScroll(page);
  await shot(page, 'dashboard');

  // Non-admins cannot reach the back office.
  await page.goto('/admin');
  await expect(page.getByText("We couldn't find that page.")).toBeVisible();
  expect(errors).toEqual([]);
});

test('admin console: overview, users, matches', async ({ page }) => {
  // ADMIN_PHONES in playwright.config.ts promotes this number on verification.
  const errors = trackErrors(page);
  const phone = isMobile() ? '0799000002' : '0799000001';
  await page.goto('/register');
  await page.fill('#phone', phone);
  await page.fill('#password', 'admin-password-1');
  await page.fill('#confirm', 'admin-password-1');
  await page.getByLabel('I am 18 years or older').check();
  await page.locator('label.check', { hasText: 'I accept' }).locator('input').check();
  await page.getByRole('button', { name: 'Register' }).click();
  const exists = page.getByText('already exists');
  await expect(page.locator('#otp').or(exists)).toBeVisible();
  if (await exists.isVisible()) {
    await page.goto('/login');
    await page.fill('#phone', phone);
    await page.fill('#password', 'admin-password-1');
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/$/);
  } else {
    await page.fill('#otp', (await page.locator('.alert-warn strong.num').textContent())!.trim());
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page).toHaveURL(/\/account\/deposit/, { timeout: 20_000 });
  }

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'EchoStake Control' })).toBeVisible();
  // The admin area is locked until two-step login is on; set it up like an authenticator app would.
  const totpSecret = await unlockAdmin(page, () => shot(page, 'admin-2fa-setup'));
  await expect(page.locator('.kpis .stat')).toHaveCount(8);
  await expect(page.locator('figure.chart')).toHaveCount(3);
  await shot(page, 'admin-overview');

  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Users' }).click();
  await expect(page).toHaveURL(/\/admin\/users$/);
  await expect(page.locator('tbody tr').first()).toBeVisible();
  await page.locator('tbody tr').first().click();
  await expect(page).toHaveURL(/\/admin\/users\/\d+/);
  await expect(page.getByRole('heading', { name: 'Actions' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Fixtures' }).click();
  await page.getByRole('tab', { name: 'Upcoming' }).click();
  // Use a later fixture so it can't kick off mid-test, and filter the list to its
  // home team so newly scheduled fixtures can't push it onto another page.
  const target = page.locator('tbody tr').nth(15);
  const href = await target.locator('td a').first().getAttribute('href');
  const home = (await target.locator('td a strong').textContent())!.split(' v ')[0]!;
  await page.getByRole('textbox', { name: 'Search fixtures' }).fill(home);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const row = page.locator(`tbody tr:has(a[href="${href}"])`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Suspend' }).click();
  await expect(row.getByRole('button', { name: 'Resume' })).toBeVisible();
  await expect(row.getByText('Paused')).toBeVisible();
  await row.getByRole('button', { name: 'Resume' }).click();
  await expect(row.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await shot(page, 'admin-matches');

  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Finance' }).click();
  await expect(page.getByRole('heading', { name: 'Revenue by product' })).toBeVisible();
  await expect(page.locator('.fin .kpis .stat')).toHaveCount(8);
  await expect(page.locator('figure.chart')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Money check' })).toBeVisible();
  await expect(page.getByText(/simulated: no real account/)).toBeVisible();
  await noHorizontalScroll(page);
  await shot(page, 'admin-finance');

  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Backups' }).click();
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.getByText(/Backup saved: echostake-/)).toBeVisible();
  await expect(page.locator('tbody tr').first()).toBeVisible();
  await shot(page, 'admin-backups');

  // Send M-Pesa to a number (simulated here): password and authenticator code each time.
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Payments' }).click();
  await page.fill('#sm-phone', '0722000111');
  await page.fill('#sm-amt', '150');
  await page.fill('#sm-why', 'Test refund');
  await page.fill('#sm-pw', 'admin-password-1');
  await page.fill('#sm-code', totpCode(totpSecret, stepAt(Date.now()) + 1));
  await page.getByRole('button', { name: /^Send KES 150/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText(/KES 150 is being sent to 0722000111/)).toBeVisible();
  await expect(page.locator('.sm tbody tr').first()).toContainText('Sent', { timeout: 15_000 });
  await shot(page, 'admin-send-mpesa');

  // Plan B: paste an M-PESA SMS from an unknown payer; it waits to be assigned.
  const code = `QE2E${Date.now().toString(36).toUpperCase().slice(-6)}`;
  const eat = new Date(Date.now() + 3 * 3600_000); // M-PESA dates are Nairobi time
  const when = `${eat.getUTCDate()}/${eat.getUTCMonth() + 1}/${String(eat.getUTCFullYear()).slice(2)} at ${eat.getUTCHours() % 12 || 12}:${String(eat.getUTCMinutes()).padStart(2, '0')} ${eat.getUTCHours() < 12 ? 'AM' : 'PM'}`;
  await page.fill('#sms-text', `${code} Confirmed. Ksh120.00 received from 254799123456 TEST PAYER on ${when}. New M-PESA balance is Ksh5,000.00.`);
  await page.getByRole('button', { name: 'Read & credit' }).click();
  await expect(page.getByText('No player matched: waiting under Payments to be assigned')).toBeVisible();
  await expect(page.locator('.um', { hasText: code })).toContainText('SMS');
  await expect(page.locator('.sms tbody tr').first()).toContainText('To assign');
  await noHorizontalScroll(page);
  await shot(page, 'admin-sms-deposits');

  // Back-office upgrades: team & roles, risk, support inbox, campaigns.
  const nav = page.getByRole('navigation', { name: 'Admin sections' });
  await expect(page.locator('.bar .status-pill')).toHaveText('CEO');
  await nav.getByRole('link', { name: 'Team' }).click();
  await expect(page.getByRole('heading', { name: 'Admin team' })).toBeVisible();
  const me = page.locator('tbody tr', { hasText: '(you)' });
  await expect(me).toBeVisible();
  await me.getByRole('button', { name: 'Logins' }).click();
  await expect(page.locator('.logins li').first()).toContainText('Logged in');
  await noHorizontalScroll(page);
  await shot(page, 'admin-team');
  await nav.getByRole('link', { name: 'Risk' }).click();
  await expect(page.getByRole('heading', { name: /Big bets/ })).toBeVisible();
  await noHorizontalScroll(page);
  await shot(page, 'admin-risk');
  await nav.getByRole('link', { name: 'Support' }).click();
  await expect(page.getByRole('button', { name: /Waiting for us/ })).toBeVisible();
  await noHorizontalScroll(page);
  await nav.getByRole('link', { name: 'Campaigns' }).click();
  await expect(page.getByRole('heading', { name: 'Free bets to a group' })).toBeVisible();
  await expect(page.getByText(/players · most it can cost/)).toBeVisible();
  await noHorizontalScroll(page);
  await shot(page, 'admin-campaigns');

  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByText('match suspended').first()).toBeVisible();
  // A 409 is expected when this test re-runs against an already-registered admin number.
  expect(errors.filter((e) => !e.includes('409'))).toEqual([]);
});

test('jackpot auto pick requires login then places entry', async ({ page }) => {
  await page.goto('/jackpots');
  await page.getByRole('button', { name: 'Auto pick' }).click();
  await expect(page.locator('.opt.on')).toHaveCount(12);
  await page.getByRole('button', { name: 'Log in to play' }).click();
  await expect(page).toHaveURL(/\/login\?redirect=(%2F|\/)jackpots/);
});

test('crash game runs rounds', async ({ page }) => {
  await page.goto('/crash');
  await expect(page.locator('.overlay .big')).toBeVisible();
  await expect(page.locator('.overlay')).toContainText(/x|s/);
  await page.waitForTimeout(1500);
  await shot(page, 'crash-live');
});

test('crash: two bets, auto cash-out, my bets and the fairness check', async ({ page }) => {
  test.setTimeout(150_000);
  const errors = trackErrors(page);
  const phone = `07${String(Date.now()).slice(-8)}`;
  await page.goto('/register');
  await page.fill('#phone', phone);
  await page.fill('#password', 'demo-password-1');
  await page.fill('#confirm', 'demo-password-1');
  await page.getByLabel('I am 18 years or older').check();
  await page.locator('label.check', { hasText: 'I accept' }).locator('input').check();
  await page.getByRole('button', { name: 'Register' }).click();
  await page.fill('#otp', (await page.locator('.alert-warn strong.num').textContent())!.trim());
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/account\/deposit/, { timeout: 20_000 });
  await page.getByRole('button', { name: '1,000' }).click();
  await page.getByRole('button', { name: /Deposit KES/ }).click();
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await expect(page.getByText('Deposit successful')).toBeVisible();

  await page.goto('/crash');
  const bet1 = page.locator('section[aria-label="Bet 1"]');
  const bet2 = page.locator('section[aria-label="Bet 2"]');
  await expect(bet1).toBeVisible();
  if (!(await bet2.isVisible())) await page.getByRole('button', { name: 'Add a second bet' }).click();

  await bet1.getByRole('button', { name: '50', exact: true }).click();
  await bet2.getByRole('button', { name: '100', exact: true }).click();
  await bet2.getByText('Auto cash-out').click();
  await bet2.getByLabel('Bet 2 auto cash-out multiplier').fill('1.01');
  // Bets placed mid-flight are queued for the next round automatically.
  await bet1.locator('button.go').click();
  await bet2.locator('button.go').click();
  await expect(bet1.locator('button.go')).toHaveText(/Cancel|Cash out/, { timeout: 30_000 });
  await expect(bet2.locator('button.go')).toHaveText(/Cancel|Cash out/, { timeout: 30_000 });
  await shot(page, 'crash-two-bets');

  // Bet 1: cash out by hand if the round lets us; bet 2 cashes itself at 1.01x.
  await bet1.getByRole('button', { name: /Cash out/ }).click({ timeout: 30_000 }).catch(() => {});
  await expect(bet1.locator('.res')).toHaveText(/Won|Lost/, { timeout: 60_000 });
  await expect(bet2.locator('.res')).toHaveText(/Won KES [\d.,]+ at 1\.01x|Lost/, { timeout: 60_000 });
  await shot(page, 'crash-settled');

  await page.getByRole('tab', { name: 'My bets' }).click();
  await expect(page.locator('.side .tr.link')).toHaveCount(2, { timeout: 15_000 });

  // Fairness: recompute the latest round in the browser.
  await page.locator('.history .hchip').first().click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Matches published hash')).toBeVisible();
  await expect(sheet.getByText('Matches the round')).toBeVisible();
  await shot(page, 'crash-fairness');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await noHorizontalScroll(page);
  // 409s are expected game outcomes here (bet just missed the window, or cash-out after the crash).
  expect(errors.filter((e) => !/status of 409/.test(e))).toEqual([]);
});

test('theme toggle and mobile menu', async ({ page }) => {
  await page.goto('/');
  if (isMobile()) {
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Light' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.keyboard.press('Escape');
  } else {
    // The rail button goes dark → light → auto.
    await page.getByRole('button', { name: 'Theme: Dark. Tap to change.' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  }
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await shot(page, 'home-light');
});
