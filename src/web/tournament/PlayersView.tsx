/**
 * "Players" page of a tournament: who plays, who will be away in a round, who withdrew, and a player who comes later.
 * Swiss: after withdrawals and absences it checks that every round can still be paired. Round-robin and knockouts: an
 * absence loses that round's game (knockouts: match) by forfeit, and a new player comes only before the first result.
 * Knockouts show the place instead of the points.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Info, Trash2, TriangleAlert, UserPlus } from 'lucide-react';
import { fewerRounds } from '../../core/tournament/assist.ts';
import { cleanName, nameKey } from '../../core/tournament/names.ts';
import { matchOutcome } from '../../core/tournament/knockout.ts';
import { progress } from '../../core/tournament/progress.ts';
import { lastEnteredRound, placements, standings, standingsRound } from '../../core/tournament/standings.ts';
import { canFinish } from '../../core/tournament/swiss.ts';
import type { Player, TournamentState } from '../../core/tournament/types.ts';
import { L, Lv } from '../i18n.ts';
import { MAX_NAME } from './NameAdd.tsx';
import type { TourCtx } from './store.ts';
import { Medal } from './RoundView.tsx';
import { half, koRoundName } from './texts.ts';

const isKo = (s: TournamentState) => s.format === 'ko' || s.format === 'dko';

/** Knockouts: the round (time slot) being played, or 0 when the tournament is over. */
function koRound(s: TournamentState): number {
  const p = progress(s);
  return p.kind === 'round' ? p.round : 0;
}

/**
 * Rounds an absence can be announced for. Swiss: the rounds not paired yet (from the player's first round).
 * Round-robin: the rounds whose game has no result from the organizer (a forfeit given on its own can change).
 * Knockouts: while the player is still in, the rounds from the one being played, except a round whose match of
 * theirs already has a result from the organizer.
 */
function awayRounds(s: TournamentState, player: Player): number[] {
  if (s.format === 'rr') {
    return s.rounds.flatMap((r, i) => (r.games.some((g) => (g.white === player.id || g.black === player.id) && (g.result === null || g.auto)) ? [i + 1] : []));
  }
  if (isKo(s)) {
    const now = koRound(s);
    if (!now || placements(s).find((x) => x.player === player.id)?.out != null) return [];
    const played = new Set(s.matches.filter((m) => (m.a === player.id || m.b === player.id) && m.games.some((g) => g.result !== null && !g.auto)).map((m) => m.round));
    return Array.from({ length: s.settings.rounds - now + 1 }, (_, i) => now + i).filter((r) => !played.has(r));
  }
  const first = Math.max(s.rounds.length + 1, player.joined);
  return Array.from({ length: Math.max(0, s.settings.rounds - first + 1) }, (_, i) => first + i);
}

/** "Will be away" for one player: the round and (Swiss) the points for it. */
function AwayPop({ ctx, player, onClose }: { ctx: TourCtx; player: Player; onClose: () => void }) {
  const s = ctx.doc.state;
  // no ½ for an absence outside the Swiss: the game or match is lost by forfeit
  const forfeit = s.format !== 'swiss';
  const R = s.settings.rounds;
  const [rev0] = useState(ctx.doc.rev);
  const rounds = awayRounds(s, player);
  const had = (r: number) => s.absences.find((a) => a.player === player.id && a.round === r);
  const [round, setRound] = useState(() => rounds.find((r) => had(r)) ?? rounds[0]);
  const [points, setPoints] = useState<0 | 0.5>(had(round)?.points ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // the popover's own button (in the same wrapper) toggles it
    const out = (e: MouseEvent) => !ref.current?.parentElement?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const t = setTimeout(() => window.addEventListener('mousedown', out), 0);
    window.addEventListener('keydown', key);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', out);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const send = (p: 0 | 0.5 | null) => {
    setBusy(true);
    void ctx.change({ op: 'absent', player: player.id, round, points: p }, rev0).then((e) => {
      if (!e) onClose();
      else {
        setError(e);
        setBusy(false);
      }
    });
  };
  return (
    <div ref={ref} className="tour-pop" role="dialog" aria-label={Lv('Θα λείπει: {name}', 'Will be away: {name}', { name: player.name })}>
      <h3>{Lv('Θα λείπει: {name}', 'Will be away: {name}', { name: player.name })}</h3>
      <label className="tour-row2">
        <span>{L('Στον γύρο', 'In round')}</span>
        <select
          className="kb-input"
          value={round}
          onChange={(e) => {
            const r = Number(e.target.value);
            setRound(r);
            setPoints(had(r)?.points ?? 0);
          }}
        >
          {rounds.map((r) => (
            <option key={r} value={r}>
              {s.format === 'ko' && r >= R - 2 ? `${r} · ${koRoundName(r, R)}` : r}
            </option>
          ))}
        </select>
      </label>
      {!forfeit && (
        <div className="tour-row2">
          <span>{L('Βαθμοί για τον γύρο', 'Points for the round')}</span>
          <div className="kb-sgc tour-sgc-sm" role="group" aria-label={L('Βαθμοί για τον γύρο', 'Points for the round')}>
            <button type="button" aria-pressed={points === 0} onClick={() => setPoints(0)}>
              0
            </button>
            <button type="button" aria-pressed={points === 0.5} onClick={() => setPoints(0.5)}>
              ½
            </button>
          </div>
        </div>
      )}
      <p className="tour-note">
        {isKo(s)
          ? L('Ο αγώνας αυτού του γύρου χάνεται χωρίς να παιχτεί (forfeit). Περνά ο αντίπαλος.', "This round's match is lost without being played (forfeit). The opponent goes through.")
          : forfeit
            ? L('Η παρτίδα αυτού του γύρου χάνεται χωρίς να παιχτεί (forfeit). Ο αντίπαλος παίρνει τον βαθμό.', "This round's game is lost without being played (forfeit). The opponent gets the point.")
            : L('Δεν μπαίνει στα ζευγάρια αυτού του γύρου και κρατά το δικαίωμα στο ρεπό.', 'Not paired in this round, and can still get the bye.')}
      </p>
      {error && <p className="tour-ferr">{error}</p>}
      <div className="tour-inrow">
        {had(round) && (
          <button type="button" className="kb-btn sm ghost tour-danger" disabled={busy} onClick={() => send(null)}>
            <Trash2 aria-hidden />
            {L('Αφαίρεση', 'Remove')}
          </button>
        )}
        <span className="tour-grow" />
        <button type="button" className="kb-btn sm" onClick={onClose}>
          {L('Άκυρο', 'Cancel')}
        </button>
        <button type="button" className="kb-btn sm primary" disabled={busy} onClick={() => send(forfeit ? 0 : points)}>
          {L('Αποθήκευση', 'Save')}
        </button>
      </div>
    </div>
  );
}

/**
 * A player who comes later. Swiss: plays from the next round; the rounds before give the late points. Round-robin and
 * knockouts: only before the first result, and the schedule of every round (the bracket) is made again.
 */
function AddPlayer({ ctx }: { ctx: TourCtx }) {
  const s = ctx.doc.state;
  const rr = s.format === 'rr';
  const ko = isKo(s);
  const n = s.rounds.length;
  const [name, setName] = useState('');
  const [rating, setRating] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const clean = cleanName(name);
  const dup = clean ? s.players.find((p) => nameKey(p.name) === nameKey(clean)) : undefined;
  const r = rating.trim() === '' ? undefined : Number(rating);
  const badRating = r !== undefined && !(Number.isInteger(r) && r >= 0 && r <= 4000);
  const full = ko ? s.matches.some((m) => m.games.some((g) => g.result !== null && !g.auto)) : rr ? lastEnteredRound(s) > 0 : n >= s.settings.rounds;
  const add = () => {
    if (!clean || dup || badRating || full) return;
    setBusy(true);
    setError('');
    void ctx.change({ op: 'addPlayer', player: { name: clean, ...(r !== undefined ? { rating: r } : {}) } }).then((e) => {
      setBusy(false);
      if (e) setError(e);
      else {
        setName('');
        setRating('');
      }
    });
  };
  const late = half(s.settings.latePoints);
  return (
    <section className="kb-card">
      <div className="kb-card-h">
        <h2>{L('Πρόσθεσε παίκτη', 'Add a player')}</h2>
      </div>
      <div className="tour-cardb">
        <label className="kb-field">
          {L('Όνομα', 'Name')}
          <input
            className={`kb-input${dup ? ' bad' : ''}`}
            value={name}
            maxLength={MAX_NAME}
            disabled={full}
            placeholder={L('π.χ. Ιωάννα', 'e.g. Joanna')}
            aria-invalid={dup ? true : undefined}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
        </label>
        <div className="tour-addp">
          <label className="kb-field">
            Rating
            <input className={`kb-input${badRating ? ' bad' : ''}`} inputMode="numeric" value={rating} disabled={full} placeholder={L('προαιρετικό', 'optional')} onChange={(e) => setRating(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          </label>
          <button type="button" className="kb-btn" disabled={full || busy || !clean || Boolean(dup) || badRating} onClick={add}>
            <UserPlus aria-hidden />
            {L('Πρόσθεσε', 'Add')}
          </button>
        </div>
        {dup && (
          <p className="tour-ferr">
            {Lv('Το «{name}» υπάρχει ήδη. Γράψε κάτι που τα ξεχωρίζει, π.χ. «{name} Κ.».', '“{name}” is already there. Write something that tells them apart, e.g. “{name} K.”.', { name: dup.name })}
          </p>
        )}
        {error && <p className="tour-ferr">{error}</p>}
        <p className="tour-note">
          {ko
            ? full
              ? L('Νέος παίκτης μπαίνει μόνο πριν από το πρώτο αποτέλεσμα, γιατί ο πίνακας των αγώνων βγαίνει από την αρχή.', 'A new player can join only before the first result, because the bracket is made at the start.')
              : L('Ο πίνακας των αγώνων βγαίνει ξανά από την αρχή. Ίδιο όνομα με άλλον παίκτη δεν γίνεται δεκτό.', 'The bracket is made again. A name another player already has is not accepted.')
            : rr
              ? full
                ? L(
                    'Νέος παίκτης μπαίνει μόνο πριν από το πρώτο αποτέλεσμα, γιατί το πρόγραμμα όλων των γύρων βγαίνει από την αρχή.',
                    'A new player can join only before the first result, because the schedule of every round is made at the start.',
                  )
                : L('Το πρόγραμμα όλων των γύρων βγαίνει ξανά από την αρχή. Ίδιο όνομα με άλλον παίκτη δεν γίνεται δεκτό.', 'The schedule of every round is made again. A name another player already has is not accepted.')
              : full
                ? L('Όλοι οι γύροι έχουν ζευγάρια, οπότε νέος παίκτης δεν μπαίνει πια.', 'Every round is paired, so a new player can no longer join.')
                : n === 0
                  ? L('Παίζει από τον γύρο 1. Ίδιο όνομα με άλλον παίκτη δεν γίνεται δεκτό.', 'Plays from round 1. A name another player already has is not accepted.')
                  : n === 1
                    ? Lv('Παίζει από τον γύρο 2. Για τον γύρο 1 παίρνει {p} (ρύθμιση του τουρνουά). Ίδιο όνομα με άλλον παίκτη δεν γίνεται δεκτό.', 'Plays from round 2. For round 1 they get {p} (tournament setting). A name another player already has is not accepted.', { p: late })
                    : Lv(
                        'Παίζει από τον γύρο {n}. Για τους γύρους 1 έως {m} παίρνει {p} στον καθένα (ρύθμιση του τουρνουά). Ίδιο όνομα με άλλον παίκτη δεν γίνεται δεκτό.',
                        'Plays from round {n}. For rounds 1 to {m} they get {p} each (tournament setting). A name another player already has is not accepted.',
                        { n: n + 1, m: n, p: late },
                      )}
        </p>
      </div>
    </section>
  );
}

/** Inline Elo input for one player in PlayersView; commits on Enter or blur. */
function EloEdit({ ctx, player }: { ctx: TourCtx; player: Player }) {
  const initial = player.rating !== undefined ? String(player.rating) : '';
  const [val, setVal] = useState(initial);
  useEffect(() => {
    setVal(player.rating !== undefined ? String(player.rating) : '');
  }, [player.rating]);
  const commit = () => {
    const t = val.trim();
    if (t === initial) return;
    if (t === '') {
      ctx.act({ op: 'setRating', player: player.id, rating: null });
      return;
    }
    const n = Number(t);
    if (!/^\d{1,4}$/.test(t) || !Number.isInteger(n) || n < 0 || n > 4000) {
      setVal(initial);
      return;
    }
    ctx.act({ op: 'setRating', player: player.id, rating: n });
  };
  return (
    <input
      className="kb-input tour-elo-in"
      inputMode="numeric"
      maxLength={4}
      placeholder="-"
      aria-label={Lv('Rating: {name}', 'Rating: {name}', { name: player.name })}
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.currentTarget as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          setVal(initial);
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
    />
  );
}

export function PlayersView({ ctx }: { ctx: TourCtx }) {
  const s = ctx.doc.state;
  const rr = s.format === 'rr';
  const ko = isKo(s);
  // a round-robin ended early takes no more changes until it goes on again
  const ended = s.ended !== undefined;
  const n = s.rounds.length;
  const R = s.settings.rounds;
  const [away, setAway] = useState<number | null>(null);
  // "stay with R rounds": hidden until the players, absences or rounds change
  const key = JSON.stringify([R, s.absences, s.players.map((p) => p.withdrawn ?? null)]);
  const [kept, setKept] = useState('');
  const check = useMemo(() => {
    if (s.format !== 'swiss' || s.rounds.length >= s.settings.rounds) return null;
    const f = canFinish(s);
    return f === 'yes' ? null : { f, k: fewerRounds(s) };
  }, [s]);
  const k = standingsRound(s);
  const points = new Map(standings(s, k).map((x) => [x.player, x.points]));
  const players = [...s.players].sort((a, b) => a.seedNo - b.seedNo);
  // knockouts: places, the round being played (0 once it is over) and the losses so far
  const places = new Map(placements(s).map((x) => [x.player, x]));
  const now = ko ? koRound(s) : 0;
  const losses = (id: number) => s.matches.filter((m) => matchOutcome(m).loser === id).length;
  const out = (p: Player) => ko && places.get(p.id)?.out != null;
  // a place is final once the round the player went out in is over (until then more players can go out in it)
  const placed = (p: Player) => ko && (!now || (places.get(p.id)?.out ?? Infinity) < now);

  const status = (p: Player) => {
    if (p.withdrawn !== undefined) {
      return (
        <span className="tour-status">
          <span className="kb-pill danger">{p.withdrawn ? Lv('Αποχώρηση μετά τον γύρο {n}', 'Withdrew after round {n}', { n: p.withdrawn }) : L('Αποχώρηση πριν από τον γύρο 1', 'Withdrew before round 1')}</span>
          {!ended && (
            <button type="button" className="kb-link" onClick={() => ctx.act({ op: 'withdraw', player: p.id, lastRound: null })}>
              {L('Αναίρεση', 'Undo')}
            </button>
          )}
        </span>
      );
    }
    // a round-robin ended early: the rounds after the end are not played, so absences there no longer show
    const abs = s.absences.filter((a) => a.player === p.id && !(s.ended !== undefined && a.round > s.ended)).sort((a, b) => a.round - b.round);
    // a round already played: round-robin, up to the standings round; knockouts, before the round being played, or
    // the round being played once the forfeit is in (the opponent is known)
    const past = (r: number) => (ko ? !now || r < now || s.matches.some((m) => m.round === r && (m.a === p.id || m.b === p.id) && m.games.some((g) => g.auto)) : r <= k);
    // knockouts: an absence shows even after the player is out, and can be taken back when the child came after all
    // (the match is open again; refused while a later match with a result would change)
    const absences = abs.map((a) => (
      <Fragment key={a.round}>
        <span className="kb-pill warn">
          {rr || ko
            ? past(a.round)
              ? Lv('Λείπει στον γύρο {n} · χάνει με forfeit', 'Absent in round {n} · lost by forfeit', { n: a.round })
              : Lv('Θα λείπει στον γύρο {n} · χάνει με forfeit', 'Will be away in round {n} · lost by forfeit', { n: a.round })
            : a.round <= n
              ? Lv('Λείπει στον γύρο {n} · {p}', 'Absent in round {n} · {p}', { n: a.round, p: half(a.points) })
              : Lv('Θα λείπει στον γύρο {n} · {p}', 'Will be away in round {n} · {p}', { n: a.round, p: half(a.points) })}
        </span>
        {ko && (
          <button
            type="button"
            className="kb-link"
            aria-label={Lv('Αναίρεση της απουσίας στον γύρο {n}', 'Undo the absence in round {n}', { n: a.round })}
            onClick={() => ctx.act({ op: 'absent', player: p.id, round: a.round, points: null })}
          >
            {L('Αναίρεση', 'Undo')}
          </button>
        )}
      </Fragment>
    ));
    if (out(p)) {
      const r = places.get(p.id)!.out!;
      return (
        <span className="tour-status">
          <span className="kb-pill plain">{Lv('Αποκλείστηκε · {round}', 'Knocked out · {round}', { round: s.format === 'ko' ? koRoundName(r, R) : Lv('Γύρος {n}', 'Round {n}', { n: r }) })}</span>
          {absences}
        </span>
      );
    }
    if (ko && !now && places.get(p.id)?.rank === 1) {
      return (
        <span className="tour-status">
          <span className="kb-pill ok">{L('Πρώτη θέση', 'First place')}</span>
          {absences}
        </span>
      );
    }
    return (
      <span className="tour-status">
        {abs.length === 0 && (
          <>
            <i className="kb-dot on" aria-hidden />
            {L('Παίζει', 'Playing')}
          </>
        )}
        {s.format === 'dko' && losses(p.id) === 1 && <span className="tour-muted small">{L('μία ήττα', 'one loss')}</span>}
        {p.joined > 1 && <span className="tour-muted small">{Lv('μπήκε από τον γύρο {n}', 'joined from round {n}', { n: p.joined })}</span>}
        {absences}
      </span>
    );
  };

  const warn = check && kept !== key && (
    <div className={`kb-callout warn tour-fw${check.f === 'unknown' ? ' soft' : ''}`}>
      <TriangleAlert size={18} aria-hidden />
      <div>
        <b className="tour-wt">
          {check.f === 'no'
            ? Lv('Δεν βγαίνουν ζευγάρια ως τον γύρο {r}', 'The rounds cannot all be paired up to round {r}', { r: R })
            : Lv('Ίσως δεν βγαίνουν ζευγάρια ως τον γύρο {r}', 'The rounds may not all be paired up to round {r}', { r: R })}
        </b>
        <span>
          {check.f === 'no'
            ? L(
                'Μετά τις αποχωρήσεις και τις απουσίες, σε κάποιον γύρο δεν θα υπάρχουν ζευγάρια που δεν έχουν ξαναπαίξει.',
                'After the withdrawals and absences, in some round there will be no pairs left that have not met before.',
              )
            : L('Ο έλεγχος δεν έδωσε σίγουρη απάντηση, γιατί οι συνδυασμοί είναι πολλοί.', 'The check gave no sure answer, because there are too many combinations.')}{' '}
          {check.k !== null &&
            (check.f === 'no'
              ? Lv('Πρόταση: {k} γύροι, γιατί με {k} βγαίνουν όλα τα ζευγάρια.', 'Suggestion: {k} rounds, because with {k} every round can be paired.', { k: check.k })
              : Lv('Με {k} γύρους βγαίνουν σίγουρα όλα τα ζευγάρια.', 'With {k} rounds every round can surely be paired.', { k: check.k }))}
        </span>
        <div className="tour-inrow">
          {check.k !== null && (
            <button type="button" className="kb-btn sm primary" onClick={() => ctx.act({ op: 'setRounds', rounds: check.k })}>
              {Lv('Κάνε τους {k} γύρους', 'Make it {k} rounds', { k: check.k })}
            </button>
          )}
          <button type="button" className="kb-btn sm" onClick={() => setKept(key)}>
            {Lv('Μείνε στους {r}', 'Keep {r}', { r: R })}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="tour-grid-r side">
      <div className="tour-stack">
        {warn}
        <section className="kb-card">
          {/* no scrolling box here: it would cut the "will be away" popover */}
          <table className="tour-t dense">
              <thead>
                <tr>
                  <th className="r">{L('Αρ.', 'No.')}</th>
                  <th>{L('Παίκτης', 'Player')}</th>
                  <th className="r">Elo</th>
                  <th className="r">{ko ? L('Θέση', 'Place') : L('Βαθμοί', 'Points')}</th>
                  <th>{L('Κατάσταση', 'Status')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {players.map((p) => (
                  <tr key={p.id}>
                    <td className="r tour-muted tnum">{p.seedNo}</td>
                    <td>
                      <b>{p.name}</b>
                    </td>
                    <td className="r tnum">
                      <EloEdit ctx={ctx} player={p} />
                    </td>
                    <td className="r tnum">{ko ? (placed(p) ? <Medal rank={places.get(p.id)?.rank ?? 0} /> : '') : half(points.get(p.id) ?? 0)}</td>
                    <td>{status(p)}</td>
                    <td className="r nowrap">
                      {p.withdrawn === undefined && !ended && !(ko && (out(p) || !now)) && (
                        <>
                          <span className="tour-popw">
                            <button
                              type="button"
                              className="kb-btn sm"
                              disabled={awayRounds(s, p).length === 0}
                              title={awayRounds(s, p).length === 0 ? (rr ? L('Όλες οι παρτίδες του έχουν αποτέλεσμα', 'Every game of theirs has a result') : L('Όλοι οι γύροι έχουν ζευγάρια', 'Every round is paired')) : undefined}
                              onClick={() => setAway(away === p.id ? null : p.id)}
                            >
                              {L('Θα λείπει…', 'Will be away…')}
                            </button>
                            {away === p.id && <AwayPop ctx={ctx} player={p} onClose={() => setAway(null)} />}
                          </span>
                          <button type="button" className="kb-btn sm ghost" onClick={() => ctx.act({ op: 'withdraw', player: p.id })}>
                            {L('Αποχωρεί', 'Withdraws')}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
          </table>
        </section>
      </div>
      <div className="tour-stack">
        <AddPlayer ctx={ctx} />
        <div className="kb-callout tour-info">
          <Info size={16} aria-hidden />
          <span>
            {ko
              ? L(
                  'Εδώ δεν υπάρχει ½ για απουσία: ο αγώνας του γύρου χάνεται χωρίς να παιχτεί (forfeit) και περνά ο αντίπαλος. Το «Αποχωρεί» κάνει το ίδιο για όλους τους αγώνες που μένουν.',
                  "There is no ½ for an absence here: the round's match is lost without being played (forfeit) and the opponent goes through. “Withdraws” does the same for every match left.",
                )
              : rr
                ? L(
                    'Εδώ δεν υπάρχει ½ για απουσία: η παρτίδα του γύρου χάνεται χωρίς να παιχτεί (forfeit) και ο αντίπαλος παίρνει τον βαθμό. Το «Αποχωρεί» κάνει το ίδιο για όλες τις παρτίδες που μένουν.',
                    "There is no ½ for an absence here: the round's game is lost without being played (forfeit) and the opponent gets the point. “Withdraws” does the same for every game left.",
                  )
                : L(
                    "Η εφαρμογή δεν βάζει ποτέ δύο παίκτες να ξαναπαίξουν μεταξύ τους. Γι' αυτό, μετά από αποχωρήσεις και απουσίες, ελέγχει αν βγαίνουν ακόμα ζευγάρια ως τον τελευταίο γύρο.",
                    'The app never pairs two players who have already played each other. So after withdrawals and absences it checks that every round up to the last can still be paired.',
                  )}
          </span>
        </div>
      </div>
    </div>
  );
}
