import { expect, test, type Page } from '@playwright/test';

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `e2e/screenshots/${test.info().project.name}-${name}.png`, fullPage });
async function noHorizontalScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, 'page should not scroll horizontally').toBeLessThanOrEqual(1);
}

test('home: Paybill bar, shortcuts, games row, league chips and "+N more"', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');

  // 2. Paybill bar (MPESA_C2B_SHORTCODE is set for the test server).
  const bar = page.getByRole('region', { name: 'Deposit' });
  await expect(bar).toContainText('Paybill 600987');
  await expect(bar).toContainText('your phone number');

  // 3. Shortcuts.
  const qn = page.getByRole('navigation', { name: 'Shortcuts' });
  await expect(qn.getByRole('link')).toHaveCount(10);
  await expect(qn.getByRole('link', { name: /Ludo/ })).toContainText('NEW');

  // 6. Games row with category tabs and counts.
  await expect(page.getByRole('tab', { name: /Originals 6/ })).toBeVisible();
  await page.getByRole('tab', { name: /Originals/ }).click();
  await expect(page.locator('.hg .tile')).toHaveCount(6);

  // 4. League chips filter the match list and change the heading.
  const chips = page.getByRole('group', { name: 'Leagues' }).getByRole('button');
  await expect(chips.nth(1)).toBeVisible();
  const name = (await chips.nth(1).textContent())!.replace(/\d+\s*$/, '').trim();
  await chips.nth(1).click();
  await expect(page.getByRole('heading', { name: `${name} games` })).toBeVisible();

  // 5. "+N more" selections on match rows.
  await expect(page.locator('article.row .more').first()).toContainText(/\+\d+\s*more/);
  await noHorizontalScroll(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'home-upgrades', true);
  expect(errors).toEqual([]);
});

test('Paybill deposit page shows the steps with the account number', async ({ page }) => {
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
  await expect(page.getByRole('heading', { name: 'Or pay from the M-Pesa menu' })).toBeVisible();
  await expect(page.locator('.paybill .steps')).toContainText('600987');
  await expect(page.locator('.paybill .steps')).toContainText(phone);
  await expect(page.getByRole('region', { name: 'Deposit' })).toContainText(phone);
  await shot(page, 'deposit-paybill');
});
