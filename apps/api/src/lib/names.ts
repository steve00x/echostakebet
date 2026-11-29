// Deterministic generators for the fictional world: team ratings and player names.

/** FNV-1a 32-bit hash. */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Stable team rating in [-1, 1] derived from the team name. */
export function teamRating(name: string): number {
  const h = hash(`rating:${name}`);
  const a = (h & 0xffff) / 0xffff;
  const b = (h >>> 16) / 0xffff;
  return Math.max(-1, Math.min(1, (a + b - 1) * 1.4));
}

export function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const FIRST = [
  'Amani', 'Baraka', 'Chege', 'Daudi', 'Eli', 'Femi', 'Gideon', 'Hamisi', 'Idris', 'Jabari', 'Kito', 'Lemayian', 'Musa', 'Njoroge',
  'Otieno', 'Pius', 'Rashidi', 'Sefu', 'Tumaini', 'Wekesa', 'Yusuf', 'Zuberi', 'Arlo', 'Bram', 'Cillian', 'Dario', 'Emil', 'Finn',
  'Gael', 'Hugo', 'Ivo', 'Jonas', 'Kai', 'Luca', 'Mateo', 'Nils', 'Oskar', 'Pablo', 'Rafa', 'Soren', 'Teo', 'Viktor', 'Wilf', 'Xavi',
];
const LAST = [
  'Achieng', 'Barasa', 'Chelimo', 'Dande', 'Ekalale', 'Gitau', 'Hassan', 'Imbuga', 'Juma', 'Kiprono', 'Langat', 'Mutua', 'Nyaga',
  'Odhiambo', 'Owino', 'Rotich', 'Simiyu', 'Toroitich', 'Wafula', 'Ashdown', 'Blackwood', 'Corrigan', 'Delacroix', 'Esposito',
  'Fairbank', 'Galvez', 'Holloway', 'Ibarra', 'Jansen', 'Kowalczyk', 'Lindgren', 'Marchetti', 'Novak', 'Okonkwo', 'Pereira',
  'Quinlan', 'Rasmussen', 'Salgado', 'Thorne', 'Ulloa', 'Vance', 'Whitlock', 'Yilmaz', 'Zeller',
];

export type Position = 'GK' | 'DF' | 'MF' | 'FW';

/** Squad template: shirt numbers and positions. First 11 are the usual starters (4-4-2). */
export const SQUAD: { number: number; position: Position }[] = [
  { number: 1, position: 'GK' }, { number: 2, position: 'DF' }, { number: 4, position: 'DF' }, { number: 5, position: 'DF' },
  { number: 3, position: 'DF' }, { number: 7, position: 'MF' }, { number: 8, position: 'MF' }, { number: 6, position: 'MF' },
  { number: 11, position: 'MF' }, { number: 9, position: 'FW' }, { number: 10, position: 'FW' },
  { number: 12, position: 'GK' }, { number: 15, position: 'DF' }, { number: 14, position: 'MF' }, { number: 17, position: 'FW' },
  { number: 19, position: 'FW' },
];

export function playerName(team: string, index: number): string {
  const h = hash(`${team}#${index}`);
  return `${FIRST[h % FIRST.length]} ${LAST[(h >>> 8) % LAST.length]}`;
}
