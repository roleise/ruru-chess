/**
 * Short (~15 s) voice calibration: asks the user to say 8 pawn moves (a4 to h4) so the local speech
 * model adjusts its 8 per-file letter offsets to the user's voice. No audio is saved anywhere.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, Mic, SkipForward } from 'lucide-react';
import { PhraseListener } from '../../core/assistant/phraseListener.ts';
import { CALIBRATION_STEPS } from '../../core/assistant/speechMove.ts';
import type { Heard } from '../../core/assistant/spokenMove.ts';
import type { MoveEarsStatus } from '../../core/assistant/types.ts';
import { bytesToBase64, encodePcm16kWav } from '../../core/assistant/wav.ts';
import { api, isAbortError } from '../api.ts';
import { openMoveMic, type MoveMic } from '../assistant/moveMic.ts';
import { Dialog } from '../components/ui.tsx';
import { L, Lv } from '../i18n.ts';
import { playSound, tellSounds } from '../sounds.ts';

export function VoiceCalibrationDialog({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<'loading' | 'listen' | 'done' | 'error'>('loading');
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const stepRef = useRef(0);
  stepRef.current = step;
  const levelRef = useRef<HTMLSpanElement>(null);
  const hush = useRef(() => {});
  const learned = useRef(0);

  const next = () => {
    setNote('');
    if (stepRef.current + 1 < CALIBRATION_STEPS.length) return setStep(stepRef.current + 1);
    hush.current();
    if (!learned.current) return onClose(); // (every letter skipped)
    setPhase('done');
    onDone();
  };

  useEffect(() => {
    let alive = true;
    let mic: MoveMic | null = null;
    let listener: PhraseListener<{ heard: Heard; at: number }> | null = null;
    hush.current = () => {
      tellSounds(null);
      listener?.reset();
      mic?.close();
      mic = null;
    };

    const start = async () => {
      try {
        const status = await api.get<MoveEarsStatus>('/api/assistant/moves');
        if (!alive) return;
        if (!status.ready) {
          setErr(L('Λείπει το μοντέλο φωνής: πάτησε το μικρόφωνο', 'The speech model is missing: press the microphone'));
          setPhase('error');
          return;
        }
        await api.post('/api/assistant/moves/open');
        if (!alive) return;
        mic = await openMoveMic(
          (block) => {
            listener?.push(block);
            const lvl = Math.min(1, (listener?.level ?? 0) * 10);
            if (levelRef.current) levelRef.current.style.width = `${Math.round(lvl * 100)}%`;
          },
          () => {
            if (!alive) return;
            setErr(L('Το μικρόφωνο αποσυνδέθηκε', 'The microphone was disconnected'));
            setPhase('error');
          },
        );
        if (!alive) return mic.close();
        const { rate } = mic;
        listener = new PhraseListener(rate, {
          recognize: async (sound, signal) => {
            const at = stepRef.current;
            const cur = CALIBRATION_STEPS[at];
            const wav = bytesToBase64(encodePcm16kWav([sound], rate));
            const heard = await api.post<Heard>('/api/assistant/moves/hear', { wav, fen: cur.fen }, { signal });
            return { heard, at };
          },
          unfinished: () => false,
          done: ({ heard, at }) => {
            if (!alive || at !== stepRef.current) return;
            const cur = CALIBRATION_STEPS[at];
            // only the letter may be heard wrong: another move is not what we asked for
            const said = heard.said.length ? heard.said : heard.maybe;
            const [best] = said;
            if (best?.kind !== 'move' || best.san.length !== cur.san.length || best.san[1] !== cur.san[1]) {
              setNote(L('Δεν ακούστηκε καθαρά. Πες το ξανά.', 'Not clear enough. Say it again.'));
              return;
            }
            void api.post('/api/assistant/moves/learn', { heard: said, uci: cur.uci }).catch(() => {});
            learned.current++;
            playSound('notify');
            next();
          },
          failed: (e) => {
            if (!alive || isAbortError(e)) return;
            setErr((e as Error).message);
            setPhase('error');
          },
        });
        // the "well done" of one letter is not the next one
        tellSounds((ms) => listener?.ignore(ms + 250));
        setPhase('listen');
      } catch (e) {
        if (!alive) return;
        setErr((e as Error).message);
        setPhase('error');
      }
    };
    void start();
    return () => {
      alive = false;
      hush.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cur = CALIBRATION_STEPS[Math.min(step, CALIBRATION_STEPS.length - 1)];
  return (
    <Dialog
      title={L('Ρύθμιση φωνής (15″)', 'Voice calibration (15s)')}
      onClose={onClose}
      width={440}
      footer={
        <>
          {phase === 'listen' && (
            <button type="button" onClick={next}>
              <SkipForward size={14} aria-hidden /> {L('Παράλειψη', 'Skip')}
            </button>
          )}
          <button type="button" className={phase === 'done' ? 'primary' : undefined} onClick={onClose}>
            {phase === 'done' ? L('Τέλος', 'Done') : L('Κλείσιμο', 'Close')}
          </button>
        </>
      }
    >
      <div className="voice-cal">
        {phase === 'loading' && <p className="muted">{L('Ανοίγει το τοπικό μοντέλο φωνής…', 'Opening the local speech model…')}</p>}
        {phase === 'error' && <p className="voice-cal-err">{err}</p>}
        {phase === 'listen' && (
          <>
            <p className="muted small" style={{ margin: 0 }}>
              {L(
                'Πες στα αγγλικά κάθε κίνηση που φαίνεται παρακάτω. Δεν αποθηκεύεται ήχος: κρατιούνται μόνο οκτώ αριθμοί για τα γράμματα a έως h.',
                'Say each move shown below in English. No audio is saved: only eight numbers for the letters a to h are kept.',
              )}
            </p>
            <div className="voice-cal-step">
              <span className="faint small tnum">
                {step + 1} / {CALIBRATION_STEPS.length}
              </span>
              <div className="voice-cal-say">{cur.san}</div>
              <span className="faint small">{Lv('ή «{nato}»', 'or "{nato}"', { nato: cur.nato })}</span>
            </div>
            <div className="voice-cal-meter" aria-hidden>
              <Mic size={14} />
              <div className="voice-cal-bar">
                <span ref={levelRef} />
              </div>
            </div>
            <div className="voice-cal-dots" aria-hidden>
              {CALIBRATION_STEPS.map((s, i) => (
                <span key={s.file} className={`voice-cal-dot${i < step ? ' is-done' : i === step ? ' is-now' : ''}`}>
                  {s.file}
                </span>
              ))}
            </div>
            {note && <p className="faint small" style={{ margin: 0 }}>{note}</p>}
          </>
        )}
        {phase === 'done' && (
          <div className="voice-cal-done">
            <Check size={24} aria-hidden />
            <b>{L('Η φωνή σου ρυθμίστηκε.', 'Your voice is calibrated.')}</b>
            <p className="muted small" style={{ margin: 0 }}>
              {L('Μπορείς να σβήσεις τα δεδομένα οποτεδήποτε από το «Ξέχνα τη φωνή μου».', 'You can clear this any time with "Forget my voice".')}
            </p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
