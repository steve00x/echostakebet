import { expect, test, type Page } from '@playwright/test';

// Three players in three browsers, with Chrome's fake microphone (it plays a beep, so "talking" shows).
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } });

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

/** Everyone in the call is shown and connected (no "Connecting…" left). */
async function connected(p: Page, n: number) {
  await expect(p.locator('.gcall .tile')).toHaveCount(n, { timeout: 20_000 });
  await expect(p.locator('.gcall .tile', { hasText: /Connecting…|Couldn't connect/ })).toHaveCount(0, { timeout: 20_000 });
}

test('a group call: three people join, hear each other, one leaves and rejoins', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'multi-browser call test runs once');
  test.setTimeout(180_000);
  const pages: Page[] = [];
  for (let i = 0; i < 3; i++) {
    const ctx = await browser.newContext({ permissions: ['microphone'] });
    const p = await ctx.newPage();
    await register(p);
    pages.push(p);
  }
  const [a, b, c] = pages as [Page, Page, Page];
  const tag = Date.now().toString(36).slice(-6);
  const names = [`Ga${tag}`, `Gb${tag}`, `Gc${tag}`];
  for (const [i, p] of pages.entries()) {
    expect((await api(p, 'PUT', '/me/username', { username: names[i] })).status).toBe(200);
    expect((await api(p, 'POST', '/chat/accept')).status).toBe(200);
  }
  const g = (await api(a, 'POST', '/chat/groups', { name: `Squad ${tag}`, usernames: names.slice(1) })).json.id as number;

  await b.goto('/chat');
  await c.goto('/chat');
  await a.goto(`/chat/${g}`);
  await a.getByRole('button', { name: 'Group call' }).click();
  await expect(a.locator('.gcall .st.live')).toBeVisible({ timeout: 15_000 });
  // It rings for the other two; both join.
  for (const p of [b, c]) await p.locator('.gcall').getByRole('button', { name: 'Join' }).click({ timeout: 20_000 });
  for (const p of pages) await connected(p, 3);
  // Sound is really arriving: the others light up as "talking" (the fake microphone beeps).
  for (const p of pages) await expect(p.locator('.gcall .tile.talk').filter({ hasNotText: 'You' }).first()).toBeVisible({ timeout: 15_000 });
  await a.screenshot({ path: `e2e/screenshots/${info.project.name}-group-call.png` });

  // C leaves: the other two carry on.
  await c.getByRole('button', { name: 'Leave' }).click();
  await expect(c.getByText(/You left the call/)).toBeVisible();
  for (const p of [a, b]) await connected(p, 2);
  // C rejoins from the "Group call going on" bar in the chat.
  await c.getByRole('button', { name: 'Close' }).click();
  await c.goto(`/chat/${g}`);
  await c.locator('.gcbar').getByRole('button', { name: 'Join' }).click({ timeout: 15_000 });
  for (const p of pages) await connected(p, 3);

  // Everyone leaves: the chat shows how the call went.
  for (const p of pages) {
    await p.getByRole('button', { name: 'Leave' }).click();
    await p.getByRole('button', { name: 'Close' }).click();
  }
  await expect(c.getByText(/Group call · \d+:\d\d · 3 people/)).toBeVisible({ timeout: 10_000 });
  await expect(c.locator('.gcbar')).toHaveCount(0);
});
