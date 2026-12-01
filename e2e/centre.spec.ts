import { expect, test, type Page } from '@playwright/test';
import { unlockAdmin } from './twostep';

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `e2e/screenshots/${test.info().project.name}-${name}.png`, fullPage: false });
const isMobile = () => test.info().project.name === 'mobile';

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource.*(401|404|409)/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

async function signUp(page: Page, phone: string, password = 'centre-password-1') {
  await page.goto('/register');
  await page.fill('#phone', phone);
  await page.fill('#password', password);
  await page.fill('#confirm', password);
  await page.getByLabel('I am 18 years or older').check();
  await page.locator('label.check', { hasText: 'I accept' }).locator('input').check();
  await page.getByRole('button', { name: 'Register' }).click();
  const exists = page.getByText('already exists');
  await expect(page.locator('#otp').or(exists)).toBeVisible();
  if (await exists.isVisible()) {
    await page.goto('/login');
    await page.fill('#phone', phone);
    await page.fill('#password', password);
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/$/);
  } else {
    await page.fill('#otp', (await page.locator('.alert-warn strong.num').textContent())!.trim());
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page).toHaveURL(/\/account\/deposit/, { timeout: 20_000 });
  }
}

test('sports centre: scores → league table → team → player → compare', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/centre');
  await expect(page.getByRole('heading', { name: 'Scores & fixtures' })).toBeVisible();
  await page.getByRole('tab', { name: /Fixtures & results/ }).click();
  await expect(page.getByRole('tablist', { name: 'Choose a day' })).toBeVisible();
  await page.getByRole('tab', { name: /Yesterday/ }).click();
  await page.getByRole('tab', { name: 'Results', exact: true }).click();
  await expect(page.locator('a.sr').first()).toBeVisible();
  await shot(page, 'centre-day');

  await page.goto('/centre/league/savannah-premier-league');
  const rows = page.locator('table.standings tbody tr');
  await expect(rows).toHaveCount(12);
  await page.getByRole('tab', { name: 'Top scorers' }).click();
  await expect(page.locator('tbody tr').first()).toBeVisible();
  await page.getByRole('tab', { name: 'League stats' }).click();
  await expect(page.getByText('Goals per match')).toBeVisible();
  await page.getByRole('tab', { name: 'Table' }).click();

  await page.locator('table.standings tbody tr').first().locator('td.team a').click();
  await expect(page).toHaveURL(/\/centre\/team\//);
  await expect(page.locator('.form .pill').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Squad & players' }).click();
  await expect(page.getByRole('heading', { name: 'Forwards' })).toBeVisible();
  await shot(page, 'team');
  await page.locator('a.pl').first().click();
  await expect(page).toHaveURL(/\/centre\/player\/\d+/);
  await expect(page.getByText('Appearances')).toBeVisible();

  await page.goto('/centre/compare?a=kilima-united&b=mara-lions');
  await expect(page.getByRole('heading', { name: 'Season comparison' })).toBeVisible();
  await expect(page.getByText('Head to head')).toBeVisible();

  await page.goto('/centre/stats');
  await page.getByRole('tab', { name: 'Teams' }).click();
  await page.getByRole('button', { name: 'Poss %' }).click();
  await expect(page.getByRole('button', { name: 'Poss %' })).toHaveClass(/on/);
  expect(errors).toEqual([]);
});

test('match centre tabs: timeline, stats, H2H, line-ups, table', async ({ page }) => {
  await page.goto('/centre/league/savannah-premier-league');
  await page.getByRole('tab', { name: 'Results', exact: true }).click();
  await page.locator('a.sr').first().click();
  await expect(page).toHaveURL(/\/m\/\d+/);
  // Finished football matches open on the timeline.
  await expect(page.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Full-time')).toBeVisible();
  await shot(page, 'match-timeline');
  await page.getByRole('tab', { name: 'Stats' }).click();
  await expect(page.getByText('Shots on target')).toBeVisible();
  await page.getByRole('tab', { name: 'Form & H2H' }).click();
  await expect(page.getByRole('heading', { name: 'Head to head' })).toBeVisible();
  await page.getByRole('tab', { name: 'Line-ups' }).click();
  await expect(page.getByText('Substitutes').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page.locator('table.standings tr.hl')).toHaveCount(2);
  // Keyboard navigation between tabs.
  await page.getByRole('tab', { name: 'Table' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'Line-ups' })).toHaveAttribute('aria-selected', 'true');

  // The match is now in "recently viewed" on the search page.
  await page.goto('/search');
  await expect(page.getByRole('heading', { name: 'Recently viewed' })).toBeVisible();
});

test('favourites, personalised dashboard and notifications', async ({ page }) => {
  const errors = trackErrors(page);
  await signUp(page, isMobile() ? '0788100002' : '0788100001');

  await page.goto('/centre/team/kilima-united');
  const follow = page.getByRole('button', { name: /Follow Kilima United|Unfollow Kilima United/ });
  if ((await follow.getAttribute('aria-pressed')) !== 'true') await follow.click();
  await expect(page.getByRole('button', { name: 'Unfollow Kilima United' })).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/centre/league/northern-isles-premiership');
  const followLeague = page.getByRole('button', { name: /Follow Northern Isles Premiership|Unfollow/ });
  if ((await followLeague.getAttribute('aria-pressed')) !== 'true') await followLeague.click();

  await page.goto('/account');
  await expect(page.locator('.following .chip', { hasText: 'Kilima United' })).toBeVisible();
  await expect(page.locator('.following .chip', { hasText: 'Northern Isles Premiership' })).toBeVisible();
  await expect(page.locator('.feed a.sr').first()).toBeVisible();
  await shot(page, 'dashboard-personal');

  // Deposit creates a wallet notification, pushed live to the bell.
  await page.goto('/account/deposit');
  await page.getByRole('button', { name: /Deposit KES/ }).click();
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await expect(page.getByText('Deposit successful')).toBeVisible();
  await expect(page.getByRole('button', { name: /Notifications, \d+ unread/ })).toBeVisible();

  await page.goto('/notifications');
  await expect(page.getByText('Deposit received').first()).toBeVisible();
  await page.getByRole('button', { name: 'Mark all read' }).click();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  await shot(page, 'notifications');
  expect(errors).toEqual([]);
});

test('admin: leagues, fixtures, broadcasts and settings', async ({ page }) => {
  test.skip(isMobile(), 'Back-office flows are covered on desktop');
  const errors = trackErrors(page);
  await signUp(page, '0799000003', 'admin-password-1');
  await page.goto('/admin');
  await unlockAdmin(page);
  const nav = page.getByRole('navigation', { name: 'Admin sections' });

  // Create a league.
  await page.goto('/admin/catalog');
  const leagueName = `Coast Cup ${Date.now() % 100000}`;
  await page.getByRole('button', { name: 'New league' }).click();
  await page.fill('#c-cat', 'East Africa');
  await page.fill('#c-name', leagueName);
  await page.fill('#c-teams', 'Dhow FC\nCoral Reef United\nLamu Stars\nMalindi Town');
  await page.getByRole('button', { name: 'Create league' }).click();
  await expect(page.getByRole('link', { name: leagueName })).toBeVisible();
  await shot(page, 'admin-catalog');

  // Schedule a fixture in it.
  await nav.getByRole('link', { name: 'Fixtures' }).click();
  await page.getByRole('button', { name: 'New fixture' }).click();
  await page.locator('#nf-comp').selectOption({ label: `Soccer · ${leagueName}` });
  await page.locator('#nf-home').selectOption('Dhow FC');
  await page.locator('#nf-away').selectOption('Lamu Stars');
  await page.getByRole('button', { name: 'Schedule fixture' }).click();
  await expect(page.getByText('Dhow FC v Lamu Stars scheduled')).toBeVisible();

  // Broadcast a notification.
  await nav.getByRole('link', { name: 'Notifications' }).click();
  await page.fill('#n-title', 'Weekend kick-off');
  await page.fill('#n-body', 'Fresh fixtures and a new jackpot are live.');
  await page.fill('#n-link', '/jackpots');
  await page.getByRole('button', { name: 'Review & send' }).click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.locator('tbody tr', { hasText: 'Weekend kick-off' })).toBeVisible();

  // Publish an announcement banner, then remove it.
  await nav.getByRole('link', { name: 'Settings' }).click();
  await page.fill('#s-ann', 'Scheduled maintenance at 23:00 EAT');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Scheduled maintenance' })).toBeVisible();
  await page.goto('/admin/settings');
  await page.fill('#s-ann', '');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  await shot(page, 'admin-settings');

  await nav.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('heading', { name: 'Top leagues by stake' })).toBeVisible();
  expect(errors).toEqual([]);
});
