/**
 * "Improve -> Openings": split cleanly into 2 tabs:
 * 1) "Repertoire" (Leela + Maia Repertoire Builder wizard, Lichess study import, file import, database management)
 * 2) "Trainer" (focused OpeningTrainer spaced-repetition practice)
 */
import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Check, Database, FileUp, FolderOpen, GraduationCap, Plus, Sparkles, Swords } from 'lucide-react';
import type { RepertoireSide } from '../../core/repertoire/index.ts';
import { api, pickFiles, type DbInfo, type JobInfo } from '../api.ts';
import { LichessStudyDialog } from '../components/LichessStudyDialog.tsx';
import { L, fmtNum } from '../i18n.ts';
import { newTabId, reportError, useApp } from '../store.ts';
import { OpeningTrainer } from '../windows/TrainerWindow.tsx';
import { RepertoireWizard } from './RepertoireWizard.tsx';
import './openings.css';

type OpeningsTab = 'repertoire' | 'trainer';

interface TrainSession {
  dbId: string;
  color: RepertoireSide;
}

function defaultRepertoireName(): string {
  return L('Ρεπερτόριο Ανοιγμάτων', 'Opening Repertoire');
}

export function OpeningsPage({ active, slot }: { active: boolean; slot?: HTMLElement | null }) {
  const library = useApp((s) => s.library);
  const openTab = useApp((s) => s.openTab);
  const refreshLibrary = useApp((s) => s.refreshLibrary);
  const toast = useApp((s) => s.toast);

  const [tab, setTab] = useState<OpeningsTab>('repertoire');
  const [session, setSession] = useState<TrainSession | null>(null);

  // Inline "New repertoire" form and dialogs
  const [showNew, setShowNew] = useState(false);
  const [showStudy, setShowStudy] = useState(false);
  const [showWizard, setShowWizard] = useState(false);
  const [importingFile, setImportingFile] = useState(false);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdDb, setCreatedDb] = useState<DbInfo | null>(null);

  const trainableDbs = useMemo(() => library.filter((d) => d.games > 0), [library]);

  // Active training session (falls back cleanly to the first trainable DB when switching directly to Trainer tab)
  const activeSession = useMemo<TrainSession | null>(() => {
    if (session && trainableDbs.some((d) => d.id === session.dbId)) return session;
    if (trainableDbs.length > 0) return { dbId: trainableDbs[0].id, color: 'white' };
    return null;
  }, [session, trainableDbs]);

  const handleImportFile = async () => {
    if (importingFile) return;
    setImportingFile(true);
    try {
      const paths = await pickFiles('open');
      if (!paths.length) return;
      const r = await api.post<{ opened: Array<{ entry: DbInfo; job: JobInfo | null }> }>('/api/library/open', { paths });
      await refreshLibrary();
      if (r.opened.some((o) => o.job)) {
        toast(L('Ξεκίνησε η εισαγωγή του αρχείου…', 'File import started…'), 'ok');
      } else if (r.opened.length === 1) {
        toast(`${L('Εισήχθη:', 'Imported:')} ${r.opened[0].entry.name}`, 'ok');
      } else if (r.opened.length > 1) {
        toast(`${L('Εισήχθησαν αρχεία:', 'Imported files:')} ${r.opened.length}`, 'ok');
      }
    } catch (err) {
      reportError(err);
    } finally {
      setImportingFile(false);
    }
  };

  const handleCreateRepertoire = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    const name = newName.trim() || defaultRepertoireName();
    setCreating(true);
    try {
      const res = await api.post<{ entry: DbInfo }>('/api/library/new', { name });
      await refreshLibrary();
      setCreatedDb(res.entry);
      setNewName('');
      setShowNew(false);
      toast(`${L('Δημιουργήθηκε το ρεπερτόριο:', 'Created repertoire:')} ${res.entry.name}`, 'ok');
    } catch (err) {
      reportError(err);
    } finally {
      setCreating(false);
    }
  };

  const openBoardForRepertoire = (db: DbInfo) => {
    openTab({
      id: newTabId('game'),
      kind: 'game',
      title: `${L('Νέα γραμμή', 'New line')} · ${db.name}`,
      targetDb: db.id,
    });
  };

  const openDatabase = (db: DbInfo) => {
    openTab({
      id: `db-${db.id}`,
      kind: 'db',
      title: db.name,
      dbId: db.id,
    });
  };

  const startTraining = (dbId: string, color: RepertoireSide) => {
    setSession({ dbId, color });
    setTab('trainer');
  };

  const tabBar = (
    <div className={slot ? 'imp-modes' : 'op-tabbar'} role="tablist">
      {slot && <span className="imp-vr" aria-hidden />}
      <button
        type="button"
        role="tab"
        aria-pressed={tab === 'repertoire'}
        aria-selected={tab === 'repertoire'}
        className={slot ? undefined : `op-tab${tab === 'repertoire' ? ' active' : ''}`}
        onClick={() => setTab('repertoire')}
      >
        <BookOpen size={15} aria-hidden />
        {L('Ρεπερτόριο', 'Repertoire')}
      </button>
      <button
        type="button"
        role="tab"
        aria-pressed={tab === 'trainer'}
        aria-selected={tab === 'trainer'}
        className={slot ? undefined : `op-tab${tab === 'trainer' ? ' active' : ''}`}
        onClick={() => setTab('trainer')}
      >
        <Swords size={15} aria-hidden />
        {L('Εξάσκηση', 'Trainer')}
      </button>
    </div>
  );

  return (
    <div className="subpages">
      {slot ? createPortal(tabBar, slot) : tabBar}

      <div className="subpages-body">
        {tab === 'trainer' ? (
          activeSession ? (
            <OpeningTrainer
              key={`${activeSession.dbId}:${activeSession.color}`}
              initialDbId={activeSession.dbId}
              initialColor={activeSession.color}
              active={active}
              onBack={() => setTab('repertoire')}
            />
          ) : (
            <div className="op-page">
              <div className="op-scroll">
                <div className="op-inner">
                  <div className="op-empty">
                    <h2>{L('Δεν υπάρχει ακόμα βάση με γραμμές για προπόνηση', 'No repertoire database with lines yet')}</h2>
                    <p>
                      {L(
                        'Χτίσε ένα ρεπερτόριο με Leela + Maia, φέρε μια Μελέτη Lichess ή εισήγαγε ένα αρχείο PGN.',
                        'Build a repertoire with Leela + Maia, import a Lichess study, or open a PGN file.',
                      )}
                    </p>
                    <div className="op-empty-actions">
                      <button type="button" className="primary" onClick={() => setShowWizard(true)}>
                        <Sparkles size={15} aria-hidden />
                        {L('Χτίσε Ρεπερτόριο (Leela + Maia)', 'Build Repertoire (Leela + Maia)')}
                      </button>
                      <button type="button" onClick={() => setTab('repertoire')}>
                        <BookOpen size={15} aria-hidden />
                        {L('Μετάβαση στο Ρεπερτόριο', 'Go to Repertoire')}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )
        ) : (
          <div className="op-page">
            <div className="op-scroll">
              <div className="op-inner">
                <header className="op-head">
                  <div className="op-head-txt">
                    <h1>{L('Ανοίγματα (Ρεπερτόριο)', 'Openings (Repertoire)')}</h1>
                    <p>
                      {L(
                        'Χτίσε εξατομικευμένο ρεπερτόριο ανά Elo και στυλ με Leela + Maia, ή εκπαιδεύσου πάνω στις δικές σου βάσεις και μελέτες Lichess.',
                        'Build a tailored repertoire by Elo and style with Leela + Maia, or drill your own databases and Lichess studies.',
                      )}
                    </p>
                  </div>
                  <div className="op-head-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => setShowWizard(true)}
                      title={L('Χτίσιμο ρεπερτορίου με Leela, Maia, Stockfish και GM Specialists', 'Build a repertoire with Leela, Maia, Stockfish, and GM Specialists')}
                    >
                      <Sparkles size={15} aria-hidden />
                      {L('Χτίσε Ρεπερτόριο (Leela + Maia)', 'Build Repertoire (Leela + Maia)')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowStudy(true)}
                      title={L('Εισαγωγή μελέτης Lichess σε νέα βάση', 'Import a Lichess study into a new database')}
                    >
                      <GraduationCap size={15} aria-hidden />
                      {L('Μελέτη Lichess', 'Lichess study')}
                    </button>
                    <button
                      type="button"
                      disabled={importingFile}
                      onClick={() => void handleImportFile()}
                      title={L('Εισαγωγή αρχείου PGN, CBH, SI4 ή SI5', 'Import a PGN, CBH, SI4, or SI5 file')}
                    >
                      <FileUp size={15} aria-hidden />
                      {L('Εισαγωγή αρχείου…', 'Import file…')}
                    </button>
                    <button type="button" onClick={() => setShowNew((v) => !v)}>
                      <Plus size={15} aria-hidden />
                      {L('Νέο ρεπερτόριο', 'New repertoire')}
                    </button>
                  </div>
                </header>

                {showNew && (
                  <form className="op-new-form" onSubmit={handleCreateRepertoire}>
                    <label htmlFor="op-new-name">{L('Όνομα βάσης:', 'Database name:')}</label>
                    <input
                      id="op-new-name"
                      type="text"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder={defaultRepertoireName()}
                      autoFocus
                    />
                    <button type="submit" className="primary" disabled={creating}>
                      {creating ? L('Δημιουργία…', 'Creating…') : L('Δημιουργία', 'Create')}
                    </button>
                    <button type="button" onClick={() => setShowNew(false)}>
                      {L('Άκυρο', 'Cancel')}
                    </button>
                  </form>
                )}

                {createdDb && (
                  <div className="op-banner">
                    <div className="op-banner-txt">
                      <Check size={16} aria-hidden />
                      <span>
                        {createdDb.name} · {L('Πρόσθεσε γραμμές στη σκακιέρα για να ξεκινήσεις την προπόνηση.', 'Add lines on the board to start training.')}
                      </span>
                    </div>
                    <div className="op-banner-actions">
                      <button type="button" className="primary" onClick={() => openBoardForRepertoire(createdDb)}>
                        <Swords size={14} aria-hidden />
                        {L('Πρόσθεσε γραμμές στη σκακιέρα', 'Add lines on board')}
                      </button>
                    </div>
                  </div>
                )}

                {trainableDbs.length > 0 ? (
                  <div className="op-rep-grid">
                    {trainableDbs.map((db) => (
                      <article key={db.id} className="op-rep-card">
                        <div className="op-rep-top">
                          <div className="op-rep-name">
                            <Database size={16} aria-hidden />
                            <span>{db.name}</span>
                          </div>
                          <span className="op-rep-count">
                            {db.games === 1 ? L('1 παρτίδα', '1 game') : `${fmtNum(db.games)} ${L('παρτίδες', 'games')}`}
                          </span>
                        </div>
                        <div className="op-rep-actions">
                          <button
                            type="button"
                            className="op-side-btn primary"
                            onClick={() => startTraining(db.id, 'white')}
                          >
                            <span className="op-dot w" aria-hidden />
                            {L('Προπόνηση Λευκά', 'Train White')}
                          </button>
                          <button
                            type="button"
                            className="op-side-btn"
                            onClick={() => startTraining(db.id, 'black')}
                          >
                            <span className="op-dot b" aria-hidden />
                            {L('Προπόνηση Μαύρα', 'Train Black')}
                          </button>
                          <button
                            type="button"
                            onClick={() => openDatabase(db)}
                            title={L('Άνοιγμα βάσης για επεξεργασία γραμμών και σχολίων', 'Open database to edit lines and comments')}
                          >
                            <FolderOpen size={15} aria-hidden />
                            {L('Άνοιγμα βάσης', 'Open database')}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="op-empty">
                    <h2>{L('Δεν υπάρχει ακόμα βάση με γραμμές για προπόνηση', 'No repertoire database with lines yet')}</h2>
                    <p>
                      {L(
                        'Φέρε μια Μελέτη Lichess, εισήγαγε ένα PGN ή φτιάξε νέο ρεπερτόριο.',
                        'Import a Lichess study, open a PGN file, or create a new repertoire.',
                      )}
                    </p>
                    <div className="op-empty-actions">
                      <button type="button" className="primary" onClick={() => setShowWizard(true)}>
                        <Sparkles size={15} aria-hidden />
                        {L('Χτίσε Ρεπερτόριο (Leela + Maia)', 'Build Repertoire (Leela + Maia)')}
                      </button>
                      <button type="button" onClick={() => setShowStudy(true)}>
                        <GraduationCap size={15} aria-hidden />
                        {L('Μελέτη Lichess', 'Lichess study')}
                      </button>
                      <button type="button" disabled={importingFile} onClick={() => void handleImportFile()}>
                        <FileUp size={15} aria-hidden />
                        {L('Εισαγωγή αρχείου…', 'Import file…')}
                      </button>
                      <button type="button" onClick={() => setShowNew(true)}>
                        <Plus size={15} aria-hidden />
                        {L('Νέο ρεπερτόριο', 'New repertoire')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {showStudy && (
        <LichessStudyDialog
          onClose={() => setShowStudy(false)}
          onImported={async (r) => {
            await refreshLibrary();
            toast(`${L('Εισήχθη η μελέτη:', 'Imported study:')} ${r.entry.name}`, 'ok');
          }}
        />
      )}

      {showWizard && (
        <RepertoireWizard
          onClose={() => setShowWizard(false)}
          onSaved={async (entry, chosenSide, openTrainer) => {
            await refreshLibrary();
            toast(`${L('Αποθηκεύτηκε το ρεπερτόριο:', 'Saved repertoire:')} ${entry.name}`, 'ok');
            if (openTrainer) startTraining(entry.id, chosenSide);
            else openTab({ id: `db-${entry.id}`, kind: 'db', dbId: entry.id, title: entry.name });
          }}
        />
      )}
    </div>
  );
}
