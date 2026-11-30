import { describe, expect, it } from 'vitest';
import { verifySeed } from './crashVerify';

// Vectors produced by the server's own crashPointFromSeed()/seedHash(), so the
// browser check is proven to agree with what the server actually does.
const VECTORS = [
  { seed: 'echostake-test-seed-1', hash: 'd370144819969ae135fe59eb5615cb9589ad57eabea1787ea6fca1f230ea5c3a', hmac: 'b30af7aff56583a01124c8e22f760f259c5279326cae25b26bd438a65b45bd68', crashPoint: 3.22 },
  { seed: 'a'.repeat(64), hash: 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb', hmac: '9d876fa0111f2cf28c664b36edf9e063e82300f9b6fdee07b436011a342aedab', crashPoint: 2.52 },
  { seed: '9f2c4b1e7d3a5f60c8e2b4d6a1f3e5c7b9d0a2c4e6f8a1b3c5d7e9f0a2b4c6d8', hash: '66913e0ea57ea57752320646bfd44c7c9c8b92a3dea913b73f757d9dd1dd1c16', hmac: 'f83c87a73675406be423c92fe3c6ef479e07ac915ace62bd6ba1ea0ac019e504', crashPoint: 31.98 },
];

describe('crash verification in the browser', () => {
  it.each(VECTORS)('matches the server for seed $seed', async (v) => {
    expect(await verifySeed(v.seed)).toEqual({ hash: v.hash, hmac: v.hmac, crashPoint: v.crashPoint });
  });
});
