import { afterEach, describe, expect, it } from 'vitest';
import type { TournamentDoc } from '../../src/core/tournament/doc.ts';
import { matchNo, tourGame, tourGamePgn } from '../../src/core/tournament/games.ts';
import { createTournament, nextRound, setResult, type GameRef } from '../../src/core/tournament/state.ts';
import type { Format, TournamentState } from '../../src/core/tournament/types.ts';
import { setLanguage } from '../../src/web/i18n.ts';
import { matchName } from '../../src/web/tournament/texts.ts';
import { must } from './helpers.ts';

const ID = '0123456789abcdef';

function make(format: Format, n: number, settings: Record<string, unknown> = {}): TournamentState {
  const players = Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, ...(i % 2 ? {} : { rating: 1800 - i }) }));
  return must(createTournament({ name: 'Club "B"', format, seed: 7, players, settings }));
}

/** Knockouts: a result for every game whose players are known, until none is left. */
function playOut(s: TournamentState): TournamentState {
  for (let guard = 0; guard < 100; guard++) {
    const m = s.matches.find((x) => typeof x.a === 'number' && typeof x.b === 'number' && x.games.some((g) => g.result === null));
    if (!m) return s;
    const j = m.games.findIndex((g) => g.result === null);
    s = must(setResult(s, { match: m.id, game: j + 1 }, '1-0'));
  }
  throw new Error('the bracket did not finish');
}

/** Every game reference of a tournament and its Round tag (null: no game there). */
function tags(s: TournamentState): { ref: GameRef; tag: string }[] {
  const refs: GameRef[] =
    s.format === 'ko' || s.format === 'dko'
      ? s.matches.flatMap((m) => m.games.map((_, j) => ({ match: m.id, game: j + 1 })))
      : s.rounds.flatMap((r, i) => r.games.map((_, b) => ({ round: i + 1, board: b + 1 })));
  return refs.flatMap((ref) => {
    const g = tourGame(ID, s, ref);
    return g ? [{ ref, tag: g.tag }] : [];
  });
}

afterEach(() => setLanguage('en'));

describe('tournament games in the Library', () => {
  it('Swiss and round robin: the Round is "round.board", one per game', () => {
    let s = make('swiss', 7, { rounds: 3 });
    for (let r = 1; r <= 3; r++) {
      s = must(nextRound(s));
      s.rounds[r - 1].games.forEach((_, b) => (s = must(setResult(s, { round: r, board: b + 1 }, '1/2'))));
    }
    const t = tags(s);
    expect(t).toHaveLength(9);
    expect(new Set(t.map((x) => x.tag)).size).toBe(9);
    expect(t[4]).toEqual({ ref: { round: 2, board: 2 }, tag: '2.2' });
    expect(tourGame(ID, s, { round: 2, board: 2 })?.key).toBe(`tour:${ID}/2.2`);
    expect(tourGame(ID, s, { round: 4, board: 1 })).toBeNull();

    const rr = make('rr', 5);
    expect(new Set(tags(rr).map((x) => x.tag)).size).toBe(tags(rr).length);
  });

  it('knockout: "round.match.game", the match numbered among the matches drawn, as on screen; a bye has no game', () => {
    const s = playOut(make('ko', 6, { gamesPerMatch: 2 }));
    const t = tags(s);
    expect(new Set(t.map((x) => x.tag)).size).toBe(t.length);
    for (const m of s.matches) {
      const g = tourGame(ID, s, { match: m.id, game: 1 });
      if (m.a === 'bye' || m.b === 'bye') {
        expect(g).toBeNull();
        continue;
      }
      expect(g?.tag).toBe(`${m.round}.${matchNo(s, m)}.1`);
      expect(g?.key).toBe(`tour:${ID}/${m.id}.1`);
      // the name on screen has the same number ("Semi-final 2", "Round 1 · match 2"; the final has none)
      if (m.round < s.settings.rounds) expect(matchName(s, m)).toMatch(new RegExp(`\\b${matchNo(s, m)}$`));
    }
    // round 1 of 6 players: 2 matches drawn (numbered 1 and 2), 2 byes; White wins every game, so 1-1 and an Armageddon game
    expect(t.filter((x) => x.tag.startsWith('1.')).map((x) => x.tag)).toEqual(['1.1.1', '1.1.2', '1.1.3', '1.2.1', '1.2.2', '1.2.3']);
  });

  it('double knockout: the bracket, its round and the match as on screen ("W2.1"), the finals "GF"; unique across both brackets', () => {
    const s = playOut(make('dko', 6));
    const t = tags(s);
    expect(t.length).toBeGreaterThan(8);
    expect(new Set(t.map((x) => x.tag)).size).toBe(t.length);
    for (const m of s.matches) {
      const g = tourGame(ID, s, { match: m.id, game: 1 });
      if (!g) continue;
      // the same time slot has matches in both brackets: the bracket letter keeps them apart
      expect(g.tag).toBe(m.id === 'GF' || m.id === 'GF2' ? `${m.id}.1` : `${matchName(s, m)}.1`);
    }
    expect(t.some((x) => x.tag.startsWith('L'))).toBe(true);
    expect(t.some((x) => x.tag === 'GF.1')).toBe(true);
  });

  it('the PGN it starts with: name, day of the round, Round, players, ratings when there are, the clock and the result', () => {
    let s = make('swiss', 4, { rounds: 3 });
    s = must(nextRound(s));
    s = must(setResult(s, { round: 1, board: 1 }, '1/2'));
    const doc: TournamentDoc = {
      v: 1,
      rev: 2,
      state: s,
      meta: { created: '', updated: '', clock: { minutes: 10, increment: 5 }, dates: { 1: '2026-12-19' } },
    };
    const g = tourGame(ID, s, { round: 1, board: 1 })!;
    const name = (id: number) => s.players.find((p) => p.id === id)!;
    const pgn = tourGamePgn(doc, g);
    expect(pgn).toContain('[Event "Club \\"B\\""]');
    expect(pgn).toContain('[Date "2026.12.19"]');
    expect(pgn).toContain('[Round "1.1"]');
    expect(pgn).toContain(`[White "${name(g.white).name}"]`);
    expect(pgn).toContain(`[Black "${name(g.black).name}"]`);
    expect(pgn).toContain('[Result "1/2-1/2"]');
    expect(pgn).toContain('[TimeControl "600+5"]');
    for (const [tag, id] of [
      ['WhiteElo', g.white],
      ['BlackElo', g.black],
    ] as const) {
      const r = name(id).rating;
      if (r) expect(pgn).toContain(`[${tag} "${r}"]`);
      else expect(pgn).not.toContain(`[${tag} `);
    }
    expect(pgn.trimEnd().endsWith('1/2-1/2')).toBe(true);
    // a round without a day yet, a game without a result yet
    const g2 = tourGame(ID, s, { round: 1, board: 2 })!;
    const p2 = tourGamePgn({ ...doc, meta: { ...doc.meta, dates: {} } }, g2);
    expect(p2).toContain('[Date "????.??.??"]');
    expect(p2).toContain('[Result "*"]');
  });
});
