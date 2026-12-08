import { expect, test, type Page } from '@playwright/test';

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `e2e/screenshots/${test.info().project.name}-${name}.png`, fullPage });
const isMobile = () => test.info().project.name === 'mobile';

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource.*(401|404)/.test(m.text())) errors.push(m.text());
  });
  return errors;
}
async function noHorizontalScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, 'page should not scroll horizontally').toBeLessThanOrEqual(1);
}

test('games tab: lobby, switching games, crash stage with artwork and sound switches', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await page.goto('/');
  await expect(page.locator('.teaser.cr')).toBeVisible(); // app has started
  // Games is one tap away from anywhere.
  if (isMobile()) await page.locator('nav.bottom').getByRole('link', { name: 'Games' }).click();
  else await page.locator('nav.rail').getByRole('link', { name: 'Games' }).click();
  await expect(page).toHaveURL(/\/games$/, { timeout: 15_000 }); // first page load after server start can be slow
  await expect(page.getByRole('heading', { name: 'Ride the rocket' })).toBeVisible();
  await expect(page.locator('.tile')).toHaveCount(8); // crash, virtuals, pool, ludo, dice, wheel, mines, jackpots
  await noHorizontalScroll(page);
  await shot(page, 'games-lobby', true);

  // The games strip switches between games.
  const strip = page.getByRole('navigation', { name: 'Games' });
  await strip.getByRole('link', { name: 'Mines' }).click();
  await expect(page).toHaveURL(/\/casino\?game=mines/);
  await expect(page.getByRole('tab', { name: 'Mines' })).toHaveClass(/active/);
  await strip.getByRole('link', { name: 'Virtual football' }).click();
  await expect(page).toHaveURL(/\/virtuals/);
  await strip.getByRole('link', { name: 'Crash' }).click();
  await expect(page).toHaveURL(/\/crash/);

  // Sound and music switches (audio is generated in the browser).
  const sound = page.getByRole('button', { name: /Sound/ }).first();
  await sound.click();
  await expect(sound).toHaveAttribute('aria-pressed', 'true');
  const music = page.getByRole('button', { name: /Music/ }).first();
  await music.click();
  await expect(music).toHaveAttribute('aria-pressed', 'true');

  // Countdown, then flight: the multiplier stays readable over the artwork.
  await expect(page.locator('.stage .count')).toBeVisible({ timeout: 60_000 }); // a flight can run long
  await shot(page, 'crash-countdown');
  await expect(page.locator('.stage .big.running')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const contrast = await page.locator('.stage .big.running').evaluate((el) => getComputedStyle(el).textShadow);
  expect(contrast).not.toBe('none');
  await shot(page, 'crash-flight');
  await noHorizontalScroll(page);
  await music.click();
  expect(errors).toEqual([]);
});

test('rocket artwork on the home page and the Crash offer', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.teaser.cr')).toBeVisible();
  await page.locator('.teaser.cr').scrollIntoViewIfNeeded();
  await shot(page, 'home-crash-card');
  await page.goto('/promotions');
  await expect(page.locator('.art.pic')).toHaveCount(1);
  await shot(page, 'promotions');
  await page.locator('.promo', { hasText: 'Ride the Comet' }).click();
  await expect(page.locator('.banner.pic')).toBeVisible();
  await shot(page, 'promo-crash');
  // Link preview for shared Crash links.
  const html = await (await page.request.get('/crash')).text();
  expect(html).toContain('/crash-hero.jpg');
});
