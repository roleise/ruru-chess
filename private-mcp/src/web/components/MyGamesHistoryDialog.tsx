import { useState } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { L } from '../i18n.ts';
import type { MyGamesStatus } from '../mygamesSync.ts';
import { Dialog } from './ui.tsx';

type HistoryPreset = '1' | '3' | '6' | '12' | 'custom' | 'all';

/** Dialog for selecting how far back to import past Lichess / Chess.com games, with live progress and Stop. */
export function MyGamesHistoryDialog({
  status,
  onStart,
  onStop,
  onClose,
}: {
  status: MyGamesStatus | null;
  onStart: (months: number | null) => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const [preset, setPreset] = useState<HistoryPreset>('3');
  const [customMonths, setCustomMonths] = useState('2');
  const busy = Boolean(status?.running);

  const clampMonths = (raw: string): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1 ? Math.min(60, Math.max(1, Math.round(n))) : 1;
  };

  const selectedMonths: number | null = preset === 'all' ? null : preset === 'custom' ? clampMonths(customMonths) : Number(preset);

  const presets: Array<{ id: HistoryPreset; label: string }> = [
    { id: '1', label: L('1 μήνας', '1 month') },
    { id: '3', label: L('3 μήνες', '3 months') },
    { id: '6', label: L('6 μήνες', '6 months') },
    { id: '12', label: L('1 χρόνος', '1 year') },
    { id: 'custom', label: L('Προσαρμοσμένο', 'Custom') },
    { id: 'all', label: L('Όλες οι παρτίδες', 'All games') },
  ];

  return (
    <Dialog
      title={L('Εισαγωγή παλιών παρτίδων', 'Import past games')}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button type="button" onClick={onClose}>
            {L('Κλείσιμο', 'Close')}
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              if (preset === 'custom') setCustomMonths(String(clampMonths(customMonths)));
              onStart(selectedMonths);
            }}
          >
            {L('Έναρξη εισαγωγής', 'Start import')}
          </button>
        </>
      }
    >
      <div className="mg-dialog-form">
        <div className="mg-range-grid" role="group" aria-label={L('Εισαγωγή παλιών παρτίδων', 'Import past games')}>
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`mg-range-btn${preset === p.id ? ' on' : ''}`}
              aria-pressed={preset === p.id}
              disabled={busy}
              onClick={() => setPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>

        {preset === 'custom' && (
          <label className="mg-custom-row">
            <span>{L('Προσαρμοσμένο', 'Custom')}:</span>
            <input
              type="number"
              className="input"
              min={1}
              max={60}
              value={customMonths}
              disabled={busy}
              aria-label={L('μήνες', 'months')}
              onChange={(e) => setCustomMonths(e.target.value)}
              onBlur={() => setCustomMonths(String(clampMonths(customMonths)))}
            />
            <span>{L('μήνες', 'months')}</span>
          </label>
        )}

        <p className="muted small">
          {L(
            'Οι παρτίδες με αναγνωρισμένο σύνδεσμο που υπάρχουν ήδη στη βάση παραλείπονται.',
            'Games already in the database are skipped when their game link is available.',
          )}
        </p>

        {busy && (
          <div className="mg-history-progress">
            <span className="tnum">
              <RefreshCw size={14} className="mg-spin" aria-hidden /> {L('Εισαγωγή…', 'Importing…')} {status?.added ?? 0}
            </span>
            <button type="button" className="small-btn" onClick={onStop}>
              <Square size={12} aria-hidden />
              <span>{L('Διακοπή', 'Stop')}</span>
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
