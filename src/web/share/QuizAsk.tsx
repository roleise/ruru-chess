/**
 * Host composer for Wise Owl («Σοφή κουκουβάγια»): lets the host create a multiple-choice (2 to 4 options)
 * or find-the-move question from the current position, engine lines, or a batch of tactics puzzles.
 * The same window writes the questions of a quiz that is prepared before the lesson (QuizSets.tsx).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Check, Cpu, Database, Feather, FlipVertical2, Grid3x3, Sparkles, X } from 'lucide-react';
import { unnumbered } from '../../core/answers.ts';
import { Position, moveFrom, moveTo } from '../../core/chess.ts';
import type { Shape } from '../../core/game.ts';
import { legalUci } from '../../core/puzzle.ts';
import { QUIZ_OPTION_MAX, QUIZ_OPTIONS, QUIZ_TEXT_MAX, QUIZ_TIMES, answerMove, answerSan, answersFor, cleanQuestion, freePlace, type QuizQuestion, type nextMove } from '../../core/quiz.ts';
import { SET_SECONDS } from '../../core/quizSet.ts';
import type { PvLine } from '../api.ts';
import { Board } from '../components/Board.tsx';
import { Dialog } from '../components/ui.tsx';
import { L, Lv } from '../i18n.ts';
import { readTypedMove } from '../tactics/logic.ts';
import { figSan } from './SharePanel.tsx';
import { bestMoveQuestion, wiseOwl } from './Quiz.tsx';

const LETTERS = 'ABCD';
export type QuizPuzzleLevel = 'easy' | 'medium' | 'hard';

/** A position for the question; `next`: the move that was played there, as its right answer. */
export interface QuizPosition {
  fen: string;
  next?: ReturnType<typeof nextMove>;
}

/** The buttons of the time to answer; `value`: null when the questions they stand for have different ones. */
export function TimeButtons({ value, onPick }: { value: number | null; onPick: (seconds: number) => void }) {
  return (
    <div className="quiz-ask-times">
      {QUIZ_TIMES.map((s) => (
        <button key={s} type="button" className={value === s ? 'on' : ''} aria-pressed={value === s} onClick={() => onPick(s)}>
          {timeLabel(s)}
        </button>
      ))}
    </div>
  );
}

export function timeLabel(s: number): string {
  if (s === 0) return L('Χωρίς όριο', 'No limit');
  if (s < 60) return `${s}″`;
  return `${s / 60}′`;
}

const plainSan = (fen: string, uci: string): string => {
  try {
    const pos = Position.fromFen(fen);
    const m = legalUci(pos, uci);
    return m ? pos.san(m) : '';
  } catch {
    return '';
  }
};

/** Formats a UCI move in `fen` as figurine SAN. */
export const sanOf = (fen: string, uci: string): string => figSan(plainSan(fen, uci)) || uci;

/** What the window has in the beginning: the question to change, or a new one from the position and its next move. */
function startFrom(fen: string, next: QuizPosition['next'], q?: QuizQuestion) {
  if (q?.options.length) return { fen: q.fen, text: q.text, options: [...q.options, ...Array<string>(QUIZ_OPTIONS).fill('')].slice(0, QUIZ_OPTIONS), right: q.right.map(Number), moves: [] };
  const san = q ? plainSan(q.fen, q.right[0]) : next?.san;
  return { fen: q?.fen ?? fen, text: q?.text ?? '', ...answersFor(q?.fen ?? fen, Array<string>(QUIZ_OPTIONS).fill(''), [], san), moves: q?.right ?? (next ? [next.uci] : []) };
}

/** The window of another position than the one on the board; `done`: with the position, or null when it was closed. */
export type PickPosition = (from: 'setup' | 'game', fen: string, done: (p: QuizPosition | null) => void) => ReactNode;

export function QuizAskDialog({
  fen: roomFen,
  next: initialNext,
  prepares,
  question,
  lines,
  loadPuzzles,
  pickPosition,
  more,
  onSend,
  onClose,
}: {
  fen: string;
  /** next mainline move in the game, if any (pre-filled as suggested right move) */
  next?: QuizPosition['next'];
  /** the questions are for a quiz that is being prepared: nothing is asked now */
  prepares?: boolean;
  /** a question of it to change, instead of a new one */
  question?: QuizQuestion;
  /** host engine lines for the current position, if running */
  lines?: PvLine[];
  /** optional loader for a batch of tactics puzzles (available in the desktop app) */
  loadPuzzles?: (level: QuizPuzzleLevel) => Promise<QuizQuestion[]>;
  /** optional window that brings another position than the one on the board of the room (available in the desktop app) */
  pickPosition?: PickPosition;
  /** other ways to begin, below the question */
  more?: ReactNode;
  /** one question, or a batch of them in a row */
  onSend: (list: QuizQuestion[]) => void;
  onClose: () => void;
}) {
  const [first] = useState(() => startFrom(roomFen, initialNext, question));
  const initialFen = first.fen;
  const [fen, setFen] = useState(initialFen);
  const [mode, setMode] = useState<'choice' | 'move'>(question && !question.options.length ? 'move' : 'choice');
  const [text, setText] = useState(first.text);
  const [options, setOptions] = useState<string[]>(first.options);
  const [rightOpts, setRightOpts] = useState<number[]>(first.right);
  const [rightMoves, setRightMoves] = useState<string[]>(first.moves);
  const [seconds, setSeconds] = useState<number>(question?.seconds ?? SET_SECONDS);
  const [flipped, setFlipped] = useState(false);
  /** something was written: a click outside must not throw it away */
  const touched = fen !== first.fen || text !== first.text || options.join('\n') !== first.options.join('\n') || rightMoves.join() !== first.moves.join();
  const [busy, setBusy] = useState<QuizPuzzleLevel | null>(null);
  const [picking, setPicking] = useState<'setup' | 'game' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const turn = useMemo(() => {
    try {
      return Position.fromFen(fen).turn === 1 ? 'black' : 'white';
    } catch {
      return 'white';
    }
  }, [fen]);
  const orientation = flipped === (turn === 'white') ? 'black' : 'white';

  const sameBoard = useMemo(() => {
    if (!lines?.length) return false;
    return initialFen.split(' ').slice(0, 4).join(' ') === fen.split(' ').slice(0, 4).join(' ');
  }, [lines, initialFen, fen]);

  // preview arrows for the selected right moves
  const shapes = useMemo<Shape[]>(() => {
    let pos: Position;
    try {
      pos = Position.fromFen(fen);
    } catch {
      return [];
    }
    const moves: number[] = [];
    if (mode === 'move') {
      for (const uci of rightMoves) {
        const m = legalUci(pos, uci);
        if (m) moves.push(m);
      }
    } else {
      for (const idx of rightOpts) {
        const raw = options[idx]?.trim();
        if (!raw) continue;
        try {
          const m = pos.parseSan(unnumbered(raw));
          if (m) moves.push(m);
        } catch {
          // plain text option
        }
      }
    }
    return moves.map((m) => ({ color: 'G', from: moveFrom(m), to: moveTo(m) }));
  }, [fen, mode, rightMoves, rightOpts, options]);

  const takePosition = ({ fen: to, next }: QuizPosition) => {
    const answers = answersFor(fen, options, rightOpts, next?.san);
    setFen(to);
    setOptions(answers.options);
    setRightOpts(answers.right);
    setRightMoves(next ? [next.uci] : []);
    setFlipped(false);
    setErr(null);
  };

  const onBoardMove = (from: number, to: number, promo: number) => {
    setErr(null);
    let pos: Position;
    try {
      pos = Position.fromFen(fen);
    } catch {
      return;
    }
    const m = pos.findMove(from, to, promo);
    if (!m) return;
    if (mode === 'move') {
      const uci = pos.moveToUci(m);
      setRightMoves((prev) => (prev.includes(uci) ? prev : [...prev, uci]));
      return;
    }
    const san = answerSan(pos.san(m));
    const existing = options.findIndex((o) => answerSan(o) === san);
    if (existing >= 0) {
      setRightOpts((prev) => (prev.includes(existing) ? prev : [...prev, existing]));
      return;
    }
    // (the first move played is the right one)
    const empty = rightOpts.length ? options.findIndex((o) => !o.trim()) : freePlace(options);
    const slot = empty >= 0 ? empty : QUIZ_OPTIONS - 1;
    const next = [...options];
    next[slot] = san;
    setOptions(next);
    if (!rightOpts.length) setRightOpts([slot]);
  };

  const fillFromEngine = () => {
    if (!lines?.length) return;
    setErr(null);
    const sans: string[] = [];
    for (const l of lines) {
      const s = answerSan(l.san[0] ?? '');
      if (s && !sans.includes(s)) sans.push(s);
      if (sans.length >= QUIZ_OPTIONS) break;
    }
    if (!sans.length) return;
    if (mode === 'move') {
      try {
        const pos = Position.fromFen(fen);
        const m = pos.parseSan(sans[0]);
        if (m) setRightMoves([pos.moveToUci(m)]);
      } catch {
        // ignore
      }
      return;
    }
    // add extra legal moves if the engine returned fewer than 4 lines
    try {
      const pos = Position.fromFen(fen);
      for (const m of pos.legalMoves()) {
        if (sans.length >= QUIZ_OPTIONS) break;
        const s = answerSan(pos.san(m));
        if (!sans.includes(s)) sans.push(s);
      }
    } catch {
      // ignore
    }
    const best = sans[0];
    // shuffle so the best move is not always A
    for (let i = sans.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sans[i], sans[j]] = [sans[j], sans[i]];
    }
    while (sans.length < QUIZ_OPTIONS) sans.push('');
    setOptions(sans.slice(0, QUIZ_OPTIONS));
    const bestIdx = sans.indexOf(best);
    setRightOpts(bestIdx >= 0 ? [bestIdx] : []);
  };

  const pickPuzzles = async (level: QuizPuzzleLevel) => {
    if (!loadPuzzles || busy) return;
    setErr(null);
    setBusy(level);
    try {
      const batch = await loadPuzzles(level);
      if (!batch.length) {
        setErr(L('Δεν βρέθηκαν puzzles. Κατέβασε πρώτα μια συλλογή τακτικών.', 'No puzzles were found. Download a tactics collection first.'));
        return;
      }
      onSend(batch.map((q) => ({ ...q, seconds })));
      onClose();
    } catch {
      setErr(L('Δεν φορτώθηκαν τα puzzles.', 'Could not load puzzles.'));
    } finally {
      setBusy(null);
    }
  };

  const toggleRightOpt = (i: number) => {
    setErr(null);
    setRightOpts((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]));
  };

  /** a move in small or Greek letters, or as squares ("nf3", "g1f3"), the usual way: a player's board has to know it */
  const usual = (t: string): string => {
    const m = answerMove(fen, t) ? null : readTypedMove(fen, t);
    return m && 'san' in m ? answerSan(m.san) : t;
  };

  const submit = () => {
    setErr(null);
    let raw: QuizQuestion;
    if (mode === 'choice') {
      const kept: Array<{ text: string; oldIdx: number }> = [];
      options.forEach((o, i) => {
        const t = o.trim();
        if (t) kept.push({ text: usual(t), oldIdx: i });
      });
      if (kept.length < 2) {
        setErr(L('Γράψε τουλάχιστον 2 επιλογές.', 'Enter at least 2 options.'));
        return;
      }
      const right = kept.map((k, newIdx) => (rightOpts.includes(k.oldIdx) ? String(newIdx) : '')).filter(Boolean);
      if (!right.length) {
        setErr(L('Διάλεξε τουλάχιστον μία σωστή απάντηση.', 'Mark at least one correct answer.'));
        return;
      }
      raw = { fen, text, options: kept.map((k) => k.text), right, seconds };
    } else {
      if (!rightMoves.length) {
        setErr(L('Παίξε τη σωστή κίνηση στη σκακιέρα.', 'Play the correct move on the board.'));
        return;
      }
      raw = { fen, text, options: [], right: rightMoves, seconds };
    }
    const clean = cleanQuestion(raw);
    if (!clean) {
      setErr(L('Έλεγξε τη θέση και τις απαντήσεις.', 'Check the position and the answers.'));
      return;
    }
    onSend([clean]);
    onClose();
  };

  const levels: Array<{ id: QuizPuzzleLevel; label: string }> = [
    { id: 'easy', label: L('Εύκολο', 'Easy') },
    { id: 'medium', label: L('Μεσαίο', 'Medium') },
    { id: 'hard', label: L('Δύσκολο', 'Hard') },
  ];

  return (
    <Dialog
      title={question ? L('Άλλαξε την ερώτηση', 'Edit the question') : prepares ? L('Νέα ερώτηση', 'New question') : wiseOwl()}
      onClose={onClose}
      width={680}
      dirty={touched}
      footer={
        <>
          <button type="button" onClick={onClose}>
            {L('Άκυρο', 'Cancel')}
          </button>
          <button type="button" className="primary" onClick={submit}>
            <Feather size={14} aria-hidden /> {question ? L('Κράτησε τις αλλαγές', 'Keep the changes') : prepares ? L('Πρόσθεσε στο quiz', 'Add to the quiz') : L('Ξεκίνα την ερώτηση', 'Ask the room')}
          </button>
        </>
      }
    >
      <div className="quiz-ask">
        <div className="quiz-ask-grid">
          <div className="quiz-ask-board">
            <div className="quiz-ask-b">
              <Board fen={fen} orientation={orientation} movable="both" shapes={shapes} onMove={onBoardMove} animationMs={140} oneClick />
            </div>
            <div className="quiz-ask-row">
              {pickPosition && (
                <>
                  <button type="button" className="sa-btn" onClick={() => setPicking('setup')}>
                    <Grid3x3 size={14} aria-hidden />
                    {L('Στήσε θέση', 'Set up position')}
                  </button>
                  <button type="button" className="sa-btn" onClick={() => setPicking('game')}>
                    <Database size={14} aria-hidden />
                    {L('Από παρτίδα', 'From a game')}
                  </button>
                </>
              )}
              <button type="button" className="sa-btn" title={L('Γύρισμα σκακιέρας', 'Flip board')} onClick={() => setFlipped((x) => !x)}>
                <FlipVertical2 size={14} aria-hidden />
              </button>
              {sameBoard && lines && lines.length > 0 && (
                <button type="button" className="sa-btn" onClick={fillFromEngine}>
                  <Cpu size={14} aria-hidden />
                  {L('Από τη μηχανή', 'From engine')}
                </button>
              )}
              {!prepares && fen !== initialFen && (
                <button
                  type="button"
                  className="sa-btn"
                  onClick={() => takePosition({ fen: initialFen, next: initialNext })}
                >
                  {L('Τρέχουσα θέση', 'Current position')}
                </button>
              )}
            </div>
            <p className="quiz-ask-hint">
              {mode === 'choice'
                ? L('Παίξε κινήσεις στη σκακιέρα για να μπουν στις επιλογές ή γράψε κείμενο.', 'Play moves on the board to fill the options, or type text.')
                : L('Παίξε στη σκακιέρα τη σωστή κίνηση (μπορείς να βάλεις και περισσότερες από μία).', 'Play the right move on the board (you can add more than one).')}
            </p>
          </div>

          <div className="quiz-ask-fields">
            <div className="quiz-ask-times" role="group" aria-label={L('Είδος ερώτησης', 'Question type')}>
              <button type="button" className={mode === 'choice' ? 'on' : ''} onClick={() => (setMode('choice'), setErr(null))}>
                {L('4 επιλογές', '4 options')}
              </button>
              <button type="button" className={mode === 'move' ? 'on' : ''} onClick={() => (setMode('move'), setErr(null))}>
                {L('Εύρεση κίνησης', 'Find the move')}
              </button>
            </div>

            <label className="kb-field">
              <span>{L('Ερώτηση (προαιρετικό)', 'Question (optional)')}</span>
              <input
                className="kb-input"
                value={text}
                maxLength={QUIZ_TEXT_MAX}
                placeholder={bestMoveQuestion()}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </label>

            {mode === 'choice' ? (
              <div className="quiz-ask-opts">
                {options.map((val, i) => {
                  const ok = rightOpts.includes(i);
                  return (
                    <div key={i} className="quiz-ask-opt">
                      <button
                        type="button"
                        className={`quiz-ask-check${ok ? ' on' : ''}`}
                        aria-pressed={ok}
                        title={ok ? L('Σωστή απάντηση', 'Correct answer') : L('Ορισμός ως σωστή απάντηση', 'Mark as correct answer')}
                        onClick={() => toggleRightOpt(i)}
                      >
                        <Check size={15} aria-hidden />
                      </button>
                      <input
                        className="kb-input"
                        value={val}
                        maxLength={QUIZ_OPTION_MAX}
                        placeholder={Lv('Επιλογή {letter}', 'Option {letter}', { letter: LETTERS[i] })}
                        onChange={(e) => {
                          const next = [...options];
                          next[i] = e.target.value;
                          setOptions(next);
                          setErr(null);
                        }}
                        onKeyDown={(e) => e.stopPropagation()}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="quiz-ask-chips" aria-label={L('Σωστές κινήσεις', 'Correct moves')}>
                {rightMoves.length ? (
                  rightMoves.map((uci) => (
                    <span key={uci} className="quiz-ask-chip">
                      {sanOf(fen, uci)}
                      <button
                        type="button"
                        aria-label={L('Αφαίρεση', 'Remove')}
                        onClick={() => setRightMoves((prev) => prev.filter((x) => x !== uci))}
                      >
                        <X size={12} aria-hidden />
                      </button>
                    </span>
                  ))
                ) : (
                  <span className="faint small">{L('Καμία κίνηση ακόμα: παίξε στη σκακιέρα.', 'No move yet: play on the board.')}</span>
                )}
              </div>
            )}

            <div>
              <div className="faint small" style={{ marginBottom: 4 }}>
                {L('Χρόνος απάντησης', 'Time to answer')}
              </div>
              <TimeButtons value={seconds} onPick={setSeconds} />
            </div>

            {err && (
              <p className="quiz-ask-err" role="alert">
                {err}
              </p>
            )}
          </div>
        </div>

        {loadPuzzles && !question && (
          <div className="quiz-ask-puzzles">
            <Sparkles size={14} className="sa-ic" aria-hidden />
            <span className="faint small">
              {prepares ? L('Ή πρόσθεσε 5 ασκήσεις από τα Τακτικά:', 'Or add 5 puzzles from Tactics:') : L('Ή ξεκίνα σετ 5 ασκήσεων από τα Τακτικά:', 'Or start a set of 5 puzzles from Tactics:')}
            </span>
            {levels.map((lv) => (
              <button key={lv.id} type="button" className="sa-btn" disabled={busy !== null} onClick={() => void pickPuzzles(lv.id)}>
                {lv.label}
              </button>
            ))}
          </div>
        )}
        {more}
      </div>
      {picking &&
        pickPosition?.(picking, fen, (p) => {
          setPicking(null);
          if (p) takePosition(p);
        })}
    </Dialog>
  );
}
