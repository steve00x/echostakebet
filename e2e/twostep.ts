import { expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';

// An independent RFC 6238 code generator, as an authenticator app would compute it.
export const stepAt = (ms: number) => Math.floor(ms / 30_000);
export function totpCode(base32: string, step: number) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.toUpperCase()) bits += A.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** On the locked admin screen: turn on two-step login with a generated code. */
export async function unlockAdmin(page: Page, onQr?: () => Promise<unknown>): Promise<string> {
  await expect(page.getByText('Turn on two-step login to use the admin area.')).toBeVisible();
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByAltText('QR code for your authenticator app')).toBeVisible();
  await onQr?.();
  const secret = (await page.locator('.key code').textContent())!.replace(/\s/g, '');
  await page.fill('#tsc', totpCode(secret, stepAt(Date.now())));
  await page.getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Admin sections' })).toBeVisible();
  return secret;
}
