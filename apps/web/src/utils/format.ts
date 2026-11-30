export { formatKES, formatKESExact } from '@shared/money';

const TZ = 'Africa/Nairobi';
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
const dayShort = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: TZ });
const full = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ });

export function kickoff(ts: number, now = Date.now()): string {
  const d = dayKey.format(ts);
  if (d === dayKey.format(now)) return `Today ${time.format(ts)}`;
  if (d === dayKey.format(now + 86_400_000)) return `Tomorrow ${time.format(ts)}`;
  return `${dayShort.format(ts)} ${time.format(ts)}`;
}

export const dateTime = (ts: number) => full.format(ts);

export function countdown(ms: number): string {
  if (ms <= 0) return 'Closed';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  return `${m}m ${String(sec).padStart(2, '0')}s`;
}

export const odds = (o: number) => o.toFixed(2);

export const kesInput = (cents: number) => String(Math.round(cents) / 100);

/** Short money for axes and tiles: 1.2k, 3.4M. */
export function compactKES(cents: number): string {
  const kes = cents / 100;
  const abs = Math.abs(kes);
  const s = abs >= 1e6 ? `${(abs / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M` : abs >= 1e3 ? `${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}k` : abs.toFixed(0);
  return `${kes < 0 ? '−' : ''}${s}`;
}

const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "2026-11-29" -> "29 Nov" */
export const dayLabel = (isoDay: string) => dayFmt.format(new Date(`${isoDay}T00:00:00Z`));

export const percent = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);

export function timeAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** "YYYY-MM-DD" for a timestamp in East Africa Time. */
export const eatDay = (ts: number) => new Date(ts + 3 * 3600_000).toISOString().slice(0, 10);
