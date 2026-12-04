// Chat wallpapers: drawn in code by the app. VIP ones need an active VIP membership.
export interface Wallpaper { key: string; name: string; vip: boolean }
export const WALLPAPERS: Wallpaper[] = [
  { key: 'echostake', name: 'EchoStake', vip: false },
  { key: 'plain', name: 'Plain', vip: false },
  { key: 'emerald', name: 'Emerald Waves', vip: false },
  { key: 'midnight', name: 'Midnight', vip: false },
  { key: 'pitch', name: 'Pitch', vip: false },
  { key: 'gold-royale', name: 'Gold Royale', vip: true },
  { key: 'gold-marble', name: 'Gold Marble', vip: true },
  { key: 'champion', name: 'Champion', vip: true },
];
export const DEFAULT_WALLPAPER = 'echostake';
export const wallpaperByKey = (k: string | null | undefined) => WALLPAPERS.find((w) => w.key === k);
