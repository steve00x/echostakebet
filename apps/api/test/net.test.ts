import { describe, expect, it } from 'vitest';
import { describeNetworkError } from '../src/lib/net.ts';

describe('readable network errors', () => {
  it('says why a request failed instead of "fetch failed"', () => {
    const dns = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND api.the-odds-api.com' } });
    expect(describeNetworkError(dns, 'https://api.the-odds-api.com/v4/sports')).toBe("Can't reach api.the-odds-api.com: no internet connection, or the name could not be looked up (DNS) (ENOTFOUND)");
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(describeNetworkError(abort, 'https://sandbox.safaricom.co.ke/oauth')).toMatch(/sandbox\.safaricom\.co\.ke: no answer within the time limit/);
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    expect(describeNetworkError(reset, 'https://x.example/a')).toMatch(/connection was cut off \(ECONNRESET\)/);
  });
});
