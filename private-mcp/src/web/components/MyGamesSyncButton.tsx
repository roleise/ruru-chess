/** Κουμπί «Συγχρονισμός Lichess / Chess.com» της βάσης «Οι παρτίδες μου» (γραμμή εργαλείων της βάσης, κάρτα στη Βιβλιοθήκη). */
import { Link2, RefreshCw } from 'lucide-react';
import { L, LT } from '../i18n.ts';
import { useApp } from '../store.ts';
import { openMyGamesSettings, syncLabel, useMyGamesSync } from '../mygamesSync.ts';

export function MyGamesSyncButton({ className, short = false, onConfigure }: { className?: string; short?: boolean; onConfigure?: () => void }) {
  const { status, busy, left, sync } = useMyGamesSync();
  const myGames = useApp((s) => s.settings?.myGames);
  const unconfigured = status ? !status.on : !(myGames?.lichess || myGames?.chesscom);
  const showConnect = unconfigured && Boolean(onConfigure);
  const title = unconfigured
    ? onConfigure
      ? L('Σύνδεσε τον λογαριασμό σου στο Lichess ή Chess.com', 'Connect your Lichess or Chess.com account')
      : L('Ρύθμισε τα username σου (Ρυθμίσεις → «Οι παρτίδες μου»)', 'Set your usernames (Settings → “My games”)')
    : left > 0
      ? LT('Ξανά σε {seconds}″ (έως μία φορά το λεπτό, για τα όρια του Lichess / Chess.com)', 'Again in {seconds}s (up to once a minute, for Lichess / Chess.com limits)', { seconds: left })
      : L('Φέρε τώρα τις νέες παρτίδες σου από Lichess και Chess.com', 'Fetch your new games from Lichess and Chess.com now');
  return (
    <button
      type="button"
      className={`mg-sync${className ? ` ${className}` : ''}`}
      disabled={!showConnect && (busy || left > 0)}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        if (unconfigured) {
          if (onConfigure) onConfigure();
          else openMyGamesSettings();
        } else sync();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {showConnect ? <Link2 size={15} aria-hidden /> : <RefreshCw size={15} className={busy ? 'mg-spin' : undefined} aria-hidden />}
      <span className={!unconfigured && left > 0 ? 'mg-left' : undefined}>{showConnect ? L('Σύνδεση λογαριασμών', 'Connect accounts') : syncLabel(unconfigured ? 0 : left, short)}</span>
    </button>
  );
}
