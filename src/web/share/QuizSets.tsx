/**
 * «My quizzes» of Wise Owl: questions that are written before the lesson, under a name. The list (Play > Minigames > Wise
 * Owl), the window that writes one, and the exercises of a PGN file or a database all at once.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, Database, Feather, FileUp, ListPlus, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { optionMove } from '../../core/answers.ts';
import { Position, START_FEN } from '../../core/chess.ts';
import { randomId } from '../../core/online.ts';
import { parseGames } from '../../core/pgn.ts';
import type { QuizQuestion } from '../../core/quiz.ts';
import { SET_MAX, SET_NAME_MAX, exerciseOf, type QuizSet, type QuizSetItem } from '../../core/quizSet.ts';
import { Dialog, NumberInput } from '../components/ui.tsx';
import { L, Lv, fmtNum, language } from '../i18n.ts';
import { MiniBoard } from '../play/EndgamePlay.tsx';
import { normalize } from '../search.ts';
import { reportError, useApp } from '../store.ts';
import { usePickPosition } from './GamePosition.tsx';
import { bestMoveQuestion } from './Quiz.tsx';
import { QuizAskDialog, TimeButtons, sanOf, timeLabel } from './QuizAsk.tsx';
import { quizApi, quizError, tacticsQuestions } from './quizData.ts';
import { figSan } from './SharePanel.tsx';
import './quizSets.css';

const questionCount = (n: number) => (n === 1 ? L('1 ερώτηση', '1 question') : Lv('{n} ερωτήσεις', '{n} questions', { n }));

/** The prepared quizzes, on the page of Wise Owl. */
export function QuizSets({ onStart }: { onStart: (id: string) => void }) {
  const [list, setList] = useState<QuizSetItem[] | null>(null);
  /** the quiz in the window ('': a new one) */
  const [open, setOpen] = useState<string | null>(null);
  const load = () => void quizApi.list().then(setList, reportError);
  useEffect(load, []);
  return (
    <section className="qsets">
      <header>
        <div>
          <h2>{L('Τα quiz μου', 'My quizzes')}</h2>
          <p>{L('Ετοίμασε τις ερωτήσεις πριν από το μάθημα. Στο μάθημα πατάς μόνο «Επόμενη ερώτηση».', 'Prepare the questions before the lesson. In the lesson you only press “Next question”.')}</p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => setOpen('')}>
          <Plus className="ic" aria-hidden />
          {L('Νέο quiz', 'New quiz')}
        </button>
      </header>
      {list && list.length > 0 && (
        <ul>
          {list.map((s) => (
            <li key={s.id}>
              <button type="button" className="qsets-open" title={L('Άλλαξε το quiz', 'Edit the quiz')} onClick={() => setOpen(s.id)}>
                <Feather className="ic" aria-hidden />
                <b className="ellipsis">{s.name}</b>
                <span className="tnum">{questionCount(s.questions)}</span>
              </button>
              <button type="button" className="btn btn-primary btn-sm" aria-label={`${L('Ξεκίνα', 'Start')}: ${s.name}`} onClick={() => onStart(s.id)}>
                <Play className="ic ic-sm" aria-hidden />
                {L('Ξεκίνα', 'Start')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open !== null && createPortal(<QuizSetDialog key={open} id={open} onClose={() => setOpen(null)} onChanged={load} />, document.body)}
    </section>
  );
}

/** The right answers of a question, for whoever writes it. */
function rightText(q: QuizQuestion): string {
  const pos = Position.fromFen(q.fen);
  const option = (text: string) => (optionMove(pos, text) ? figSan(text) : text);
  return q.right.map((a) => (q.options.length ? `${'ABCD'[Number(a)]}: ${option(q.options[Number(a)])}` : sanOf(q.fen, a))).join(', ');
}

/** The window that writes a quiz; `id` '': a new one. */
function QuizSetDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [set, setSet] = useState<Pick<QuizSet, 'name' | 'questions'> | null>(id ? null : { name: '', questions: [] });
  /** as it was when the window opened */
  const was = useRef(JSON.stringify(set));
  const [busy, setBusy] = useState(false);
  /** the question in its own window: its place, or -1 for a new one */
  const [asking, setAsking] = useState<number | null>(null);
  const [many, setMany] = useState(false);
  const pickPosition = usePickPosition();
  const rows = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!id) return;
    quizApi.get(id).then(
      ({ name, questions }) => {
        was.current = JSON.stringify({ name, questions });
        setSet({ name, questions });
      },
      (e) => {
        quizError(e);
        onChanged();
        onClose();
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!set) return null;
  const { questions } = set;
  const left = SET_MAX - questions.length;
  const put = (list: QuizQuestion[]) => setSet({ ...set, questions: list });
  const add = (list: QuizQuestion[]) => {
    put([...questions, ...list.slice(0, left)]);
    setTimeout(() => rows.current?.lastElementChild?.scrollIntoView({ block: 'nearest' }));
  };
  const swap = (i: number, j: number) => put(questions.map((q, k) => (k === i ? questions[j] : k === j ? questions[i] : q)));
  /** the name of a quiz that got none */
  const plain = `Quiz ${new Date().toLocaleDateString(language(), { dateStyle: 'medium' })}`;
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      onChanged();
      onClose();
    } catch (e) {
      quizError(e);
      setBusy(false);
    }
  };
  const save = () => run(() => quizApi.save(id || randomId(12), { name: set.name.trim() || plain, questions }));
  const remove = () => {
    if (window.confirm(L('Να διαγραφεί αυτό το quiz;', 'Delete this quiz?'))) void run(() => quizApi.remove(id));
  };
  const seconds = questions.every((q) => q.seconds === questions[0].seconds) ? questions[0]?.seconds : null;

  return (
    <Dialog
      title={id ? L('Άλλαξε το quiz', 'Edit the quiz') : L('Νέο quiz', 'New quiz')}
      onClose={onClose}
      width={720}
      dirty={JSON.stringify(set) !== was.current}
      footer={
        <>
          {id && (
            <button type="button" className="qset-del" disabled={busy} onClick={remove}>
              <Trash2 size={14} aria-hidden /> {L('Διαγραφή', 'Delete')}
            </button>
          )}
          <button type="button" onClick={onClose}>
            {L('Άκυρο', 'Cancel')}
          </button>
          <button type="button" className="primary" disabled={busy || !questions.length} onClick={() => void save()}>
            <Check size={14} aria-hidden /> {L('Αποθήκευση', 'Save')}
          </button>
        </>
      }
    >
      <div className="qset">
        <label className="kb-field">
          <span>{L('Όνομα', 'Name')}</span>
          <input className="kb-input" value={set.name} maxLength={SET_NAME_MAX} placeholder={plain} onChange={(e) => setSet({ ...set, name: e.target.value })} />
        </label>
        <div className="qset-add">
          <button type="button" className="kb-btn sm" disabled={left <= 0} onClick={() => setAsking(-1)}>
            <Plus aria-hidden />
            {L('Πρόσθεσε ερώτηση', 'Add a question')}
          </button>
          <button type="button" className="kb-btn sm" disabled={left <= 0} onClick={() => setMany(true)}>
            <ListPlus aria-hidden />
            {L('Πολλές μαζί, από αρχείο ή βάση', 'Many at once, from a file or a database')}
          </button>
          {questions.length > 0 && <span className="faint small tnum">{questionCount(questions.length)}</span>}
        </div>
        {questions.length > 1 && (
          <div className="qset-time" role="group" aria-label={L('Χρόνος για όλες', 'Time for all')}>
            <span className="faint small">{L('Χρόνος για όλες', 'Time for all')}</span>
            <TimeButtons value={seconds} onPick={(s) => put(questions.map((q) => ({ ...q, seconds: s })))} />
          </div>
        )}
        {questions.length ? (
          <ol className="qset-list" ref={rows}>
            {questions.map((q, i) => (
              <li key={i}>
                <span className="qset-n tnum">{i + 1}</span>
                <button type="button" className="qset-q" title={L('Άλλαξε την ερώτηση', 'Edit the question')} onClick={() => setAsking(i)}>
                  <MiniBoard fen={q.fen} orientation={Position.fromFen(q.fen).turn === 1 ? 'black' : 'white'} />
                  <span className="qset-txt">
                    <b>{q.text || bestMoveQuestion()}</b>
                    <span className="qset-right">
                      <Check size={14} aria-label={L('Σωστό', 'Correct')} />
                      {rightText(q)}
                    </span>
                    <span className="faint small">{timeLabel(q.seconds)}</span>
                  </span>
                </button>
                <span className="qset-btns">
                  <button type="button" className="icon-btn" disabled={!i} title={L('Πιο πάνω', 'Move up')} aria-label={L('Πιο πάνω', 'Move up')} onClick={() => swap(i, i - 1)}>
                    <ArrowUp size={16} aria-hidden />
                  </button>
                  <button type="button" className="icon-btn" disabled={i === questions.length - 1} title={L('Πιο κάτω', 'Move down')} aria-label={L('Πιο κάτω', 'Move down')} onClick={() => swap(i, i + 1)}>
                    <ArrowDown size={16} aria-hidden />
                  </button>
                  <button type="button" className="icon-btn" title={L('Άλλαξε την ερώτηση', 'Edit the question')} aria-label={L('Άλλαξε την ερώτηση', 'Edit the question')} onClick={() => setAsking(i)}>
                    <Pencil size={16} aria-hidden />
                  </button>
                  <button type="button" className="icon-btn" title={L('Βγάλε την ερώτηση', 'Remove the question')} aria-label={L('Βγάλε την ερώτηση', 'Remove the question')} onClick={() => put(questions.filter((_, k) => k !== i))}>
                    <Trash2 size={16} aria-hidden />
                  </button>
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted qset-none">{L('Δεν έχει ακόμη ερωτήσεις.', 'There are no questions yet.')}</p>
        )}
      </div>
      {asking !== null && (
        <QuizAskDialog
          prepares
          fen={START_FEN}
          question={questions[asking]}
          loadPuzzles={(level) => tacticsQuestions(level, 5)}
          pickPosition={pickPosition}
          onSend={(list) => (questions[asking] ? put(questions.map((q, k) => (k === asking ? list[0] : q))) : add(list))}
          onClose={() => setAsking(null)}
        />
      )}
      {many && (
        <ExercisesDialog
          left={left}
          onAdd={(list) => {
            add(list.map((q) => ({ ...q, seconds: seconds ?? q.seconds })));
            setMany(false);
          }}
          onClose={() => setMany(false)}
        />
      )}
    </Dialog>
  );
}

/** The exercises of a PGN file or of a database, all of them or from one to another. */
function ExercisesDialog({ left, onAdd, onClose }: { left: number; onAdd: (list: QuizQuestion[]) => void; onClose: () => void }) {
  const library = useApp((s) => s.library);
  const all = library.filter((d) => d.games > 0 && !d.busy).sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0));
  const [q, setQ] = useState('');
  const dbs = all.filter((d) => normalize(d.name).includes(normalize(q.trim())));
  const input = useRef<HTMLInputElement>(null);
  const [found, setFound] = useState<{ name: string; dbId?: string; questions: QuizQuestion[]; more: boolean } | null>(null);
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(1);
  /** the last thing that was asked for: an answer that comes after another choice does not count */
  const asked = useRef('');

  const look = async (name: string, dbId: string, work: () => Promise<{ questions: QuizQuestion[]; more: boolean }>) => {
    asked.current = dbId || name;
    setError('');
    setFound(null);
    setLoading(dbId || name);
    try {
      const r = await work();
      if (asked.current !== (dbId || name)) return;
      if (!r.questions.length) {
        setError(
          Lv('«{name}»: δεν βρέθηκαν ασκήσεις. Άσκηση είναι μια παρτίδα που ξεκινά από δική της θέση και έχει τουλάχιστον μία κίνηση.', '“{name}”: no exercises were found. An exercise is a game that starts from a position of its own and has at least one move.', { name }),
        );
        return;
      }
      setFound({ name, dbId, ...r });
      setFrom(1);
      setTo(Math.min(left, r.questions.length));
    } catch (e) {
      reportError(e);
    } finally {
      if (asked.current === (dbId || name)) setLoading('');
    }
  };
  const readFile = (f: File) => {
    if (f.size > 20 * 1024 * 1024) {
      asked.current = '';
      setFound(null);
      setError(L('Το αρχείο είναι πολύ μεγάλο: άνοιξέ το ως βάση από τις «Βάσεις» και διάλεξε από εκεί.', 'The file is too large: open it as a database from “Databases” and pick from there.'));
      return;
    }
    void look(f.name, '', async () => ({ questions: parseGames(await f.text()).flatMap((p) => exerciseOf(p.game) ?? []), more: false }));
  };
  const last = Math.min(to, from + left - 1);
  const list = found?.questions.slice(from - 1, last) ?? [];

  return (
    <Dialog
      title={L('Ασκήσεις από αρχείο ή βάση', 'Exercises from a file or a database')}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button type="button" onClick={onClose}>
            {L('Άκυρο', 'Cancel')}
          </button>
          <button type="button" className="primary" disabled={!list.length} onClick={() => onAdd(list)}>
            <Plus size={14} aria-hidden /> {list.length ? Lv('Πρόσθεσε {n}', 'Add {n}', { n: list.length }) : L('Πρόσθεσε', 'Add')}
          </button>
        </>
      }
    >
      <div className="qset-many">
        <p className="muted">
          {L(
            'Άσκηση γίνεται κάθε παρτίδα που ξεκινά από δική της θέση. Σωστή απάντηση είναι η πρώτη της κίνηση.',
            'Every game that starts from a position of its own becomes an exercise. Its first move is the right answer.',
          )}
        </p>
        <input
          ref={input}
          type="file"
          accept=".pgn,.txt,application/x-chess-pgn,text/plain"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) readFile(f);
          }}
        />
        <button type="button" className="kb-btn" onClick={() => input.current?.click()}>
          <FileUp aria-hidden />
          {L('Άνοιγμα αρχείου PGN…', 'Open a PGN file…')}
        </button>
        {all.length > 8 && <input className="kb-input" type="search" value={q} placeholder={L('Αναζήτηση βάσης…', 'Search databases…')} aria-label={L('Αναζήτηση βάσης…', 'Search databases…')} onChange={(e) => setQ(e.target.value)} />}
        {dbs.length > 0 && (
          <div className="gx-items" role="listbox" aria-label={L('Βάσεις', 'Databases')}>
            {dbs.map((d) => (
              <button key={d.id} type="button" role="option" aria-selected={found?.dbId === d.id} className={`gx-item${(loading || found?.dbId) === d.id ? ' on' : ''}`} onClick={() => void look(d.name, d.id, () => quizApi.exercises(d.id))}>
                <Database size={14} aria-hidden />
                <span className="gx-name">{d.name}</span>
                <span className="gx-count faint tnum">{fmtNum(d.games)}</span>
              </button>
            ))}
          </div>
        )}
        {loading && <p className="muted">{L('Φόρτωση…', 'Loading…')}</p>}
        {error && <p className="kb-callout danger">{error}</p>}
        {found && (
          <div className="qset-range">
            <span>
              {found.more
                ? Lv('«{name}»: έχει πάνω από {n} ασκήσεις.', '“{name}”: it has more than {n} exercises.', { name: found.name, n: fmtNum(found.questions.length) })
                : found.questions.length === 1
                  ? Lv('«{name}»: βρέθηκε 1 άσκηση.', '“{name}”: 1 exercise was found.', { name: found.name })
                  : Lv('«{name}»: βρέθηκαν {n} ασκήσεις.', '“{name}”: {n} exercises were found.', { name: found.name, n: fmtNum(found.questions.length) })}
            </span>
            {found.questions.length > 1 && (
              <span className="qset-fromto">
                {L('Από', 'From')}
                <NumberInput className="kb-input tnum" aria-label={L('Από', 'From')} value={from} min={1} max={found.questions.length} onChange={(n) => (setFrom(n), setTo((t) => Math.max(t, n)))} />
                {L('έως', 'to')}
                <NumberInput className="kb-input tnum" aria-label={L('έως', 'to')} value={last} min={from} max={Math.min(found.questions.length, from + left - 1)} onChange={setTo} />
              </span>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
