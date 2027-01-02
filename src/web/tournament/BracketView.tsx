/**
 * "Bracket" page of a knockout or a double knockout: the bracket drawn from the matches (positioned boxes and SVG
 * lines, no library) and the games of one match with their results. A knockout keeps the chosen match and the
 * matches of the current round at the side; a double knockout takes the whole width and opens a match in a dialog.
 * A match with a bye is not drawn: the player goes on without a game. The core moves the players on and gives the
 * forfeits of absences and withdrawals; here only the results are entered.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Bot, ChevronRight, Eye, FastForward, Globe, Layers, MoreHorizontal, Swords, X, Zap } from 'lucide-react';
import { matchOutcome } from '../../core/tournament/knockout.ts';
import { progress } from '../../core/tournament/progress.ts';
import { isPlayed, type Game, type Match, type Result, type Slot, type TournamentState } from '../../core/tournament/types.ts';
import { ContextMenu, Dialog } from '../components/ui.tsx';
import { L, Lv } from '../i18n.ts';
import { AutoPill, gameMenu, ResultPick, Sw } from './RoundView.tsx';
import { refKey, type TourCtx } from './store.ts';
import { drawn, known, koRoundName, matchName, minutesText, regular, resultLabel, score } from './texts.ts';

/** Height of a box: two lines of 30px and the border between them. */
const BH = 61;

/**
 * The bracket: a column for each round (time slot), the winners bracket on top and the losers bracket under it.
 * A box sits level with the matches that feed it; the first-round boxes keep their place even when not drawn.
 */
function Bracket({ s, sel, onPick }: { s: TournamentState; sel: string | null; onPick: (id: string) => void }) {
  const dko = s.format === 'dko';
  const g = dko ? { bw: 188, gap: 42, leaf: 76, top: 46 } : { bw: 196, gap: 46, leaf: 74, top: 26 };
  const ms = s.matches;
  const byId = new Map(ms.map((m) => [m.id, m]));
  const y = new Map<string, number>();
  const feeders = (m: Match) => ms.filter((f) => f.winnerTo?.[0] === m.id && f.id[0] === m.id[0]);
  const avg = (list: Match[]) => list.reduce((a, f) => a + y.get(f.id)!, 0) / list.length;
  // the matches come in bracket order, so every match is placed after the ones that feed it
  const place = (br: 'W' | 'L', y0: number) => {
    const own = ms.filter((m) => m.id[0] === br);
    const leaves = own.filter((m) => !feeders(m).length);
    leaves.forEach((m, i) => y.set(m.id, y0 + i * g.leaf));
    for (const m of own) if (!y.has(m.id)) y.set(m.id, avg(feeders(m)));
    return y0 + leaves.length * g.leaf;
  };
  let bottom = place('W', g.top);
  let lTop = 0;
  if (ms.some((m) => m.id[0] === 'L')) {
    lTop = bottom + 40;
    bottom = place('L', lTop + 10);
  }
  if (byId.has('GF')) {
    const v = avg(ms.filter((m) => m.winnerTo?.[0] === 'GF'));
    y.set('GF', v);
    y.set('GF2', v);
  }
  const cols = Math.max(...ms.map((m) => m.round));
  const x = (m: Match) => (m.round - 1) * (g.bw + g.gap);
  const player = (slot: Slot) => (typeof slot === 'number' ? s.players.find((p) => p.id === slot) : undefined);
  const waiting = (m: Match, side: 'a' | 'b') => {
    if (m.id === 'GF2') return L('αν χρειαστεί', 'if needed');
    if (!dko) return L('περιμένει', 'waiting');
    const w = ms.find((f) => f.winnerTo?.[0] === m.id && f.winnerTo[1] === side);
    if (w) return Lv('νικητής {m}', 'winner of {m}', { m: matchName(s, w) });
    const l = ms.find((f) => f.loserTo?.[0] === m.id && f.loserTo[1] === side);
    return l ? Lv('ηττημένος {m}', 'loser of {m}', { m: matchName(s, l) }) : '';
  };
  const byes = ms.filter((m) => m.id.startsWith('W1-') && !drawn(m)).length;
  const W = cols * (g.bw + g.gap) - g.gap;
  const H = bottom + (byes ? 26 : 0) + 4;
  const paths: { d: string; done: boolean }[] = [];
  for (const m of ms) {
    const t = m.winnerTo && byId.get(m.winnerTo[0]);
    // lines inside a bracket, and from the two bracket finals to the grand final; a loser's drop is named in the box
    if (!drawn(m) || !t || !drawn(t) || (t.id !== 'GF' && t.id[0] !== m.id[0])) continue;
    const x1 = x(m) + g.bw;
    const y1 = y.get(m.id)! + BH / 2;
    const x2 = x(t);
    const y2 = y.get(t.id)! + (m.winnerTo![1] === 'a' ? 15 : 46);
    const mx = t.id === 'GF' ? x2 - g.gap / 2 : x1 + g.gap / 2;
    paths.push({ d: `M${x1} ${y1}H${mx}V${y2}H${x2}`, done: matchOutcome(m).winner !== null });
  }
  return (
    <div className="tour-br" style={{ width: W, height: H }}>
      <svg width={W} height={H} aria-hidden>
        {paths.map((p) => (
          <path key={p.d} d={p.d} className={p.done ? 'done' : undefined} />
        ))}
      </svg>
      {Array.from({ length: cols }, (_, i) => (
        <div key={i} className="tour-bcol" style={{ left: i * (g.bw + g.gap) }}>
          {dko ? Lv('Γύρος {n}', 'Round {n}', { n: i + 1 }) : koRoundName(i + 1, cols)}
        </div>
      ))}
      {lTop > 0 && (
        <div className="tour-bsec" style={{ top: lTop - 22 }}>
          <Layers size={14} aria-hidden />
          {L('Πίνακας ηττημένων', 'Losers bracket')}
        </div>
      )}
      {ms.filter(drawn).map((m) => {
        const o = matchOutcome(m);
        const sc = score(m);
        const line = (slot: Slot, side: 'a' | 'b') => {
          const p = player(slot);
          const win = o.winner !== null && o.winner === slot;
          const lose = o.winner !== null && !win;
          return (
            <span className={`ln${win ? ' win' : lose ? ' lose' : ''}`}>
              <span className="sd">{p?.seedNo ?? ''}</span>
              <span className={`nm${p ? '' : ' wait'}`}>
                {p ? p.name : waiting(m, side)}
                {win && o.armageddon && (
                  <span className="tour-arm" title={L('Κέρδισε στον Αρμαγεδδώνα', 'Won in the Armageddon game')}>
                    {L('Α', 'A')}
                  </span>
                )}
              </span>
              <span className="sc">{sc ? sc[side] : ''}</span>
            </span>
          );
        };
        const cls = m.id === sel ? ' sel' : known(m) && o.winner === null ? ' now' : '';
        return (
          <button key={m.id} type="button" className={`tour-mbox${cls}`} style={{ left: x(m), top: y.get(m.id), width: g.bw }} title={matchName(s, m)} onClick={() => onPick(m.id)}>
            {dko && <span className="mid">{matchName(s, m)}</span>}
            {line(m.a, 'a')}
            {line(m.b, 'b')}
          </button>
        );
      })}
      {byes > 0 && (
        <div className="tour-byenote" style={{ top: bottom + 4 }}>
          {byes === 1
            ? L('1 παίκτης περνά χωρίς αγώνα τον 1ο γύρο (ρεπό στο πρώτο νούμερο).', '1 player goes through round 1 without a match (a bye for the top number).')
            : Lv('{n} παίκτες περνούν χωρίς αγώνα τον 1ο γύρο (ρεπό στα πρώτα νούμερα).', '{n} players go through round 1 without a match (byes for the top numbers).', { n: byes })}
        </div>
      )}
    </div>
  );
}

/** The bracket in a box that scrolls; a hint says when it goes on to the right. */
function BracketBox(props: { s: TournamentState; sel: string | null; onPick: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const w = ref.current;
    if (!w) return;
    const update = () => setMore(w.scrollLeft + w.clientWidth < w.scrollWidth - 2);
    update();
    w.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(w);
    if (w.firstElementChild) ro.observe(w.firstElementChild);
    return () => {
      w.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);
  return (
    <div className={`tour-brbox${more ? ' more' : ''}`}>
      <span className="tour-brhint">
        {L('Ο πίνακας συνεχίζει δεξιά', 'The bracket goes on to the right')}
        <ChevronRight size={12} aria-hidden />
      </span>
      <div ref={ref} className="tour-brw">
        <Bracket {...props} />
      </div>
    </div>
  );
}

/** The games of one match: a result for each, and the Armageddon game when the regular games are tied. */
function MatchPanel({ ctx, m }: { ctx: TourCtx; m: Match }) {
  const s = ctx.doc.state;
  const [menu, setMenu] = useState<{ x: number; y: number; game: number } | null>(null);
  if (!known(m)) {
    return (
      <p className="tour-note">
        {m.id === 'GF2'
          ? L('Ο δεύτερος τελικός παίζεται μόνο αν κερδίσει ο νικητής του πίνακα ηττημένων.', 'The second final is played only if the winner of the losers bracket wins.')
          : m.a === null && m.b === null
            ? L('Οι παίκτες αυτού του αγώνα δεν είναι γνωστοί ακόμα.', 'The players of this match are not known yet.')
            : L('Περιμένει τον αντίπαλο από άλλον αγώνα.', 'Waiting for the opponent from another match.')}
      </p>
    );
  }
  const playerObj = (id: number) => s.players.find((p) => p.id === id);
  const nameOf = (id: number) => playerObj(id)?.name ?? '';
  const o = matchOutcome(m);
  const reg = regular(m);
  const arm = m.games.find((g) => g.armageddon);
  const set = (game: number, r: Result | null) => ctx.act({ op: 'setResult', ref: { match: m.id, game }, result: r });
  const row = (g: Game, game: number) => {
    const ref = { match: m.id, game };
    const wBot = Boolean(playerObj(g.white)?.bot);
    const bBot = Boolean(playerObj(g.black)?.bot);
    const openBoard = !g.auto && g.result === null;
    const canPlayLocal = !ctx.isOtb && openBoard && !(wBot && bBot) && Boolean(ctx.playLocalGame);
    const canPlayOnline = !ctx.isOtb && openBoard && !wBot && !bBot && Boolean(ctx.playOnlineGame);
    const canPlayBotVsBot = !ctx.isOtb && openBoard && wBot && bBot;
    const liveMoveNo = ctx.liveMoves?.get(refKey(ref));
    const hasSavedGame = Boolean(ctx.savedRefs?.has(refKey(ref)));
    return (
    <div className="tour-gm">
      <span className="tour-pl r">
        <span className="tour-pn">
          {wBot && <Bot size={13} className="tour-bot-ic" aria-hidden />}
          {nameOf(g.white)}
          {playerObj(g.white)?.rating !== undefined && <span className="tour-elo">{playerObj(g.white)!.rating}</span>}
        </span>
        <Sw white />
      </span>
      <span className="c nowrap">
        {g.auto ? (
          <AutoPill s={s} g={g} round={m.round} />
        ) : g.result === null || isPlayed(g.result) ? (
          <ResultPick value={g.result} onPick={(r) => set(game, r)} />
        ) : (
          <span className="kb-pill warn" title={L('Δεν παίχτηκε', 'Not played')}>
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
            onClick={() => ctx.watchLiveBots?.([ref], ref)}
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
        {!g.auto && (
          <button
            type="button"
            className="kb-btn icon ghost tour-more"
            aria-label={Lv('Περισσότερα για την παρτίδα {n}', 'More for game {n}', { n: game })}
            title={L('Περισσότερα', 'More')}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.right - 240, y: r.bottom + 4, game });
            }}
          >
            <MoreHorizontal aria-hidden />
          </button>
        )}
      </span>
      <span className="tour-pl">
        <Sw white={false} />
        <span className="tour-pn">
          {bBot && <Bot size={13} className="tour-bot-ic" aria-hidden />}
          {nameOf(g.black)}
          {playerObj(g.black)?.rating !== undefined && <span className="tour-elo">{playerObj(g.black)!.rating}</span>}
        </span>
      </span>
    </div>
    );
  };
  return (
    <div className="tour-mp">
      {reg.map((g, i) => (
        <div key={i}>
          <div className="tour-mpt">{Lv('Παρτίδα {n}', 'Game {n}', { n: i + 1 })}</div>
          {row(g, i + 1)}
        </div>
      ))}
      {arm && (
        <div className="tour-armbox">
          <h3>
            <Zap size={16} aria-hidden />
            {arm.result === null ? L('Ισοπαλία: παίζεται Αρμαγεδδώνας', 'Tied: an Armageddon game decides') : L('Αρμαγεδδώνας', 'Armageddon')}
          </h3>
          <p>
            {Lv('Λευκά {w}, Μαύρα {b}. Η ισοπαλία περνά τα Μαύρα. Τα χρώματα βγήκαν με κλήρωση.', 'White {w}, Black {b}. A draw sends Black through. The colours were drawn by lot.', {
              w: minutesText(s.settings.armageddon.white),
              b: minutesText(s.settings.armageddon.black),
            })}
          </p>
          {row(arm, reg.length + 1)}
        </div>
      )}
      {typeof o.winner === 'number' && (
        <p className="tour-mwin">
          <span className="kb-pill ok">{Lv('Κέρδισε: {name}', 'Won: {name}', { name: nameOf(o.winner) })}</span>
        </p>
      )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={gameMenu(m.games[menu.game - 1]?.result ?? null, (r) => set(menu.game, r), false, () => ctx.enter({ match: m.id, game: menu.game }))} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}

/** Knockout: the matches of one round, a result with one click when a match has a single game. */
function RoundList({ ctx, round, sel, onPick }: { ctx: TourCtx; round: number; sel: string | null; onPick: (id: string) => void }) {
  const s = ctx.doc.state;
  const ms = s.matches.filter((m) => m.round === round && drawn(m));
  const decided = ms.filter((m) => matchOutcome(m).winner !== null).length;
  const one = s.settings.gamesPerMatch === 1;
  const playerObj = (id: number) => s.players.find((p) => p.id === id);
  const nameOf = (id: number) => playerObj(id)?.name ?? '';
  const pendingBotRefs = ctx.isOtb
    ? []
    : ms.flatMap((m) =>
        m.games
          .map((g, idx) => ({ g, game: idx + 1 }))
          .filter(({ g }) => g.result === null && !g.auto && Boolean(playerObj(g.white)?.bot) && Boolean(playerObj(g.black)?.bot))
          .map(({ game }) => ({ match: m.id, game })),
      );
  const runningInRound = pendingBotRefs.some((r) => ctx.liveMoves?.has(refKey(r)));
  return (
    <section className="kb-card">
      <div className="kb-card-h">
        <h2>{koRoundName(round, s.settings.rounds)}</h2>
        <div className="tour-inrow end">
          <span className="tour-note">{Lv('{k} από {m} τελείωσαν', '{k} of {m} finished', { k: decided, m: ms.length })}</span>
          {pendingBotRefs.length > 0 && !runningInRound && ctx.watchLiveBots && (
            <button
              type="button"
              className="kb-btn sm primary"
              onClick={() => ctx.watchLiveBots?.(pendingBotRefs)}
            >
              <Eye size={14} aria-hidden />
              {`${L('Προβολή live', 'Watch live')} (${pendingBotRefs.length})`}
            </button>
          )}
          {pendingBotRefs.length > 0 && !runningInRound && ctx.runBotGames && (
            <button
              type="button"
              className="kb-btn sm"
              disabled={Boolean(ctx.botFinishing)}
              title={L('Ολοκλήρωση των υπόλοιπων παρτίδων των bots άμεσα χωρίς αναμονή', 'Finish the remaining bot games immediately without waiting')}
              onClick={() => ctx.runBotGames?.(pendingBotRefs)}
            >
              <FastForward size={14} aria-hidden />
              {ctx.botFinishing
                ? L('Ολοκληρώνεται…', 'Finishing…')
                : `${L('Ολοκλήρωση άμεσα', 'Finish instantly')} (${pendingBotRefs.length})`}
            </button>
          )}
        </div>
      </div>
      <ul className="tour-mlist">
        {ms.map((m, i) => {
          const o = matchOutcome(m);
          const g = m.games[0];
          const who = (id: number) => <span className={o.winner === null ? undefined : o.winner === id ? 'win' : 'tour-muted'}>{nameOf(id)}</span>;
          const sc = score(m);
          let right: ReactNode;
          if (!known(m)) right = <span className="tour-muted small">{L('περιμένει', 'waiting')}</span>;
          else if (o.winner !== null)
            right = o.armageddon ? (
              <span className="kb-pill ok">{L('Αρμαγεδδώνας', 'Armageddon')}</span>
            ) : one && g.auto ? (
              <AutoPill s={s} g={g} round={round} />
            ) : one ? (
              <span className={`kb-pill ${isPlayed(g.result!) ? 'ok' : 'warn'}`}>{resultLabel(g.result!)}</span>
            ) : (
              <span className="kb-pill ok">{sc ? `${sc.a}${sc.a === '+' || sc.a === '-' ? '/' : '-'}${sc.b}` : ''}</span>
            );
          else if (o.armageddon) right = <span className="kb-pill warn">{L('Αρμαγεδδώνας', 'Armageddon')}</span>;
          else if (one) right = <ResultPick sm value={g.result} onPick={(r) => ctx.act({ op: 'setResult', ref: { match: m.id, game: 1 }, result: r })} />;
          else
            right = (
              <span className="tour-muted small">
                {Lv('{k} από {m} παρτίδες', '{k} of {m} games', { k: regular(m).filter((x) => x.result !== null).length, m: s.settings.gamesPerMatch })}
              </span>
            );
          return (
            <li key={m.id} className={m.id === sel ? 'sel' : undefined}>
              <button type="button" className="tour-mwho" onClick={() => onPick(m.id)}>
                <span className="tour-muted small n">{Lv('Αγώνας {i}', 'Match {i}', { i: i + 1 })}</span>
                <span className="ps">
                  {!known(m) ? (
                    <span className="tour-muted">{typeof m.a === 'number' ? nameOf(m.a) : typeof m.b === 'number' ? nameOf(m.b) : ''}</span>
                  ) : one && g ? (
                    <>
                      <span className="p">
                        <Sw white />
                        {who(g.white)} -
                      </span>
                      <span className="p">
                        <Sw white={false} />
                        {who(g.black)}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="p">{who(m.a)} -</span>
                      <span className="p">{who(m.b)}</span>
                    </>
                  )}
                </span>
              </button>
              {right}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function BracketView({ ctx }: { ctx: TourCtx }) {
  const s = ctx.doc.state;
  const [sel, setSel] = useState<string | null>(null);
  // a match can stop being drawn (the second final once it is not needed)
  const m = sel === null ? undefined : s.matches.find((x) => x.id === sel && drawn(x));
  const close = () => setSel(null);

  if (s.format === 'dko') {
    return (
      <>
        <section className="kb-card tour-brcard">
          <div className="tour-legend top">
            <span>{L('Όποιος χάσει στον κύριο πίνακα πέφτει στον πίνακα ηττημένων. Βγαίνεις με δύο ήττες.', 'Whoever loses in the main bracket drops to the losers bracket. Two losses and you are out.')}</span>
            <span>{L('Ο δεύτερος τελικός παίζεται μόνο αν κερδίσει ο νικητής του πίνακα ηττημένων.', 'The second final is played only if the winner of the losers bracket wins.')}</span>
            <span>{L('Πάτα έναν αγώνα για να παίξεις ή να περάσεις αποτέλεσμα.', 'Click a match to play or enter a result.')}</span>
          </div>
          <BracketBox s={s} sel={sel} onPick={setSel} />
        </section>
        {m && (
          <Dialog
            title={matchName(s, m)}
            onClose={close}
            width={560}
            footer={
              <button type="button" className="kb-btn" onClick={close}>
                {L('Κλείσιμο', 'Close')}
              </button>
            }
          >
            <MatchPanel ctx={ctx} m={m} />
          </Dialog>
        )}
      </>
    );
  }

  const p = progress(s);
  return (
    <div className="tour-grid-r side">
      <section className="kb-card tour-brcard">
        <BracketBox s={s} sel={sel} onPick={setSel} />
      </section>
      <div className="tour-stack">
        {m && (
          <section className="kb-card">
            <div className="kb-card-h">
              <h2>{matchName(s, m)}</h2>
              <button type="button" className="kb-btn icon ghost" aria-label={L('Κλείσιμο', 'Close')} title={L('Κλείσιμο', 'Close')} onClick={close}>
                <X aria-hidden />
              </button>
            </div>
            <div className="tour-cardb">
              <MatchPanel ctx={ctx} m={m} />
            </div>
          </section>
        )}
        <RoundList ctx={ctx} round={p.kind === 'round' ? p.round : s.settings.rounds} sel={sel} onPick={setSel} />
      </div>
    </div>
  );
}
