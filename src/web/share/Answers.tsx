/**
 * What everyone answered to a question, for the host only: right or wrong, the answer with the moves they played, the time,
 * and what they wrote about it. A click puts the moves on the board. Used live in a quiz and in the answer sheet
 * (answers/SheetDialog.tsx).
 */
import { Check, X } from 'lucide-react';
import { seconds, type SheetQuestion } from '../../core/answers.ts';
import { Position } from '../../core/chess.ts';
import { lineSan } from '../../core/puzzle.ts';
import type { Pid } from '../../core/share.ts';
import { L, decimalSep } from '../i18n.ts';
import { figSan } from './SharePanel.tsx';
import './answers.css';

export const LETTERS = 'ABCD';

/** "24… Nf5 25. Qh7" */
export function lineText(fen: string, sans: string[]): string {
  const { fullmove, turn } = Position.fromFen(fen);
  return sans.map((san, i) => ((i + turn) % 2 === 0 ? `${fullmove + (i + turn) / 2}. ` : i === 0 ? `${fullmove}… ` : '') + figSan(san)).join(' ');
}

export function AnswerRows({
  q,
  people,
  picked,
  onPick,
  live = false,
}: {
  q: SheetQuestion;
  people: ReadonlyArray<{ pid: Pid; name: string }>;
  picked?: Pid | null;
  onPick: (pid: Pid) => void;
  /** more answers may come */
  live?: boolean;
}) {
  return (
    <ul className="ans-rows">
      {people.map(({ pid, name }) => {
        const a = q.answers[pid];
        return (
          <li key={pid}>
            <button type="button" className={a ? (a.ok ? 'is-ok' : 'is-bad') : 'is-none'} aria-pressed={picked === pid} disabled={!a?.line.length} onClick={() => onPick(pid)}>
              <span className="ans-mark">{!a ? null : a.ok ? <Check aria-label={L('Σωστό', 'Correct')} /> : <X aria-label={L('Λάθος', 'Wrong')} />}</span>
              <b className="ellipsis">{name}</b>
              {a?.pick !== undefined && <span className="ans-pick">{LETTERS[a.pick]}</span>}
              <span className="ans-line">{a ? lineText(q.fen, lineSan(q.fen, a.line)) : live ? '…' : L('Δεν απάντησε', 'No answer')}</span>
              {a && <span className="ans-time tnum">{seconds(a.ms).replace('.', decimalSep())}″</span>}
            </button>
            {q.notes?.[pid] && <p className="ans-note">{q.notes[pid]}</p>}
          </li>
        );
      })}
    </ul>
  );
}
