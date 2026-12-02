// Turns Node's vague "fetch failed" into a message that says what went wrong.
const REASONS: Record<string, string> = {
  ENOTFOUND: 'no internet connection, or the name could not be looked up (DNS)',
  EAI_AGAIN: 'no internet connection, or the name could not be looked up (DNS)',
  ECONNREFUSED: 'the server refused the connection',
  ECONNRESET: 'the connection was cut off',
  ETIMEDOUT: 'the connection timed out',
  ENETUNREACH: 'no network connection',
  EHOSTUNREACH: 'the server could not be reached',
  UND_ERR_CONNECT_TIMEOUT: 'the connection timed out',
  UND_ERR_SOCKET: 'the connection was cut off',
  CERT_HAS_EXPIRED: "the server's security certificate has expired",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the server's security certificate could not be checked",
};

export function describeNetworkError(e: unknown, url: string): string {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* keep as given */
  }
  if (e instanceof Error && e.name === 'AbortError') return `Can't reach ${host}: no answer within the time limit (slow or no internet?)`;
  const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
  const code = cause?.code ?? (e as { code?: string })?.code;
  const why = (code && REASONS[code]) || cause?.message || (e instanceof Error ? e.message : String(e));
  return `Can't reach ${host}: ${why}${code ? ` (${code})` : ''}`;
}

/** fetch() that throws a readable Error when the network fails. */
export async function fetchOrExplain(url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    throw new Error(describeNetworkError(e, url), { cause: e });
  } finally {
    clearTimeout(t);
  }
}
