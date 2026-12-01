// Runs once after the test server is up and before the first test: loads the
// main pages so the first test doesn't pay for a cold server (slow first
// requests made whichever test ran first time out now and then).
import { chromium, type FullConfig } from '@playwright/test';

export default async function warmup(config: FullConfig) {
  const baseURL = config.projects[0]!.use.baseURL!;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const path of ['/', '/games', '/crash', '/casino', '/virtuals', '/ludo', '/sports', '/register', '/help']) {
    await page.goto(baseURL + path, { waitUntil: 'networkidle', timeout: 60_000 }).catch(() => undefined);
  }
  await browser.close();
}
