/**
 * Λήψη του Lc0 με τη Leela (αντίπαλος που παίζει για νίκη και στις ισόπαλες θέσεις) και τη Maia 1100–1900 (παίζει
 * σαν άνθρωπος): από τις επίσημες σελίδες, με έλεγχο κάθε αρχείου. Χρησιμοποιείται στις Ρυθμίσεις → Μηχανές και,
 * πιο σύντομα, στο «Παίξε με bots» και στο «Παίξε τη θέση».
 */
import { Download, RefreshCw, Trash2, X } from 'lucide-react';
import { LT, L, fmtNum } from '../i18n.ts';
import { cancelLc0, installLc0, refreshLc0, removeLc0, useLc0 } from '../play/lc0.ts';

const MB = (b: number) => fmtNum(Math.round(b / 1_000_000));

export function Lc0Install({ variant = 'settings', compact = false }: { variant?: 'settings' | 'tx'; compact?: boolean }) {
  const s = useLc0();
  if (!s) return null;
  const st = s.state;
  const busy = st?.status === 'downloading' || st?.status === 'installing';
  const installed = Boolean(s.leela) && s.maia.length > 0;
  const btn = (kind: 'primary' | 'plain') => (variant === 'tx' ? `btn btn-sm ${kind === 'primary' ? 'btn-primary' : 'btn-ghost'}` : kind === 'primary' ? 'primary' : '');
  const pct = st && st.total ? Math.min(100, Math.round((st.got / st.total) * 100)) : 0;
  const stepText =
    st?.step === 'lc0'
      ? L('το Lc0', 'Lc0')
      : st?.step === 'leela'
        ? L('το δίκτυο της Leela', 'the Leela network')
        : st?.step === 'maia'
          ? L('τα βάρη της Maia', 'the Maia weights')
          : L('έλεγχος', 'checking');
  // Linux / macOS χωρίς lc0: οδηγία εγκατάστασης αντί για λήψη (το Lc0 του GitHub είναι μόνο για Windows)
  const missingHint =
    s.os === 'darwin'
      ? L('Σε macOS το Lc0 εγκαθίσταται από το Homebrew: τρέξε «brew install lc0» στο Τερματικό και πάτα «Έλεγχος ξανά».', 'On macOS, Lc0 comes from Homebrew: run “brew install lc0” in Terminal, then press “Check again”.')
      : L(
          'Σε Linux χρειάζεται το lc0 του συστήματος: εγκατέστησέ το από τη διανομή σου ή από τον κώδικα (github.com/LeelaChessZero/lc0) και πάτα «Έλεγχος ξανά».',
          'On Linux, Lc0 must be installed on the system: get it from your distribution or build it from source (github.com/LeelaChessZero/lc0), then press “Check again”.',
        );

  if (installed && compact) return null;
  return (
    <div className={`lc0-install${variant === 'tx' ? ' is-tx' : ''}`}>
      {!compact && (
        <>
          <div className="lc0-title">{L('Leela και Maia (Lc0)', 'Leela and Maia (Lc0)')}</div>
          <p className="muted small">
            {L(
              'Η Leela είναι νευρωνικό δίκτυο που παίζει με σχέδιο και δεν συμβιβάζεται με το 0,00: ψάχνει νίκη και στις ισόπαλες θέσεις. Η Maia παίζει σαν άνθρωπος 1100–1900, με τις ίδιες ιδέες και τα ίδια λάθη.',
              'Leela is a neural network that plays with a plan and is not content with 0.00: it looks for a win even in drawn positions. Maia plays like a 1100–1900 human, with the same ideas and the same mistakes.',
            )}
          </p>
          {s.mode === 'download' && (
            <p className="faint small">
              {LT("Κατεβαίνουν από τις επίσημες σελίδες, με έλεγχο κάθε αρχείου: Lc0 {version} για CPU (github.com/LeelaChessZero, GPL-3.0), το δίκτυο {net} (storage.lczero.org) και τα βάρη Maia (github.com/CSSLab, GPL-3.0). Περίπου {size} MB.", "Downloaded from the official pages, with every file checked: Lc0 {version} for CPU (github.com/LeelaChessZero, GPL-3.0), the {net} network (storage.lczero.org) and the Maia weights (github.com/CSSLab, GPL-3.0). About {size} MB.", { version: s.version, net: s.net, size: MB(s.bytes) })}
            </p>
          )}
          {s.mode === 'system' && (
            <p className="faint small">
              {LT("Χρησιμοποιείται το lc0 του συστήματος ({path}). Κατεβαίνουν από τις επίσημες σελίδες, με έλεγχο κάθε αρχείου, μόνο το δίκτυο {net} (storage.lczero.org) και τα βάρη Maia (github.com/CSSLab, GPL-3.0). Περίπου {size} MB.", "Uses the system lc0 ({path}). Only the {net} network (storage.lczero.org) and the Maia weights (github.com/CSSLab, GPL-3.0) are downloaded from the official pages, with every file checked. About {size} MB.", { path: s.system ?? 'lc0', net: s.net, size: MB(s.bytes) })}
            </p>
          )}
        </>
      )}
      <div className="lc0-row">
        {installed ? (
          <>
            <span className="small">{LT("Εγκατεστημένα: Leela και Maia {levels}", "Installed: Leela and Maia {levels}", { levels: s.maia.map((m) => m.elo).join(', ') })}</span>
            {!compact && (
              <button type="button" className={btn('plain')} disabled={busy} onClick={() => window.confirm(L('Να αφαιρεθούν η Leela και η Maia;', 'Remove Leela and Maia?')) && removeLc0()}>
                <Trash2 size={14} /> {L('Αφαίρεση', 'Remove')}
              </button>
            )}
          </>
        ) : busy ? (
          <>
            <span className="small tnum">{st?.status === 'installing' ? LT("Εγκατάσταση: {step}…", "Installing: {step}…", { step: stepText }) : LT("Λήψη: {step}… {percent}%", "Downloading {step}… {percent}%", { step: stepText, percent: pct })}</span>
            <button type="button" className={btn('plain')} onClick={cancelLc0}>
              <X size={14} /> {L('Ακύρωση', 'Cancel')}
            </button>
          </>
        ) : s.mode === 'missing' ? (
          <>
            <span className="small">{missingHint}</span>
            <button type="button" className={btn('plain')} onClick={refreshLc0}>
              <RefreshCw size={14} /> {L('Έλεγχος ξανά', 'Check again')}
            </button>
          </>
        ) : (
          <button type="button" className={btn('primary')} onClick={installLc0}>
            <Download size={14} /> {LT("Λήψη Leela και Maia (~{size} MB)", "Download Leela and Maia (~{size} MB)", { size: MB(s.bytes) })}
          </button>
        )}
      </div>
      {st?.status === 'error' && <div className="error-text small">{st.error}</div>}
      {st?.status === 'cancelled' && <div className="muted small">{L('Η λήψη ακυρώθηκε· θα συνεχίσει από εκεί που σταμάτησε.', 'Download cancelled; it will resume where it stopped.')}</div>}
    </div>
  );
}
