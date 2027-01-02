/** Confirmation before a permanent delete (tournament, class, the classes that cannot be read). */
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Dialog } from '../components/ui.tsx';
import { L, Lv } from '../i18n.ts';
import { errorText } from './texts.ts';

/** Asks before a permanent delete; `run` throws to show the error. */
export function ConfirmDelete({ title, name, text, run, onClose }: { title: string; name?: string; text: string; run: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button type="button" className="kb-btn" onClick={onClose}>
            {L('Ακύρωση', 'Cancel')}
          </button>
          <button
            type="button"
            className="kb-btn tour-danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              run().then(onClose, (e: unknown) => {
                setError(errorText(e));
                setBusy(false);
              });
            }}
          >
            <Trash2 aria-hidden />
            {L('Οριστική διαγραφή', 'Delete permanently')}
          </button>
        </>
      }
    >
      <p className="tour-confirm">
        {name && <b>{name}</b>}
        <span>{text}</span>
      </p>
      {error && <p className="tour-ferr">{error}</p>}
    </Dialog>
  );
}

/** The delete question; the database of its games (`db`, its name in the Library) stays, when there is one. */
export const deleteTournamentText = (db?: string) =>
  [
    L('Το τουρνουά σβήνεται οριστικά από αυτόν τον υπολογιστή, μαζί με το αντίγραφο ασφαλείας.', 'The tournament is deleted permanently from this computer, together with its backup copy.'),
    db === undefined
      ? ''
      : Lv('Η βάση «{db}» με τις παρτίδες του (και τα ονόματα) μένει στη Βιβλιοθήκη και σβήνεται χωριστά.', 'The database “{db}” with its games (and the names) stays in the Library and is deleted separately.', { db }),
  ]
    .filter(Boolean)
    .join(' ');
