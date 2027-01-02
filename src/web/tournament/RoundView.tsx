/**
 * "Rounds" page of a Swiss or round-robin tournament: the rounds strip, the pairings of the chosen round with their
 * results, the players without a game, and (Swiss) the next pairing. The games are played on real boards; here only
 * the result is entered. A round-robin has every round from the start, and announced absences and withdrawals give
 * forfeits there on their own.
 */
import { useState } from 'react';
import { Bot, Check, ChevronRight, Eye, FastForward, Globe, Info, MoreHorizontal, Swords, Undo2 } from 'lucide-react';
import { missingResult, pairPlan, type PairChoice } from '../../core/tournament/assist.ts';
import { standings, standingsRound } from '../../core/tournament/standings.ts';
import { isPlayed, type Game, type Result, type TournamentState } from '../../core/tournament/types.ts';
import { ContextMenu, type MenuItem } from '../components/ui.tsx';
import { L, Lv } from '../i18n.ts';
import { PairingDialog } from './PairingDialog.tsx';
import { refKey, type TourCtx } from './store.ts';
import { half, resultLabel, roundAway } from './texts.ts';

const nameOf = (s: TournamentState, id: number) => s.players.find((p) => p.id === id)?.name ?? '';

/** Colour circle: white or black. */
export const Sw = ({ white }: { white: boolean }) => <i className={`tour-sw${white ? '' : ' b'}`} aria-hidden />;

/** Rank 1 to 3 as a medal, the others as a number. */
export const Medal = ({ rank }: { rank: number }) => (rank <= 3 ? <span className={`tour-medal m${rank}`}>{rank}</span> : <>{rank}</>);

/** The three results of a played game; a click on the chosen one does nothing. */
export function ResultPick({ value, onPick, sm, disabled }: { value: Result | null; onPick: (r: Result) => void; sm?: boolean; disabled?: boolean }) {
  const opts: [Result, string, string][] = [
    ['1-0', '1-0', L('Κέρδισαν τα Λευκά', 'White won')],
    ['1/2', '½', L('Ισοπαλία', 'Draw')],
    ['0-1', '0-1', L('Κέρδισαν τα Μαύρα', 'Black won')],
  ];
  return (
    <span className={`tour-res${sm ? ' sm' : ''}`} role="group" aria-label={L('Αποτέλεσμα', 'Result')}>
      {opts.map(([r, label, title]) => (
        <button key={r} type="button" title={title} aria-pressed={value === r} disabled={disabled} onClick={() => value !== r && onPick(r)}>
          {label}
        </button>
      ))}
    </span>
  );
}

/**
 * Menu of one game: the results of a game that was not played, entering its moves ("Enter the game") and clearing the
 * result. A knockout has no -/-.
 */
export function gameMenu(result: Result | null, set: (r: Result | null) => void, double: boolean, enter: () => void): MenuItem[] {
  const ff = (r: Result, label: string): MenuItem => ({ label, shortcut: resultLabel(r), checked: result === r, onClick: () => set(r) });
  return [
    { label: L('Δεν παίχτηκε', 'Not played'), heading: true },
    ff('+-', L('Δεν ήρθαν τα Μαύρα', 'Black did not come')),
    ff('-+', L('Δεν ήρθαν τα Λευκά', 'White did not come')),
    ...(double ? [ff('--', L('Δεν ήρθε κανείς', 'Neither came'))] : []),
    { label: '', separator: true },
    // the moves of a game played (not of a forfeit), in the tournament's database in the Library
    { label: L('Πέρασε την παρτίδα (κινήσεις)', 'Enter the game (moves)'), disabled: result !== null && !isPlayed(result), onClick: enter },
    { label: L('Καθάρισε το αποτέλεσμα', 'Clear the result'), disabled: result === null, onClick: () => set(null) },
  ];
}

/** Forfeit given on its own: the side that is out withdrew or announced an absence; both change on the Players page. */
export function AutoPill({ s, g, round, wide }: { s: TournamentState; g: Game; round: number; wide?: boolean }) {
  const r = resultLabel(g.result!);
  const gone = (id: number) => {
    const w = s.players.find((p) => p.id === id)?.withdrawn;
    return w !== undefined && round > w;
  };
  const out = g.result === '-+' ? [g.white] : g.result === '+-' ? [g.black] : [g.white, g.black];
  const withdrew = out.every(gone);
  return (
    <span
      className={`kb-pill tour-auto${wide ? ' tour-ff' : ''}`}
      title={
        withdrew
          ? L('Αποχώρησε: χάνει με forfeit. Αλλάζει από τη σελίδα Παίκτες.', 'Withdrew: lost by forfeit. It changes on the Players page.')
          : L('Δηλωμένη απουσία: χάνει με forfeit. Αλλάζει από τη σελίδα Παίκτες.', 'Announced absence: lost by forfeit. It changes on the Players page.')
      }
    >
      {withdrew ? Lv('{r} · αποχώρηση', '{r} · withdrew', { r }) : Lv('{r} · απουσία', '{r} · absent', { r })}
    </span>
  );
}

export function RoundView({ ctx }: { ctx: TourCtx }) {
  const s = ctx.doc.state;
  const rr = s.format === 'rr';
  const ended = s.ended !== undefined;
  const n = s.rounds.length;
  const R = s.settings.rounds;
  const k = standingsRound(s);
  // round-robin: the round being played (or the one it ended after); Swiss: the last round paired
  const current = rr ? Math.max(1, Math.min(n, s.ended ?? k + 1)) : n;
  const [pick, setPick] = useState<number | null>(rr ? current : null);
  const [menu, setMenu] = useState<{ x: number; y: number; board: number } | null>(null);
  const [plan, setPlan] = useState<PairChoice | null>(null);
  // a new pairing (or one cancelled), or a round-robin built again with a new player
  const [forN, setForN] = useState(n);
  if (forN !== n) {
    setForN(n);
    setPick(rr ? current : null);
  }
  const sel = pick !== null && pick <= n ? pick : current;
  // round-robin ended early: the rounds after the end were not played, forfeits given on their own included
  const gone = (r: number) => s.ended !== undefined && r > s.ended;
  const missing = missingResult(s);

  const pairNext = () => {
    const p = pairPlan(s);
    if (p.kind === 'ok' || p.kind === 'error') ctx.act({ op: 'nextRound' });
    else setPlan(p);
  };
  const complete = (r: number) => s.rounds[r - 1].games.every((g) => g.result !== null);
  const next = rr ? (
    sel < n && (
      <button type="button" className={`kb-btn${complete(sel) ? ' primary' : ''}`} onClick={() => setPick(sel + 1)}>
        {Lv('Γύρος {n}', 'Round {n}', { n: sel + 1 })}
        <ChevronRight aria-hidden />
      </button>
    )
  ) : n < R ? (
      <button
        type="button"
        className="kb-btn primary"
        disabled={missing !== null}
        title={missing ? Lv('Πέρασε όλα τα αποτελέσματα του γύρου {n}', 'Enter every result of round {n}', { n: missing.round }) : undefined}
        onClick={pairNext}
      >
        {Lv('Ζευγάρια γύρου {n}', 'Pairings of round {n}', { n: n + 1 })}
        <ChevronRight aria-hidden />
      </button>
    ) : null;
  const dialog = plan && <PairingDialog ctx={ctx} plan={plan} onClose={() => setPlan(null)} />;

  if (n === 0) {
    return (
      <section className="kb-card tour-cardb">
        <p className="tour-note">{L('Δεν έχουν βγει ζευγάρια ακόμα.', 'There are no pairings yet.')}</p>
        <div>{next}</div>
        {dialog}
      </section>
    );
  }

  const round = s.rounds[sel - 1];
  // round-robin: rounds ahead may already hold forfeits, so the points stop at the standings round
  const before = new Map(standings(s, rr ? Math.min(sel - 1, k) : sel - 1).map((x) => [x.player, x.points]));
  const done = gone(sel) ? 0 : round.games.filter((g) => g.result !== null).length;
  const table = standings(s, k);
  const set = (board: number, r: Result | null) => ctx.act({ op: 'setResult', ref: { round: sel, board }, result: r });
  const playerObj = (id: number) => s.players.find((p) => p.id === id);
  const player = (id: number, white: boolean, right: boolean) => {
    const p = playerObj(id);
    return (
      <span className={`tour-pl${right ? ' r' : ''}`}>
        {!right && <Sw white={white} />}
        <span className="tour-pn">
          {p?.bot && <Bot size={13} className="tour-bot-ic" aria-hidden />}
          {p?.name ?? ''}
          {p?.rating !== undefined && <span className="tour-elo">{p.rating}</span>}
        </span>
        <span className="tour-pts">{half(before.get(id) ?? 0)}</span>
        {right && <Sw white={white} />}
      </span>
    );
  };
  const pendingBotRefs = gone(sel) || ctx.isOtb
    ? []
    : round.games
        .map((g, i) => ({ g, board: i + 1 }))
        .filter(({ g }) => g.result === null && !g.auto && Boolean(playerObj(g.white)?.bot) && Boolean(playerObj(g.black)?.bot))
        .map(({ board }) => ({ round: sel, board }));
  const runningInRound = pendingBotRefs.some((r) => ctx.liveMoves?.has(refKey(r)));
  const away = roundAway(s, sel);
  const last = sel === n;
  const started = round.games.some((g) => g.result !== null);
  const date = ctx.doc.meta.dates[sel] ?? '';

  return (
    <div className="tour-grid-r">
      <section className="kb-card">
        <div className="kb-card-h tour-rhead">
          <div className="tour-rstrip" role="group" aria-label={L('Γύρος', 'Round')}>
            <span className="tour-muted small">{L('Γύρος', 'Round')}</span>
            {Array.from({ length: Math.max(R, n) }, (_, i) => i + 1).map((i) => {
              if (i > n)
                return (
                  <span key={i} className="tour-rchip fut" title={L('Δεν έχει ζευγάρια ακόμα', 'Not paired yet')}>
                    {i}
                  </span>
                );
              const full = complete(i) && !gone(i);
              return (
                <button key={i} type="button" className={`tour-rchip${full ? ' done' : ''}`} aria-pressed={i === sel} onClick={() => setPick(i)}>
                  {full && i !== sel && <Check aria-hidden />}
                  {i}
                </button>
              );
            })}
          </div>
          <div className="tour-inrow end">
            <div className="tour-prog">
              <span>{Lv('{k} από {m} αποτελέσματα', '{k} of {m} results', { k: done, m: round.games.length })}</span>
              <span className={`kb-bar${done === round.games.length ? ' ok' : ''}`}>
                <i style={{ width: `${round.games.length ? (100 * done) / round.games.length : 100}%` }} />
              </span>
            </div>
            {pendingBotRefs.length > 0 && !runningInRound && ctx.watchLiveBots && (
              <button
                type="button"
                className="kb-btn primary"
                onClick={() => ctx.watchLiveBots?.(pendingBotRefs)}
                title={L('Παρακολούθησε ζωντανά όλες τις παρτίδες bot με bot αυτού του γύρου', 'Watch all bot-vs-bot games of this round live')}
              >
                <Eye size={14} aria-hidden />
                {`${L('Προβολή live', 'Watch live')} (${pendingBotRefs.length})`}
              </button>
            )}
            {pendingBotRefs.length > 0 && !runningInRound && ctx.runBotGames && (
              <button
                type="button"
                className="kb-btn"
                disabled={Boolean(ctx.botFinishing)}
                onClick={() => ctx.runBotGames?.(pendingBotRefs)}
                title={L('Ολοκλήρωση των υπόλοιπων παρτίδων των bots άμεσα χωρίς αναμονή', 'Finish the remaining bot games immediately without waiting')}
              >
                <FastForward size={14} aria-hidden />
                {ctx.botFinishing
                  ? L('Ολοκληρώνεται…', 'Finishing…')
                  : `${L('Ολοκλήρωση άμεσα', 'Finish instantly')} (${pendingBotRefs.length})`}
              </button>
            )}
            {(rr || last) && next}
          </div>
        </div>
        <div className="tour-sep" />
        <div className="tour-tw">
          <table className="tour-t">
            <thead>
              <tr>
                <th>{L('Σκ.', 'Bd.')}</th>
                <th className="r">{L('Λευκά', 'White')}</th>
                <th className="c">{L('Αποτέλεσμα', 'Result')}</th>
                <th>{L('Μαύρα', 'Black')}</th>
              </tr>
            </thead>
            <tbody>
              {round.games.map((g, i) => {
                const ref = { round: sel, board: i + 1 };
                const wBot = Boolean(playerObj(g.white)?.bot);
                const bBot = Boolean(playerObj(g.black)?.bot);
                const openBoard = !ended && !gone(sel) && !g.auto && g.result === null;
                const canPlayLocal = !ctx.isOtb && openBoard && !(wBot && bBot) && Boolean(ctx.playLocalGame);
                const canPlayOnline = !ctx.isOtb && openBoard && !wBot && !bBot && Boolean(ctx.playOnlineGame);
                const canPlayBotVsBot = !ctx.isOtb && openBoard && wBot && bBot;
                const liveMoveNo = ctx.liveMoves?.get(refKey(ref));
                const hasSavedGame = Boolean(ctx.savedRefs?.has(refKey(ref)));
                return (
                <tr key={i}>
                  <td className="tour-bn">{i + 1}</td>
                  <td className="r">{player(g.white, true, true)}</td>
                  <td className="c nowrap">
                    {ended && (gone(sel) || g.result === null) ? (
                      <span className="tour-muted small tour-ff">{L('δεν παίχτηκε', 'not played')}</span>
                    ) : g.auto ? (
                      <AutoPill s={s} g={g} round={sel} wide />
                    ) : g.result === null || g.result === '1-0' || g.result === '0-1' || g.result === '1/2' ? (
                      <ResultPick value={g.result} disabled={ended} onPick={(r) => set(i + 1, r)} />
                    ) : (
                      <span className="kb-pill warn tour-ff" title={L('Δεν παίχτηκε', 'Not played')}>
                        {resultLabel(g.result)}
                      </span>
                    )}
                    {canPlayLocal && (
                      <button
                        type="button"
                        className="kb-btn sm primary tour-play-btn"
                        title={
                          wBot || bBot
                            ? L('Παίξε αυτή την παρτίδα ενάντια στο bot', 'Play this game against the bot')
                            : L('Παίξε αυτή την παρτίδα στην ίδια οθόνη', 'Play this game on this screen')
                        }
                        onClick={() => ctx.playLocalGame?.(ref)}
                      >
                        <Swords size={13} aria-hidden />
                        {L('Παίξε', 'Play')}
                      </button>
                    )}
                    {canPlayOnline && (
                      <button
                        type="button"
                        className="kb-btn icon ghost tour-more"
                        title={L('Άνοιγμα online σκακιέρας με link (live)', 'Open online live board with link')}
                        aria-label={L('Άνοιγμα online σκακιέρας με link (live)', 'Open online live board with link')}
                        onClick={() => ctx.playOnlineGame?.(ref)}
                      >
                        <Globe size={14} aria-hidden />
                      </button>
                    )}
                    {canPlayBotVsBot && liveMoveNo !== undefined && ctx.watchLiveBots && (
                      <button
                        type="button"
                        className="kb-btn sm primary tour-play-btn"
                        title={L('Παρακολούθηση παρτίδας bot live', 'Watch this bot game live')}
                        onClick={() => ctx.watchLiveBots?.(pendingBotRefs, ref)}
                      >
                        <Eye size={13} aria-hidden />
                        {`LIVE · ${liveMoveNo}`}
                      </button>
                    )}
                    {canPlayBotVsBot && liveMoveNo === undefined && ctx.watchLiveBots && (
                      <button
                        type="button"
                        className="kb-btn icon ghost tour-more"
                        title={L('Παρακολούθηση παρτίδας bot live', 'Watch this bot game live')}
                        aria-label={L('Παρακολούθηση παρτίδας bot live', 'Watch this bot game live')}
                        onClick={() => ctx.watchLiveBots?.([ref], ref)}
                      >
                        <Eye size={14} aria-hidden />
                      </button>
                    )}
                    {canPlayBotVsBot && liveMoveNo === undefined && ctx.runBotGames && (
                      <button
                        type="button"
                        className="kb-btn icon ghost tour-more"
                        title={L('Ολοκλήρωση αυτής της παρτίδας bot άμεσα', 'Finish this bot game immediately')}
                        aria-label={L('Ολοκλήρωση αυτής της παρτίδας bot άμεσα', 'Finish this bot game immediately')}
                        onClick={() => ctx.runBotGames?.([ref])}
                      >
                        <FastForward size={14} aria-hidden />
                      </button>
                    )}
                    {hasSavedGame && g.result !== null && isPlayed(g.result) && (
                      <button
                        type="button"
                        className="kb-btn icon ghost tour-more"
                        title={L('Άνοιγμα παρτίδας', 'Open game')}
                        aria-label={L('Άνοιγμα παρτίδας', 'Open game')}
                        onClick={() => ctx.enter(ref)}
                      >
                        <Eye size={14} aria-hidden />
                      </button>
                    )}
                    {!g.auto && !ended && (
                      <button
                        type="button"
                        className="kb-btn icon ghost tour-more"
                        aria-label={Lv('Περισσότερα για τη σκακιέρα {n}', 'More for board {n}', { n: i + 1 })}
                        title={L('Περισσότερα', 'More')}
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setMenu({ x: r.right - 240, y: r.bottom + 4, board: i + 1 });
                        }}
                      >
                        <MoreHorizontal aria-hidden />
                      </button>
                    )}
                  </td>
                  <td>{player(g.black, false, false)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {away.length > 0 && (
          <>
            <div className="tour-sep" />
            <div className="tour-byes">
              <span className="tour-muted small b">{L('Χωρίς παρτίδα σε αυτόν τον γύρο', 'No game in this round')}</span>
              {away.map((a) => (
                <div key={a.id} className="tour-bye">
                  <b>{nameOf(s, a.id)}</b>
                  <span className="tour-pts">{half(before.get(a.id) ?? 0)}</span>
                  <span className={`kb-pill ${a.cls}`}>{a.tag}</span>
                  {a.note && <span className="tour-muted small">{a.note}</span>}
                </div>
              ))}
            </div>
          </>
        )}
        <div className="tour-rfoot">
          {!rr && last && (
            <button
              type="button"
              className="kb-btn ghost"
              disabled={started}
              title={L('Μόνο όσο ο γύρος δεν έχει κανένα αποτέλεσμα', 'Only while the round has no result')}
              onClick={() => ctx.act({ op: 'undoRound' })}
            >
              <Undo2 aria-hidden />
              {L('Ακύρωση ζευγαριών', 'Cancel the pairings')}
            </button>
          )}
          <label className="tour-date">
            {L('Ημέρα', 'Day')}
            <input className="kb-input" type="date" value={date} onChange={(e) => e.target.value && ctx.act({ op: 'setDate', round: sel, date: e.target.value })} />
          </label>
          <span className="tour-grow" />
          {!rr && last && n < R && missing && <span className="tour-muted small">{Lv('Πέρασε όλα τα αποτελέσματα του γύρου {n}.', 'Enter every result of round {n}.', { n: missing.round })}</span>}
          {(rr ? ended || k >= n : last && n >= R && missing === null) && <span className="kb-pill ok">{L('Το τουρνουά τελείωσε', 'The tournament is over')}</span>}
          {(rr || last) && next}
        </div>
      </section>
      <div className="tour-stack">
        <section className="kb-card">
          <div className="kb-card-h">
            <h2>{k ? Lv('Κατάταξη μετά τον γύρο {n}', 'Standings after round {n}', { n: k }) : L('Κατάταξη', 'Standings')}</h2>
            <button type="button" className="kb-link" onClick={() => ctx.go('standings')}>
              {L('Όλη', 'All')}
              <ChevronRight size={14} aria-hidden />
            </button>
          </div>
          {k === 0 ? (
            <p className="tour-note pad">{L('Βγαίνει μόλις περαστούν όλα τα αποτελέσματα του γύρου 1.', 'It comes once every result of round 1 is in.')}</p>
          ) : (
            <ol className="tour-mini">
              {table.slice(0, 10).map((x) => (
                <li key={x.player}>
                  <span className="rk">
                    <Medal rank={x.rank} />
                  </span>
                  <span className="tour-pn">{nameOf(s, x.player)}</span>
                  <b>{half(x.points)}</b>
                </li>
              ))}
            </ol>
          )}
        </section>
        <div className="kb-callout tour-info">
          <Info size={16} aria-hidden />
          <span>
            {ctx.isOtb
              ? rr
                ? L(
                    'Επιτραπέζιο (OTB): τύπωσε τα ζευγάρια από πάνω δεξιά και πέρασε εδώ τα αποτελέσματα. Όλοι οι γύροι βγήκαν από την αρχή: διάλεξε γύρο πάνω αριστερά.',
                    'Over-the-board (OTB): print the pairings from the top right and enter the results here. Every round was made at the start: choose a round at the top left.',
                  )
                : L(
                    'Επιτραπέζιο (OTB): τύπωσε τα ζευγάρια από πάνω δεξιά και πέρασε εδώ τα αποτελέσματα. Για να διορθώσεις έναν παλιό γύρο, διάλεξέ τον πάνω αριστερά.',
                    'Over-the-board (OTB): print the pairings from the top right and enter the results here. To correct an earlier round, choose it at the top left.',
                  )
              : rr
                ? L(
                    'Παίξε τις παρτίδες απευθείας εδώ (με bots, στην ίδια οθόνη ή online με link) ή πέρασε χειροκίνητα το αποτέλεσμα. Όλοι οι γύροι βγήκαν από την αρχή: διάλεξε γύρο πάνω αριστερά.',
                    'Play games directly here (against bots, on this screen, or online via link) or enter the result manually. Every round was made at the start: choose a round at the top left.',
                  )
                : L(
                    'Παίξε τις παρτίδες απευθείας εδώ (με bots, στην ίδια οθόνη ή online με link) ή πέρασε χειροκίνητα το αποτέλεσμα. Για να διορθώσεις έναν παλιό γύρο, διάλεξέ τον πάνω αριστερά.',
                    'Play games directly here (against bots, on this screen, or online via link) or enter the result manually. To correct an earlier round, choose it at the top left.',
                  )}
          </span>
        </div>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={gameMenu(round.games[menu.board - 1]?.result ?? null, (r) => set(menu.board, r), true, () => ctx.enter({ round: sel, board: menu.board }))}
          onClose={() => setMenu(null)}
        />
      )}
      {dialog}
    </div>
  );
}
