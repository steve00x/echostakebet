import { expect, test, type Page } from '@playwright/test';

// Two players in two browsers, with Chrome's fake camera and microphone.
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

test('a voice call switches to video (the other person accepts) and back to voice', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'two-browser call test runs once');
  test.setTimeout(150_000);
  const ctxA = await browser.newContext({ permissions: ['microphone', 'camera'] });
  const ctxB = await browser.newContext({ permissions: ['microphone', 'camera'] });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  await register(a);
  await register(b);
  const tag = Date.now().toString(36).slice(-6);
  const nameA = `Ca${tag}`;
  const nameB = `Cb${tag}`;
  for (const [p, n] of [[a, nameA], [b, nameB]] as const) {
    expect((await api(p, 'PUT', '/me/username', { username: n })).status).toBe(200);
    expect((await api(p, 'POST', '/chat/accept')).status).toBe(200);
  }
  const dm = (await api(a, 'POST', '/chat/dm', { username: nameB })).json.id as number;
  // Both accounts are new: A asks to call and B allows it.
  expect((await api(a, 'POST', `/chat/${dm}/call-request`)).json.state).toBe('pending');
  expect((await api(b, 'POST', `/chat/${dm}/call-request/answer`, { allow: true })).json.state).toBe('allowed');

  await b.goto('/chat');
  await a.goto(`/chat/${dm}`);
  await a.getByRole('button', { name: 'Voice call' }).click();
  await b.getByRole('button', { name: 'Answer' }).click({ timeout: 20_000 });
  await expect(a.locator('.call .st.live')).toBeVisible({ timeout: 20_000 });
  await expect(b.locator('.call .st.live')).toBeVisible({ timeout: 20_000 });

  // A asks for video; B sees the request and accepts.
  await a.getByRole('button', { name: 'Switch to video' }).click();
  await expect(b.locator('.vreq')).toBeVisible({ timeout: 10_000 });
  await b.locator('.vreq').getByRole('button', { name: 'Switch' }).click();
  for (const p of [a, b]) {
    await expect(p.locator('video.remote.show')).toBeVisible({ timeout: 15_000 });
    // Their camera's picture is really arriving.
    await expect.poll(() => p.locator('video.remote').evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 15_000 }).toBeGreaterThan(0);
  }
  await a.screenshot({ path: `e2e/screenshots/${info.project.name}-call-video.png` });

  // Back to voice: both screens show the voice call again.
  await b.getByRole('button', { name: 'Voice only' }).click();
  for (const p of [a, b]) {
    await expect(p.locator('video.remote')).toHaveCount(0, { timeout: 10_000 });
    await expect(p.locator('.call .st.live')).toBeVisible();
  }
  await a.getByRole('button', { name: 'Hang up' }).click();
  await expect(b.getByText(/Call ended/)).toBeVisible({ timeout: 10_000 });

  // A call that starts as video still works (pictures both ways), and hangs up cleanly.
  for (const p of [a, b]) await p.getByRole('button', { name: 'Close' }).click();
  await a.getByRole('button', { name: 'Video call' }).click();
  await b.getByRole('button', { name: 'Answer' }).click({ timeout: 20_000 });
  for (const p of [a, b]) {
    await expect(p.locator('video.remote.show')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => p.locator('video.remote').evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 15_000 }).toBeGreaterThan(0);
  }
  await b.getByRole('button', { name: 'Hang up' }).click();
  await expect(a.getByText(/Call ended/)).toBeVisible({ timeout: 10_000 });
  await ctxA.close();
  await ctxB.close();
});
