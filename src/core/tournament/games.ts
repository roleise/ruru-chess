/**
 * The games of a private tournament in the Library ("Enter the game"): which game a reference names, the key that
 * links it to its database game (core/autosave.ts), its Round and the PGN headers it starts with. The Round is
 * unique in the tournament and numbered as on screen: "3.2" (round 3, board 2), in a knockout "2.1.1" (round 2,
 * match 1, game 1), in a double knockout "W2.1.1" or "L3.2.1" (bracket round, match, game) and "GF.1", "GF2.1".
 */
import { tourSaveKey } from '../autosave.ts';
import type { TournamentDoc } from './doc.ts';
import type { GameRef } from './state.ts';
import type { Match, Result, TournamentState } from './types.ts';

/** A match with two players (no bye) is drawn in the bracket and numbered in its round. */
export const drawn = (m: Match) => m.a !== 'bye' && m.b !== 'bye';

/**
 * Number of a match among the drawn matches of its round (double knockout: of its bracket round), from 1; 0 for a
 * match with a bye.
 */
export function matchNo(s: TournamentState, m: Match): number {
  const [, br, r] = /^([WL])(\d+)-/.exec(m.id) ?? [];
  const same = s.format === 'dko' ? (x: Match) => br !== undefined && x.id.startsWith(`${br}${r}-`) : (x: Match) => x.round === m.round;
  return s.matches.filter((x) => same(x) && drawn(x)).indexOf(m) + 1;
}

export interface TourGame {
  /** the key of its link to the database game */
  key: string;
  /** the round (knockouts: time slot) it belongs to, for its date */
  round: number;
  white: number;
  black: number;
  result: Result | null;
  /** PGN Round */
  tag: string;
}

/** The game a reference names in tournament `id`, null when there is none (or a player is not known yet). */
export function tourGame(id: string, s: TournamentState, ref: GameRef): TourGame | null {
  const key = tourSaveKey(id, ref);
  if ('round' in ref) {
    const g = s.rounds[ref.round - 1]?.games[ref.board - 1];
    return g ? { key, round: ref.round, white: g.white, black: g.black, result: g.result, tag: `${ref.round}.${ref.board}` } : null;
  }
  const m = s.matches.find((x) => x.id === ref.match);
  const g = m?.games[ref.game - 1];
  if (!m || !g || !drawn(m) || typeof m.a !== 'number' || typeof m.b !== 'number') return null;
  const [, br, r] = /^([WL])(\d+)-/.exec(m.id) ?? [];
  const at = m.id === 'GF' || m.id === 'GF2' ? m.id : s.format === 'dko' ? `${br}${r}.${matchNo(s, m)}` : `${m.round}.${matchNo(s, m)}`;
  return { key, round: m.round, white: g.white, black: g.black, result: g.result, tag: `${at}.${ref.game}` };
}

/** PGN result of a result of the tournament ('*' while there is none). */
export const pgnResult = (r: Result | null): string => (r === '1-0' || r === '0-1' ? r : r === '1/2' ? '1/2-1/2' : '*');

/** The PGN a tournament game starts with in the Library: the headers, no moves yet. */
export function tourGamePgn(doc: TournamentDoc, g: TourGame): string {
  const s = doc.state;
  const player = (id: number) => s.players.find((p) => p.id === id);
  const day = doc.meta.dates[g.round];
  const { minutes, increment } = doc.meta.clock;
  const tags: [string, string][] = [
    ['Event', s.name],
    ['Site', '?'],
    ['Date', day ? day.replace(/-/g, '.') : '????.??.??'],
    ['Round', g.tag],
    ['White', player(g.white)?.name ?? '?'],
    ['Black', player(g.black)?.name ?? '?'],
    ['Result', pgnResult(g.result)],
  ];
  const we = player(g.white)?.rating;
  const be = player(g.black)?.rating;
  if (we) tags.push(['WhiteElo', String(we)]);
  if (be) tags.push(['BlackElo', String(be)]);
  tags.push(['TimeControl', `${minutes * 60}+${increment}`]);
  const q = (v: string) => `\x22${v.replace(/[\\\x22]/g, (c) => `\\${c}`)}\x22`;
  return `${tags.map(([k, v]) => `[${k} ${q(v)}]`).join('\n')}\n\n${pgnResult(g.result)}\n`;
}
