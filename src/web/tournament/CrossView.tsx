/**
 * "Table" page of a round-robin: the cross table after the last complete round (or the round it ended after), with
 * the tie-breaks in the order they apply, and the rounds still to play. Every row adds up to its points: what comes
 * after that round, results already entered and forfeits from announced absences too, shows as still to play.
 */
import { Info } from 'lucide-react';
import { standings, standingsRound } from '../../core/tournament/standings.ts';
import { gamePoints, isPlayed, type Game } from '../../core/tournament/types.ts';
import { L, Lv } from '../i18n.ts';
import { AutoPill, Medal, ResultPick, Sw } from './RoundView.tsx';
import type { TourCtx } from './store.ts';
import { dec, half, resultLabel, rrTieBreaks } from './texts.ts';

export function CrossView({ ctx }: { ctx: TourCtx }) {
  const s = ctx.doc.state;
  const n = s.rounds.length;
  const k = standingsRound(s);
  const ended = s.ended !== undefined;
  const rows = new Map(standings(s, k).map((x) => [x.player, x]));
  const players = [...s.players].sort((a, b) => a.seedNo - b.seedNo);
  const nameOf = (id: number) => s.players.find((p) => p.id === id)?.name ?? '';
  // the games of each pair in round order (two in a double round-robin)
  const games = new Map<string, { g: Game; r: number }[]>();
  s.rounds.forEach((round, i) =>
    round.games.forEach((g) => {
      for (const key of [`${g.white}-${g.black}`, `${g.black}-${g.white}`]) games.set(key, [...(games.get(key) ?? []), { g, r: i + 1 }]);
    }),
  );
  const cell = (p: number, q: number) =>
    (games.get(`${p}-${q}`) ?? []).map(({ g, r }) => {
      if (r > k || g.result === null) {
        return ended ? (
          <span key={r} className="np" title={L('Δεν παίχτηκε', 'Not played')} />
        ) : (
          <span key={r} className="wait" title={Lv('Γύρος {n}', 'Round {n}', { n: r })}>
            ·
          </span>
        );
      }
      const pts = gamePoints(g.result, g.white === p);
      const played = isPlayed(g.result);
      return (
        <span key={r} className={pts === 1 ? 'w1' : pts === 0 ? 'w0' : undefined} title={played ? undefined : L('Δεν παίχτηκε', 'Not played')}>
          {played ? half(pts) : pts ? '+' : '-'}
        </span>
      );
    });
  const TB = rrTieBreaks();

  return (
    <div className="tour-grid-r side">
      <section className="kb-card">
        <div className="kb-card-h">
          <h2>{k ? Lv('Πίνακας μετά τον γύρο {n}', 'Crosstable after round {n}', { n: k }) : L('Πίνακας', 'Crosstable')}</h2>
        </div>
        <div className="tour-tw">
          <table className="tour-t tour-xt">
            <thead>
              <tr>
                <th className="r">{L('Αρ.', 'No.')}</th>
                <th>{L('Παίκτης', 'Player')}</th>
                {players.map((q) => (
                  <th key={q.id} className="cell">
                    {q.seedNo}
                  </th>
                ))}
                <th className="cell sum">{L('Βαθμοί', 'Points')}</th>
                {TB.map(([key, label, tip]) => (
                  <th key={key} className="r">
                    <abbr title={tip}>{label}</abbr>
                  </th>
                ))}
                <th className="r">{L('Θέση', 'Place')}</th>
              </tr>
            </thead>
            <tbody>
              {players.map((p) => {
                const x = rows.get(p.id);
                return (
                  <tr key={p.id}>
                    <td className="r tour-muted tnum">{p.seedNo}</td>
                    <td className="nowrap">
                      <b>{p.name}</b>
                      {p.rating !== undefined && <span className="tour-elo">{p.rating}</span>}
                      {p.withdrawn !== undefined && <span className="tour-muted small"> {L('αποχώρησε', 'withdrew')}</span>}
                    </td>
                    {players.map((q) => (
                      <td key={q.id} className={`cell${q.id === p.id ? ' diag' : ''}`}>
                        {q.id !== p.id && cell(p.id, q.id)}
                      </td>
                    ))}
                    <td className="cell sum">{half(x?.points ?? 0)}</td>
                    {TB.map(([key]) => (
                      <td key={key} className={`r tnum${key === 'de' ? ' tour-muted' : ''}`}>
                        {!x ? '' : key === 'de' ? (x.de === null ? '' : dec(x.de)) : dec(x.tb[key])}
                      </td>
                    ))}
                    <td className="r">{k > 0 && x && <Medal rank={x.rank} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="tour-legend">
          <span>
            <b>{L('Ισοβαθμίες', 'Tie-breaks')}</b> {L('με αυτή τη σειρά:', 'in this order:')}
          </span>
          {TB.map(([key, label, , legend]) => (
            <span key={key}>
              <b>{label}</b> {legend}
            </span>
          ))}
          <span>
            <b>+ -</b> {L('χωρίς παρτίδα', 'not played')}
          </span>
          {ended ? (
            <span>{Lv('Κενές θέσεις: παρτίδες που δεν παίχτηκαν, γιατί το τουρνουά τελείωσε μετά τον γύρο {n}.', 'Empty places: games not played, as the tournament ended after round {n}.', { n: k })}</span>
          ) : k < n ? (
            <span>
              {k + 1 === n
                ? Lv('Οι θέσεις με · παίζονται στον γύρο {n}.', 'The places with · are played in round {n}.', { n })
                : Lv('Οι θέσεις με · παίζονται στους γύρους {a} έως {b}.', 'The places with · are played in rounds {a} to {b}.', { a: k + 1, b: n })}
            </span>
          ) : null}
        </div>
      </section>
      <div className="tour-stack">
        {ended || k >= n ? (
          <div className="kb-callout tour-info">
            <Info size={16} aria-hidden />
            <span>
              {ended
                ? Lv('Το τουρνουά τελείωσε μετά τον γύρο {n}. Οι παρτίδες που έμειναν δεν παίχτηκαν και δεν μετράνε.', 'The tournament ended after round {n}. The games left were not played and do not count.', { n: k })
                : L('Όλοι οι γύροι παίχτηκαν. Το τουρνουά τελείωσε.', 'Every round was played. The tournament is over.')}{' '}
              {ended && (
                <button type="button" className="kb-link" onClick={() => ctx.act({ op: 'end', on: false })}>
                  {L('Συνέχισε το τουρνουά', 'Resume the tournament')}
                </button>
              )}
            </span>
          </div>
        ) : (
          <section className="kb-card">
            <div className="kb-card-h">
              <h2>{L('Επόμενοι γύροι', 'Next rounds')}</h2>
              <span className="tour-note">{L('βγήκαν από την αρχή', 'made at the start')}</span>
            </div>
            <div className="tour-next">
              {s.rounds.slice(k).map((round, j) => {
                const r = k + j + 1;
                const rest = round.byes.find((b) => b.kind === 'rest');
                return (
                  <div key={r}>
                    <h3>
                      {Lv('Γύρος {n}', 'Round {n}', { n: r })}
                      {j === 0 && <span className="kb-pill">{L('τώρα', 'now')}</span>}
                    </h3>
                    {round.games.map((g, i) => (
                      <div key={i} className="tour-gm">
                        <span className="tour-pl r">
                          <span className="tour-pn">{nameOf(g.white)}</span>
                          <Sw white />
                        </span>
                        <span className="c">
                          {g.auto ? (
                            <AutoPill s={s} g={g} round={r} />
                          ) : j === 0 && (g.result === null || isPlayed(g.result)) ? (
                            <ResultPick sm value={g.result} onPick={(x) => ctx.act({ op: 'setResult', ref: { round: r, board: i + 1 }, result: x })} />
                          ) : g.result !== null ? (
                            <span className={`kb-pill${isPlayed(g.result) ? ' plain' : ' warn'}`}>{resultLabel(g.result)}</span>
                          ) : (
                            <span className="tour-muted small">{Lv('Σκ. {n}', 'Bd. {n}', { n: i + 1 })}</span>
                          )}
                        </span>
                        <span className="tour-pl">
                          <Sw white={false} />
                          <span className="tour-pn">{nameOf(g.black)}</span>
                        </span>
                      </div>
                    ))}
                    {rest && <p className="tour-muted small tour-rest">{Lv('Ρεπό: {name}', 'Bye: {name}', { name: nameOf(rest.player) })}</p>}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
