// EchoStake Pool cosmetics, levels and achievements. Coins are earned by
// playing (never bought, never cashed out): they only unlock looks.

export type ItemKind = 'cue' | 'cloth' | 'balls';
export interface PoolItem {
  id: string;
  kind: ItemKind;
  name: string;
  /** Coins to unlock (0 = free). */
  price: number;
  /** Or unlocked by reaching a level / earning an achievement. */
  level?: number;
  achievement?: string;
  /** Only for VIP members (gold crown); goes back to the default when VIP ends. */
  vip?: boolean;
  /** Look: colours used by the 3D table and the previews. */
  colors: { main: string; accent: string; extra?: string };
  blurb: string;
}

export const POOL_ITEMS: PoolItem[] = [
  // Cues
  { id: 'cue-maple', kind: 'cue', name: 'Classic Maple', price: 0, colors: { main: '#c99a5b', accent: '#3a2414' }, blurb: 'Light maple shaft, dark ebony butt.' },
  { id: 'cue-carbon', kind: 'cue', name: 'Midnight Carbon', price: 600, colors: { main: '#1b1f1d', accent: '#39dda0' }, blurb: 'Matte carbon with a mint ring.' },
  { id: 'cue-emerald', kind: 'cue', name: 'Emerald Royale', price: 1400, colors: { main: '#075b3c', accent: '#d6b46a' }, blurb: 'Deep emerald lacquer, gold inlays.' },
  { id: 'cue-ivory', kind: 'cue', name: 'Ivory Crown', price: 2200, colors: { main: '#f5f1e7', accent: '#d6b46a' }, blurb: 'Ivory finish with a gold crown joint.' },
  { id: 'cue-sovereign', kind: 'cue', name: 'Gold Sovereign', price: 0, level: 12, colors: { main: '#d6b46a', accent: '#101412' }, blurb: 'Unlocked at level 12.' },
  { id: 'cue-vip-crown', kind: 'cue', name: 'VIP Crown', price: 0, vip: true, colors: { main: '#0b0d0c', accent: '#d6b46a', extra: '#39dda0' }, blurb: 'Black lacquer with gold crown rings. VIP members only.' },
  { id: 'cue-champion', kind: 'cue', name: 'Champion', price: 0, achievement: 'champion', colors: { main: '#101412', accent: '#d6b46a', extra: '#39dda0' }, blurb: 'Win a tournament to unlock.' },
  // Cloths
  { id: 'cloth-emerald', kind: 'cloth', name: 'Emerald', price: 0, colors: { main: '#075b3c', accent: '#0d8a5b' }, blurb: 'Deep tournament emerald.' },
  { id: 'cloth-midnight', kind: 'cloth', name: 'Midnight', price: 500, colors: { main: '#11233a', accent: '#1d3a5c' }, blurb: 'Deep blue for late-night games.' },
  { id: 'cloth-burgundy', kind: 'cloth', name: 'Royal Burgundy', price: 900, colors: { main: '#5c1426', accent: '#7a1d34' }, blurb: 'Rich burgundy, gold trim.' },
  { id: 'cloth-onyx', kind: 'cloth', name: 'Onyx & Gold', price: 2400, colors: { main: '#16191a', accent: '#262b2c', extra: '#d6b46a' }, blurb: 'Black cloth for the high rollers.' },
  { id: 'cloth-vip-royal', kind: 'cloth', name: 'VIP Royal Emerald', price: 0, vip: true, colors: { main: '#04442c', accent: '#0f7a52', extra: '#d6b46a' }, blurb: 'The deepest emerald, lit like a private club. VIP members only.' },
  { id: 'cloth-mint', kind: 'cloth', name: 'Mint Glow', price: 0, level: 6, colors: { main: '#0e6e57', accent: '#39dda0' }, blurb: 'Unlocked at level 6.' },
  // Ball sets
  { id: 'balls-classic', kind: 'balls', name: 'Classic', price: 0, colors: { main: '#f5f1e7', accent: '#101412' }, blurb: 'Tournament-standard colours.' },
  { id: 'balls-gold', kind: 'balls', name: 'Ivory & Gold', price: 1800, colors: { main: '#f5f1e7', accent: '#d6b46a' }, blurb: 'Gold numbers on ivory.' },
  { id: 'balls-neon', kind: 'balls', name: 'Neon Mint', price: 0, achievement: 'sharpshooter', colors: { main: '#101412', accent: '#39dda0' }, blurb: 'Pot 4 balls in one visit to unlock.' },
];
export const DEFAULT_ITEMS = { cue: 'cue-maple', cloth: 'cloth-emerald', balls: 'balls-classic' } as const;
export const itemById = (id: string) => POOL_ITEMS.find((i) => i.id === id);

export interface Achievement { id: string; name: string; text: string; icon: string }
export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first-win', name: 'First Win', text: 'Win your first match.', icon: '🏆' },
  { id: 'streak-3', name: 'Hat-trick', text: 'Win 3 matches in a row.', icon: '🔥' },
  { id: 'streak-10', name: 'Unstoppable', text: 'Win 10 matches in a row.', icon: '⚡' },
  { id: 'break-pot', name: 'Break Master', text: 'Pot a ball on the break.', icon: '💥' },
  { id: 'sharpshooter', name: 'Sharpshooter', text: 'Pot 4 balls in one visit.', icon: '🎯' },
  { id: 'clean-sweep', name: 'Clean Sweep', text: 'Win before your opponent pots a ball.', icon: '🧹' },
  { id: 'champion', name: 'Champion', text: 'Win a tournament.', icon: '👑' },
  { id: 'practice-100', name: 'Practice Makes Perfect', text: 'Pot 100 balls in practice.', icon: '📈' },
  { id: 'matches-50', name: 'Regular', text: 'Play 50 matches.', icon: '🎱' },
];

/** XP needed to reach a level: 100, 300, 600, 1000 ... (level n needs 50·n·(n-1)). */
export const levelOf = (xp: number) => Math.floor((1 + Math.sqrt(1 + (8 * Math.max(0, xp)) / 100)) / 2);
export const xpForLevel = (level: number) => 50 * level * (level - 1);

export const EMOTES = [
  { key: 'nice', text: 'Nice shot!', icon: '👏' },
  { key: 'gg', text: 'Good game', icon: '🤝' },
  { key: 'wow', text: 'Wow!', icon: '😮' },
  { key: 'oops', text: 'Oops', icon: '😅' },
  { key: 'think', text: 'Hmm…', icon: '🤔' },
  { key: 'fire', text: 'On fire!', icon: '🔥' },
  { key: 'luck', text: 'Good luck', icon: '🍀' },
  { key: 'thanks', text: 'Thanks', icon: '🙏' },
] as const;
export type EmoteKey = (typeof EMOTES)[number]['key'];

/** Seconds a player has to take a shot. */
export const TURN_SECONDS = 40;
