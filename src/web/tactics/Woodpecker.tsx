/** Woodpecker method (Smith & Tikkanen): a fixed set of puzzles is solved repeatedly in cycles, each cycle in half the time of the previous one. Set creation (from puzzle database or user PGN), cycle progress, mistakes-only or full new cycle. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bird, FileUp, Plus } from 'lucide-react';
import { L, fmtNum, language } from '../i18n.ts';
import { reportError, useApp } from '../store.ts';
import { Board } from '../components/Board.tsx';
import { Progress, Spinner } from '../components/ui/Progress.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { Checkbox } from '../components/ui/Switch.tsx';
import { tacticsApi, type WoodpeckerSet } from './api.ts';
import { SolverView, type Feed } from './Solver.tsx';
import { duration } from './logic.ts';
import { useBoardSettings, type CommandsRef } from './common.tsx';
import { useTactics } from './store.ts';

const DAY = 86_400_000;

const daysOf = (n: number) => (n === 1 ? L('1 μέρα', '1 day') : L(`${fmtNum(n)} μέρες`, `${fmtNum(n)} days`));
const mistakesOf = (n: number) => (n === 1 ? L('1 λάθος', '1 mistake') : L(`${fmtNum(n)} λάθη`, `${fmtNum(n)} mistakes`));
const puzzlesIn = (n: number, time: string, days: string) =>
  n === 1 ? L(`1 puzzle σε ${time} (${days})`, `1 puzzle in ${time} (${days})`) : L(`${fmtNum(n)} puzzles σε ${time} (${days})`, `${fmtNum(n)} puzzles in ${time} (${days})`);

function CreateForm({
  onCreated,
  onCancel,
  themes,
  initialMode = 'puzzles',
  own,
}: {
  onCreated: (s: WoodpeckerSet) => void;
  onCancel?: () => void;
  themes: string[];
  initialMode?: 'puzzles' | 'pgn';
  own: boolean;
}) {
  const rating = Math.round(useTactics((s) => s.ratings?.standard.rating ?? 1500));
  const toast = useApp((s) => s.toast);
  const [sourceMode, setSourceMode] = useState<'puzzles' | 'pgn'>(initialMode);
  const [size, setSize] = useState<'50' | '100' | '250' | '500'>('100');
  const [min, setMin] = useState(String(Math.round((rating - 300) / 50) * 50));
  const [max, setMax] = useState(String(Math.round((rating + 100) / 50) * 50));
  const [days, setDays] = useState('28');
  const [useThemes, setUseThemes] = useState(false);
  const [pgnName, setPgnName] = useState('');
  const [pgnText, setPgnText] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const lo = Number(min);
  const hi = Number(max);
  const daysNum = Math.floor(Number(days));
  const validPuzzles = Number.isFinite(lo) && Number.isFinite(hi) && lo >= 400 && hi <= 3500 && lo < hi && daysNum >= 1;
  const validPgn = pgnText.trim().length > 0 && daysNum >= 1;

  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setPgnText(text);
    if (!pgnName.trim()) setPgnName(file.name.replace(/\.pgn$/i, ''));
    e.target.value = '';
  };

  const create = () => {
    if (sourceMode === 'pgn') {
      if (!validPgn) return;
      setBusy(true);
      tacticsApi
        .createWoodpeckerFromPgn({ name: pgnName.trim() || undefined, pgn: pgnText, targetDays: daysNum })
        .then((s) => {
          toast(
            L(`Εισήχθησαν ${fmtNum(s.imported ?? s.total)} ασκήσεις από PGN`, `Imported ${fmtNum(s.imported ?? s.total)} exercises from PGN`),
            'ok',
          );
          onCreated(s);
        })
        .catch(reportError)
        .finally(() => setBusy(false));
      return;
    }
    if (!validPuzzles) return;
    setBusy(true);
    tacticsApi
      .createWoodpecker({ size: Number(size), min: lo, max: hi, targetDays: daysNum, themes: useThemes ? themes : [] })
      .then(onCreated)
      .catch(reportError)
      .finally(() => setBusy(false));
  };

  return (
    <form
      className="tx-wp-form"
      onSubmit={(e) => {
        e.preventDefault();
        create();
      }}
    >
      <h1>{L('Νέο σετ κύκλων', 'New cycle set')}</h1>
      <p className="muted tx-prompt">
        {L(
          'Τα ίδια puzzles λύνονται σε κύκλους· κάθε κύκλος στον μισό χρόνο του προηγούμενου, ώσπου τα μοτίβα να βγαίνουν αυτόματα.',
          'The same puzzles are solved in cycles, each in half the time of the previous one, until the patterns come automatically.',
        )}
      </p>

      {!own && (
        <div className="tx-setup-row">
          <span className="label">{L('Πηγή', 'Source')}</span>
          <Segmented
            value={sourceMode}
            label={L('Πηγή σετ', 'Set source')}
            onChange={setSourceMode}
            options={[
              { value: 'puzzles', label: L('Βάση puzzles', 'Puzzle database') },
              { value: 'pgn', label: L('Εισαγωγή από PGN', 'Import from PGN') },
            ]}
          />
        </div>
      )}

      {sourceMode === 'puzzles' ? (
        <>
          <div className="tx-setup-row">
            <span className="label">{L('Μέγεθος', 'Size')}</span>
            <Segmented value={size} label={L('Μέγεθος σετ', 'Set size')} onChange={setSize} options={(['50', '100', '250', '500'] as const).map((v) => ({ value: v, label: v }))} />
          </div>
          <div className="tx-setup-row">
            <label className="label" htmlFor="wp-min">
              {L('Βαθμός puzzles', 'Puzzle rating')}
            </label>
            <div className="range-row">
              <input id="wp-min" className="input input-sm tnum" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} aria-label={L('Από', 'From')} />
              <span className="dash">-</span>
              <input id="wp-max" className="input input-sm tnum" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} aria-label={L('Έως', 'To')} />
            </div>
            <span className="hint">{L(`Ο βαθμός σου είναι ${fmtNum(rating)}· προτείνεται λίγο πιο κάτω, για να λύνονται γρήγορα.`, `Your rating is ${fmtNum(rating)}; slightly below is suggested, so they are solved quickly.`)}</span>
          </div>
          {themes.length > 0 && (
            <Checkbox checked={useThemes} onChange={setUseThemes} label={L(`Μόνο τα θέματα του φίλτρου (${themes.length})`, `Only the filter's themes (${themes.length})`)} />
          )}
        </>
      ) : (
        <>
          <div className="tx-setup-row">
            <label className="label" htmlFor="wp-pgn-name">
              {L('Όνομα σετ', 'Set name')}
            </label>
            <input
              id="wp-pgn-name"
              className="input input-sm"
              value={pgnName}
              onChange={(e) => setPgnName(e.target.value)}
              placeholder={L('π.χ. Ασκήσεις τακτικής', 'e.g. Tactics exercises')}
            />
          </div>
          <div className="tx-setup-row">
            <div className="th-head" style={{ width: '100%' }}>
              <label className="label" htmlFor="wp-pgn-text">
                {L('Αρχείο ή κείμενο PGN', 'PGN file or text')}
              </label>
              <input ref={fileRef} type="file" accept=".pgn,text/plain" style={{ display: 'none' }} onChange={(e) => void onPickFile(e)} />
              <button type="button" className="link-btn" onClick={() => fileRef.current?.click()}>
                <FileUp className="ic ic-sm" aria-hidden />
                {L('Επιλογή αρχείου .pgn', 'Choose .pgn file')}
              </button>
            </div>
            <textarea
              id="wp-pgn-text"
              className="input"
              rows={5}
              value={pgnText}
              onChange={(e) => setPgnText(e.target.value)}
              placeholder={'[SetUp "1"]\n[FEN "..."]\n\n1. Qxf7+ Kxf7 2. Rd8# 1-0'}
              style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12 }}
            />
            <span className="hint">
              {L(
                'Κάθε θέση ή παρτίδα στο PGN με κινήσεις γίνεται άσκηση στο σετ. Κάνε επικόλληση ή φόρτωσε αρχείο .pgn.',
                'Every position or game in the PGN with moves becomes an exercise in the set. Paste PGN text or choose a .pgn file.',
              )}
            </span>
          </div>
        </>
      )}

      <div className="tx-setup-row">
        <label className="label" htmlFor="wp-days">
          {L('Στόχος πρώτου κύκλου (μέρες)', 'First cycle target (days)')}
        </label>
        <input id="wp-days" className="input input-sm tnum tx-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
      </div>

      <div className="tx-actions tx-actions-done">
        <button type="submit" className="btn btn-primary" disabled={(sourceMode === 'pgn' ? !validPgn : !validPuzzles) || busy}>
          {busy ? <Spinner /> : sourceMode === 'pgn' ? <FileUp className="ic" aria-hidden /> : <Plus className="ic" aria-hidden />}
          {sourceMode === 'pgn' ? L('Εισαγωγή από PGN', 'Import from PGN') : L('Δημιουργία σετ', 'Create the set')}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {L('Άκυρο', 'Cancel')}
          </button>
        )}
      </div>
    </form>
  );
}

/** Cycle progress and set selection. */
function CyclePanel({
  set,
  sets,
  onPick,
  onNew,
  onImportPgn,
}: {
  set: WoodpeckerSet;
  sets: WoodpeckerSet[];
  onPick: (id: number) => void;
  onNew?: () => void;
  onImportPgn: () => void;
}) {
  const c = set.cycles[set.cycles.length - 1];
  const cur = set.current;
  const left = c ? Math.ceil((c.deadline - Date.now()) / DAY) : null;
  const isEl = language() === 'el';
  return (
    <div className="panel tx-stats">
      <div className="th-head">
        <span className="section-label">{L('Σετ κύκλων', 'Cycle set')}</span>
        <div className="row gap">
          <button type="button" className="link-btn" onClick={onImportPgn}>
            <FileUp className="ic ic-sm" aria-hidden />
            {L('Εισαγωγή από PGN', 'Import from PGN')}
          </button>
          {onNew && (
            <button type="button" className="link-btn" onClick={onNew}>
              <Plus className="ic ic-sm" aria-hidden />
              {L('Νέο σετ', 'New set')}
            </button>
          )}
        </div>
      </div>
      {sets.length > 1 ? (
        <select className="select input-sm" value={set.id} onChange={(e) => onPick(Number(e.target.value))} aria-label={L('Σετ', 'Set')}>
          {sets.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {fmtNum(s.total)}
            </option>
          ))}
        </select>
      ) : (
        <div className="tx-wp-name">{set.name}</div>
      )}
      {c && cur && (
        <>
          <Progress
            value={cur.total ? cur.solved / cur.total : 0}
            label={
              cur.mistakesOnly
                ? L(`Κύκλος ${c.n} (μόνο λάθη): ${fmtNum(cur.solved)} / ${fmtNum(cur.total)}`, `Cycle ${c.n} (mistakes only): ${fmtNum(cur.solved)} / ${fmtNum(cur.total)}`)
                : L(`Κύκλος ${c.n}: ${fmtNum(cur.solved)} / ${fmtNum(cur.total)}`, `Cycle ${c.n}: ${fmtNum(cur.solved)} / ${fmtNum(cur.total)}`)
            }
          />
          <div className="st-grid">
            <div>
              <div className="st-n tnum">{c.accuracy !== null ? `${Math.round(c.accuracy * 100)}%` : '-'}</div>
              <div className="faint st-l">{L('σωστά', 'correct')}</div>
            </div>
            <div>
              <div className="st-n tnum">{fmtNum(c.mistakes ?? Math.max(0, c.solved - c.correct))}</div>
              <div className="faint st-l">{c.solved - c.correct === 1 ? L('λάθος', 'mistake') : L('λάθη', 'mistakes')}</div>
            </div>
            <div>
              <div className="st-n tnum">{c.total_ms ? duration(c.total_ms, isEl) : '-'}</div>
              <div className="faint st-l">{L('συνολικός χρόνος', 'total time')}</div>
            </div>
            <div>
              <div className="st-n tnum">{c.avgMs !== null ? duration(c.avgMs, isEl) : '-'}</div>
              <div className="faint st-l">{L('μέσος χρόνος', 'average time')}</div>
            </div>
            <div>
              <div className="st-n tnum">{left === null ? '-' : left >= 0 ? fmtNum(left) : '0'}</div>
              <div className="faint st-l">
                {left === 1 ? L(`μέρα ως τον στόχο (${c.target_days})`, `day to target (${c.target_days})`) : L(`μέρες ως τον στόχο (${c.target_days})`, `days to target (${c.target_days})`)}
              </div>
            </div>
          </div>
        </>
      )}
      {set.cycles.length > 0 && (
        <table className="table tx-cycles">
          <thead>
            <tr>
              <th>{L('Κύκλος', 'Cycle')}</th>
              <th className="r">{L('Μέρες', 'Days')}</th>
              <th className="r">{L('Σωστά', 'Correct')}</th>
              <th className="r">{L('Λάθη', 'Mistakes')}</th>
              <th className="r">{L('Χρόνος', 'Time')}</th>
            </tr>
          </thead>
          <tbody>
            {set.cycles.map((x) => (
              <tr key={x.id}>
                <td>
                  {x.n}
                  {x.mistakesOnly ? ` (${L('λάθη', 'mistakes')})` : ''}
                </td>
                <td className="r">
                  {fmtNum(x.days)} / {fmtNum(x.target_days)}
                </td>
                <td className="r">{x.accuracy !== null ? `${Math.round(x.accuracy * 100)}%` : '-'}</td>
                <td className="r">{fmtNum(x.mistakes ?? Math.max(0, x.solved - x.correct))}</td>
                <td className="r">{x.total_ms ? duration(x.total_ms, isEl) : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** `own`: no collection on this computer, so the sets come only from the PGN of the user. */
export function WoodpeckerView({ own, active, commandsRef, deckPref, onDeckPref, themes }: { own: boolean; active: boolean; commandsRef: CommandsRef; deckPref: number | null; onDeckPref: (id: number) => void; themes: string[] }) {
  const bs = useBoardSettings();
  const [sets, setSets] = useState<WoodpeckerSet[] | null>(null);
  const [creating, setCreating] = useState<false | 'puzzles' | 'pgn'>(false);
  const [mistakesOnly, setMistakesOnly] = useState(false);
  /** the cycle whose last solution is still on the board: its end shows after "Next" */
  const [lastShown, setLastShown] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    tacticsApi
      .woodpeckers()
      .then((r) => setSets(r.sets))
      .catch(reportError);
  }, []);
  useEffect(reload, [reload, version]);

  const set = sets?.find((s) => s.id === deckPref) ?? sets?.[0] ?? null;
  const curTotal = set?.current?.total ?? set?.total ?? 0;
  const finished = set?.current?.id !== lastShown && (Boolean(set?.current?.finished) || (set ? set.current?.next === null && (set.current?.solved ?? 0) >= curTotal : false));
  const feed = useMemo<Feed | null>(
    () =>
      set
        ? {
            key: `wp-${set.id}-${set.current?.id ?? 0}`,
            next: async () => {
              const r = await tacticsApi.nextWoodpecker(set.id);
              if (!r.puzzle || r.finished) {
                setLastShown(null);
                setVersion((v) => v + 1);
                return null;
              }
              return { puzzle: r.puzzle, deck: set.id, cycle: r.cycle };
            },
          }
        : null,
    [set?.id, set?.current?.id],
  );

  const onNew = own ? undefined : () => setCreating('puzzles');
  const newCycle = (onlyMistakes: boolean) => {
    if (!set) return;
    setBusy(true);
    tacticsApi
      .newCycle(set.id, undefined, onlyMistakes)
      .then(() => {
        setMistakesOnly(false);
        setVersion((v) => v + 1);
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  };

  if (!sets) {
    return (
      <div className="tx-center">
        <Spinner label={L('Φόρτωση', 'Loading')} />
      </div>
    );
  }

  const neutral = (content: React.ReactNode) => (
    <div className="tx-main">
      <section className="tx-board" aria-label={L('Σκακιέρα', 'Board')}>
        <Board fen="8/8/8/8/8/8/8/8 w - - 0 1" orientation="white" movable="none" theme={bs.theme} pieceSet={bs.pieceSet} coordinates={bs.coordinates} animationMs={0} />
      </section>
      <aside className="tx-side">
        <div className="panel tx-task">{content}</div>
        {set && !creating && <CyclePanel set={set} sets={sets} onPick={onDeckPref} onNew={onNew} onImportPgn={() => setCreating('pgn')} />}
      </aside>
    </div>
  );

  if (!set || creating) {
    return neutral(
      <CreateForm
        themes={themes}
        own={own}
        initialMode={own || creating === 'pgn' ? 'pgn' : 'puzzles'}
        onCancel={set ? () => setCreating(false) : undefined}
        onCreated={(s) => {
          setCreating(false);
          onDeckPref(s.id);
          setVersion((v) => v + 1);
        }}
      />,
    );
  }

  if (finished) {
    const last = set.cycles[set.cycles.length - 1];
    const rec = set.recommendation;
    const lastMistakes = rec.lastMistakes ?? (last ? Math.max(0, last.solved - last.correct) : 0);
    const rest = rec.restUntil && rec.restUntil > Date.now();
    const isEl = language() === 'el';
    return neutral(
      <>
        <EmptyState icon={Bird} title={rec.complete ? L('Το σετ ολοκληρώθηκε!', 'The set is complete!') : L(`Ο κύκλος ${last?.n ?? ''} τελείωσε`, `Cycle ${last?.n ?? ''} is finished`)}>
          {last &&
            `${[
              puzzlesIn(last.solved, duration(last.total_ms, isEl), daysOf(last.days)),
              L(`${Math.round((last.accuracy ?? 0) * 100)}% σωστά`, `${Math.round((last.accuracy ?? 0) * 100)}% correct`),
              mistakesOf(lastMistakes),
              ...(last.onTime ? [L('μέσα στον στόχο', 'within target')] : []),
            ].join(', ')}.`}{' '}
          {rec.complete
            ? L('Επτά κύκλοι ή ένα σετ σε μία μέρα: τα μοτίβα είναι δικά σου. Φτιάξε νέο σετ.', 'Seven cycles or a set in one day: the patterns are yours. Make a new set.')
            : rest
              ? L('Η μέθοδος προτείνει μία μέρα ξεκούραση πριν από τον επόμενο κύκλο.', 'The method suggests a day of rest before the next cycle.')
              : ''}
        </EmptyState>
        {lastMistakes > 0 && (
          <div style={{ marginBottom: 10 }}>
            <Checkbox
              checked={mistakesOnly}
              onChange={setMistakesOnly}
              label={L(`Επανάληψη μόνο όσων έκανα λάθος (${fmtNum(lastMistakes)})`, `Repeat only mistakes (${fmtNum(lastMistakes)})`)}
            />
          </div>
        )}
        <div className="tx-actions tx-actions-done">
          {(!rec.complete || (lastMistakes > 0 && mistakesOnly)) && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => newCycle(mistakesOnly && lastMistakes > 0)}>
              {mistakesOnly && lastMistakes > 0
                ? L(`Νέος κύκλος μόνο λαθών (${fmtNum(lastMistakes)})`, `New mistakes-only cycle (${fmtNum(lastMistakes)})`)
                : L(`Νέος κύκλος (στόχος ${daysOf(rec.nextTargetDays)})`, `New cycle (target ${daysOf(rec.nextTargetDays)})`)}
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => setCreating('pgn')}>
            {L('Εισαγωγή από PGN', 'Import from PGN')}
          </button>
          {onNew && (
            <button type="button" className="btn btn-secondary" onClick={onNew}>
              {L('Νέο σετ', 'New set')}
            </button>
          )}
        </div>
      </>,
    );
  }

  return (
    <SolverView
      key={feed?.key}
      feed={feed!}
      mode="woodpecker"
      active={active}
      commandsRef={commandsRef}
      tip={L('Γρήγορα αλλά σωστά: μετρά ο χρόνος του κύκλου.', 'Fast but correct: the cycle time counts.')}
      empty={<EmptyState icon={Bird} title={L('Ο κύκλος τελείωσε', 'The cycle is finished')} />}
      onResult={(r) => {
        if (r.cycle?.finished) setLastShown(r.cycle.cycle);
        setVersion((v) => v + 1);
      }}
      side={() => <CyclePanel set={set} sets={sets} onPick={onDeckPref} onNew={onNew} onImportPgn={() => setCreating('pgn')} />}
    />
  );
}
