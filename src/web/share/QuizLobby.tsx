/**
 * A prepared quiz (QuizSets.tsx) inside a room: the choice below the question, and the waiting screen before it starts, with
 * the ways to come in (QR, link, code) and who is here. The clock of the first question must not run while the students are
 * still coming in. Only the host sees it, and whoever looks at their projector.
 */
import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Feather, Play, X } from 'lucide-react';
import { roomCode } from '../../core/online.ts';
import { qrSvg } from '../../core/qr.ts';
import type { QuizSet, QuizSetItem } from '../../core/quizSet.ts';
import { L, Lv } from '../i18n.ts';
import { reportError } from '../store.ts';
import { wiseOwl } from './Quiz.tsx';
import { quizApi } from './quizData.ts';
import { Owl, Stage } from './Stage.tsx';
import type { ShareConn } from './useShare.ts';
import './quizSets.css';

/** Inside a room, below the question: one of the prepared quizzes instead. */
export function PickQuizSet({ onPick }: { onPick: (id: string) => void }) {
  const [list, setList] = useState<QuizSetItem[]>([]);
  const [id, setId] = useState('');
  useEffect(() => void quizApi.list().then(setList, reportError), []);
  if (!list.length) return null;
  return (
    <div className="quiz-ask-puzzles">
      <Feather size={14} className="sa-ic" aria-hidden />
      <span className="faint small">{L('Ή ξεκίνα ένα έτοιμο quiz σου:', 'Or start a quiz you prepared:')}</span>
      <select className="kb-input qset-pick" value={id || list[0].id} aria-label={L('Τα quiz μου', 'My quizzes')} onChange={(e) => setId(e.target.value)}>
        {list.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} ({s.questions})
          </option>
        ))}
      </select>
      <button type="button" className="sa-btn" onClick={() => onPick(id || list[0].id)}>
        <Play size={14} aria-hidden />
        {L('Ξεκίνα', 'Start')}
      </button>
    </div>
  );
}

export function QuizLobby({ set, conn, room, link, onStart, onClose }: { set: QuizSet; conn: ShareConn; room: string; link: string; onStart: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const players = conn.presence.online.filter((p) => p !== conn.host);
  const copy = () => {
    void navigator.clipboard?.writeText(link).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <Stage label={wiseOwl()} className="quiz qlobby">
      <header className="quiz-top">
        <Owl pid={conn.host} host={conn.host} mood="happy" className="quiz-master" />
        <div className="quiz-title">
          <span className="quiz-n">
            {wiseOwl()} · {Lv('{n} ερωτήσεις', '{n} questions', { n: set.questions.length })}
          </span>
          <h1>{set.name}</h1>
        </div>
        <button type="button" className="btn btn-ghost btn-icon" title={L('Κλείσιμο', 'Close')} aria-label={L('Κλείσιμο', 'Close')} onClick={onClose}>
          <X className="ic" aria-hidden />
        </button>
      </header>
      <div className="qlobby-main">
        <section className="qlobby-in" aria-label={L('Πώς μπαίνουν', 'How to join')}>
          {/* always dark on white (also in the dark theme), so any phone can scan it */}
          <img src={`data:image/svg+xml,${encodeURIComponent(qrSvg(link))}`} width={240} height={240} alt={L('QR με το link του quiz', 'QR code with the link of the quiz')} />
          <div className="qlobby-how">
            <b>{L('Σκάναρε με το κινητό', 'Scan with a phone')}</b>
            <span className="muted">{L('ή άνοιξε το link:', 'or open the link:')}</span>
            <input className="input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Link" />
            <div className="qlobby-btns">
              <button type="button" className="btn btn-secondary" onClick={copy}>
                {copied ? <Check className="ic" aria-hidden /> : <Copy className="ic" aria-hidden />}
                {copied ? L('Αντιγράφηκε', 'Copied') : L('Αντιγραφή link', 'Copy link')}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => window.open(link, '_blank', 'noopener')}>
                <ExternalLink className="ic" aria-hidden />
                {L('Άνοιγμα ως καλεσμένος', 'Open guest view')}
              </button>
            </div>
            <span className="muted">
              {L('Στο Ruru, στη Σοφή κουκουβάγια, αρκεί ο κωδικός:', 'In Ruru, at Wise Owl, the code is enough:')} <b className="tnum">{roomCode(room)}</b>
            </span>
          </div>
        </section>
        <section className="qlobby-who" aria-live="polite">
          <h2>{players.length === 1 ? L('Μπήκε 1', '1 joined') : players.length ? Lv('Μπήκαν {n}', '{n} joined', { n: players.length }) : L('Κανείς δεν μπήκε ακόμη: στείλε το link.', 'Nobody is here yet: send the link.')}</h2>
          <div className="qlobby-names">
            {players.map((p) => (
              <span key={p} className="quiz-player" title={conn.presence.names[p] ?? p}>
                <Owl pid={p} host={conn.host} mood="happy" />
                <span className="ellipsis">{conn.presence.names[p] ?? p}</span>
              </span>
            ))}
          </div>
        </section>
        <div className="qlobby-foot">
          <button type="button" className="btn btn-primary btn-lg qlobby-go" disabled={conn.status !== 'open'} onClick={onStart}>
            <Play className="ic" aria-hidden />
            {L('Ξεκίνα το quiz', 'Start the quiz')}
          </button>
        </div>
      </div>
    </Stage>
  );
}
