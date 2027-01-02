/**
 * The games entered in the Library ("Enter the game") whose result is not the tournament's: the page asks which one
 * stays, the tournament's first. A game without a result yet in the Library asks nothing.
 */
import { useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { GameRef } from '../../core/tournament/state.ts';
import { isPlayed, type Game, type Result } from '../../core/tournament/types.ts';
import { api, onServerEvent } from '../api.ts';
import { L, Lv } from '../i18n.ts';
import type { TourCtx } from './store.ts';
import { matchName, resultLabel } from './texts.ts';

type Entered = { ref: GameRef; dbId: string; gameId: number; result: string };

const FROM_PGN: Record<string, Result> = { '1-0': '1-0', '0-1': '0-1', '1/2-1/2': '1/2' };

export function GameCheck({ ctx }: { ctx: TourCtx }) {
  const { doc } = ctx;
  const s = doc.state;
  const db = doc.meta.db?.id;
  const [games, setGames] = useState<Entered[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    api.get<{ games: Entered[] }>(`/api/tournaments/${doc.id}/games`).then(
      (o) => live && setGames(o.games),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [doc.id, doc.rev, tick]);
  // a game saved on its board changes its database
  useEffect(() => (db ? onServerEvent('db', (m: { id: string }) => m.id === db && setTick((t) => t + 1)) : undefined), [db]);

  const differ = games.flatMap((e) => {
    const lib = FROM_PGN[e.result];
    if (!lib) return [];
    let where: string;
    let g: Game | undefined;
    if ('round' in e.ref) {
      g = s.rounds[e.ref.round - 1]?.games[e.ref.board - 1];
      where = Lv('Γύρος {r}, σκακιέρα {b}', 'Round {r}, board {b}', { r: e.ref.round, b: e.ref.board });
    } else {
      const ref = e.ref;
      const m = s.matches.find((x) => x.id === ref.match);
      g = m?.games[ref.game - 1];
      where = !m ? '' : m.games.length > 1 ? Lv('{match}, παρτίδα {n}', '{match}, game {n}', { match: matchName(s, m), n: ref.game }) : matchName(s, m);
    }
    // a forfeit (by hand or from an absence) is not a game played
    if (!g || g.auto || (g.result !== null && !isPlayed(g.result)) || g.result === lib) return [];
    return [{ ref: e.ref, key: `${e.dbId}/${e.gameId}`, tour: g.result, lib, where }];
  });
  if (!differ.length) return null;

  const again = () => setTick((t) => t + 1);
  const keep = (ref: GameRef) => void api.post(`/api/tournaments/${doc.id}/game/keep`, { ref }).then(again, again);
  const take = (ref: GameRef, r: Result) => ctx.act({ op: 'setResult', ref, result: r });
  return (
    <div className="tour-check">
      {differ.map((x) => (
        <div key={x.key} className="kb-callout warn tour-err">
          <TriangleAlert size={16} aria-hidden />
          <span>
            {x.tour === null
              ? Lv('{where}: η παρτίδα στη Βιβλιοθήκη έχει {lib}, το τουρνουά δεν έχει ακόμα αποτέλεσμα.', '{where}: the game in the Library has {lib}, the tournament has no result yet.', {
                  where: x.where,
                  lib: resultLabel(x.lib),
                })
              : Lv('{where}: η παρτίδα στη Βιβλιοθήκη έχει {lib}, το τουρνουά {tour}.', '{where}: the game in the Library has {lib}, the tournament {tour}.', {
                  where: x.where,
                  lib: resultLabel(x.lib),
                  tour: resultLabel(x.tour),
                })}
          </span>
          {x.tour !== null && (
            <button
              type="button"
              className="kb-btn sm primary"
              title={L('Η παρτίδα στη Βιβλιοθήκη παίρνει το αποτέλεσμα του τουρνουά.', 'The game in the Library gets the result of the tournament.')}
              onClick={() => keep(x.ref)}
            >
              {Lv('Κράτα {result}', 'Keep {result}', { result: resultLabel(x.tour) })}
            </button>
          )}
          <button
            type="button"
            className={`kb-btn sm${x.tour === null ? ' primary' : ''}`}
            title={L('Το τουρνουά παίρνει το αποτέλεσμα της παρτίδας.', 'The tournament gets the result of the game.')}
            onClick={() => take(x.ref, x.lib)}
          >
            {Lv('Βάλε {result}', 'Use {result}', { result: resultLabel(x.lib) })}
          </button>
        </div>
      ))}
    </div>
  );
}
