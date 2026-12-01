// Recomputes a casino game in the browser, independently of the server.
import { diceRoll, floatsFromBytes, hmacMessage, minePositions } from '@shared/casino';

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

export const sha256Hex = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

async function floats(serverSeed: string, clientSeed: string, nonce: number, count: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(serverSeed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const out: number[] = [];
  for (let cursor = 0; out.length < count; cursor++) {
    out.push(...floatsFromBytes(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(hmacMessage(clientSeed, nonce, cursor))))));
  }
  return out.slice(0, count);
}

export async function verifyDice(serverSeed: string, clientSeed: string, nonce: number) {
  return diceRoll((await floats(serverSeed, clientSeed, nonce, 1))[0]!);
}

export async function verifyMines(serverSeed: string, clientSeed: string, nonce: number, mines: number) {
  return minePositions(await floats(serverSeed, clientSeed, nonce, 25), mines);
}
