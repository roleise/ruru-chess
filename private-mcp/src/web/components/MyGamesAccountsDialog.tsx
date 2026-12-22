/** Ρύθμιση των λογαριασμών «Οι παρτίδες μου» από την κάρτα της βιβλιοθήκης. */
import { useEffect, useRef, useState } from 'react';
import { cleanSiteUser } from '../../core/social.ts';
import { intlLocale } from '../../core/lang.ts';
import { L, LT, fmtNum, language } from '../i18n.ts';
import { useMyGamesSync } from '../mygamesSync.ts';
import { reportError, useApp } from '../store.ts';
import { useSocial } from '../social/social.ts';
import { loadLichess, useLichess } from '../watch/account.ts';
import { Dialog } from './ui.tsx';
import { MyGamesHistoryDialog } from './MyGamesHistoryDialog.tsx';

export function MyGamesAccountsDialog({ onClose }: { onClose: () => void }) {
  const saved = useApp((s) => s.settings?.myGames ?? null);
  const hasDb = useApp((s) => s.library.some((db) => db.kind === 'mygames'));
  const linked = useSocial((s) => s.myAcc);
  const lichessAccount = useLichess((s) => s.connected ? s.username : null);
  const hasSaved = Boolean(saved?.lichess || saved?.chesscom);
  const [lichess, setLichess] = useState(saved?.lichess ?? (hasSaved ? '' : linked?.lichess ?? (lichessAccount && lichessAccount !== '?' ? lichessAccount : '')));
  const [chesscom, setChesscom] = useState(saved?.chesscom ?? (hasSaved ? '' : linked?.chesscom ?? ''));
  const touched = useRef(false);
  useEffect(() => { loadLichess(); }, []);
  useEffect(() => {
    if (!hasSaved && !touched.current && !lichess && !chesscom && lichessAccount && lichessAccount !== '?') setLichess(lichessAccount);
  }, [hasSaved, lichess, chesscom, lichessAccount]);
  const [saving, setSaving] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const sync = useMyGamesSync();
  const badLi = Boolean(lichess.trim()) && !cleanSiteUser(lichess);
  const badCc = Boolean(chesscom.trim()) && !cleanSiteUser(chesscom);
  const li = cleanSiteUser(lichess);
  const cc = cleanSiteUser(chesscom);
  const hasInput = Boolean(lichess.trim() || chesscom.trim());
  const unchanged = !badLi && !badCc && (li ?? '') === (saved?.lichess ?? '') && (cc ?? '') === (saved?.chesscom ?? '');
  const save = async () => {
    if (badLi || badCc || saving || (!hasDb && !li && !cc)) return;
    setSaving(true);
    try {
      await useApp.getState().saveSettings({ myGames: li || cc ? { ...(li ? { lichess: li } : {}), ...(cc ? { chesscom: cc } : {}) } : null });
      await useApp.getState().refreshLibrary();
      onClose();
      if (li || cc) sync.syncNow();
      else if (hasSaved) useApp.getState().toast(L('Ο συγχρονισμός Lichess / Chess.com απενεργοποιήθηκε.', 'Lichess / Chess.com sync disabled.'));
    } catch (e) { reportError(e); }
    finally { setSaving(false); }
  };
  return (
    <>
      <Dialog title={L('Λογαριασμοί Lichess / Chess.com', 'Lichess / Chess.com accounts')} onClose={onClose} width={440} footer={<>
        {hasDb && saved && unchanged && <button type="button" onClick={() => setHistoryOpen(true)}>{sync.status?.importingHistory ? `${L('Εισαγωγή…', 'Importing…')} ${fmtNum(sync.status.added)}` : L('Εισαγωγή ιστορικού…', 'Import history…')}</button>}
        <button type="button" onClick={onClose}>{L('Άκυρο', 'Cancel')}</button>
        <button type="button" className="primary" disabled={saving || badLi || badCc || (!hasDb && !li && !cc)} onClick={() => void save()}>{hasInput ? L('Αποθήκευση & Συγχρονισμός', 'Save & Sync') : L('Αποθήκευση', 'Save')}</button>
      </>}>
        <p className="muted small">{L('Άφησε ένα πεδίο κενό αν δεν χρησιμοποιείς την υπηρεσία. Αν αδειάσεις και τα δύο, ο συγχρονισμός σταματά.', 'Leave a field empty if you do not use that service. Clearing both disables synchronization.')}</p>
        <label className="mygames-field">Lichess<input className="input" value={lichess} onChange={(e) => { touched.current = true; setLichess(e.target.value); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} autoComplete="off" />{badLi && <span className="mygames-bad">{L('λάθος username', 'invalid username')}</span>}</label>
        <label className="mygames-field">Chess.com<input className="input" value={chesscom} onChange={(e) => { touched.current = true; setChesscom(e.target.value); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} autoComplete="off" />{badCc && <span className="mygames-bad">{L('λάθος username', 'invalid username')}</span>}</label>
        {!hasDb && <p className="muted small">{L('Με την αποθήκευση θα ξαναδημιουργηθεί η βάση «Οι παρτίδες μου» στη Βιβλιοθήκη.', 'Saving will restore the "My Games" database in the Library.')}</p>}
        {sync.status && (sync.status.at || sync.status.error) && (
          <p className="small mg-dialog-status">
            {sync.status.at && LT('Τελευταίος έλεγχος {time}: {added} νέες (σύνολο {total}).', 'Last check {time}: {added} new (total {total}).', { time: new Date(sync.status.at).toLocaleTimeString(language() === 'en' ? 'en-GB' : intlLocale(language()), { hour: '2-digit', minute: '2-digit' }), added: sync.status.added, total: sync.status.total })}
            {sync.status.error && <span className="mygames-bad"> {LT('Σφάλμα ({error}).', 'Error ({error}).', { error: sync.status.error })}</span>}
          </p>
        )}
      </Dialog>
      {historyOpen && <MyGamesHistoryDialog status={sync.status} onStart={sync.history} onStop={sync.stopHistory} onClose={() => setHistoryOpen(false)} />}
    </>
  );
}
