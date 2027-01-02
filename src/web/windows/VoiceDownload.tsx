/**
 * The one download that spoken moves need: the speech model (server: assistant/voiceModel.ts) and, if it is missing, the
 * Scan Pack, which has the program that runs it. Closing the dialog does not stop it.
 */
import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import type { ModelDownload, MoveEarsStatus } from '../../core/assistant/types.ts';
import { api, onServerEvent } from '../api.ts';
import type { PackInfo, PackState } from '../books/ScanPack.tsx';
import { Dialog, Progress } from '../components/ui.tsx';
import { L, Lv, fmtBytes } from '../i18n.ts';

type VoiceInfo = MoveEarsStatus & { download: ModelDownload | null };

export function VoiceDownload({ onClose, onReady }: { onClose: () => void; onReady: () => void }) {
  const [voice, setVoice] = useState<VoiceInfo | null>(null);
  const [pack, setPack] = useState<PackInfo | null>(null);
  const [failed, setFailed] = useState('');

  const load = useCallback(async () => {
    try {
      const [v, p] = await Promise.all([api.get<VoiceInfo>('/api/assistant/moves'), api.get<PackInfo>('/api/book/scanpack')]);
      if (v.ready) return onReady();
      setVoice(v);
      setPack(p);
    } catch (e) {
      setFailed((e as Error).message);
    }
  }, [onReady]);
  useEffect(() => {
    void load();
    const offs = [
      onServerEvent('voiceModel', (d: ModelDownload) => setVoice((v) => v && { ...v, download: d })),
      onServerEvent('scanPack', (s: PackState | null) => setPack((p) => p && { ...p, state: s })),
    ];
    return () => offs.forEach((off) => off());
  }, [load]);

  const parts = [
    voice?.missingRuntime &&
      pack && {
        bytes: pack.bytes,
        state: pack.state,
        start: async () => {
          const state = await api.post<PackState>('/api/book/scanpack/install');
          setPack({ ...pack, state });
          return state;
        },
      },
    voice?.missingModelBytes && {
      bytes: voice.missingModelBytes,
      state: voice.download,
      start: async () => {
        const download = await api.post<ModelDownload>('/api/assistant/moves/install');
        setVoice({ ...voice, download });
        return download;
      },
    },
  ].filter((p) => !!p);
  const total = parts.reduce((sum, p) => sum + p.bytes, 0);
  const got = parts.reduce((sum, p) => sum + (p.state?.status === 'downloading' ? p.state.got : p.state && p.state.status !== 'error' ? p.bytes : 0), 0);
  const busy = parts.some((p) => p.state?.status === 'downloading' || p.state?.status === 'installing');
  const error = failed || parts.find((p) => p.state?.status === 'error')?.state?.error;

  // both here: is it all that was missing?
  const done = parts.length > 0 && parts.every((p) => p.state?.status === 'done');
  useEffect(() => {
    if (done) void load();
  }, [done, load]);

  const start = async () => {
    setFailed('');
    try {
      // (one that cannot be installed here says so at once: no reason to download the other)
      for (const p of parts) if (p.state?.status !== 'done' && (await p.start()).status === 'error') return;
    } catch (e) {
      setFailed((e as Error).message);
    }
  };

  const unsupported = Boolean(voice?.missingRuntime && pack && !pack.supported);
  return (
    <Dialog
      title={L('Κινήσεις με τη φωνή', 'Spoken moves')}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button onClick={onClose}>{busy || unsupported ? L('Κλείσιμο', 'Close') : L('Όχι τώρα', 'Not now')}</button>
          {!unsupported && (
            <button className="primary" disabled={!parts.length || busy} onClick={() => void start()}>
              <Download size={15} aria-hidden /> {Lv('Λήψη ({size})', 'Download ({size})', { size: fmtBytes(total) })}
            </button>
          )}
        </>
      }
    >
      <div>
        {L(
          'Λες την κίνηση στα αγγλικά, για παράδειγμα «knight f3», και παίζεται στη σκακιέρα. Η αναγνώριση γίνεται σε αυτόν τον υπολογιστή: ο ήχος δεν αποθηκεύεται και δεν φεύγει από εδώ.',
          'Say a move in English, for example "knight f3", and it is played on the board. It is recognized on this computer: the sound is not stored and does not leave it.',
        )}
      </div>
      {unsupported ? (
        <div role="alert">{Lv('Δεν διατίθεται για αυτόν τον υπολογιστή ({target}).', 'Not available for this computer ({target}).', { target: pack?.target ?? '' })}</div>
      ) : (
        <div>
          {L('Χρειάζεται μία λήψη, μόνο την πρώτη φορά.', 'It needs one download, only the first time.')}
          {voice?.missingRuntime && <> {L('Μαζί κατεβαίνει το Πακέτο σκαναρισμένων βιβλίων, που έχει το πρόγραμμα για το μοντέλο.', 'It includes the Scan Pack, which has the program that runs the model.')}</>}
        </div>
      )}
      {busy && (
        <div>
          <Progress value={got / total} label={got < total ? Lv('Λήψη: {percent}%', 'Downloading: {percent}%', { percent: Math.floor((got / total) * 100) }) : L('Εγκατάσταση και έλεγχος…', 'Installing and checking…')} />
        </div>
      )}
      {error && !busy && (
        <p className="error-text" role="alert">
          {error}{' '}
          {pack?.state?.vcRedist && pack.vcRedistUrl && (
            <a href={pack.vcRedistUrl} target="_blank" rel="noreferrer">
              {L('Σελίδα της Microsoft', 'Microsoft page')}
            </a>
          )}
        </p>
      )}
    </Dialog>
  );
}
