// Usernames: what other players see instead of a masked phone number.
// Shared so the phone shows the same rules the server enforces.
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 16;
/** After setting one, a player can change it again after this long (stops impersonation games). */
export const USERNAME_CHANGE_DAYS = 30;

// Names that could pass for us, staff or a payment service.
const RESERVED = [
  'admin', 'administrator', 'echostake', 'echo', 'stake', 'support', 'help', 'helpdesk', 'staff', 'team', 'official', 'moderator', 'mod',
  'ceo', 'director', 'finance', 'trader', 'system', 'root', 'mpesa', 'safaricom', 'airtel', 'bclb', 'police', 'bank', 'cashier', 'payout', 'agent',
];
// A short list of offensive words (English and Swahili); admins can reset anything that slips through.
const BLOCKED = ['fuck', 'shit', 'bitch', 'cunt', 'nigger', 'nigga', 'whore', 'slut', 'rape', 'porn', 'dick', 'pussy', 'asshole', 'malaya', 'kuma', 'mkundu', 'msenge', 'shoga', 'matako', 'mavi', 'kumamako'];

/** Lower-case letters only, with look-alike digits turned into letters (adm1n -> admin). */
const squash = (s: string) =>
  s.toLowerCase().replace(/[_.]/g, '').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't').replace(/\$/g, 's');

/** Why a username can't be used, or null when it's fine. */
export function usernameProblem(raw: string): string | null {
  const name = raw.trim();
  if (name.length < USERNAME_MIN || name.length > USERNAME_MAX) return `Use ${USERNAME_MIN} to ${USERNAME_MAX} characters`;
  if (!/^[A-Za-z0-9_.]+$/.test(name)) return 'Use only letters, numbers, _ and .';
  if (!/^[A-Za-z]/.test(name)) return 'Start with a letter';
  if (/[_.]{2}/.test(name) || /[_.]$/.test(name)) return "Don't end with _ or . or use two in a row";
  // Never a phone number in disguise: players must not show their number this way.
  if ((name.match(/\d/g) ?? []).length > 4) return 'Use at most 4 numbers (no phone numbers)';
  const flat = squash(name);
  // Reserved: the exact name, or starting with one of the names people trust most ("EchoStakeSupport").
  const STRICT = ['admin', 'echostake', 'mpesa', 'safaricom', 'official', 'bclb'];
  if (RESERVED.includes(flat) || STRICT.some((w) => flat.startsWith(w))) return 'That name is reserved';
  // Offensive words as a whole word of the name (so real names like Dickson or Kumar are fine).
  const words = name.toLowerCase().split(/[_.\d]+/).filter(Boolean).map(squash);
  if (BLOCKED.includes(flat) || words.some((w) => BLOCKED.includes(w))) return "That name isn't allowed";
  return null;
}
