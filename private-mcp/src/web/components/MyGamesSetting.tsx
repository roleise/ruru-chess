/**
 * Ρύθμιση «Οι παρτίδες μου»: οι παρτίδες του χρήστη από Lichess / Chess.com μπαίνουν μόνες τους στη βάση
 * «Οι παρτίδες μου» (ο server ελέγχει κάθε 10′, βλ. src/server/mygames.ts). null = κλειστή.
 */
import { useEffect, useState } from 'react';
import { History, RefreshCw, Square } from 'lucide-react';
import { intlLocale } from '../../core/lang.ts';
import { cleanSiteUser } from '../../core/social.ts';
import { L, LT, fmtNum, language } from '../i18n.ts';
import { MYGAMES_SETTING_ID, syncLabel, useMyGamesSync } from '../mygamesSync.ts';
import { useSocial } from '../social/social.ts';
import { useApp } from '../store.ts';
import { loadLichess, useLichess } from '../watch/account.ts';
import { MyGamesHistoryDialog } from './MyGamesHistoryDialog.tsx';

export type MyGames = { lichess?: string; chesscom?: string } | null;

export function MyGamesSetting({ value, saved, onChange }: { value: MyGames | undefined; saved: MyGames | undefined; onChange: (v: MyGames) => void }) {
  const myAcc = useSocial((s) => s.myAcc);
  const lichess = useLichess((s) => (s.connected ? s.username : null));
  const hasDb = useApp((s) => s.library.some((d) => d.kind === 'mygames'));
  const { status, busy, left, sync, history, stopHistory } = useMyGamesSync();
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => {
    loadLichess();
  }, []);

  const v = value ?? null;
  const bad = (u?: string) => Boolean(u?.trim()) && !cleanSiteUser(u);
  const field = (k: 'lichess' | 'chesscom', label: string) => (
    <label className="mygames-field">
      <span>{label}</span>
      <input className="input" value={v?.[k] ?? ''} placeholder="username" onChange={(e) => onChange({ ...v, [k]: e.target.value })} />
      {bad(v?.[k]) && <span className="mygames-bad">{L('λάθος username', 'invalid username')}</span>}
    </label>
  );
  const time = (t: number) => new Date(t).toLocaleTimeString(language() === 'en' ? 'en-GB' : intlLocale(language()), { hour: '2-digit', minute: '2-digit' });

  return (
    <>
      {/* σε όλο το πλάτος: οι Ρυθμίσεις βάζουν τα κουτάκια ανά δύο (form-grid) */}
      <label className="check wide" id={MYGAMES_SETTING_ID}>
        <input
          type="checkbox"
          checked={v !== null}
          onChange={(e) => {
            const li = myAcc?.lichess ?? (lichess && lichess !== '?' ? lichess : '');
            onChange(e.target.checked ? { lichess: li, chesscom: myAcc?.chesscom ?? '' } : null);
          }}
        />
        {L('Οι παρτίδες μου από Lichess και Chess.com αυτόματα στη βάση «Οι παρτίδες μου»', 'My games from Lichess and Chess.com automatically in the “My games” database')}
      </label>
      {v !== null && (
        <div className="mygames-set">
          {field('lichess', 'Lichess')}
          {field('chesscom', 'Chess.com')}
          {!hasDb && <p className="faint small">{L('Με την αποθήκευση θα ξαναδημιουργηθεί η βάση «Οι παρτίδες μου» στη Βιβλιοθήκη.', 'Saving will restore the "My Games" database in the Library.')}</p>}
          <p className="faint small">
            {L(
              'Ελέγχει κάθε 10 λεπτά όσο τρέχει το Ruru· με το κουμπί «Συγχρονισμός» (και στη βάση) έως μία φορά το λεπτό. Την πρώτη φορά φέρνει όσες έπαιξες τις τελευταίες 24 ώρες, μετά μόνο τις καινούργιες. Μόνο κλασικό σκάκι (όχι Chess960 ή παραλλαγές).',
              'Checks every 10 minutes while Ruru runs; with the “Sync” button (also in the database) up to once a minute. The first time it brings the games of the last 24 hours, then only new ones. Standard chess only (no Chess960 or variants).',
            )}
          </p>
          {hasDb && status?.on && JSON.stringify(saved ?? null) === JSON.stringify(v) && (
            <p className="small mygames-status">
              {status.at
                ? LT('Τελευταίος έλεγχος {time}: {added} νέες (σύνολο {total}).', 'Last check {time}: {added} new (total {total}).', { time: time(status.at), added: status.added, total: status.total })
                : L('Ο πρώτος έλεγχος γίνεται σε λίγα δευτερόλεπτα.', 'The first check runs in a few seconds.')}
              {status.error && <span className="mygames-bad"> {LT('Σφάλμα ({error}): θα ξαναδοκιμάσει.', 'Error ({error}): will retry.', { error: status.error })}</span>}{' '}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy || left > 0}
                onClick={sync}
                title={left > 0 ? L('Έως μία φορά το λεπτό (όρια του Lichess / Chess.com)', 'Up to once a minute (Lichess / Chess.com limits)') : undefined}
              >
                <RefreshCw className={`ic ic-sm${busy ? ' spin' : ''}`} aria-hidden />
                {syncLabel(left)}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHistoryOpen(true)}>
                <History className="ic ic-sm" aria-hidden /> {status.importingHistory ? `${L('Εισαγωγή…', 'Importing…')} ${fmtNum(status.added)}` : L('Εισαγωγή ιστορικού…', 'Import history…')}
              </button>
              {status.importingHistory && <button type="button" className="btn btn-ghost btn-sm" onClick={stopHistory}><Square className="ic ic-sm" aria-hidden /> {L('Διακοπή', 'Stop')}</button>}
            </p>
          )}
        </div>
      )}
      {historyOpen && <MyGamesHistoryDialog status={status} onStart={history} onStop={stopHistory} onClose={() => setHistoryOpen(false)} />}
    </>
  );
}
