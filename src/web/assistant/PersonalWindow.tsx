import { assistantError } from './assistantText.ts';
import { useEffect, useRef, useState } from 'react';
import { Position, moveFrom, moveTo, movePromo, parseSquare } from '../../core/chess.ts';
import type { AnswerLevel, ExerciseResult, ExerciseSolution, PersonalProfile, TrainingCard, TrainingEntry } from '../../core/assistant/types.ts';
import { api, onServerEvent } from '../api.ts';
import { Board } from '../components/Board.tsx';
import { L, language } from '../i18n.ts';
import { newTabId, useApp, type Tab } from '../store.ts';
import { AnswerPicker, CheckAnswer } from './AnswerQuality.tsx';
import { TobyReplies, tobyPercent } from './TobyReplies.tsx';
import { TobyProfile, type TobyExercise } from './TobyProfile.tsx';
import { cardId, evidenceSource, findingDetail, findingLabel, findingTitle, moveText, scoreText } from './personalText.ts';
import { openMemory } from './memory.ts';
import { openPersonalBook } from './personalBook.ts';
import { openTimeProfile } from './TimeProfile.tsx';
import './personal.css';

type PersonalTab = Extract<Tab, { kind: 'personalTraining' }>;
type Round = { id: string; cards: TrainingCard[]; toby?: TobyExercise[] };
type Feedback = { result: ExerciseResult; solution?: ExerciseSolution; token?: string; cards: TrainingCard[] };
type Step = { label: string; fen: string };
type Attempt = { index: number; result: ExerciseResult; solution?: ExerciseSolution };
const sideText = (side: string) => side === 'Weiß' ? L('Λευκά', 'White') : L('Μαύρα', 'Black');
const phaseText = (phase: string) => phase === 'Eröffnung' ? L('Άνοιγμα', 'Opening') :
  phase === 'Endspiel' ? L('Φινάλε', 'Endgame') : L('Μέση παρτίδα', 'Middlegame');

function AnswerHistory({ attempts, level }: { attempts: Attempt[]; level: AnswerLevel }) {
  const answered = new Set(attempts.map(item => item.index)).size;
  return <details className="pt-history">
    <summary>{L('Προηγούμενες απαντήσεις', 'Previous answers')} · {answered}</summary>
    {attempts.map((item, i) => {
      const result = item.result.translations?.[language()] ?? item.result;
      const solution = item.solution?.translations?.[language()] ?? item.solution;
      return <details key={i}>
        <summary>{item.index + 1} · {result.played} · {result.playedScore} · {result.success
          ? L('Σωστή', 'Correct') : L('Χρειάζεται επανάληψη', 'Needs review')}</summary>
        <p>{result.feedback}</p>
        {solution && <p>{solution.best} · {solution[level].text}</p>}
      </details>;
    })}
  </details>;
}

function Exercise({ round, onCards, onFinish, restart }: {
  restart: () => Promise<void>; round: Round; onCards: (cards: TrainingCard[]) => void; onFinish: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [feedback, setResult] = useState<Feedback>();
  const result = feedback && { ...feedback,
    result: feedback.result.translations?.[language()] ?? feedback.result,
    solution: feedback.solution?.translations?.[language()] ?? feedback.solution };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState(0);
  const [level, setLevel] = useState<AnswerLevel>('simple');
  const [replyRating, setReplyRating] = useState<number>();
  const [more, setMore] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const card = round.cards[index];
  const plan = card.plan;
  const toby = round.toby?.find(item => cardId(item.entry.fen) === card.id);
  const moves = result ? [{ fen: result.result.playedFen, label: result.result.played }, ...result.result.reply] : [];
  const fen = moves[step - 1]?.fen ?? card.fen;
  const answer = async (from: number, to: number, promo: number) => {
    if (busy || result || request.current) return;
    const pos = Position.fromFen(card.fen);
    const move = pos.legalMoves().find(m => moveFrom(m) === from && moveTo(m) === to && movePromo(m) === promo);
    if (move === undefined) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setBusy(true);
    try {
      const data = await api.post<Feedback>('/api/assistant/collection/answer', {
        roundId: round.id, id: card.id, uci: pos.moveToUci(move), lang: language()
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResult(data);
      setAttempts(previous => [...previous, { index, result: data.result, solution: data.solution }]);
      onCards(data.cards);
      setStep(1);
    } catch (error) {
      if (!controller.signal.aborted) setError(assistantError(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = undefined;
    }
  };
  const reveal = async () => {
    if (!result?.token || busy) return;
    setBusy(true);
    try {
      const solution = await api.post<ExerciseSolution>('/api/assistant/collection/reveal', { token: result.token });
      setResult({ ...feedback!, solution, token: undefined });
      setAttempts(previous => previous.map((item, i) => i === previous.length - 1 ? { ...item, solution } : item));
    } catch (error) {
      setError(assistantError(error));
    } finally {
      setBusy(false);
    }
  };
  const repeat = async () => {
    setBusy(true);
    setError('');
    try {
      await api.post('/api/assistant/collection/retry', { id: card.id, roundId: round.id });
      setResult(undefined);
      setStep(0);
      setMore(false);
    } catch (error) {
      setError(assistantError(error));
    } finally { setBusy(false); }
  };
  const next = () => {
    if (index + 1 === round.cards.length) return onFinish();
    setIndex(index + 1);
    if (plan) setReplyRating(undefined);
    setResult(undefined);
    setStep(0);
    setMore(false);
    setError('');
  };
  return <>
    <TrainingBoard fen={fen} title={card.title} side={card.side} step={step} steps={moves}
      onStep={setStep} onMove={!result && !busy ? answer : undefined} />
    <div className="pt-controls">
      <div className="pt-row">
        <strong>{L('Άσκηση', 'Exercise')} {index + 1}/{round.cards.length}</strong>
        <button type="button" disabled={busy} onClick={onFinish}>{L('Τέλος προπόνησης', 'End training')}</button>
      </div>
      {attempts.length > 0 && <AnswerHistory attempts={attempts} level={level} />}
      <span>{sideText(card.side)} · {toby ? toby.entry.label.match(/^\d+[.…]+/)?.[0] : moveText(plan?.label ?? card.label)}</span>
      {plan && <span>Toby · {plan.rating} Elo · {tobyPercent(plan.probability)}</span>}
      {toby && <span>Toby · {toby.rating} Elo · {toby.entry.chance
        ? L('Χαμένη ευκαιρία', 'Missed chance') : L('Λάθος', 'Mistake')}</span>}
      {busy && <span role="status">{L('Έλεγχος κινήσεων…', 'Checking moves…')}</span>}
      {error && <span role="alert">{error}</span>}
      {!result && !busy && <p>{plan ? L('Παίξτε την καλύτερη απάντηση στην κίνηση του Toby.', 'Play the best response to Toby’s move.')
        : L('Παίξτε την κίνησή σας στη σκακιέρα.', 'Play your move on the board.')}</p>}
      {result && <>
        <strong>{result.result.played} · {result.result.playedScore}</strong>
        <p>{result.result.feedback}</p>
        <TobyReplies fen={result.result.playedFen} preferredRating={replyRating ?? plan?.rating} onRating={setReplyRating}
          title={L('Απαντήσεις στην κίνησή σας', 'Replies to your move')} />
        {!result.solution && <>
          <p>{more ? result.result.moreHint : result.result.hint}</p>
          {result.result.moreHint && !more && <button type="button" onClick={() => setMore(true)}>{L('Επόμενη υπόδειξη', 'Another hint')}</button>}
          <button type="button" disabled={busy} onClick={() => void reveal()}>{L('Δείξε τη λύση', 'Show solution')}</button>
        </>}
        {result.solution && <>
          <strong>{result.solution.best} · {result.solution.bestScore}</strong>
          {result.solution.bestFen !== result.result.playedFen && <TobyReplies fen={result.solution.bestFen} preferredRating={replyRating ?? plan?.rating} onRating={setReplyRating}
            title={L('Απαντήσεις στην προτεινόμενη κίνηση', 'Replies to the recommended move')} />}
          {toby ? <div>{L('Κίνηση παρτίδας', 'Game move')} · {moveText(toby.entry.label)} · {tobyPercent(toby.probability)}</div>
            : result.solution.original && <div>{L('Κίνηση παρτίδας', 'Game move')} · {result.solution.original}</div>}
          <AnswerPicker level={level} onChange={setLevel} />
          <p>{result.solution[level].text}</p>
          <CheckAnswer report={result.solution[level].quality} level={level} />
          {level === 'club' && <p>{result.solution.line}</p>}
          {result.solution.planLine && <p className="pt-plan-line">
            {L('Συνέχεια από τη σύγκριση σχεδίων', 'Line from plan comparison')} · {result.solution.planLine}
          </p>}
        </>}
        <div className="pt-row">
          <button type="button" disabled={busy} onClick={repeat}>{L('Επανάληψη άσκησης', 'Repeat exercise')}</button>
          {moves.length > 1 && <button type="button" onClick={() => setStep(2)}>{L('Δείξε την απάντηση', 'Play the reply')}</button>}
          {index + 1 === round.cards.length && <button type="button" disabled={busy} onClick={() => void restart()}>
            {L('Νέος γύρος', 'New round')}
          </button>}
        </div>
        <button type="button" className="primary" disabled={busy} onClick={next}>
          {index + 1 === round.cards.length ? L('Τέλος προπόνησης', 'End training') : L('Επόμενη θέση', 'Next position')}
        </button>
      </>}
    </div>
  </>;
}

function TrainingBoard({ fen, title, side, step, steps, onStep, onMove, fields }: {
  fen: string; title: string; side: string; step: number; steps: Step[];
  onStep: (n: number) => void; onMove?: (from: number, to: number, promo: number) => void; fields?: string[];
}) {
  const settings = useApp(state => state.settings);
  return (
    <div className="pt-board">
      <div className="pt-caption"><strong>{title}</strong> · {steps[step - 1] ? moveText(steps[step - 1].label) : sideText(side)}</div>
      <div className="pt-diagram" data-fen={fen}>
        <Board fen={fen} orientation={side === 'Weiß' ? 'white' : 'black'} movable={onMove ? 'both' : 'none'} onMove={onMove}
          theme={settings?.boardTheme} pieceSet={settings?.pieceSet} coordinates={settings?.showCoordinates ?? true}
          shapes={fields?.map(field => {
            const sq = parseSquare(field);
            return { color: 'Y', from: sq, to: sq };
          })} />
      </div>
      {!!steps.length && <div className="pt-row">
        <button type="button" disabled={!step} onClick={() => onStep(0)}>{L('Αρχή', 'Start')}</button>
        <button type="button" disabled={!step} onClick={() => onStep(step - 1)}>{L('Πίσω', 'Back')}</button>
        <span>{step}/{steps.length}</span>
        <button type="button" disabled={step === steps.length} onClick={() => onStep(step + 1)}>{L('Επόμενο', 'Next')}</button>
      </div>}
    </div>
  );
}

export function PersonalWindow({ tab, active }: { tab: PersonalTab; active: boolean }) {
  const [profile, setProfile] = useState<PersonalProfile>();
  const [section, setSection] = useState(tab.section);
  const [names, setNames] = useState<string[]>([]);
  const [side, setSide] = useState('');
  const [phase, setPhase] = useState('');
  const [motif, setMotif] = useState('');
  const [review, setReview] = useState(false);
  const [checking, setChecking] = useState<{ completed: number; total: number; failed: number }>();
  const [proofIds, setProofIds] = useState<string[]>([]);
  const [critical, setCritical] = useState(true);
  const [proofStatus, setProofStatus] = useState<{ done: number; total: number; paused?: boolean }>();
  const [runningProofs, setRunningProofs] = useState(false);
  const pause = useRef(false);
  const [gameId, setGameId] = useState('');
  const [evidence, setEvidence] = useState('');
  const [step, setStep] = useState(0);
  const [line, setLine] = useState<'actual' | 'engine' | 'alternative' | 'possible'>(tab.section === 'chances' ? 'alternative' : 'actual');
  const [selected, setSelected] = useState('');
  const [round, setRound] = useState<Round | undefined>(tab.round);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const openTab = useApp(state => state.openTab);
  const load = async (chosen?: string[]) => {
    setBusy(true);
    setError('');
    try {
      const data = chosen ? await api.post<PersonalProfile>('/api/assistant/profile', { names: chosen }) :
        await api.get<PersonalProfile>('/api/assistant/profile');
      setProfile(data);
      setNames(data.names);
      if (data.proofJob && !runningProofs) {
        setProofIds(data.proofJob.games.map(game => game.id));
        setCritical(data.proofJob.critical);
        setProofStatus({ done: data.proofJob.done, total: data.proofJob.total, paused: !data.proofJob.running });
      }
      setSelected('');
      setStep(0);
    } catch (error) {
      setError(assistantError(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => () => { pause.current = true; }, []);
  useEffect(() => { if (active && !runningProofs && (!round || !profile)) void load(); }, [active]);
  useEffect(() => {
    if (!active || runningProofs || !profile?.proofJob?.running) return;
    return onServerEvent('proofJobChanged', () => void load());
  }, [active, runningProofs, profile?.proofJob?.running]);
  if (!profile) return <div className="pt-controls" role="status">{error || L('Φόρτωση…', 'Loading…')}</div>;
  const entries = profile.entries.filter(entry => section === 'chances' ? entry.chance : entry.error);
  const filtered = entries.filter(entry => (!gameId || gameId === entry.gameId) &&
    (!evidence || (evidence === 'missing' ? entry.canVerify : !entry.canVerify)) && (!side || entry.side === side) && (!phase || entry.phase === phase) && (!motif || entry.motif === motif));
  const cards = profile.cards.filter(card => (!side || card.side === side) && (!review || card.review));
  const chosen = filtered.find(entry => entry.id === selected) ?? filtered[0];
  const card = cards.find(c => c.id === selected) ?? cards[0];
  const proof = chosen?.proof;
  const activeLine = line !== 'actual' && !proof?.[line].length ? 'actual' : line;
  const steps = !proof ? [] : activeLine === 'alternative' ? proof.alternative : [proof.played, ...proof[activeLine]];
  const show = (entry?: TrainingEntry) => {
    setSelected(entry?.id ?? '');
    setStep(0);
    setLine(entry?.chance ? 'alternative' : 'actual');
  };
  const updateCards = (cards: TrainingCard[]) => setProfile(current => current && { ...current, cards });
  const start = async (ids: string[], toby?: TobyExercise[]) => {
    const data = await api.post<Round>('/api/assistant/collection/round', { ids });
    setRound({ ...data, toby });
  };
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await operation(); } catch (error) { setError(assistantError(error)); }
    finally { setBusy(false); }
  };
  const add = async (items: TrainingEntry[], exercise = false, toby?: TobyExercise[]) => {
    updateCards(await api.post<TrainingCard[]>('/api/assistant/collection', { ids: items.map(e => e.id) }));
    if (exercise) await start([...new Set(items.map(e => cardId(e.fen)))], toby);
  };
  const checkMissing = async () => {
    const targets = filtered.filter(e => e.canVerify);
    let completed = 0;
    let failed = 0;
    pause.current = false;
    setChecking({ completed, failed, total: targets.length });
    for (const entry of targets) {
      if (pause.current) break;
      try {
        const data = await api.post<PersonalProfile>('/api/assistant/profile/verify', { id: entry.id });
        setProfile(data);
      } catch {
        failed++;
      }
      completed++;
      setChecking({ completed, failed, total: targets.length });
    }
  };
  const job = profile.proofJob;
  const verifyPositions = async () => {
    const requestId = crypto.randomUUID();
    const off = onServerEvent('proofProgress', (data: { id: string; done: number; total: number }) => {
      if (data.id === requestId) setProofStatus(data);
    });
    setRunningProofs(true);
    try {
      setProofStatus(job
        ? await api.post('/api/assistant/profile/proofs/resume', { id: job.id, requestId })
        : await api.post('/api/assistant/profile/proofs', { ids: proofIds, critical, requestId }));
    } finally {
      off();
      setRunningProofs(false);
      await load();
    }
  };
  const discardProofJob = async () => {
    if (!job || !window.confirm(L('Να ακυρωθεί ο έλεγχος; Τα αποθηκευμένα στοιχεία διατηρούνται.',
      'Discard this check? Completed evidence stays saved.'))) return;
    await api.del('/api/assistant/profile/proofs', { id: job.id });
    setProofStatus(undefined);
    setProfile({ ...profile, proofJob: undefined });
  };
  const chooseSection = (next: PersonalTab['section']) => {
    setSection(next);
    setSide('');
    setPhase('');
    setMotif('');
    setGameId('');
    setEvidence('');
    setChecking(undefined);
    setReview(false);
    show();
    if (next === 'chances') setLine('alternative');
  };
  const opening = (id: string, title: string, fen: string, color: 'white' | 'black') => {
    openTab({ id: newTabId('training'), kind: 'trainer', dbId: id, title, fen, color }, true);
  };
  const trainCard = section === 'collection' ? card : undefined;
  const position = trainCard ?? (section !== 'collection' ? chosen : undefined);
  const shownSteps = trainCard ? [] : steps;
  return (
    <div className="pt-window">
      {error && round && <span role="alert">{error}</span>}
      {round ? <Exercise key={round.id} round={round} restart={() => run(() => start(round.cards.map(c => c.id), round.toby))} onCards={updateCards} onFinish={() => { setRound(undefined); chooseSection('collection'); }} /> : <>
        {position ? <TrainingBoard title={position.title} side={position.side}
          fen={shownSteps[step - 1]?.fen ?? position.fen} step={step} steps={shownSteps} onStep={setStep}
          fields={!trainCard && !step ? chosen?.fields : undefined} /> : <div className="pt-empty" />}
        <div className="pt-controls">
          <div className="pt-row pt-sections">
            <button type="button" aria-pressed={section === 'profile'} onClick={() => chooseSection('profile')}>
              {L('Λάθη', 'Mistakes')} · {profile.entries.filter(e => e.error).length}
            </button>
            <button type="button" aria-pressed={section === 'chances'} onClick={() => chooseSection('chances')}>
              {L('Χαμένες ευκαιρίες', 'Missed chances')} · {profile.entries.filter(e => e.chance).length}
            </button>
            <button type="button" aria-pressed={section === 'collection'} onClick={() => chooseSection('collection')}>
              {L('Συλλογή προπόνησης', 'Training collection')} · {profile.cards.length + profile.openings.length}
            </button>
          </div>
          {error && <span role="alert">{error}</span>}
          <button type="button" onClick={() => openPersonalBook(undefined, profile.names)}>
            {L('Προσωπικό βιβλίο ανοιγμάτων', 'Personal opening book')}
          </button>
          <button type="button" onClick={() => openTimeProfile(profile.names)}>
            {L('Προφίλ πίεσης χρόνου', 'Time pressure profile')}
          </button>
          <div className="pt-row">
            <button type="button" onClick={() => openMemory()}>{L('Προπόνηση μνήμης', 'Memory training')}</button>
            <button type="button" onClick={() => openMemory({ difficult: true })}>
              {L('Επανάληψη δύσκολων θέσεων', 'Review difficult positions')}
            </button>
          </div>
          {section !== 'collection' && <>
            <details className="pt-players">
              <summary>{L('Παίκτες', 'Players')} · {profile.names.join(', ')}</summary>
              <select multiple value={names} aria-label={L('Παίκτες', 'Players')} onChange={e => setNames([...e.target.selectedOptions].map(o => o.value))}>
                {profile.players.map(name => <option key={name}>{name}</option>)}
              </select>
              <button type="button" disabled={busy || !names.length} onClick={() => void load(names)}>{L('Εφαρμογή', 'Apply')}</button>
            </details>
            <span>{profile.count} · {L('Παρτίδες', 'Games')} · {profile.proven} · {L('Με στοιχεία σκακιέρας', 'With board evidence')}</span>
            {section === 'profile' && <details className="pt-players" open={job ? true : undefined}>
              <summary>{L('Έλεγχος θέσεων', 'Check missing board evidence')}</summary>
              <label><input type="checkbox" checked={critical} disabled={busy || !!job} onChange={event => setCritical(event.target.checked)} />
                {L('Μόνο κρίσιμες κινήσεις', 'Critical moves only')}</label>
              {job && <p>{job.names.join(', ')}{job.engine && ' · ' + job.engine}</p>}
              <select multiple value={proofIds} disabled={busy || !!job} onChange={event => setProofIds([...event.target.selectedOptions].map(item => item.value))}>
                {profile.proofGames.map(game => <option key={game.id} value={game.id}>
                  {game.title} · {critical ? game.critical : game.missing}
                </option>)}
                {job?.games.filter(game => !profile.proofGames.some(item => item.id === game.id)).map(game =>
                  <option key={game.id} value={game.id}>{game.title}</option>)}
              </select>
              {proofStatus && <span role="status">{proofStatus.done}/{proofStatus.total} · {proofStatus.paused && !runningProofs && L('Παύση', 'Paused')}</span>}
              <div className="pt-row">
                {runningProofs || job?.running ? <button type="button" onClick={() => void api.post('/api/assistant/profile/proofs/pause')}>
                  {L('Παύση μετά τη θέση', 'Pause after position')}
                </button> : job ? <>
                  <button className="primary" type="button" disabled={busy || job.running} onClick={() => void run(verifyPositions)}>
                    {L('Συνέχιση', 'Resume')}
                  </button>
                  <button type="button" disabled={busy || job.running} onClick={() => void run(discardProofJob)}>
                    {L('Ακύρωση ελέγχου', 'Discard check')}
                  </button>
                </> : <button type="button" disabled={busy || !profile.proofGames.some(game =>
                  proofIds.includes(game.id) && (critical ? game.critical : game.missing))} onClick={() => void run(verifyPositions)}>
                  {L('Έλεγχος', 'Run check')}
                </button>}
              </div>
            </details>}
            {profile.skipped > 0 && <span>{L('Παραλείφθηκαν', 'Skipped')} · {profile.skipped}</span>}
            <div className="pt-row">
              <select aria-label={L('Χρώμα', 'Color')} value={side} onChange={e => { setSide(e.target.value); show(); }}>
                <option value="">{L('Και τα δύο χρώματα', 'Both colors')}</option>
                {['Weiß','Schwarz'].map(value => <option key={value} value={value}>{sideText(value)}</option>)}
              </select>
              <select aria-label={L('Φάση', 'Phase')} value={phase} onChange={e => { setPhase(e.target.value); show(); }}>
                <option value="">{L('Όλες οι φάσεις', 'All phases')}</option>
                {['Eröffnung','Mittelspiel','Endspiel'].map(value => <option key={value} value={value}>{phaseText(value)}</option>)}
              </select>
            </div>
            {section === 'profile' && <div className="pt-phases">
              {profile.phases.filter(item => (!side || side === item.side) && item.rated).map(item =>
                <button key={item.side + item.phase} type="button" onClick={() => { setPhase(item.phase); setSide(item.side); show(); }}>
                  {sideText(item.side)} · {phaseText(item.phase)} · {item.errors}/{item.rated}
                </button>)}
            </div>}
            <div className="pt-row">
              <select aria-label={L('Παρτίδα', 'Game')} value={gameId} onChange={e => { setGameId(e.target.value); show(); }}>
                <option value="">{L('Όλες οι παρτίδες', 'All games')}</option>
                {[...new Map(entries.map(entry => [entry.gameId, entry.title])).entries()].map(([id, title]) =>
                  <option key={id} value={id}>{title}</option>)}
              </select>
              <select aria-label={L('Έλεγχος θέσης', 'Board evidence')} value={evidence} onChange={e => { setEvidence(e.target.value); show(); }}>
                <option value="">{L('Όλα', 'All')}</option>
                <option value="missing">{L('Ανοιχτός έλεγχος ματ', 'Pending mate check')}</option>
                <option value="checked">{L('Χωρίς εκκρεμή έλεγχο ματ', 'No pending mate check')}</option>
              </select>
            </div>
            {filtered.some(entry => entry.canVerify) && <button type="button" disabled={busy} onClick={() => void run(checkMissing)}>
              {L('Έλεγχος εκκρεμών γραμμών ματ', 'Check pending mating lines')} · {filtered.filter(entry => entry.canVerify).length}
            </button>}
            {checking && <div className="pt-row">
              <span role="status">{checking.completed}/{checking.total} · {L('Χωρίς απόδειξη', 'Unverified')} · {checking.failed}</span>
              {busy && <button type="button" onClick={() => { pause.current = true; }}>{L('Παύση μετά τη θέση', 'Pause after position')}</button>}
            </div>}
            {section === 'profile' && !!filtered.length && <button type="button" disabled={busy} onClick={() => void run(() => {
              const counts = new Map<string, number>();
              for (const entry of filtered) counts.set(entry.motif, (counts.get(entry.motif) ?? 0) + 1);
              const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
              return add(filtered.filter(e => top.includes(e.motif)), true);
            })}>{L('Εξάσκηση στα συχνότερα λάθη', 'Practice most frequent mistakes')}</button>}
            <select aria-label={L('Μοτίβο', 'Motif')} value={motif} onChange={e => { setMotif(e.target.value); show(); }}>
              <option value="">{L('Όλα τα μοτίβα', 'All motifs')}</option>
              {Array.from(new Set(entries.map(entry => entry.motif))).map(value =>
                <option key={value} value={value}>{findingTitle(entries.find(entry => entry.motif === value)!)}</option>)}
            </select>
            {!chosen && <p>{L('Δεν υπάρχουν τεκμηριωμένα ευρήματα για αυτή την επιλογή.', 'No verified findings for this selection.')}</p>}
            {chosen && <>
              <select aria-label={L('Θέση', 'Position')} value={chosen.id} onChange={e => show(filtered.find(item => item.id === e.target.value))}>
                {filtered.map(item => <option key={item.id} value={item.id}>{moveText(item.label)} · {item.title} · {findingTitle(item)}</option>)}
              </select>
              <strong>{moveText(chosen.label)} · {findingTitle(chosen)}</strong>
              <span>{scoreText(chosen.before)} → {scoreText(chosen.after)} · {chosen.loss.toFixed(1)} {L('ποσοστιαίες μονάδες', 'percentage points')}</span>
              <p>{findingDetail(chosen)}</p>
              <TobyProfile entries={filtered} chosen={chosen} select={show} active={active} busy={busy}
                saved={new Set(profile.cards.map(c => c.id))}
                train={(items, practice) => void run(() => add(items.map(item => item.entry), practice, items))} />
              {chosen.canVerify && <button type="button" disabled={busy} onClick={() => void run(async () => {
                const data = await api.post<PersonalProfile>('/api/assistant/profile/verify', { id: chosen.id });
                setProfile(data);
                chooseSection('chances');
                show(data.entries.find(e => e.gameId === chosen.gameId && e.ply === chosen.ply && e.chance));
              })}>{busy ? L('Έλεγχος…', 'Checking…') : L('Έλεγχος ακολουθίας ματ', 'Verify mating line')}</button>}
              <div>{chosen.flags.map(findingLabel).join(' · ')} · {evidenceSource(chosen.source)}</div>
              <select aria-label={L('Συνέχεια', 'Continuation')} value={activeLine} onChange={e => { setLine(e.target.value as typeof line); setStep(0); }}>
                <option value="actual">{L('Παρτίδα', 'Game')}</option>
                {proof?.alternative.length ? <option value="alternative">{L('Εναλλακτική', 'Alternative')}</option> : null}
                {proof?.engine.length ? <option value="engine">Stockfish</option> : null}
                {proof?.possible.length ? <option value="possible">{L('Πιθανή απάντηση', 'Possible reply')}</option> : null}
              </select>
              <div className="pt-steps">{steps.map((move, i) => <button key={i} type="button" aria-pressed={step === i+1} onClick={() => setStep(i+1)}>{moveText(move.label)}</button>)}</div>
              {(chosen.error || chosen.chance) && <button type="button" onClick={() => openMemory({ fen: chosen.fen })}>
                {L('Απομνημόνευση θέσης', 'Memorize position')}
              </button>}
              <div className="pt-row">
                <button type="button" disabled={busy || profile.cards.some(c => c.id === cardId(chosen.fen))}
                  onClick={() => void run(() => add([chosen]))}>
                  {profile.cards.some(c => c.id === cardId(chosen.fen)) ? L('Στη συλλογή', 'In collection') :
                    L('Προσθήκη στη συλλογή', 'Add to collection')}
                </button>
                <button type="button" disabled={busy} onClick={() => void run(() => add([chosen], true))}>{L('Εξάσκηση', 'Practice')}</button>
              </div>
              <button type="button" disabled={busy} onClick={() => void run(() => add(filtered, true))}>
                {L('Εξάσκηση όλων των φιλτραρισμένων θέσεων', 'Practice all filtered positions')} · {new Set(filtered.map(e => e.fen)).size}
              </button>
            </>}
          </>}
          {section === 'collection' && <>
            <div className="pt-row">
              <select aria-label={L('Χρώμα', 'Color')} value={side} onChange={e => { setSide(e.target.value); setSelected(''); }}>
                <option value="">{L('Και τα δύο χρώματα', 'Both colors')}</option>
                {['Weiß','Schwarz'].map(value => <option key={value} value={value}>{sideText(value)}</option>)}
              </select>
              <label><input type="checkbox" checked={review} onChange={e => setReview(e.target.checked)} /> {L('Επανάληψη', 'Review')}</label>
            </div>
            <strong>{L('Κάρτες προπόνησης', 'Training cards')} · {cards.length}</strong>
            {card && <>
              <select aria-label={L('Κάρτα', 'Card')} value={card.id} onChange={e => setSelected(e.target.value)}>
                {cards.map(item => <option key={item.id} value={item.id}>{item.plan && 'Toby · '}{moveText(item.plan?.label ?? item.label)} · {item.title}</option>)}
              </select>
              {card.plan && <span>Toby · {card.plan.rating} Elo · {tobyPercent(card.plan.probability)}</span>}
              <span>{moveText(card.plan?.label ?? card.label)} · {L('Προσπάθειες', 'Attempts')} {card.attempts} · {L('Επιτυχίες', 'Successes')} {card.successes}/2</span>
              <button type="button" disabled={busy} onClick={() => void run(async () => updateCards(await api.post<TrainingCard[]>('/api/assistant/collection/review', { id: card.id, review: !card.review })))}>
                {card.review ? L('Αφαίρεση από την επανάληψη', 'Remove from review') : L('Σήμανση για επανάληψη', 'Mark for review')}
              </button>
              <button type="button" disabled={busy} onClick={() => {
                if (window.confirm(L('Να αφαιρεθεί αυτή η κάρτα από τη συλλογή;', 'Remove this card from the collection?')))
                  void run(async () => updateCards(await api.del<TrainingCard[]>('/api/assistant/collection/position', { id: card.id })));
              }}>{L('Αφαίρεση κάρτας', 'Remove card')}</button>
              <button type="button" onClick={() => openMemory({ fen: card.fen })}>
                {L('Απομνημόνευση θέσης', 'Memorize position')}
              </button>
              <div className="pt-row">
                <button type="button" disabled={busy} onClick={() => void run(() => start([card.id]))}>{L('Εξάσκηση', 'Practice')}</button>
                <button type="button" disabled={busy} onClick={() => void run(() => start(cards.map(c => c.id)))}>{L('Εξάσκηση όλων', 'Practice all')}</button>
              </div>
            </>}
            <strong>{L('Προπόνηση ανοιγμάτων', 'Opening training')} · {profile.openings.length}</strong>
            {profile.openings.filter(o => !side || (side === 'Weiß') === (o.color === 'white')).filter(o => !review || o.due <= Date.now()).map(item =>
              <div className="pt-row" key={item.dbId + item.fen}>
              <button type="button" className="pt-opening" onClick={() => opening(item.dbId, item.title, item.fen, item.color)}>
                <strong>{item.title} · {sideText(item.color === 'white' ? 'Weiß' : 'Schwarz')} · {item.fen.split(' ')[5]}.</strong>
                <span>{L('Σωστά', 'Correct')} {item.ok} · {L('Λάθη', 'Mistakes')} {item.bad} · {L('Κουτί', 'Box')} {item.box}</span>
              </button>
              <button type="button" onClick={() => openMemory({ fen: item.fen })}>
                {L('Απομνημόνευση θέσης', 'Memorize position')}
              </button>
              </div>)}
          </>}
        </div>
      </>}
    </div>
  );
}
