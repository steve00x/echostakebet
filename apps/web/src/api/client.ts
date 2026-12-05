export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.status = status;
    this.code = body.code;
    this.details = body.details;
  }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
/** The account that came back with the last session refresh (saves a separate /me call). */
let refreshedUser: unknown = null;
export const takeRefreshedUser = <T>() => {
  const u = refreshedUser as T | null;
  refreshedUser = null;
  return u;
};
let onSessionLost: (() => void) | null = null;

export const setAccessToken = (t: string | null) => {
  accessToken = t;
};
export const hasAccessToken = () => accessToken !== null;
export const getAccessToken = () => accessToken;
export const onSessionExpired = (fn: () => void) => {
  onSessionLost = fn;
};

const BASE = '/api/v1';
// x-echostake: CSRF guard. ngrok-skip-browser-warning: while EchoStake runs behind a free
// ngrok tunnel, without it ngrok answers with its own warning page instead of our data.
const COMMON = { 'x-echostake': '1', 'ngrok-skip-browser-warning': '1' } as const;

async function raw(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { ...COMMON };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  return fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
}

/** Exchanges the httpOnly refresh cookie for a new access token. Deduplicated. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const r = await fetch(`${BASE}/auth/refresh`, { method: 'POST', headers: { ...COMMON }, credentials: 'same-origin' });
      if (!r.ok || r.status === 204) return false;
      const data = await r.json();
      accessToken = data.accessToken;
      refreshedUser = data.user ?? null;
      return true;
    } catch {
      return false;
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await raw(method, path, body);
  } catch {
    throw new ApiError(0, { code: 'NETWORK', message: 'Network error. Check your connection.' });
  }
  if (res.status === 401 && accessToken) {
    const ok = await refreshSession();
    if (ok) res = await raw(method, path, body);
    else {
      accessToken = null;
      onSessionLost?.();
    }
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, data.error ?? { code: 'ERROR', message: `Request failed (${res.status})` });
  return data as T;
}

/** Downloads a file from the API (with the login token) and saves it. */
export async function download(path: string, fallbackName: string): Promise<void> {
  let res: Response;
  try {
    res = await raw('GET', path);
  } catch {
    throw new ApiError(0, { code: 'NETWORK', message: 'Network error. Check your connection.' });
  }
  if (res.status === 401 && accessToken && (await refreshSession())) res = await raw('GET', path);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? { code: 'ERROR', message: `Download failed (${res.status})` });
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Fetches a signed-in file (e.g. the player's private photo) as a local object URL. */
export async function blobUrl(path: string): Promise<string | null> {
  try {
    let res = await raw('GET', path);
    if (res.status === 401 && accessToken && (await refreshSession())) res = await raw('GET', path);
    if (!res.ok) return null;
    return URL.createObjectURL(await res.blob());
  } catch {
    return null;
  }
}

/** Uploads a file as raw bytes, reporting progress 0..1 (fetch can't report upload progress). */
export async function uploadBinary<T>(path: string, file: Blob, onProgress?: (k: number) => void): Promise<T> {
  const once = () =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', BASE + path);
      for (const [k, v] of Object.entries(COMMON)) x.setRequestHeader(k, v);
      x.setRequestHeader('content-type', 'application/octet-stream');
      if (accessToken) x.setRequestHeader('authorization', 'Bearer ' + accessToken);
      x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      x.onload = () => resolve({ status: x.status, text: x.responseText });
      x.onerror = () => reject(new ApiError(0, { code: 'NETWORK', message: 'Network error. Check your connection.' }));
      x.send(file);
    });
  let r = await once();
  if (r.status === 401 && accessToken && (await refreshSession())) r = await once();
  const data = r.text ? JSON.parse(r.text) : {};
  if (r.status < 200 || r.status >= 300) throw new ApiError(r.status, data.error ?? { code: 'ERROR', message: 'Request failed (' + r.status + ')' });
  return data as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body: unknown = {}) => api<T>('POST', path, body);
export const put = <T>(path: string, body: unknown = {}) => api<T>('PUT', path, body);
export const patch = <T>(path: string, body: unknown = {}) => api<T>('PATCH', path, body);
export const del = <T>(path: string) => api<T>('DELETE', path);

export const newIdempotencyKey = () =>
  (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9-]/g, '');
