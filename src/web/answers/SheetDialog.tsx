/**
 * The answer sheet of a quiz or race the user hosted (core/answers.ts): who answered what, and each answer on the board. It is
 * kept on this computer by `useKeepSheet` while the game runs. It can become a database, or files for other programs.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Database, FolderDown, MessageSquareText, Trash2, X } from 'lucide-react';
import { answerText, optionMove, rightMoves, sheetCsv, sheetPgn, sheetPlayers, sheetTime, type AnswerSheet, type SheetQuestion, type SheetWords } from '../../core/answers.ts';
import { Position, moveFrom, moveTo } from '../../core/chess.ts';
import type { Shape } from '../../core/game.ts';
import { legalUci, lineSan, positionAt } from '../../core/puzzle.ts';
import type { Pid } from '../../core/share.ts';
import { api, type DbInfo } from '../api.ts';
import { Board } from '../components/Board.tsx';
import { Spinner } from '../components/ui/Progress.tsx';
import { Dialog } from '../components/ui.tsx';
import { L, Lv, language } from '../i18n.ts';
import { AnswerRows, LETTERS, lineText } from '../share/Answers.tsx';
import { figSan } from '../share/SharePanel.tsx';
import { reportError, useApp } from '../store.ts';

export const sheetGame = (kind: AnswerSheet['kind']) => (kind === 'quiz' ? L('Σοφή κουκουβάγια', 'Wise Owl') : L('Νυχτερινή πτήση', 'Night Flight'));
export const sheetWhen = (at: number) => new Date(at).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' });

/** Sends what is new in the sheet of a game the user hosts to the server of this computer. */
export function useKeepSheet(s: Pick<AnswerSheet, 'id' | 'at' | 'names'> & { questions: Record<number, SheetQuestion> } | null) {
  const sent = useRef<{ id: string; q: Record<string, string> }>({ id: '', q: {} });
  // one at a time: a note that changed must not be overtaken by the one before it
  const last = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!s) return;
    if (sent.current.id !== s.id) sent.current = { id: s.id, q: {} };
    const { q } = sent.current;
    const fresh = Object.entries(s.questions).filter(([i, x]) => q[i] !== JSON.stringify(x));
    if (!fresh.length) return;
    for (const [i, x] of fresh) q[i] = JSON.stringify(x);
    last.current = last.current
      .then(() => api.post(`/api/answers/${s.id}`, { at: s.at, names: s.names, questions: Object.fromEntries(fresh) }))
      .catch((e) => {
        for (const [i] of fresh) delete q[i];
        reportError(e);
      });
  }, [s]);
}

const words = (kind: AnswerSheet['kind']): SheetWords => ({
  title: sheetGame(kind),
  question: (n) => Lv('Ερώτηση {n}', 'Question {n}', { n }),
  right: L('σωστό', 'right'),
  wrong: L('λάθος', 'wrong'),
  player: L('Παίκτης', 'Player'),
  score: (right, of) => Lv('{right} σωστοί από {n}', '{right} right of {n}', { right, n: of }),
});

/** `sheet`: one that is still being written; else the kept sheet `id`. */
export function SheetDialog({ id, sheet: live, onClose, onDeleted }: { id: string; sheet?: AnswerSheet; onClose: () => void; onDeleted?: () => void }) {
  const [kept, setKept] = useState<AnswerSheet | null>(null);
  const sep = useRef(',');
  const openTab = useApp((s) => s.openTab);
  const toast = useApp((s) => s.toast);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api
      .get<{ sheet: AnswerSheet; sep: string }>(`/api/answers/${id}`)
      .then((r) => {
        sep.current = r.sep;
        setKept(r.sheet);
      })
      .catch((e) => {
        if (live) return; // nothing was answered yet
        reportError(e);
        onClose();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const s = live ?? kept;
  const title = s ? `${sheetGame(s.kind)} · ${sheetWhen(s.at)}` : L('Φύλλο απαντήσεων', 'Answer sheet');

  const run = async (f: (s: AnswerSheet) => Promise<void>) => {
    if (!s || busy) return;
    setBusy(true);
    await f(s).catch(reportError);
    setBusy(false);
  };
  const toDatabase = () =>
    run(async (s) => {
      const name = `${sheetGame(s.kind)} ${sheetTime(s.at)}`;
      const { entry } = await api.post<{ entry: DbInfo }>('/api/library/new', { name });
      await api.post(`/api/db/${entry.id}/games`, { pgn: sheetPgn(s, words(s.kind)) });
      openTab({ id: `db-${entry.id}`, kind: 'db', dbId: entry.id, title: name });
      onClose();
    });
  const toFolder = () =>
    run(async (s) => {
      const { path } = await api.post<{ path: string }>(`/api/answers/${s.id}/files`, { pgn: sheetPgn(s, words(s.kind)), csv: sheetCsv(s, words(s.kind), sep.current) });
      toast(L('Αποθηκεύτηκαν δύο αρχεία: PGN με τις βαριάντες και πίνακας για το Excel.', 'Two files were saved: a PGN with the variations and a table for Excel.'), 'ok');
      await api.post('/api/open-folder', { path });
    });
  const remove = () =>
    run(async (s) => {
      if (!window.confirm(L('Να διαγραφεί αυτό το φύλλο απαντήσεων;', 'Delete this answer sheet?'))) return;
      await api.del(`/api/answers/${s.id}`);
      onDeleted?.();
      onClose();
    });

  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={1040}
      footer={
        s && sheetPlayers(s).length > 0 && (
          <>
            {onDeleted && (
              <button type="button" style={{ marginRight: 'auto' }} onClick={() => void remove()}>
                <Trash2 size={14} aria-hidden />
                {L('Διαγραφή', 'Delete')}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => void toFolder()}>
              <FolderDown size={15} aria-hidden />
              {L('Αρχεία στον φάκελο', 'Save to a folder')}
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => void toDatabase()}>
              <Database size={15} aria-hidden />
              {L('Άνοιγμα ως βάση', 'Open as a database')}
            </button>
          </>
        )
      }
    >
      {s ? <Sheet s={s} /> : <Spinner />}
    </Dialog>
  );
}

function Sheet({ s }: { s: AnswerSheet }) {
  const players = useMemo(() => sheetPlayers(s), [s]);
  const [at, setAt] = useState(0);
  const [pid, setPid] = useState<Pid | null>(null);
  const [step, setStep] = useState(0);
  const q = s.questions[Math.min(at, s.questions.length - 1)];
  const answer = pid ? q?.answers[pid] : undefined;
  const right = useMemo(() => (q ? rightMoves(q) : []), [q]);
  const line = answer?.line ?? q?.solution ?? right.slice(0, 1);

  const open = (i: number, p: Pid | null) => {
    setAt(i);
    setPid(p);
    setStep(p ? (s.questions[i].answers[p]?.line.length ?? 0) : 0);
  };
  const go = (d: number) => setStep((n) => Math.max(0, Math.min(line.length, n + d)));
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      goRef.current(e.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  if (!q || !players.length) return <p className="muted">{L('Κανείς δεν έχει απαντήσει ακόμη.', 'Nobody has answered yet.')}</p>;

  const start = Position.fromFen(q.fen);
  const fen = positionAt(q.fen, line, step).fen();
  const last = step > 0 ? legalUci(positionAt(q.fen, line, step - 1), line[step - 1]) : 0;
  const arrows: Shape[] = step === 0 ? right.map((uci) => legalUci(start, uci)).map((m) => ({ color: 'G', from: moveFrom(m), to: moveTo(m) })) : [];
  const said = Object.values(q.answers);
  const rightText = q.solution
    ? lineText(q.fen, lineSan(q.fen, q.solution))
    : q.options.length
      ? q.right.map((a) => `${LETTERS[Number(a)]} (${optionMove(start, q.options[Number(a)]) ? figSan(q.options[Number(a)]) : q.options[Number(a)]})`).join(', ')
      : q.right.map((uci) => lineText(q.fen, lineSan(q.fen, [uci]))).join(', ');

  return (
    <>
      <div className="ans-scroll">
        <table className="ans-grid">
          <thead>
            <tr>
              <th scope="col">{L('Παίκτης', 'Player')}</th>
              {s.questions.map((_, i) => (
                <th key={i} scope="col">
                  <button type="button" aria-pressed={i === at && !pid} title={Lv('Ερώτηση {n}', 'Question {n}', { n: i + 1 })} onClick={() => open(i, null)}>
                    {i + 1}
                  </button>
                </th>
              ))}
              <th scope="col">{L('Σωστά', 'Right')}</th>
            </tr>
          </thead>
          <tbody>
            {players.map((p) => (
              <tr key={p.pid}>
                <th scope="row" title={p.name}>
                  {p.name}
                </th>
                {s.questions.map((x, i) => {
                  const a = x.answers[p.pid];
                  const note = x.notes?.[p.pid];
                  if (!a && !note) return <td key={i} />;
                  return (
                    <td key={i}>
                      <button
                        type="button"
                        className={`${a ? (a.ok ? 'is-ok' : 'is-bad') : 'is-none'}${note ? ' has-note' : ''}`}
                        aria-pressed={i === at && pid === p.pid}
                        title={[a && [a.pick !== undefined && LETTERS[a.pick], figSan(answerText(x, { ...a, pick: undefined }))].filter(Boolean).join(' '), note].filter(Boolean).join(': ')}
                        onClick={() => open(i, p.pid)}
                      >
                        {!a ? <MessageSquareText aria-label={L('Έγραψε, χωρίς απάντηση', 'Wrote, with no answer')} /> : a.ok ? <Check aria-label={L('Σωστό', 'Correct')} /> : <X aria-label={L('Λάθος', 'Wrong')} />}
                      </button>
                    </td>
                  );
                })}
                <td className="tnum">
                  {p.right}/{s.kind === 'quiz' ? s.questions.length : p.answered}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{L('Σωστά', 'Right')}</th>
              {s.questions.map((x, i) => {
                const all = Object.values(x.answers);
                return (
                  <td key={i} className="tnum">
                    {all.length ? `${all.filter((a) => a.ok).length}/${all.length}` : ''}
                  </td>
                );
              })}
              <td />
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="ans-one">
        <div>
          <div className="ans-board">
            <Board fen={fen} orientation={start.turn === 1 ? 'black' : 'white'} movable="none" lastMove={last || undefined} shapes={arrows} animationMs={160} />
          </div>
          <div className="ans-steps">
            <button type="button" className="icon-btn" disabled={step === 0} aria-label={L('Πίσω (←)', 'Back (←)')} title={L('Πίσω (←)', 'Back (←)')} onClick={() => go(-1)}>
              <ChevronLeft size={18} aria-hidden />
            </button>
            <button type="button" className="icon-btn" disabled={step >= line.length} aria-label={L('Μπροστά (→)', 'Forward (→)')} title={L('Μπροστά (→)', 'Forward (→)')} onClick={() => go(1)}>
              <ChevronRight size={18} aria-hidden />
            </button>
            <span className="faint">{pid && answer ? (s.names[pid] ?? pid) : L('Σωστή απάντηση', 'Right answer')}</span>
          </div>
        </div>
        <div>
          <h3>{q.text || `${Lv('Ερώτηση {n}', 'Question {n}', { n: at + 1 })}: ${L('Ποια είναι η καλύτερη κίνηση;', 'What is the best move?')}`}</h3>
          <p className="ans-right">
            {L('Σωστή απάντηση', 'Right answer')}: <b>{rightText}</b> · {Lv('{right} σωστοί από {n}', '{right} right of {n}', { right: said.filter((a) => a.ok).length, n: said.length })}
          </p>
          <AnswerRows q={q} people={players} picked={pid} onPick={(p) => open(at, p)} />
        </div>
      </div>
    </>
  );
}
