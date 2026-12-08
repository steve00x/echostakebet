import { expect, test, type Page } from '@playwright/test';

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `e2e/screenshots/${test.info().project.name}-${name}.png`, fullPage: false });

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

test('ludo: start a game against the computer, roll, move and resign', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await registerAndDeposit(page, '500');
  await page.goto('/ludo');
  await expect(page.getByRole('heading', { name: /Ludo/ })).toBeVisible();
  await expect(page.locator('.board .cell')).toHaveCount(52 + 24);
  await shot(page, 'ludo-setup');
  await page.getByRole('button', { name: 'Start game' }).click();
  await expect(page.locator('.board .token')).toHaveCount(8);

  // Play a few turns: roll when allowed, move a glowing token when asked.
  const roll = page.getByRole('button', { name: 'Roll the dice' });
  for (let i = 0; i < 12; i++) {
    const movable = page.locator('.token.movable');
    await expect(roll.or(movable.first())).toBeVisible({ timeout: 20_000 });
    if (await movable.count()) await movable.first().click({ force: true }); // it pulses, so it never "holds still"
    else if (await roll.isEnabled()) await roll.click();
    else await page.waitForTimeout(500); // the computer's turn is still being shown
    if (await page.getByText(/You won!|You lost/).count()) break;
  }
  await shot(page, 'ludo-play');

  if (!(await page.getByText(/You won!|You lost/).count())) {
    await expect(page.getByRole('button', { name: 'Resign' })).toBeEnabled({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Resign' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
  }
  await expect(page.getByText(/You won!|You lost/)).toBeVisible({ timeout: 20_000 });
  await page.getByText('Check this game').click();
  await expect(page.locator('.rules code').first()).toBeVisible();
  await shot(page, 'ludo-end');
  expect(errors).toEqual([]);
});
