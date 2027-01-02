/**
 * Wise Owl («Σοφή κουκουβάγια»): the question of the host on everyone's screen. Each player has a board of their own to try
 * moves on, with no engine. Nobody else sees it; the line that is on it goes to the host with the answer, and so does what
 * the player writes about it. When the answers to pick from are moves, the board takes only them, and playing one gives that
 * answer. The host can have the answers on their screen as they come. Rules in `core/quiz.ts`; the relay holds the answers
 * and the clock.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, Copy, ExternalLink, Eye, Feather, FlipVertical2, ListChecks, MessageSquareText, Minus, RotateCcw, SkipForward, Trophy, X } from 'lucide-react';
import { Position, moveFrom, moveTo } from '../../core/chess.ts';
import type { Shape } from '../../core/game.ts';
import { legalUci } from '../../core/puzzle.ts';
import { LINE_MAX, NOTE_MAX, cleanNote, unnumbered } from '../../core/answers.ts';
import { FEATHERS, quizSheetQuestion, standings } from '../../core/quiz.ts';
import type { Pid } from '../../core/share.ts';
import { Board } from '../components/Board.tsx';
import { OwlEmoteBubble, OwlEmoteDock } from '../components/OwlEmotes.tsx';
import { shortcutKey } from '../commands.ts';
import { L, Lv } from '../i18n.ts';
import type { Mood } from '../play/faces.tsx';
import { playMoveSound, playSound } from '../sounds.ts';
import { AnswerRows, LETTERS, lineText } from './Answers.tsx';
import { figSan } from './SharePanel.tsx';
import { Owl, Stage, StageFloating } from './Stage.tsx';
import type { LiveQuiz, ShareConn } from './useShare.ts';

export const wiseOwl = () => L('Σοφή κουκουβάγια', 'Wise Owl');
export const bestMoveQuestion = () => L('Ποια είναι η καλύτερη κίνηση;', 'What is the best move?');

/** The move an answer stands for, if any: the answers may be moves (SAN) or plain text. */
function moveOf(q: LiveQuiz, answer: string): { san: string; move: number; uci: string } | null {
  const pos = Position.fromFen(q.fen);
  const text = q.options[Number(answer)];
  let m = 0;
  try {
    m = q.options.length ? pos.parseSan(unnumbered(text)) : legalUci(pos, answer);
  } catch {
    // plain text
  }
  return m ? { san: pos.san(m), move: m, uci: pos.moveToUci(m) } : null;
}

const arrow = (color: string, m: { move: number } | null): Shape[] => (m ? [{ color, from: moveFrom(m.move), to: moveTo(m.move) }] : []);

/** Seconds left, as a ring that empties. */
function Clock({ quiz }: { quiz: LiveQuiz }) {
  const [now, setNow] = useState(Date.now());
  const running = quiz.phase === 'open' && quiz.seconds > 0;
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [running, quiz.n]);
  if (!running) return null;
  const left = Math.max(0, quiz.until - now);
  const s = Math.ceil(left / 1000);
  return (
    <div className={`quiz-clock tnum${s <= 5 ? ' is-low' : ''}`} role="timer" aria-label={L('Χρόνος', 'Time')}>
      <svg viewBox="0 0 40 40" aria-hidden>
        <circle cx="20" cy="20" r="17" />
        <circle cx="20" cy="20" r="17" pathLength="100" strokeDasharray={`${(left / (quiz.seconds * 1000)) * 100} 100`} />
      </svg>
      {s}
    </div>
  );
}

/** Moves tried on one's own board, for both sides. */
function useTrial(quiz: LiveQuiz) {
  const [line, setLine] = useState<Array<{ move: number; san: string; uci: string; fen: string }>>([]);
  useEffect(() => setLine([]), [quiz.n, quiz.phase]);
  const fen = line.at(-1)?.fen ?? quiz.fen;
  const after = (pos: Position, move: number) => {
    const step = { move, san: pos.san(move), uci: pos.moveToUci(move) };
    pos.makeMove(move);
    return { ...step, fen: pos.fen() };
  };
  const play = (from: number, to: number, promo: number) => {
    const pos = Position.fromFen(fen);
    const move = pos.findMove(from, to, promo);
    if (!move) return;
    const step = after(pos, move);
    playMoveSound(step.san);
    setLine([...line, step]);
  };
  /** the moves of someone else */
  const load = (moves: readonly string[]) => {
    const pos = Position.fromFen(quiz.fen);
    setLine(moves.map((uci) => after(pos, legalUci(pos, uci))));
  };
  return { line, fen, play, load, back: () => setLine(line.slice(0, -1)), reset: () => setLine([]) };
}

export function QuizStage({
  conn,
  link,
  total,
  onNext,
  more,
  onAnswers,
}: {
  conn: ShareConn;
  link?: string;
  /** the host's app, in a set of questions: the number of the last one */
  total?: number;
  onNext: () => void;
  more: boolean;
  /** the host's app: opens the answer sheet of the whole quiz */
  onAnswers?: () => void;
}) {
  const quiz = conn.quiz;
  /** the question the player put aside for a while */
  const [aside, setAside] = useState('');
  if (!quiz) return null;
  // the numbers start again at 1 in the next quiz
  const id = `${quiz.since}-${quiz.n}`;
  if (!conn.isHost && aside === id && quiz.phase !== 'over') {
    return (
      <StageFloating>
        <button type="button" className="quiz-aside" onClick={() => setAside('')}>
          <Feather className="ic ic-sm" aria-hidden />
          {wiseOwl()} · {Lv('Ερώτηση {n}', 'Question {n}', { n: quiz.n })}
        </button>
      </StageFloating>
    );
  }
  return <Question key={quiz.since} conn={conn} quiz={quiz} link={link} total={total} onNext={onNext} more={more} onAnswers={onAnswers} onAside={() => (quiz.phase === 'over' ? conn.closeQuiz() : setAside(id))} />;
}

function Question({
  conn,
  quiz,
  link,
  total,
  onNext,
  more,
  onAnswers,
  onAside,
}: {
  conn: ShareConn;
  quiz: LiveQuiz;
  link?: string;
  total?: number;
  onNext: () => void;
  more: boolean;
  onAnswers?: () => void;
  onAside: () => void;
}) {
  const { isHost, host, pid } = conn;
  const trial = useTrial(quiz);
  const [flipped, setFlipped] = useState(false);
  const [copied, setCopied] = useState(false);
  /** the host may be showing this screen to everyone: the answers come up only when asked for */
  const [seeAll, setSeeAll] = useState(false);
  const [picked, setPicked] = useState<Pid | null>(null);
  useEffect(() => setPicked(null), [quiz.n, quiz.phase]);
  const { phase, options, mine } = quiz;
  // the time also ends here, without waiting for the relay
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (phase !== 'open' || !quiz.seconds) return;
    const t = setTimeout(() => setLate(true), Math.max(0, quiz.until - Date.now()));
    return () => clearTimeout(t);
  }, [quiz.n, phase, quiz.until, quiz.seconds]);
  const open = phase === 'open' && !late;
  const shown = phase === 'shown';
  const canAnswer = open && !isHost && mine === undefined && conn.status === 'open';
  /** the moves among the answers: until the right one is shown, a player's board takes only these (not when some of them are squares: "a3" would be a move, "f7" would not) */
  const choices = options.map((_, i) => moveOf(quiz, String(i))?.move ?? 0);
  const strict = !isHost && !shown && choices.some(Boolean) && options.every((o, i) => choices[i] || !/^[a-h][1-8]$/.test(o));
  const send = (a: string) => {
    // the first one is on its way
    if (!canAnswer || (strict && trial.line.length)) return;
    const chosen = strict ? moveOf(quiz, a) : null;
    if (chosen) {
      trial.load([chosen.uci]);
      playMoveSound(chosen.san);
    }
    conn.send({ t: 'answer', n: quiz.n, a, line: chosen ? [chosen.uci] : trial.line.slice(0, LINE_MAX).map((x) => x.uci) });
  };
  const playChoice = (from: number, to: number, promo: number) => {
    const same = choices.filter((m) => m && moveFrom(m) === from && moveTo(m) === to);
    const i = choices.indexOf(same.length === 1 ? same[0] : Position.fromFen(quiz.fen).findMove(from, to, promo));
    if (i >= 0) send(String(i));
  };
  // the answer that was given stays on the board, also after a reload; one that was lost with the connection does not
  const given = strict && mine !== undefined ? moveOf(quiz, mine)?.uci : undefined;
  useEffect(() => {
    if (given) trial.load([given]);
    else if (strict) trial.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quiz.n, phase, given, strict, conn.status]);
  const won = pid ? quiz.won?.[pid] : undefined;

  useEffect(() => {
    if (phase === 'open') playSound('notify');
    else if (shown && !isHost && mine !== undefined) playSound(won ? 'success' : 'error');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quiz.n, phase]);

  const right = shown ? (quiz.right ?? []) : [];
  const isRight = (a: string) => right.includes(a);
  const shapes = trial.line.length ? [] : [...right.flatMap((a) => arrow('G', moveOf(quiz, a))), ...(shown && mine !== undefined && !won ? arrow('R', moveOf(quiz, mine)) : [])];
  const turn = Position.fromFen(quiz.fen).turn === 1 ? 'black' : 'white';
  const orientation = flipped === (turn === 'white') ? 'black' : 'white';
  const players = conn.presence.online.filter((p) => p !== host);
  const name = conn.nameOf;
  const { answers = {}, ...asked } = quizSheetQuestion(quiz) ?? { fen: quiz.fen, text: '', options, right: [] };
  const wrote = Object.keys(quiz.notes ?? {}).filter((p) => quiz.notes![p]);
  const everyone = [...new Set([...Object.keys(answers), ...wrote, ...players])].map((p) => ({ pid: p, name: name(p) }));
  const first = trial.line[0];
  const mood: Mood = phase === 'over' ? 'proud' : shown ? (isHost || won ? 'happy' : 'surprised') : 'calm';

  const onKey = (e: KeyboardEvent) => {
    const i = '1234'.indexOf(e.key) >= 0 ? Number(e.key) - 1 : LETTERS.indexOf(shortcutKey(e).toUpperCase());
    if (e.key === 'ArrowLeft' && !strict) trial.back();
    else if (shortcutKey(e) === 'f') setFlipped((x) => !x);
    else if (options.length && e.key.length === 1 && i >= 0 && i < options.length) send(String(i));
    else return;
    e.preventDefault();
  };

  // after the last question of a set, the standings are where the next question was
  const ends = quiz.n === total;
  const next = (
    <button type="button" className={`btn ${ends ? 'btn-secondary' : 'btn-primary'}`} onClick={onNext}>
      <SkipForward className="ic" aria-hidden />
      {more ? L('Επόμενη ερώτηση', 'Next question') : L('Νέα ερώτηση', 'New question')}
    </button>
  );

  const top = (
    <header className="quiz-top">
      <Owl pid={host} host={host} mood={mood} className="quiz-master" />
      <div className="quiz-title">
        <span className="quiz-n">
          {wiseOwl()}
          {phase !== 'over' &&
            ` · ${
              isHost && total
                ? Lv('Ερώτηση {n} από {total}', 'Question {n} of {total}', { n: quiz.n, total })
                : Lv('Ερώτηση {n}', 'Question {n}', { n: quiz.n })
            }`}
        </span>
        <h1>{phase === 'over' ? L('Τελική κατάταξη', 'Final standings') : quiz.text || bestMoveQuestion()}</h1>
      </div>
      <Clock quiz={quiz} />
      {isHost ? (
        <button type="button" className="btn btn-ghost btn-icon" title={L('Κλείσιμο του quiz', 'Close the quiz')} aria-label={L('Κλείσιμο του quiz', 'Close the quiz')} onClick={() => conn.send({ t: 'quiz', to: null })}>
          <X className="ic" aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          title={phase === 'over' ? L('Κλείσιμο', 'Close') : L('Ελαχιστοποίηση', 'Minimise')}
          aria-label={phase === 'over' ? L('Κλείσιμο', 'Close') : L('Ελαχιστοποίηση', 'Minimise')}
          onClick={onAside}
        >
          {phase === 'over' ? <X className="ic" aria-hidden /> : <Minus className="ic" aria-hidden />}
        </button>
      )}
    </header>
  );

  if (phase === 'over') {
    return (
      <Stage label={wiseOwl()} className="quiz is-over" view="over">
        {top}
        <Podium conn={conn} quiz={quiz} onAnswers={isHost ? onAnswers : undefined} />
      </Stage>
    );
  }

  return (
    <Stage label={wiseOwl()} className="quiz" view={quiz.n} onKey={onKey}>
      {top}
      <div className="quiz-main">
        <section className="quiz-board" aria-label={L('Σκακιέρα', 'Board')}>
          <div className="quiz-b">
            <Board
              key={quiz.n}
              fen={trial.fen}
              orientation={orientation}
              movable={strict && !canAnswer ? 'none' : 'both'}
              only={strict ? choices : undefined}
              lastMove={trial.line.at(-1)?.move}
              shapes={shapes}
              onMove={strict ? playChoice : trial.play}
              animationMs={160}
              oneClick={!strict}
            />
            <OwlEmoteBubble emote={conn.lastEmote} side="corner" showName sound />
          </div>
          <div className="quiz-nav">
            <button type="button" className="btn btn-ghost btn-icon" disabled={!trial.line.length || strict} title={L('Πίσω (←)', 'Back (←)')} aria-label={L('Πίσω (←)', 'Back (←)')} onClick={trial.back}>
              <ChevronLeft className="ic" aria-hidden />
            </button>
            <button type="button" className="btn btn-ghost btn-icon" disabled={!trial.line.length || strict} title={L('Αρχική θέση', 'Starting position')} aria-label={L('Αρχική θέση', 'Starting position')} onClick={trial.reset}>
              <RotateCcw className="ic" aria-hidden />
            </button>
            <button type="button" className="btn btn-ghost btn-icon" title={L('Γύρισμα σκακιέρας (F)', 'Flip board (F)')} aria-label={L('Γύρισμα σκακιέρας (F)', 'Flip board (F)')} onClick={() => setFlipped((x) => !x)}>
              <FlipVertical2 className="ic" aria-hidden />
            </button>
            <span className={`quiz-line${trial.line.length ? '' : ' faint'}`}>
              {trial.line.length
                ? lineText(quiz.fen, trial.line.map((x) => x.san))
                : strict
                  ? canAnswer && L('Παίξε μία από τις απαντήσεις στη σκακιέρα ή πάτησέ την', 'Play one of the answers on the board, or press it')
                  : canAnswer
                    ? L('Δοκίμασε κινήσεις: ο οικοδεσπότης βλέπει τη βαριάντα μαζί με την απάντηση', 'Try moves: the host sees your line with your answer')
                    : L('Δοκίμασε κινήσεις: αυτή τη σκακιέρα τη βλέπεις μόνο εσύ', 'Try moves: only you see this board')}
            </span>
          </div>
        </section>

        <aside className="quiz-side">
          {options.length > 0 ? (
            <div className={`quiz-options${options.every((o) => o.length <= 8) ? ' is-short' : ''}`}>
              {options.map((text, i) => {
                const a = String(i);
                const n = quiz.counts?.[a] ?? 0;
                return (
                  <button
                    key={i}
                    type="button"
                    className={`quiz-option is-${LETTERS[i]}${mine === a ? ' is-mine' : ''}${shown ? (isRight(a) ? ' is-right' : ' is-wrong') : mine !== undefined && mine !== a ? ' is-off' : ''}`}
                    aria-pressed={mine === a}
                    disabled={!canAnswer}
                    onClick={() => send(a)}
                  >
                    <span className="quiz-letter">{shown && isRight(a) ? <Check aria-label={L('Σωστό', 'Correct')} /> : LETTERS[i]}</span>
                    <span className="quiz-text">{moveOf(quiz, a) ? figSan(text) : text}</span>
                    {shown && <span className="quiz-count tnum">{n}</span>}
                  </button>
                );
              })}
            </div>
          ) : shown ? (
            <ul className="quiz-moves">
              {[...new Set([...right, ...Object.keys(quiz.counts ?? {}).sort((a, b) => quiz.counts![b] - quiz.counts![a])])].map((a) => (
                <li key={a} className={isRight(a) ? 'is-right' : undefined}>
                  {isRight(a) ? <Check className="ic" aria-label={L('Σωστό', 'Correct')} /> : <span />}
                  <b>{figSan(moveOf(quiz, a)?.san ?? a)}</b>
                  <span className="quiz-bar" aria-hidden>
                    <i style={{ width: `${((quiz.counts?.[a] ?? 0) / Math.max(1, quiz.answered.length)) * 100}%` }} />
                  </span>
                  <span className="tnum">{quiz.counts?.[a] ?? 0}</span>
                </li>
              ))}
            </ul>
          ) : (
            !isHost &&
            mine === undefined && (
              <button type="button" className="btn btn-primary btn-lg quiz-send" disabled={!canAnswer || !first} onClick={() => first && send(first.uci)}>
                {first ? Lv('Απαντώ {san}', 'Answer {san}', { san: figSan(first.san) }) : L('Παίξε την κίνησή σου στη σκακιέρα', 'Play your move on the board')}
              </button>
            )
          )}

          {!isHost && (
            <p className={`quiz-say${shown ? (won ? ' is-ok' : ' is-bad') : ''}`} role="status">
              {shown ? (
                mine === undefined ? (
                  L('Δεν απάντησες αυτή τη φορά', 'You did not answer this time')
                ) : won ? (
                  <>
                    {L('Σωστά!', 'Correct!')} <Feather className="ic" aria-hidden /> +{won}
                  </>
                ) : (
                  L('Όχι αυτή τη φορά', 'Not this time')
                )
              ) : mine !== undefined ? (
                Lv('Απάντησες {a}. Περιμένουμε τους άλλους.', 'You answered {a}. Waiting for the others.', { a: options.length ? LETTERS[Number(mine)] : figSan(moveOf(quiz, mine)?.san ?? mine) })
              ) : !open ? (
                L('Τέλος χρόνου', 'Time is up')
              ) : null}
            </p>
          )}

          {!isHost && <Thoughts conn={conn} quiz={quiz} />}

          {isHost && seeAll && everyone.length > 0 ? (
            <AnswerRows
              q={{ ...asked, answers }}
              people={everyone}
              picked={picked}
              live={!shown}
              onPick={(p) => {
                setPicked(p);
                trial.load(answers[p].line);
              }}
            />
          ) : shown ? (
            <Standings conn={conn} quiz={quiz} />
          ) : (
            <div className="quiz-players">
              {players.filter((p) => p === pid || !conn.namesHidden).map((p) => {
                const done = quiz.answered.includes(p);
                return (
                  <span key={p} className={`quiz-player${done ? ' is-done' : ''}`} title={name(p)}>
                    <Owl pid={p} host={host} mood={done ? 'happy' : 'calm'} />
                    <span className="ellipsis">{p === pid ? L('Εσύ', 'You') : name(p)}</span>
                    {done && <Check className="quiz-done" aria-label={L('Απάντησε', 'Answered')} />}
                  </span>
                );
              })}
              {conn.namesHidden && (
                <span className="faint small">{Lv('Απάντησαν {n} από {total}', '{n} of {total} answered', { n: players.filter((p) => quiz.answered.includes(p)).length, total: players.length })}</span>
              )}
              {!players.length && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                  <p className="muted" style={{ margin: 0 }}>{L('Κανείς δεν μπήκε ακόμη: στείλε το link.', 'Nobody is here yet: send the link.')}</p>
                  {isHost && link && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          void navigator.clipboard?.writeText(link).catch(() => {});
                          setCopied(true);
                          setTimeout(() => setCopied(false), 1800);
                        }}
                      >
                        {copied ? <Check className="ic" aria-hidden /> : <Copy className="ic" aria-hidden />}
                        {copied ? L('Αντιγράφηκε', 'Copied') : L('Αντιγραφή link', 'Copy link')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => window.open(link, '_blank', 'noopener')}
                      >
                        <ExternalLink className="ic" aria-hidden />
                        {L('Άνοιγμα ως καλεσμένος', 'Open guest view')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className={isHost ? 'quiz-foot is-host' : 'quiz-foot'}>
            {isHost ? (
              shown ? (
                <>
                  {!ends && next}
                  <button type="button" className={`btn ${ends ? 'btn-primary' : 'btn-secondary'}`} onClick={() => conn.send({ t: 'quiz', to: 'over' })}>
                    <Trophy className="ic" aria-hidden />
                    {L('Τελική κατάταξη', 'Final standings')}
                  </button>
                  {ends && next}
                </>
              ) : (
                <button type="button" className={`btn ${open ? 'btn-secondary' : 'btn-primary'}`} onClick={() => conn.send({ t: 'quiz', to: 'shown' })}>
                  <Eye className="ic" aria-hidden />
                  {L('Δείξε την απάντηση', 'Show the answer')}
                </button>
              )
            ) : null}
            {isHost && players.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost"
                aria-pressed={seeAll}
                title={L('Τι απάντησε ο καθένας, μόνο στη δική σου οθόνη', 'What each one answered, only on your screen')}
                onClick={() => setSeeAll((x) => !x)}
              >
                <ListChecks className="ic" aria-hidden />
                {L('Απαντήσεις', 'Answers')}
                {wrote.length > 0 && (
                  <span className="quiz-wrote tnum" title={Lv('Σκέψεις: {n}', 'Thoughts: {n}', { n: wrote.length })}>
                    <MessageSquareText className="ic ic-sm" aria-hidden />
                    {wrote.length}
                  </span>
                )}
              </button>
            )}
            <span className="quiz-spacer" />
            <OwlEmoteDock onSend={(id) => conn.send({ t: 'emote', id })} disabled={conn.status !== 'open'} align="right" />
          </div>
        </aside>
      </div>
    </Stage>
  );
}

/**
 * What the player thought, in their words: only the host reads it. It goes out by itself, so nothing is lost when the
 * question changes. The field stays in its place from one question to the next: who is still typing must not find
 * themselves pressing the letters of the answers.
 */
function Thoughts({ conn, quiz }: { conn: ShareConn; quiz: LiveQuiz }) {
  const [typed, setTyped] = useState({ n: 0, text: '' });
  const kept = quiz.note ?? '';
  const text = typed.n === quiz.n ? typed.text : kept;
  const waits = cleanNote(text) !== kept;
  const push = () => waits && conn.send({ t: 'note', n: quiz.n, text });
  const pushRef = useRef(push);
  pushRef.current = push;
  useEffect(() => {
    if (!waits || conn.status !== 'open') return;
    const t = setTimeout(() => pushRef.current(), 700);
    return () => clearTimeout(t);
  }, [text, waits, conn.status]);
  return (
    <label className="quiz-note">
      <Owl pid={conn.pid ?? ''} host={conn.host} mood={kept && !waits ? 'happy' : 'think'} />
      <span className="quiz-bubble">
        <span>
          <b>{L('Τι σκέφτηκες;', 'What did you think?')}</b>
          {kept && !waits && (
            <small>
              <Check className="ic ic-sm" aria-hidden />
              {L('Στάλθηκε', 'Sent')}
            </small>
          )}
        </span>
        <textarea
          rows={2}
          maxLength={NOTE_MAX}
          enterKeyHint="done"
          placeholder={L('Αν θέλεις. Το βλέπει μόνο ο οικοδεσπότης.', 'If you like. Only the host sees it.')}
          value={text}
          onChange={(e) => setTyped({ n: quiz.n, text: e.target.value })}
          onBlur={push}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.currentTarget.blur();
          }}
        />
      </span>
    </label>
  );
}

/** Feathers so far; the host also sees what each one answered. */
function Standings({ conn, quiz }: { conn: ShareConn; quiz: LiveQuiz }) {
  const rows = standings(quiz.scores, conn.presence.online.filter((p) => p !== conn.host));
  const said = (p: Pid) => {
    const a = quiz.who?.[p]?.a;
    return a === undefined ? '' : quiz.options.length ? LETTERS[Number(a)] : figSan(moveOf(quiz, a)?.san ?? a);
  };
  // the first ones, and always the user; only the user when the host hides the names
  const list = rows.filter((r, i) => conn.isHost || (i < 6 && !conn.namesHidden) || r.pid === conn.pid);
  return (
    <ol className="quiz-table">
      {list.map((r) => (
        <li key={r.pid} className={r.pid === conn.pid ? 'is-you' : undefined}>
          <span className="tnum">{r.place}</span>
          <Owl pid={r.pid} host={conn.host} mood={quiz.won?.[r.pid] ? 'happy' : 'calm'} />
          <span className="ellipsis">{r.pid === conn.pid ? L('Εσύ', 'You') : conn.nameOf(r.pid)}</span>
          <span className="faint">{said(r.pid)}</span>
          <span className="quiz-won tnum">{quiz.won?.[r.pid] ? `+${quiz.won[r.pid]}` : ''}</span>
          <b className="tnum">
            {r.score}
            <Feather className="ic ic-sm" aria-hidden />
          </b>
        </li>
      ))}
    </ol>
  );
}

function Podium({ conn, quiz, onAnswers }: { conn: ShareConn; quiz: LiveQuiz; onAnswers?: () => void }) {
  const rows = standings(quiz.scores, conn.presence.online.filter((p) => p !== conn.host));
  const name = (p: Pid) => (p === conn.pid ? L('Εσύ', 'You') : conn.nameOf(p));
  useEffect(() => playSound('success'), []);
  return (
    <div className="podium">
      <div className="podium-fall" aria-hidden>
        {Array.from({ length: 14 }, (_, i) => (
          <Feather key={i} style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i * 0.43) % 4}s`, animationDuration: `${4 + (i % 4)}s` }} />
        ))}
      </div>
      <div className="podium-top">
        {[rows[1], rows[0], rows[2]].map(
          (r, i) =>
            r && (
              <div key={r.pid} className={`podium-step is-${[2, 1, 3][i]}`}>
                <Owl pid={r.pid} host={conn.host} mood={i === 1 ? 'proud' : 'happy'} />
                <b className="ellipsis">{name(r.pid)}</b>
                <span className="podium-box">
                  <span className="podium-n">{r.place}</span>
                  <span className="tnum">
                    {r.score} <Feather className="ic ic-sm" aria-hidden />
                  </span>
                </span>
              </div>
            ),
        )}
      </div>
      {rows.length > 3 && (
        <ol className="quiz-table">
          {rows.slice(3).filter((r) => r.pid === conn.pid || !conn.namesHidden).map((r) => (
            <li key={r.pid} className={r.pid === conn.pid ? 'is-you' : undefined}>
              <span className="tnum">{r.place}</span>
              <Owl pid={r.pid} host={conn.host} />
              <span className="ellipsis">{name(r.pid)}</span>
              <span />
              <span />
              <b className="tnum">
                {r.score}
                <Feather className="ic ic-sm" aria-hidden />
              </b>
            </li>
          ))}
        </ol>
      )}
      {onAnswers && (
        <button type="button" className="btn btn-primary btn-lg" onClick={onAnswers}>
          <ListChecks className="ic" aria-hidden />
          {L('Τι απάντησε ο καθένας', 'What each one answered')}
        </button>
      )}
      <p className="faint small">{Lv('Κάθε σωστή απάντηση δίνει έως {n} φτερά: όσο πιο γρήγορα, τόσο περισσότερα.', 'Every right answer gives up to {n} feathers: the faster, the more.', { n: FEATHERS })}</p>
    </div>
  );
}
