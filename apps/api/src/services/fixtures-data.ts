// Entirely fictional competitions and teams used to generate demo fixtures.

export interface CompetitionSeed {
  sport: string;
  category: string;
  slug: string;
  name: string;
  featured: boolean;
  teams: string[];
}

export const COMPETITIONS: CompetitionSeed[] = [
  {
    sport: 'soccer', category: 'East Africa', slug: 'savannah-premier-league', name: 'Savannah Premier League', featured: true,
    teams: ['Kilima United', 'Savannah Rangers', 'Lakeside Wanderers', 'Rift Rovers', 'Coastline Athletic', 'Highland Eagles',
      'Baobab FC', 'Acacia Town', 'Mara Lions', 'Ngong Hills FC', 'Tana River Stars', 'Sunrise Sporting'],
  },
  {
    sport: 'soccer', category: 'East Africa', slug: 'rift-valley-championship', name: 'Rift Valley Championship', featured: false,
    teams: ['Escarpment FC', 'Flamingo Bay', 'Crater Lake United', 'Red Earth Rovers', 'Kerio Warriors', 'Highland Plains',
      'Soda Lake FC', 'Hot Springs Athletic'],
  },
  {
    sport: 'soccer', category: 'Northlands', slug: 'northern-isles-premiership', name: 'Northern Isles Premiership', featured: true,
    teams: ['Harbourside', 'Ironbridge Town', 'Kingsmoor United', 'Ravensfield', 'Saltmarsh Rovers', 'Thornbury City',
      'Westcliff Athletic', 'Ashdown Albion', 'Greywater FC', 'Millbrook Rangers'],
  },
  {
    sport: 'soccer', category: 'Southlands', slug: 'southern-coast-liga', name: 'Southern Coast Liga', featured: true,
    teams: ['Costa Dorada', 'Real Solano', 'Atletico Marino', 'Deportivo Alba', 'Union Sierra', 'Club Brisa',
      'Puerto Viejo', 'Estrella del Sur'],
  },
  {
    sport: 'soccer', category: 'International', slug: 'continental-champions-cup', name: 'Continental Champions Cup', featured: true,
    teams: ['Kilima United', 'Mara Lions', 'Harbourside', 'Kingsmoor United', 'Real Solano', 'Costa Dorada',
      'Thornbury City', 'Savannah Rangers'],
  },
  {
    sport: 'basketball', category: 'International', slug: 'global-hoops-league', name: 'Global Hoops League', featured: true,
    teams: ['Metro Comets', 'Harbor Hawks', 'Summit Peaks', 'Riverside Otters', 'Capital Kings', 'Bay Breakers',
      'Northern Lights', 'Ironclads', 'Valley Vipers', 'Canyon Coyotes'],
  },
  {
    sport: 'basketball', category: 'East Africa', slug: 'savannah-basketball-league', name: 'Savannah Basketball League', featured: false,
    teams: ['Nairobi Nomads', 'Mombasa Mariners', 'Kisumu Cranes', 'Nakuru Flamingos', 'Eldoret Runners', 'Thika Titans'],
  },
  {
    sport: 'tennis', category: 'International', slug: 'echo-open-tour', name: 'Echo Open Tour', featured: true,
    teams: ['A. Mwangi', 'L. Okafor', 'J. Lindqvist', 'M. Duarte', 'S. Varga', 'K. Tanaka', 'R. Haddad', 'E. Moreau',
      'D. Petrov', 'T. Achieng', 'P. Ruiz', 'N. Kowal', 'H. Jensen', 'C. Alvarez'],
  },
  {
    sport: 'ice-hockey', category: 'Northlands', slug: 'polar-hockey-league', name: 'Polar Hockey League', featured: true,
    teams: ['Glacier Wolves', 'Fjord Bears', 'Tundra Owls', 'Aurora Blades', 'Frostbite HC', 'Snowfield Storm',
      'Icefjord Vikings', 'Boreal Moose'],
  },
  {
    sport: 'rugby', category: 'International', slug: 'coastal-rugby-union', name: 'Coastal Rugby Union', featured: true,
    teams: ['Reef Sharks', 'Dune Buffaloes', 'Harbour Warriors', 'Tidewater Rams', 'Cliffside Rhinos', 'Mangrove Crocs'],
  },
];

/** Minimum number of not-yet-started fixtures kept per sport. */
export const UPCOMING_TARGET: Record<string, number> = {
  soccer: 70,
  basketball: 18,
  tennis: 16,
  'ice-hockey': 10,
  rugby: 8,
};

export const PROMOTIONS = [
  {
    slug: 'crash-rocket',
    title: 'Ride the Comet',
    summary: 'Our original crash game: two bets a round, cash out before it crashes.',
    body: 'Every round the multiplier climbs from 1.00x. Cash out at any moment to lock in your stake times the multiplier, or set an auto cash-out. Each round is provably fair: we publish a hash of the round seed before betting opens and reveal the seed when the round ends.',
    cta_label: 'Play Crash',
    cta_link: '/crash',
    hue: 18,
  },
  {
    slug: 'midweek-jackpot',
    title: 'Midweek Jackpot',
    summary: 'Predict 12 matches correctly for the top prize. Bonuses for 11 and 10.',
    body: 'Pick 1, X or 2 for each of the 12 jackpot fixtures for a fixed stake of KES 99. Get all 12 right to win the jackpot prize, with bonus prizes for 11 or 10 correct picks. A new jackpot opens as soon as the previous one is settled.',
    cta_label: 'Play Jackpot',
    cta_link: '/jackpots',
    hue: 48,
  },
  {
    slug: 'live-betting',
    title: 'Live, Every Minute',
    summary: 'Odds move in real time as the action unfolds.',
    body: 'Live markets reprice continuously based on the score and the clock. When a goal goes in, markets are briefly suspended and re-open at the new prices. Your betslip highlights any odds change before you confirm.',
    cta_label: 'Go Live',
    cta_link: '/live',
    hue: 145,
  },
  {
    slug: 'share-your-slip',
    title: 'Share Your Slip',
    summary: 'Send your picks to friends with a single link.',
    body: 'Build a betslip, tap Share, and send the link. Anyone opening it gets the same selections loaded into their betslip at the latest odds.',
    cta_label: 'Start Betting',
    cta_link: '/',
    hue: 205,
  },
];
