import { expect, test, type Page } from '@playwright/test';

async function register(page: Page) {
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
}

/** Calls the API as the player signed in on this page (fresh token from the session cookie). */
async function api(page: Page, method: string, url: string, body?: object) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const h = { 'x-echostake': '1' };
      const { accessToken } = await (await fetch('/api/v1/auth/refresh', { method: 'POST', headers: h })).json();
      const r = await fetch(`/api/v1${url}`, {
        method,
        headers: { ...h, ...(body ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${accessToken}` },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    },
    { method, url, body },
  );
}

test('a sent message shows at once, even on a slow connection, and can be retried if it fails', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'two-browser chat test runs once');
  test.setTimeout(120_000);
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await register(a);
  await register(b);
  const tag = Date.now().toString(36).slice(-6);
  for (const [p, n] of [[a, `Sa${tag}`], [b, `Sb${tag}`]] as const) {
    expect((await api(p, 'PUT', '/me/username', { username: n })).status).toBe(200);
    expect((await api(p, 'POST', '/chat/accept')).status).toBe(200);
  }
  const dm = (await api(a, 'POST', '/chat/dm', { username: `Sb${tag}` })).json.id as number;
  await a.goto(`/chat/${dm}`);
  await b.goto(`/chat/${dm}`);
  const box = a.getByRole('textbox', { name: 'Message' });

  // A slow connection: the server's answer takes 2 seconds.
  const sends = `**/api/v1/chat/${dm}/messages`;
  await a.route(sends, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue();
  });
  await box.fill('Hello slow line');
  await box.press('Enter');
  const first = a.locator('.msg.me', { hasText: 'Hello slow line' });
  // On screen straight away with a clock, and the box is already empty for the next one.
  await expect(first).toBeVisible({ timeout: 500 });
  await expect(first.getByRole('img', { name: 'Sending' })).toBeVisible();
  await expect(box).toHaveValue('');
  await box.fill('Second one');
  await box.press('Enter');
  await expect(a.locator('.msg.me', { hasText: 'Second one' })).toBeVisible({ timeout: 500 });
  // Once saved: a tick instead of the clock, each message once, and the other player has both.
  await expect(first.getByRole('img', { name: 'Sending' })).toHaveCount(0, { timeout: 10_000 });
  await expect(first.locator('.tk')).toBeVisible();
  await expect(a.locator('.msg.me', { hasText: 'Hello slow line' })).toHaveCount(1);
  await expect(b.locator('.msg', { hasText: 'Hello slow line' })).toHaveCount(1, { timeout: 10_000 });
  await expect(b.locator('.msg', { hasText: 'Second one' })).toHaveCount(1);
  await a.unroute(sends);

  // No connection: marked "Not sent", and a tap sends it once the line is back.
  await a.route(sends, (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue()));
  await box.fill('Try me again');
  await box.press('Enter');
  const failed = a.locator('.msg.me', { hasText: 'Try me again' });
  await expect(failed.getByText('Not sent · tap to retry')).toBeVisible({ timeout: 10_000 });
  await a.unroute(sends);
  await failed.locator('.bubble').click();
  await expect(failed.getByText('Not sent · tap to retry')).toHaveCount(0, { timeout: 10_000 });
  await expect(failed.locator('.tk')).toBeVisible();
  await expect(b.locator('.msg', { hasText: 'Try me again' })).toHaveCount(1, { timeout: 10_000 });
  await expect(a.locator('.msg.me', { hasText: 'Try me again' })).toHaveCount(1);
  // The other player has the chat open, so the ticks turn to "read".
  await expect(a.locator('.msg.me', { hasText: 'Try me again' }).locator('.tk.read')).toBeVisible({ timeout: 15_000 });
  await a.locator('.msg.me', { hasText: 'Try me again' }).screenshot({ path: `e2e/screenshots/${info.project.name}-chat-ticks.png` });
  await a.screenshot({ path: `e2e/screenshots/${info.project.name}-chat-send.png` });
});
