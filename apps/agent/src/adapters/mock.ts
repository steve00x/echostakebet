// Practice adapter: odds from a JSON file, bets only written to the console. Places nothing anywhere.
import { readFileSync } from 'node:fs';
import type { Adapter, Bet, CanonicalFixture } from '../types.ts';

export function mockAdapter(id: string, oddsFile?: string, opts: { fail?: (b: Bet) => string | null; loggedIn?: () => boolean; balance?: () => number | null } = {}): Adapter {
  return {
    id,
    readOdds: async () => {
      if (!oddsFile) return [];
      const all = JSON.parse(readFileSync(oddsFile, 'utf8')) as Record<string, CanonicalFixture[]>;
      return all[id] ?? [];
    },
    placeBet: async (bet) => {
      const why = opts.fail?.(bet);
      if (why) throw new Error(why);
      console.log(`[mock:${id}] would place KES ${bet.stake} on ${bet.home} v ${bet.away} ${bet.marketType} ${bet.outcome} @ ${bet.odds}`);
      return { reference: `mock-${bet.betId}` };
    },
    isLoggedIn: async () => opts.loggedIn?.() ?? true,
    readBalance: async () => opts.balance?.() ?? null,
    openLogin: async () => true,
  };
}
