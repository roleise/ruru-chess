/** "Sync Lichess / Chess.com" for the "My Games" database: a button in the database toolbar, a plain icon on its Library card. */
import { Link2, RefreshCw } from 'lucide-react';
import { L } from '../i18n.ts';
import { syncLabel, useMyGamesSync } from '../mygamesSync.ts';
import { useApp } from '../store.ts';

export function MyGamesSyncButton({ icon = false, onConfigure }: { icon?: boolean; onConfigure: () => void }) {
  const { status, busy, syncNow } = useMyGamesSync();
  const myGames = useApp((s) => s.settings?.myGames);
  const connected = status ? status.on : Boolean(myGames?.lichess || myGames?.chesscom);
  const label = connected ? syncLabel() : L('Σύνδεση Lichess / Chess.com', 'Connect Lichess / Chess.com');
  const title = connected
    ? L('Φέρε τώρα τις νέες παρτίδες σου από Lichess και Chess.com', 'Fetch your new games from Lichess and Chess.com now')
    : L('Σύνδεσε τον λογαριασμό σου στο Lichess ή Chess.com', 'Connect your Lichess or Chess.com account');
  const Icon = connected ? RefreshCw : Link2;
  return (
    <button type="button" className={icon ? 'icon-btn mg-sync' : 'mg-sync mg-sync-prominent'} title={title} aria-label={label} aria-busy={busy} onClick={connected ? syncNow : onConfigure}>
      <Icon size={15} className={busy ? 'mg-spin' : undefined} aria-hidden />
      {!icon && <span>{label}</span>}
    </button>
  );
}
