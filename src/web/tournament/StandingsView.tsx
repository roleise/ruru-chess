/**
 * "Standings" page of a Swiss tournament, after a complete round: points, the result of every round (colour,
 * opponent's seed number, points) and the tie-breaks in the order they apply. Every row adds up to its points.
 */
import { useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { missingResult } from '../../core/tournament/assist.ts';
import { completedRounds, standings } from '../../core/tournament/standings.ts';
import { gamePoints, isPlayed, type TournamentState } from '../../core/tournament/types.ts';
import { L, Lv } from '../i18n.ts';
import { Medal, Sw } from './RoundView.tsx';
import type { TourCtx } from './store.ts';
import { dec, half, swissTieBreaks } from './texts.ts';

/** One round of one player: the game, a bye or absence, the rounds before joining or after withdrawing. */
function RoundCell({ s, id, r }: { s: TournamentState; id: number; r: number }) {
  const round = s.rounds[r - 1];
  const g = round.games.find((x) => x.white === id || x.black === id);
  if (g && g.result !== null) {
    const white = g.white === id;
    const opp = s.players.find((p) => p.id === (white ? g.black : g.white));
    const pts = gamePoints(g.result, white);
    const played = isPlayed(g.result);
    return (
      <span className="tour-rc" title={played ? undefined : L('Δεν παίχτηκε', 'Not played')}>
        <Sw white={white} />
        <span>{opp?.seedNo}</span>
        <b>{played ? half(pts) : pts ? '+' : '-'}</b>
      </span>
    );
  }
  const b = round.byes.find((x) => x.player === id);
  if (b && b.kind !== 'rest') {
    const pab = b.kind === 'pab';
    return (
      <span className="tour-rc bye" title={pab ? L('Ρεπό', 'Bye') : L('Απουσία', 'Absent')}>
        <b>
          {pab ? L('ρ', 'b') : L('α', 'a')} {half(b.points)}
        </b>
      </span>
    );
  }
  const p = s.players.find((x) => x.id === id);
  if (p && r < p.joined) {
    return (
      <span className="tour-rc bye" title={Lv('Μπήκε από τον γύρο {j}', 'Joined from round {j}', { j: p.joined })}>
        <b>{half(s.settings.latePoints)}</b>
      </span>
    );
  }
  // no game in the round: withdrew before it, or (a withdrawal undone after the round was paired) simply no game
  const gone = p?.withdrawn !== undefined && p.withdrawn < r;
  return (
    <span className="tour-rc bye" title={gone ? L('Αποχώρηση', 'Withdrew') : L('Χωρίς παρτίδα', 'No game')}>
      <b>0</b>
    </span>
  );
}

export function StandingsView({ ctx }: { ctx: TourCtx }) {
  const s = ctx.doc.state;
  const k = completedRounds(s);
  const [pick, setPick] = useState<number | null>(null);
  // a round completed meanwhile moves the standings on
  useEffect(() => setPick(null), [k]);
  const upTo = pick !== null && pick <= k ? pick : k;
  const missing = missingResult(s);
  const rows = standings(s, upTo);
  const byId = new Map(s.players.map((p) => [p.id, p]));
  const rounds = Array.from({ length: upTo }, (_, i) => i + 1);
  const TB = swissTieBreaks();

  return (
    <section className="kb-card">
      <div className="kb-card-h tour-rhead">
        <h2>{upTo ? Lv('Κατάταξη μετά τον γύρο {n}', 'Standings after round {n}', { n: upTo }) : L('Κατάταξη', 'Standings')}</h2>
        {s.rounds.length > 0 && (
          <div className="tour-inrow end">
            <span className="tour-muted small">{L('Μετά τον γύρο', 'After round')}</span>
            <div className="kb-sgc tour-sgc-sm" role="group" aria-label={L('Μετά τον γύρο', 'After round')}>
              {s.rounds.map((_, i) => (
                <button key={i} type="button" aria-pressed={i + 1 === upTo} disabled={i + 1 > k} title={i + 1 > k ? L('Λείπουν αποτελέσματα', 'Results are missing') : undefined} onClick={() => setPick(i + 1)}>
                  {i + 1}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {missing && (
        <p className="tour-ferr warn tour-miss">
          <TriangleAlert size={14} aria-hidden />
          {Lv('Λείπει αποτέλεσμα: γύρος {r}, σκακιέρα {b}', 'Result missing: round {r}, board {b}', { r: missing.round, b: missing.board })}
        </p>
      )}
      {upTo === 0 ? (
        <p className="tour-note pad">{L('Η κατάταξη βγαίνει μόλις περαστούν όλα τα αποτελέσματα του γύρου 1.', 'The standings come once every result of round 1 is in.')}</p>
      ) : (
        <>
          <div className="tour-tw">
            <table className="tour-t tour-st">
              <thead>
                <tr>
                  <th className="r">{L('Θέση', 'Place')}</th>
                  <th className="r">{L('Αρ.', 'No.')}</th>
                  <th>{L('Παίκτης', 'Player')}</th>
                  <th className="r">{L('Βαθμοί', 'Points')}</th>
                  {rounds.map((r) => (
                    <th key={r}>{Lv('Γύρος {n}', 'Round {n}', { n: r })}</th>
                  ))}
                  {TB.map(([key, label, tip]) => (
                    <th key={key} className="r">
                      <abbr title={tip}>{label}</abbr>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => {
                  const p = byId.get(x.player);
                  return (
                    <tr key={x.player} className={x.rank <= 3 ? 'top' : undefined}>
                      <td className="r">
                        <Medal rank={x.rank} />
                      </td>
                      <td className="r tour-muted tnum">{p?.seedNo}</td>
                      <td>
                        <b>{p?.name}</b>
                        {p?.rating !== undefined && <span className="tour-elo">{p.rating}</span>}
                        {p?.withdrawn !== undefined && <span className="tour-muted small"> {L('αποχώρησε', 'withdrew')}</span>}
                      </td>
                      <td className="r tour-ptsb tnum">{half(x.points)}</td>
                      {rounds.map((r) => (
                        <td key={r}>
                          <RoundCell s={s} id={x.player} r={r} />
                        </td>
                      ))}
                      {TB.map(([key]) => (
                        <td key={key} className={`r tnum${key === 'de' ? ' tour-muted' : ''}`}>
                          {key === 'de' ? (x.de === null ? '' : dec(x.de)) : dec(x.tb[key])}
                        </td>
                      ))}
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
              <Sw white />/<Sw white={false} /> {L('χρώμα · αριθμός = αριθμός κλήρωσης του αντιπάλου', "colour · number = opponent's seed number")}
            </span>
            <span>
              <b>{L('ρ', 'b')}</b> {L('ρεπό', 'bye')} · <b>{L('α', 'a')}</b> {L('απουσία', 'absent')} · <b>+ -</b> {L('χωρίς παρτίδα', 'not played')}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
