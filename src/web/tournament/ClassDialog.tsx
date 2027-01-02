/** "Class": a list of names kept on this computer, to set up tournaments quickly. Add, change or delete. */
import { useState } from 'react';
import { Lock, Trash2, X } from 'lucide-react';
import type { ClassEntry } from '../../core/tournament/doc.ts';
import { cleanName } from '../../core/tournament/names.ts';
import { Dialog } from '../components/ui.tsx';
import { ConfirmDelete } from './ConfirmDelete.tsx';
import { L, Lv } from '../i18n.ts';
import { MAX_NAME, NameAdd } from './NameAdd.tsx';
import { saveClass } from './store.ts';
import { errorText } from './texts.ts';

export function ClassDialog({ entry, rev, onClose }: { entry: ClassEntry | null; rev: number; onClose: () => void }) {
  // a change or delete sends the revision when the dialog opened: a change from another window meanwhile is refused
  // (REV), never overwritten. A new class sends the current one: adding removes nothing another window did.
  const [rev0] = useState(rev);
  const [name, setName] = useState(entry?.name ?? '');
  const [kids, setKids] = useState<string[]>(entry?.kids ?? []);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (what: { name: string; kids: string[] }) => {
    setBusy(true);
    setError('');
    try {
      await saveClass(entry ? rev0 : rev, entry?.id ?? null, what);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  if (ask && entry) {
    return (
      <ConfirmDelete
        title={L('Διαγραφή τάξης', 'Delete class')}
        name={entry.name}
        text={L('Η τάξη σβήνεται οριστικά από αυτόν τον υπολογιστή. Τα τουρνουά της μένουν.', 'The class is deleted permanently from this computer. Its tournaments stay.')}
        run={() => saveClass(rev0, entry.id, null).then(onClose)}
        onClose={() => setAsk(false)}
      />
    );
  }

  return (
    <Dialog
      title={L('Τάξη', 'Class')}
      onClose={onClose}
      width={580}
      footer={
        <>
          {entry && (
            <button type="button" className="kb-btn ghost tour-danger" onClick={() => setAsk(true)}>
              <Trash2 aria-hidden />
              {L('Διαγραφή τάξης', 'Delete class')}
            </button>
          )}
          <span className="tour-grow" />
          <button type="button" className="kb-btn" onClick={onClose}>
            {L('Ακύρωση', 'Cancel')}
          </button>
          <button type="button" className="kb-btn primary" disabled={busy || !cleanName(name)} onClick={() => void save({ name: cleanName(name), kids })}>
            {L('Αποθήκευση', 'Save')}
          </button>
        </>
      }
    >
      <div className="tour-form">
        <label className="kb-field">
          {L('Όνομα τάξης', 'Class name')}
          <input className="kb-input" value={name} maxLength={MAX_NAME} autoFocus={!entry} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="kb-field">
          {Lv('Παιδιά ({n})', 'Children ({n})', { n: kids.length })}
          {kids.length > 0 && (
            <ul className="tour-kids">
              {kids.map((k) => (
                <li key={k}>
                  <span>{k}</span>
                  <button type="button" className="kb-btn ghost icon" aria-label={Lv('Αφαίρεση: {name}', 'Remove: {name}', { name: k })} onClick={() => setKids(kids.filter((x) => x !== k))}>
                    <X size={14} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <NameAdd existing={kids} onAdd={(names) => setKids([...kids, ...names])} />
        <div className="kb-callout">
          <Lock size={16} aria-hidden />
          <span>{L('Η τάξη μένει μόνο σε αυτόν τον υπολογιστή. Γράψε μικρό όνομα ή ψευδώνυμο, όχι επώνυμο.', 'The class stays only on this computer. Write a first name or a nickname, not a surname.')}</span>
        </div>
        {error && <p className="tour-ferr">{error}</p>}
      </div>
    </Dialog>
  );
}
