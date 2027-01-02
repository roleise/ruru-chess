/** Home of the private tournaments: my tournaments, my classes and the three steps. */
import { useState } from 'react';
import { Check, ChevronRight, Clock, GitBranch, GitFork, Grid2x2, Lock, Pencil, Plus, School, Shuffle, Swords, Trash2, TriangleAlert, Trophy, Users } from 'lucide-react';
import type { ClassEntry, TournamentListItem } from '../../core/tournament/doc.ts';
import type { Format } from '../../core/tournament/types.ts';
import { api } from '../api.ts';
import { L } from '../i18n.ts';
import { ClassDialog } from './ClassDialog.tsx';
import { ConfirmDelete, deleteTournamentText } from './ConfirmDelete.tsx';
import { goTo, loadClasses, loadList, useTour, type ClassList } from './store.ts';
import { clockText, formatName, kidsText, playersText, progressText, tournamentsText, updatedText } from './texts.ts';

const FORMAT_ICON: Record<Format, typeof Shuffle> = { swiss: Shuffle, rr: Grid2x2, ko: GitBranch, dko: GitFork };

function TournamentRow({ t, onDelete }: { t: TournamentListItem; onDelete: (id: string) => void }) {
  if (t.broken) {
    return (
      <li className="broken">
        <span className="tour-ico warn">
          <TriangleAlert size={20} aria-hidden />
        </span>
        <div className="tour-bt">
          <b>{L('Τουρνουά που δεν διαβάζεται', 'A tournament that cannot be read')}</b>
          <div className="tour-meta">{L('Το αρχείο του και το αντίγραφο ασφαλείας χάλασαν.', 'Its file and its backup copy are damaged.')}</div>
        </div>
        <button type="button" className="kb-btn sm ghost tour-danger" onClick={() => onDelete(t.id)}>
          <Trash2 aria-hidden />
          {L('Διαγραφή', 'Delete')}
        </button>
      </li>
    );
  }
  const done = t.progress.kind === 'done';
  const Icon = done ? Check : FORMAT_ICON[t.format];
  return (
    <li>
      <button type="button" className="tour-row" onClick={() => goTo({ page: 'open', id: t.id })}>
        <span className={`tour-ico${done ? ' ok' : ''}`}>
          <Icon size={20} aria-hidden />
        </span>
        <span className="tour-bt">
          <b>{t.name}</b>
          <span className="tour-meta">
            <span>{formatName(t.format)}</span>
            {t.mode === 'otb' && <span>OTB</span>}
            <span>{playersText(t.players)}</span>
            <span>{clockText(t.clock)}</span>
            <span>{updatedText(t.updated, done)}</span>
          </span>
        </span>
        <span className={`kb-pill${done ? ' ok' : ''}`}>{progressText(t.format, t.progress)}</span>
        <ChevronRight className="tour-chev" size={18} aria-hidden />
      </button>
    </li>
  );
}

function ClassesCard({ classes, list }: { classes: ClassList | 'broken' | null; list: TournamentListItem[] }) {
  const [edit, setEdit] = useState<ClassEntry | 'new' | null>(null);
  const [askDelete, setAskDelete] = useState(false);
  const foot = (
    <div className="tour-cfoot">
      <Lock size={14} aria-hidden />
      {L('Χωρίς λογαριασμό, τίποτα σε server.', 'No account, nothing on a server.')}
    </div>
  );
  if (classes === 'broken') {
    return (
      <section className="kb-card">
        <div className="kb-card-h">
          <h2>{L('Οι τάξεις μου', 'My classes')}</h2>
        </div>
        <div className="tour-empty">
          <span className="tour-ico warn">
            <TriangleAlert size={22} aria-hidden />
          </span>
          <b>{L('Οι τάξεις δεν διαβάζονται', 'The classes cannot be read')}</b>
          <span>
            {L(
              'Το αρχείο των τάξεων και το αντίγραφο ασφαλείας του χάλασαν. Τα τουρνουά δεν επηρεάζονται. Μπορείς να σβήσεις τις τάξεις και να τις φτιάξεις ξανά.',
              'The classes file and its backup copy are damaged. The tournaments are not affected. You can delete the classes and make them again.',
            )}
          </span>
          <button type="button" className="kb-btn tour-danger" onClick={() => setAskDelete(true)}>
            <Trash2 aria-hidden />
            {L('Διαγραφή των τάξεων', 'Delete the classes')}
          </button>
        </div>
        {foot}
        {askDelete && (
          <ConfirmDelete
            title={L('Διαγραφή των τάξεων', 'Delete the classes')}
            text={L(
              'Οι τάξεις σβήνονται οριστικά από αυτόν τον υπολογιστή, μαζί με το αντίγραφο ασφαλείας. Τα τουρνουά μένουν.',
              'The classes are deleted permanently from this computer, together with the backup copy. The tournaments stay.',
            )}
            run={async () => {
              await api.del('/api/classes');
              await loadClasses();
            }}
            onClose={() => setAskDelete(false)}
          />
        )}
      </section>
    );
  }
  const rows = classes?.classes ?? [];
  const dialog = edit && classes && <ClassDialog entry={edit === 'new' ? null : edit} rev={classes.rev} onClose={() => setEdit(null)} />;
  if (classes && !rows.length) {
    return (
      <section className="kb-card">
        <div className="kb-card-h">
          <h2>{L('Οι τάξεις μου', 'My classes')}</h2>
        </div>
        <div className="tour-empty">
          <span className="tour-ico gray">
            <School size={22} aria-hidden />
          </span>
          <b>{L('Καμία τάξη ακόμα', 'No classes yet')}</b>
          <span>
            {L(
              'Μια τάξη κρατά τα ονόματα των παιδιών, για να μην τα γράφεις σε κάθε τουρνουά. Δεν είναι υποχρεωτική.',
              'A class keeps the children’s names, so you do not type them for every tournament. It is not required.',
            )}
          </span>
          <button type="button" className="kb-btn" onClick={() => setEdit('new')}>
            <Plus aria-hidden />
            {L('Νέα τάξη', 'New class')}
          </button>
        </div>
        {foot}
        {dialog}
      </section>
    );
  }
  return (
    <section className="kb-card">
      <div className="kb-card-h">
        <h2>{L('Οι τάξεις μου', 'My classes')}</h2>
        <button type="button" className="kb-btn sm" disabled={!classes} onClick={() => setEdit('new')}>
          <Plus aria-hidden />
          {L('Νέα τάξη', 'New class')}
        </button>
      </div>
      <p className="tour-note">{L('Λίστες με ονόματα για να στήνεις τουρνουά με δύο κλικ.', 'Lists of names to set up tournaments in two clicks.')}</p>
      <ul className="tour-list">
        {rows.map((c) => (
          <li key={c.id}>
            <div className="tour-row static">
              <span className="tour-ico gray">
                <School size={20} aria-hidden />
              </span>
              <span className="tour-bt">
                <b>{c.name}</b>
                <span className="tour-meta">
                  <span>{kidsText(c.kids.length)}</span>
                  <span>{tournamentsText(list.filter((t) => !t.broken && t.classId === c.id).length)}</span>
                </span>
              </span>
              <button type="button" className="kb-btn ghost icon" title={L('Αλλαγή', 'Edit')} aria-label={L('Αλλαγή', 'Edit')} onClick={() => setEdit(c)}>
                <Pencil aria-hidden />
              </button>
            </div>
          </li>
        ))}
      </ul>
      {foot}
      {dialog}
    </section>
  );
}

export function Home() {
  const list = useTour((s) => s.list);
  const classes = useTour((s) => s.classes);
  const [del, setDel] = useState<string | null>(null);
  const [newClass, setNewClass] = useState(false);
  const rows = list ?? [];
  const hasClassesPanel = classes === 'broken' || Boolean(classes && classes.classes.length > 0);
  const sub = L(
    'Για την παρέα, τον όμιλο, bots ή επιτραπέζια (OTB) τουρνουά με Elo και κληρώσεις. Δουλεύει και χωρίς internet.',
    'For friends, clubs, bots or over-the-board (OTB) tournaments with Elo and pairings. Works without internet too.',
  );
  const newBtn = (
    <button type="button" className="kb-btn primary lg" onClick={() => goTo({ page: 'new' })}>
      <Plus aria-hidden />
      {L('Νέο τουρνουά', 'New tournament')}
    </button>
  );
  return (
    <div className="kb-page tour-page">
      <header className="kb-head tour-head">
        <div>
          <h1 className="kb-title">
            <Trophy size={28} aria-hidden />
            {L('Ιδιωτικά τουρνουά', 'Private tournaments')}
          </h1>
          <p className="kb-sub">{sub}</p>
        </div>
        <div className="tour-hact">
          {!hasClassesPanel && classes && (
            <button type="button" className="kb-btn" onClick={() => setNewClass(true)}>
              <School size={15} aria-hidden />
              {L('Αποθηκευμένη λίστα', 'Saved player list')}
            </button>
          )}
          {rows.length > 0 && newBtn}
        </div>
      </header>
      <div className={hasClassesPanel ? 'tour-grid2' : 'tour-grid1'}>
        <section className="kb-card">
          <div className="kb-card-h">
            <h2>{L('Τα τουρνουά μου', 'My tournaments')}</h2>
            {rows.length > 0 && <span className="tour-count">{rows.length}</span>}
          </div>
          {list && !rows.length ? (
            <div className="tour-empty">
              <span className="tour-ico">
                <Trophy size={22} aria-hidden />
              </span>
              <b>{L('Κανένα τουρνουά ακόμα', 'No tournaments yet')}</b>
              <span>{L('Στήνεται σε δύο βήματα: ποιοι παίζουν και πόσο χρόνο έχεις.', 'Set up in two steps: who plays and how much time you have.')}</span>
              {newBtn}
            </div>
          ) : (
            <ul className="tour-list">
              {rows.map((t) => (
                <TournamentRow key={t.id} t={t} onDelete={setDel} />
              ))}
            </ul>
          )}
          <div className="tour-cfoot">
            <Lock size={14} aria-hidden />
            {L(
              'Μένουν μόνο σε αυτόν τον υπολογιστή. Οι παρτίδες αποθηκεύονται στη Βιβλιοθήκη, σε βάση «Τουρνουά: όνομα».',
              'They stay only on this computer. Games are saved to the Library, in a database “Tournament: name”.',
            )}
          </div>
        </section>
        {hasClassesPanel && <ClassesCard classes={classes} list={rows} />}
      </div>
      <ul className="kb-steps tour-steps">
        <li className="kb-step">
          <span className="kb-step-ic">
            <Users size={18} aria-hidden />
          </span>
          <div>
            <b>{L('1. Παίκτες', '1. Players')}</b>
            <span>{L('Από φίλους, bots ή λίστα με Elo.', 'From friends, bots or a list with Elo.')}</span>
          </div>
        </li>
        <li className="kb-step">
          <span className="kb-step-ic">
            <Clock size={18} aria-hidden />
          </span>
          <div>
            <b>{L('2. Μορφή', '2. Format')}</b>
            <span>{L('Πες πόσο χρόνο έχεις. Ο Ruru προτείνει μορφή που χωράει.', 'Say how much time you have. Ruru suggests a format that fits.')}</span>
          </div>
        </li>
        <li className="kb-step">
          <span className="kb-step-ic">
            <Swords size={18} aria-hidden />
          </span>
          <div>
            <b>{L('3. Γύροι', '3. Rounds')}</b>
            <span>{L('Κληρώσεις, παίξιμο live ή OTB, αποτελέσματα και κατάταξη.', 'Pairings, live or OTB play, results and standings.')}</span>
          </div>
        </li>
      </ul>
      {newClass && classes && classes !== 'broken' && (
        <ClassDialog entry={null} rev={classes.rev} onClose={() => setNewClass(false)} />
      )}
      {del && (
        <ConfirmDelete
          title={L('Διαγραφή τουρνουά', 'Delete tournament')}
          text={deleteTournamentText()}
          run={async () => {
            await api.del(`/api/tournaments/${del}`);
            await loadList();
          }}
          onClose={() => setDel(null)}
        />
      )}
    </div>
  );
}
