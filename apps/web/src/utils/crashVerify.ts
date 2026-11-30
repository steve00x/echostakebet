// Recomputes a crash round in the browser, independently of the server:
//   seedHash   = SHA-256(seed)
//   crashPoint = f(HMAC-SHA256(key = seed, message = "echostake-crash"))
import { CRASH_HMAC_MESSAGE, crashPointFromHmacHex } from '@shared/crash';

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

export interface Verification {
  hash: string;
  hmac: string;
  crashPoint: number;
}

export const canVerify = () => typeof crypto !== 'undefined' && !!crypto.subtle;

export async function verifySeed(seed: string): Promise<Verification> {
  const hash = hex(await crypto.subtle.digest('SHA-256', enc.encode(seed)));
  const key = await crypto.subtle.importKey('raw', enc.encode(seed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hmac = hex(await crypto.subtle.sign('HMAC', key, enc.encode(CRASH_HMAC_MESSAGE)));
  return { hash, hmac, crashPoint: crashPointFromHmacHex(hmac) };
}
