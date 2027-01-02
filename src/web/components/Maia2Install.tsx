/**
 * The "Human play" pack (Maia-2): with it the owls play the moves, and make the mistakes, of people of their rating.
 * In Settings → Engines, and under the owls only until it is there. Nowhere when it came with the app.
 */
import { Download, Trash2, X } from 'lucide-react';
import { L, Lv, fmtNum } from '../i18n.ts';
import { cancelMaia2, installMaia2, removeMaia2, useMaia2 } from '../play/maia2.ts';
import { reportError } from '../store.ts';
import { setUiLater } from '../tactics/store.ts';

/** The answer of the user is remembered: after a no it does not come by itself again (fetchMaia2). */
const run = (action: () => Promise<unknown>, noHumanPack: boolean) => {
  setUiLater({ noHumanPack });
  void action().catch(reportError);
};

export function Maia2Install({ compact = false }: { compact?: boolean }) {
  const s = useMaia2();
  if (!s || s.bundled || (compact && s.installed)) return null;
  const st = s.state;
  const busy = st?.status === 'downloading' || st?.status === 'installing';
  const btn = (kind: 'primary' | 'plain') => (compact ? `btn btn-sm ${kind === 'primary' ? 'btn-secondary' : 'btn-ghost'}` : kind === 'primary' ? 'primary' : '');
  return (
    <div className={`lc0-install${compact ? ' is-tx' : ''}`}>
      <div className="lc0-title">{L('Ανθρώπινο παίξιμο', 'Human play')}</div>
      {!(compact && busy) && (
        <p className="muted small">
          {L('Με αυτό το πακέτο οι κουκουβάγιες ως το 2450 παίζουν, και κάνουν λάθη, όπως οι άνθρωποι του επιπέδου τους.', 'With this pack the owls up to 2450 play, and make mistakes, like people of their level.')}
        </p>
      )}
      {!compact && <p className="faint small">{L('Το δίκτυο Maia-2 (github.com/CSSLab/maia2, MIT) τρέχει στον υπολογιστή σου, χωρίς σύνδεση.', 'The Maia-2 network (github.com/CSSLab/maia2, MIT) runs on your computer, offline.')}</p>}
      <div className="lc0-row">
        {busy ? (
          <>
            <span className="small tnum">
              {st?.status === 'installing' ? L('Εγκατάσταση…', 'Installing…') : Lv('Λήψη… {p}%', 'Downloading… {p}%', { p: st?.total ? Math.min(100, Math.round((st.got / st.total) * 100)) : 0 })}
            </span>
            <button type="button" className={btn('plain')} onClick={() => run(cancelMaia2, true)}>
              <X size={14} /> {L('Ακύρωση', 'Cancel')}
            </button>
          </>
        ) : s.installed ? (
          <>
            <span className="small">{L('Εγκατεστημένο', 'Installed')}</span>
            <button type="button" className={btn('plain')} onClick={() => window.confirm(L('Να αφαιρεθεί το πακέτο «Ανθρώπινο παίξιμο»;', 'Remove the “Human play” pack?')) && run(removeMaia2, true)}>
              <Trash2 size={14} /> {L('Αφαίρεση', 'Remove')}
            </button>
          </>
        ) : (
          <button type="button" className={btn('primary')} onClick={() => run(installMaia2, false)}>
            <Download size={14} /> {Lv('Λήψη ({mb} MB)', 'Download ({mb} MB)', { mb: fmtNum(Math.round(s.bytes / 1_000_000)) })}
          </button>
        )}
      </div>
      {st?.status === 'error' && <div className="error-text small">{st.error}</div>}
    </div>
  );
}
