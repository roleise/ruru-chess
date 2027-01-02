// Measures, for each number of players, how many Swiss rounds the pairing completes without NO_LEGAL_PAIRING.
// Two scenarios: random results, and results where the higher seed almost always wins (rigid score groups).
// The pairing looks ahead to the last round, so each number of rounds R is simulated as a tournament of R rounds:
// from the most possible (n - 1, at most maxRounds) down to the first R that every simulated tournament finishes.
// Usage: node scripts/tournament-swiss-limit.mjs [trials=2000] [minN=2] [maxN=40] [maxRounds=20]
import { pathToFileURL } from 'node:url';
import { rng } from '../src/core/tournament/rng.ts';
import { createTournament, nextRound } from '../src/core/tournament/state.ts';

const [trials = 2000, minN = 2, maxN = 40, maxRounds = 20] = process.argv.slice(2).map(Number);

/** Plays one tournament with up to `rounds` rounds; returns the first round that could not be paired, or null. */
export function simulate(n, rounds, seed, scenario) {
  const players = Array.from({ length: n }, (_, i) => (scenario === 'top' ? { name: `P${i + 1}`, rating: 2400 - 10 * i } : { name: `P${i + 1}` }));
  const created = createTournament({ name: 't', format: 'swiss', seed, players, settings: { rounds: 1 } });
  if (!created.ok) throw new Error(created.code);
  let s = created.value;
  s.settings.rounds = rounds;
  const rand = rng(seed, 'results', scenario);
  const seedNo = new Map(s.players.map((p) => [p.id, p.seedNo]));
  for (let r = 1; r <= rounds; r++) {
    const res = nextRound(s);
    if (!res.ok) return { failAt: r, code: res.code };
    s = res.value;
    for (const g of s.rounds[r - 1].games) {
      const u = rand();
      if (scenario === 'top') {
        const whiteHigher = seedNo.get(g.white) < seedNo.get(g.black);
        g.result = u < 0.9 ? (whiteHigher ? '1-0' : '0-1') : u < 0.95 ? '1/2' : whiteHigher ? '0-1' : '1-0';
      } else g.result = u < 0.4 ? '1-0' : u < 0.75 ? '0-1' : '1/2';
    }
  }
  return { failAt: null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const t0 = Date.now();
  const limits = [];
  for (let n = minN; n <= maxN; n++) {
    const tried = [];
    let limit = 0;
    for (let R = Math.min(n - 1, maxRounds); R >= 1 && !limit; R--) {
      let failed = null;
      for (const scenario of ['random', 'top']) {
        for (let t = 0; t < trials && !failed; t++) {
          const { failAt } = simulate(n, R, (n * 1_000_003 + t * 7919) >>> 0, scenario);
          if (failAt !== null) failed = `${scenario} #${t} at round ${failAt}`;
        }
        if (failed) break;
      }
      tried.push(failed ? `${R}: ${failed}` : `${R}: ok`);
      if (!failed) limit = R;
    }
    limits[n] = limit;
    console.log(`n=${n} limit=${limit} [${tried.join('; ')}] (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
  console.log(JSON.stringify(limits.slice(minN)));
}
