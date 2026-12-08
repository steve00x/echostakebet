import { expect, test, type Page } from '@playwright/test';
import { unlockAdmin } from './twostep';

const isMobile = () => test.info().project.name !== 'desktop';

async function signUp(page: Page, phone: string, password: string) {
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

test('admin: Kenyan league fixture gets a kick-off time, players see it priced, is voided; the real table is typed in', async ({ page }) => {
  test.skip(isMobile(), 'Back-office flows are covered on desktop');
  test.setTimeout(180_000);
  // Its own admin: another test turns on two-step login for 0799000003.
  await signUp(page, '0799000004', 'admin-password-1');
  await page.goto('/admin');
  await unlockAdmin(page);
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link', { name: 'Kenyan leagues' }).click();
  await expect(page.getByRole('heading', { name: 'Kenya Premier League' })).toBeVisible();
  await expect(page.locator('.rt')).toHaveCount(18);
  await page.screenshot({ path: 'e2e/screenshots/desktop-admin-kenyan-leagues.png', fullPage: true });

  // Add a fixture three days ahead (Kenya date), at a random hour so reruns don't clash.
  const date = new Date(Date.now() + 3 * 86_400_000 + 3 * 3600_000).toISOString().slice(0, 10);
  const hour = String(9 + Math.floor(Math.random() * 12)).padStart(2, '0');
  const pairs = [['Tusker', 'Bandari'], ['Shabana', 'Posta Rangers'], ['Ulinzi Stars', '3K FC'], ['Mara Sugar', 'Migori Youth']];
  const [home, away] = pairs[Math.floor(Math.random() * pairs.length)]!;
  const add = page.locator('section', { has: page.getByRole('heading', { name: 'Add a fixture' }) });
  await add.getByLabel('Home club').selectOption(home!);
  await add.getByLabel('Away club').selectOption(away!);
  await add.getByLabel('Date').fill(date);
  await add.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('Fixture added')).toBeVisible();

  // Set its kick-off time: it opens for betting.
  const row = page.locator('.row', { hasText: `${home} v ${away}` }).filter({ has: page.getByRole('button', { name: 'Open betting' }) }).last();
  await row.getByLabel('Kick-off (Kenya time)').fill(`${hour}:30`);
  await row.getByRole('button', { name: 'Open betting' }).click();
  await expect(page.getByText(`${home} v ${away} is open for betting`)).toBeVisible();

  // Players see it in the league, priced from the ratings.
  await page.goto('/s/soccer/kenya-premier-league');
  const card = page.locator('article.row', { hasText: home! }).filter({ hasText: away! }).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.markets button').first()).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/desktop-kenya-premier-league.png' });

  // Called off: void it (stakes refunded).
  await page.goto('/admin/local-leagues');
  const open = page.locator('section', { has: page.getByRole('heading', { name: 'Open for betting and in play' }) });
  // Set this match's odds by hand: the home side becomes the outsider.
  const mrow = open.locator('.row', { hasText: `${home} v ${away}` }).first();
  await mrow.getByLabel(`${home} win odds`).fill('4.50');
  await mrow.getByLabel('Draw odds').fill('3.40');
  await mrow.getByLabel(`${away} win odds`).fill('1.80');
  await mrow.getByRole('button', { name: 'Save odds' }).click();
  await expect(page.getByText(`${home} v ${away}: odds updated`)).toBeVisible();
  await expect(mrow.getByText('odds set by hand')).toBeVisible();
  await expect(mrow.getByRole('button', { name: 'Use ratings' })).toBeVisible();
  // The boxes now show the prices players see: close to what was typed (our margin replaces the typed one).
  await expect.poll(async () => Number(await mrow.getByLabel(`${away} win odds`).inputValue())).toBeLessThan(2.1);
  expect(Number(await mrow.getByLabel(`${home} win odds`).inputValue())).toBeGreaterThan(3.8);
  await page.screenshot({ path: 'e2e/screenshots/desktop-admin-kenyan-odds.png' });
  await open.locator('.row', { hasText: `${home} v ${away}` }).first().getByRole('button', { name: 'Void (called off)' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText('Match voided, stakes refunded')).toBeVisible();

  // The real league table typed in once; players see it on the league page.
  await page.goto('/admin/local-leagues');
  const tbl = page.locator('details.tbl');
  await expect(tbl.getByRole('heading', { name: /League table/ })).toBeVisible();
  const cell = (team: string, k: string) => tbl.getByLabel(`${team} ${k}`, { exact: true });
  // A typo (wins and losses don't match) is refused.
  await cell('Gor Mahia', 'won').fill('3');
  await cell('Gor Mahia', 'gf').fill('5');
  await cell('Gor Mahia', 'ga').fill('1');
  await cell('Tusker', 'lost').fill('2');
  await cell('Tusker', 'gf').fill('1');
  await cell('Tusker', 'ga').fill('5');
  await tbl.getByRole('button', { name: 'Save table' }).click();
  await expect(page.getByText(/Wins \(3\) and losses \(2\) should be equal/)).toBeVisible();
  // Fixed: Gor Mahia 3 wins, Tusker 2 losses and KCB 1 loss.
  await cell('KCB', 'lost').fill('1');
  await cell('Tusker', 'ga').fill('4');
  await cell('KCB', 'ga').fill('1');
  await tbl.getByRole('button', { name: 'Save table' }).click();
  await expect(page.getByText('League table saved')).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/desktop-admin-kenyan-table.png', fullPage: true });

  // Players: Gor Mahia top on 9 points, and the note says where the table comes from.
  await page.goto('/centre/league/kenya-premier-league');
  await expect(page.getByText(/The league table as it stood on/)).toBeVisible();
  const first = page.locator('table tbody tr').first();
  await expect(first).toContainText('Gor Mahia');
  await expect(first).toContainText('9');
  await page.screenshot({ path: 'e2e/screenshots/desktop-kenyan-table.png' });
});
