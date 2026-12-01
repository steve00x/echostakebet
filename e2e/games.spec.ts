import { expect, test, type Page } from '@playwright/test';

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `e2e/screenshots/${test.info().project.name}-${name}.png`, fullPage: false });
const isMobile = () => test.info().project.name === 'mobile';

async function registerAndDeposit(page: Page, amount: string) {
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
  await page.locator('#amt').fill(amount);
  await page.getByRole('button', { name: /Deposit KES/ }).click();
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await expect(page.getByText('Deposit successful')).toBeVisible();
}

async function noHorizontalScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
}

test('virtual football: pick, place a bet, see it in My bets', async ({ page }) => {
  test.setTimeout(120_000);
  await registerAndDeposit(page, '500');
  await page.goto('/virtuals');
  await expect(page.getByRole('heading', { name: /Virtual football/ })).toBeVisible();
  const rows = page.locator('article.mrow');
  await expect(rows).toHaveCount(8);
  await rows.nth(0).locator('button.odds').first().click();
  await rows.nth(1).locator('button.odds').nth(3).click();
  if (isMobile()) await page.locator('.slip-head').click();
  const slip = page.locator('aside.slip');
  await expect(slip.locator('.pick')).toHaveCount(2);
  await noHorizontalScroll(page);
  await shot(page, 'virtuals');
  await slip.getByRole('button', { name: /Place bet KES 50/ }).click();
  await expect(page.getByText(/Virtual bet #\d+ placed/)).toBeVisible();
  await page.getByRole('tab', { name: 'My bets' }).click();
  await expect(page.locator('article.mybet').first()).toContainText('Open');
  await page.getByRole('tab', { name: 'Live' }).click();
  await shot(page, 'virtuals-live');
});

test('casino: roll dice, play mines, and verify a game after changing seeds', async ({ page }) => {
  test.setTimeout(120_000);
  await registerAndDeposit(page, '500');
  await page.goto('/casino');
  await expect(page.getByRole('heading', { name: /Casino/ })).toBeVisible();
  // Two real dice.
  await page.getByRole('radio', { name: /Doubles/ }).click();
  await page.getByRole('button', { name: 'Roll the dice' }).click();
  await expect(page.locator('.result')).toHaveText(/You won KES|No win this time/, { timeout: 10_000 });
  await expect(page.getByRole('img', { name: /Die showing [1-6]/ })).toHaveCount(2);
  await noHorizontalScroll(page);
  await shot(page, 'casino-dice');

  // Number Roll (0-100).
  await page.getByRole('tab', { name: 'Number Roll' }).click();
  await page.getByRole('button', { name: 'Roll', exact: true }).click();
  await expect(page.locator('.result')).toHaveText(/You won KES|No win this time/);
  await shot(page, 'casino-roll');

  await page.getByRole('tab', { name: 'Mines' }).click();
  await page.getByRole('button', { name: 'Start game' }).click();
  await page.getByRole('button', { name: 'Tile 13' }).click();
  // Either a gem (cash out is offered) or a mine (game over).
  const cash = page.getByRole('button', { name: 'Cash out', exact: true });
  await expect(cash.or(page.getByText('Boom! That was a mine.'))).toBeVisible();
  if (await cash.isVisible()) await cash.click(); // no wait: after a mine there is no Cash out button
  await expect(page.locator('.result')).toBeVisible();
  await shot(page, 'casino-mines');

  await page.getByRole('button', { name: 'Fairness' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Change seeds' }).click();
  await expect(sheet.getByText('Previous server seed revealed:')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Verify' }).first()).toBeVisible();
  await sheet.getByRole('button', { name: 'Verify' }).first().click();
  await expect(sheet.getByText(/Verified ·/).first()).toBeVisible();
});

test('crash tournament tab and account statement download', async ({ page }) => {
  test.setTimeout(120_000);
  await registerAndDeposit(page, '200');
  await page.goto('/crash');
  await page.getByRole('tab', { name: 'Tournament' }).click();
  await expect(page.getByText('Weekly tournament')).toBeVisible();
  await expect(page.getByText(/Cash out a bet of KES 20 or more to join/)).toBeVisible();

  await page.goto('/account/transactions');
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF' }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toMatch(/^echostake-statement-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.pdf$/);
  await shot(page, 'statement');
});
