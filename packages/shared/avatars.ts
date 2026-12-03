// Built-in player avatars: original illustrations drawn in the browser
// (apps/web/src/components/ui/PlayerAvatar.vue). The server only stores the key.
export const AVATAR_KEYS = Array.from({ length: 24 }, (_, i) => `a${String(i + 1).padStart(2, '0')}`);
export type AvatarKey = (typeof AVATAR_KEYS)[number];

/** Everyone has an avatar from the start: picked from their account id until they choose one. */
export const defaultAvatar = (userId: number) => AVATAR_KEYS[Math.abs(userId) % AVATAR_KEYS.length]!;
export const avatarOf = (userId: number, chosen: string | null | undefined) => (chosen && AVATAR_KEYS.includes(chosen) ? chosen : defaultAvatar(userId));

/** Uploaded photos: small JPEG / PNG / WebP only, resized in the browser before upload. */
export const PHOTO_MAX_BYTES = 200 * 1024;
