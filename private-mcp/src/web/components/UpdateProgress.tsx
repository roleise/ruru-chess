/** Πρόοδος ενημέρωσης, χωρίς καμία ενέργεια λήψης ή εγκατάστασης. */
import { L, fmtBytes } from '../i18n.ts';

export function UpdateProgress({ got, total }: { got: number; total: number }) {
  const received = Number.isFinite(got) ? Math.max(0, got) : 0;
  const known = Number.isFinite(total) && total > 0;
  const percent = known ? Math.max(0, Math.min(100, Math.round((received / total) * 100))) : null;
  const label = L('Λήψη ενημέρωσης', 'Downloading update');
  return (
    <span className="upd-prog" role="status" aria-live="polite">
      <span className="upd-prog-top">
        <span className="upd-prog-lbl">{label}</span>
        <span className="upd-prog-pct">{percent === null ? '…' : `${percent}% (${fmtBytes(received)} / ${fmtBytes(total)})`}</span>
      </span>
      <span className="upd-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
        <span className={`upd-bar-fill${percent === null ? ' indet' : ''}`} style={percent === null ? undefined : { width: `${percent}%` }} />
      </span>
    </span>
  );
}
