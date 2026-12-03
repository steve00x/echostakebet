// Profile pictures. Everyone has a built-in avatar (what other players see).
// A player may also upload a photo: it is private and only ever served back to
// that player, so no one else sees a real face and nothing needs moderating.
import { one, run, type DB } from '../db.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { AVATAR_KEYS, PHOTO_MAX_BYTES } from '../../../../packages/shared/avatars.ts';
import { audit } from './users.ts';

export function setAvatar(db: DB, userId: number, key: string) {
  if (!AVATAR_KEYS.includes(key)) throw badRequest('INVALID_AVATAR', 'Pick one of the avatars');
  run(db, 'UPDATE users SET avatar = ? WHERE id = ?', key, userId);
}

/** What the file really is, from its first bytes (the name or the browser's claim are not trusted). */
function sniff(b: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Saves a photo sent as a data URL or plain base64. Returns when it was saved. */
export function savePhoto(db: DB, userId: number, data: string, ip: string | null, now = Date.now()) {
  const b64 = data.replace(/^data:image\/[a-z+]+;base64,/i, '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw badRequest('INVALID_PHOTO', 'That photo could not be read');
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) throw badRequest('INVALID_PHOTO', 'That photo could not be read');
  if (bytes.length > PHOTO_MAX_BYTES) throw badRequest('PHOTO_TOO_BIG', 'That photo is too big. Try another one.');
  const mime = sniff(bytes);
  if (!mime) throw badRequest('INVALID_PHOTO', 'Use a JPG, PNG or WebP photo');
  run(
    db,
    'INSERT INTO user_photos (user_id, mime, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at',
    userId, mime, bytes, now,
  );
  audit(db, userId, 'photo_updated', { bytes: bytes.length }, ip, now);
  return now;
}

export function getPhoto(db: DB, userId: number): { mime: string; data: Uint8Array; at: number } {
  const r = one(db, 'SELECT mime, data, updated_at FROM user_photos WHERE user_id = ?', userId);
  if (!r) throw notFound('No photo');
  return { mime: r.mime as string, data: r.data as Uint8Array, at: r.updated_at as number };
}

export function deletePhoto(db: DB, userId: number, ip: string | null, now = Date.now()) {
  run(db, 'DELETE FROM user_photos WHERE user_id = ?', userId);
  audit(db, userId, 'photo_removed', null, ip, now);
}
