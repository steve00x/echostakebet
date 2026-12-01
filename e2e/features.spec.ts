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

test('welcome free bet, free bet on the betslip, bonuses and referral pages', async ({ page }) => {
  test.setTimeout(120_000);
  await registerAndDeposit(page, '150');

  await page.goto('/account/bonuses');
  await expect(page.locator('.ticket')).toHaveCount(1);
  await expect(page.locator('.ticket')).toContainText('KES 150');
  await shot(page, 'bonuses');

  // Use it on an upcoming match priced at or above the free bet minimum (1.50).
  const list = await (await page.request.get('/api/v1/matches?tab=upcoming&sport=soccer')).json();
  type O = { id: number; odds: number; status: string };
  const target = (list.matches as { id: number; mainMarket: { outcomes: O[] } | null }[])
    .map((m) => ({ id: m.id, o: m.mainMarket?.outcomes.find((x) => x.status === 'active' && x.odds >= 1.6 && x.odds <= 8) }))
    .find((m) => m.o)!;
  await page.goto(`/m/${target.id}`);
  await page.getByRole('button', { name: new RegExp(`odds ${target.o!.odds.toFixed(2)}`) }).first().click();
  const slip = test.info().project.name === 'mobile' ? page.getByRole('dialog') : page.locator('aside.slip-col');
  if (test.info().project.name === 'mobile') await page.locator('.fab').click();
  await slip.locator('#fb-pick').selectOption({ index: 1 });
  await expect(slip.getByRole('button', { name: /Place free bet KES 150/ })).toBeVisible();
  await slip.getByLabel('Accept any odds changes').check();
  await slip.getByRole('button', { name: /Place free bet/ }).click();
  await expect(slip.getByText('Bet placed')).toBeVisible();
  await expect(page.locator('.topbar .bal')).toContainText('150.00'); // wallet untouched

  await page.goto('/account/referrals');
  await expect(page.locator('.linkbox code')).toContainText('/register?ref=');
  await expect(page.getByRole('link', { name: 'Share on WhatsApp' })).toHaveAttribute('href', /wa\.me/);
  await shot(page, 'referrals');

  await page.goto('/account/alerts');
  await expect(page.getByText('Bet results & wallet')).toBeVisible();
});

test('bet builder prices same-match selections and places the bet', async ({ page }) => {
  test.setTimeout(120_000);
  await registerAndDeposit(page, '500');
  await page.goto('/s/soccer');
  await page.getByRole('tab', { name: 'Upcoming' }).click();
  await page.locator('article.row').first().locator('.more').click();
  await page.getByLabel('Bet builder').check();
  // Home win + over 2.5 goals: related, but neither guarantees the other.
  await page.locator('section.market', { hasText: '1X2' }).locator('button.odds:not([disabled])').first().click();
  await page.locator('section.market', { hasText: /Total Goals 2.5/ }).locator('button.odds:not([disabled])').first().click();
  const bar = page.locator('section.bb');
  await expect(bar.locator('.legs li')).toHaveCount(2);
  await expect(bar.locator('.big')).toHaveText(/^\d+\.\d\d$/, { timeout: 10_000 });
  await shot(page, 'builder');
  await bar.getByRole('button', { name: /Place bet builder/ }).click();
  await expect(page.getByText(/Bet builder #\d+ placed/)).toBeVisible();
  await page.goto('/mybets');
  await page.locator('a.bet').first().click();
  await expect(page.locator('.tag', { hasText: 'Bet builder' })).toBeVisible();
});

test('switching to Kiswahili translates the site and is remembered', async ({ page }) => {
  await page.goto('/');
  if (test.info().project.name === 'mobile') {
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Kiswahili' }).click();
    await page.keyboard.press('Escape');
  } else {
    await page.locator('.lang-top').getByRole('button', { name: 'SW' }).click();
  }
  await expect(page.locator('html')).toHaveAttribute('lang', 'sw');
  await expect(page.locator(test.info().project.name === 'mobile' ? 'nav.bottom' : 'nav.rail')).toContainText('Michezo');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'sw');
  await page.goto('/help');
  await expect(page.getByRole('heading', { name: 'Msaada na Maswali' })).toBeVisible();
  await shot(page, 'kiswahili-help');
  await page.goto('/');
  await shot(page, 'kiswahili-home');
});

test('help assistant answers questions and uses the player account', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open help chat' }).click();
  const chat = page.getByRole('dialog', { name: 'Help chat' });
  await expect(chat).toContainText('EchoStake assistant');
  await chat.getByRole('textbox').fill('How do I deposit?');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect(chat.locator('.msg.bot').last()).toContainText('M-Pesa prompt');
  await shot(page, 'assistant-guest');
  await chat.getByRole('button', { name: 'Close help chat' }).click();

  await registerAndDeposit(page, '200');
  await page.getByRole('button', { name: 'Open help chat' }).click();
  await chat.getByRole('button', { name: 'My deposit failed' }).click();
  await expect(chat.locator('.msg.bot').last()).toContainText('went through');
  await chat.getByRole('textbox').fill('what is my balance');
  await chat.getByRole('textbox').press('Enter');
  await expect(chat.locator('.msg.bot').last()).toContainText('Your wallet balance is KES 200');
  await shot(page, 'assistant-account');
});
