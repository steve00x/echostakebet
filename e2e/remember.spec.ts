import { expect, test } from '@playwright/test';

test('log in with "Keep me logged in" and stay logged in after reopening the page', async ({ page }) => {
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
  // Log out, then log back in with the box ticked (the default).
  await page.context().clearCookies();
  await page.goto('/login');
  await expect(page.getByLabel('Keep me logged in')).toBeChecked();
  await page.fill('#phone', phone);
  await page.fill('#password', 'demo-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/$/);
  const cookie = (await page.context().cookies()).find((c) => c.name === 'es_rt')!;
  expect(cookie.expires).toBeGreaterThan(Date.now() / 1000 + 150 * 86400); // lasting cookie
  // A new tab, as after closing and reopening the app: still logged in.
  const again = await page.context().newPage();
  await again.goto('/account');
  await expect(again).toHaveURL(/\/account$/);
  await expect(again.getByText(phone).first()).toBeVisible();
});
