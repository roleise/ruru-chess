/** The sky of Night Flight: every owl flies up its own lane, from the treetops to the moon. */
import { useEffect, useState, type CSSProperties } from 'react';
import { L } from '../i18n.ts';
import { BotFace, feathersOf, type Mood } from '../play/faces.tsx';
import { FLIGHT, RACE_MAX_PUZZLES, RACE_MIN_PUZZLES, RACE_PRESETS, clampRaceCount } from '../../core/race.ts';
import './race.css';

export interface Flyer {
  id: string;
  name: string;
  /** which owl (portrait) */
  owl: string;
  /** from 0 (the treetops) to 1 (the moon) */
  at: number;
  /** solved puzzles shown directly on the sky picture (e.g. "4/12") */
  solved?: number;
  mood?: Mood;
  /** the user's own lane, with a star for every solved puzzle */
  you?: boolean;
  /** a flight of the past */
  ghost?: boolean;
  /** stopped after a mistake */
  resting?: boolean;
}

const WINGS = {
  left: 'M42 15C31 1 13-1 1 5c5 3 8 5 9 9-4 0-6 1-8 3 6 2 9 4 11 8-3 0-4 1-5 4 11 4 26 2 34-5Z',
  right: 'M1 15C12 1 30-1 42 5c-5 3-8 5-9 9 4 0 6 1 8 3-6 2-9 4-11 8 3 0 4 1 5 4-11 4-26 2-34-5Z',
};
const TREES = 'M0 60V34l9-13 8 12 7-9 9 14 10-20 11 19 8-10 9 13 10-17 9 15 7-11 11 16 9-22 11 21 8-12 8 13 10-18 10 18 7-10 9 13 10-20 11 20 8-12 9 13 9-17 10 16 8-10 9 12 9-15 9 14 9-12 10 16 9-10V60Z';
/** stars of the background: x, y (%), size (px) */
const STARS = [[6, 12, 2], [14, 34, 1.5], [21, 8, 1.5], [27, 52, 2], [33, 22, 1.5], [39, 68, 1.5], [44, 38, 2], [58, 16, 1.5], [63, 46, 1.5], [69, 28, 2], [74, 62, 1.5], [80, 10, 2], [86, 42, 1.5], [91, 24, 1.5], [95, 58, 2], [10, 66, 1.5], [52, 58, 1.5], [18, 22, 1.5], [88, 72, 1.5]];

function Owl({ f, flying }: { f: Flyer; flying: boolean }) {
  const color = feathersOf(f.owl);
  return (
    <span className={`flyer${flying && !f.resting && f.at < 1 ? ' is-flying' : ''}${f.resting ? ' is-resting' : ''}${f.ghost ? ' is-ghost' : ''}`}>
      {(['left', 'right'] as const).map((side) => (
        <svg key={side} className={`flyer-wing is-${side}`} viewBox="0 0 43 32" aria-hidden>
          <path d={WINGS[side]} fill={color} stroke="#1a1230" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      ))}
      <span className="flyer-face">
        <BotFace bot={{ id: f.owl }} mood={f.resting ? 'worried' : f.at >= 1 ? 'proud' : f.mood} />
      </span>
    </span>
  );
}

/** `message`: big text over the sky (the countdown). `total`: puzzles required to reach the moon. */
export function Sky({ flyers, flying, message, total = FLIGHT }: { flyers: Flyer[]; flying: boolean; message?: string; total?: number }) {
  const goalTotal = clampRaceCount(total);
  const stars = goalTotal <= 20 ? goalTotal : 12;
  const density = flyers.length >= 7 ? ' is-crowded' : flyers.length >= 5 ? ' is-medium' : '';
  return (
    <div className={`sky${density}`} style={{ '--lanes': flyers.length } as CSSProperties} role="group" aria-label={L('Η πτήση', 'The flight')}>
      {STARS.map(([x, y, r], i) => (
        <i key={i} className="sky-star" style={{ left: `${x}%`, top: `${y}%`, width: r, height: r, animationDelay: `${(i % 5) * 0.7}s` }} aria-hidden />
      ))}
      <svg className="sky-moon" viewBox="0 0 100 100" aria-hidden>
        <circle cx="50" cy="50" r="46" fill="#fbf0c4" />
        <g fill="#e6d59b">
          <circle cx="34" cy="36" r="8" />
          <circle cx="64" cy="30" r="5" />
          <circle cx="60" cy="62" r="11" />
          <circle cx="30" cy="66" r="5" />
          <circle cx="78" cy="50" r="4" />
        </g>
      </svg>
      <div className="sky-lanes">
        {flyers.map((f) => {
          const scoreText = f.solved !== undefined ? `${Math.min(goalTotal, f.solved)}/${goalTotal}` : null;
          const title = f.name ? (scoreText ? `${f.name}: ${scoreText}` : f.name) : undefined;
          return (
            <div key={f.id} className={`sky-lane${f.you ? ' is-you' : ''}`}>
              {f.you &&
                Array.from({ length: stars }, (_, i) => (
                  <svg key={i} className={`sky-goal${f.at >= (i + 1) / stars - 1e-6 ? ' is-on' : ''}`} style={{ bottom: `${((i + 1) / stars) * 100}%` }} viewBox="0 0 24 24" aria-hidden>
                    <path d="m12 2 3 6.6 7.1.8-5.3 4.8 1.5 7.1L12 17.7l-6.3 3.6 1.5-7.1L1.9 9.4 9 8.6Z" />
                  </svg>
                ))}
              <span className="sky-owl" style={{ bottom: `${f.at * 100}%` }} title={title}>
                <Owl f={f} flying={flying} />
                {(f.name || scoreText) && (
                  <span className="sky-tag">
                    {f.name && <span className="sky-name">{f.name}</span>}
                    {scoreText && <span className="sky-score tnum">{scoreText}</span>}
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>
      <svg className="sky-trees" viewBox="0 0 300 60" preserveAspectRatio="none" aria-hidden>
        <path d={TREES} />
      </svg>
      {message && (
        <div className="sky-count" aria-live="assertive">
          <span key={message}>{message}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Quick presets (5, 10, 12, 20), +/- steppers, and a free numeric input (3 to 50).
 * Keeps a separate local draft while typing/deleting so editing never jumps or triggers reloads;
 * commits cleanly on blur, Enter, preset/+/- click, or when Start / Create race reads `draftRef`.
 */
export function RaceCountPicker({
  count,
  onChange,
  onDraftChange,
  disabled = false,
}: {
  count: number;
  onChange: (n: number) => void;
  /** notifies parent of the live draft text so clicking Start / Create before blur still uses the typed number */
  onDraftChange?: (raw: string) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(count));
  useEffect(() => {
    setDraft(String(count));
    onDraftChange?.(String(count));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  const apply = (n: number) => {
    const next = clampRaceCount(n);
    const s = String(next);
    setDraft(s);
    onDraftChange?.(s);
    if (next !== count) onChange(next);
  };

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      const s = String(count);
      setDraft(s);
      onDraftChange?.(s);
      return;
    }
    apply(Number(trimmed));
  };

  const step = (delta: number) => {
    const base = draft.trim() && Number.isFinite(Number(draft)) ? Number(draft) : count;
    apply(base + delta);
  };

  return (
    <div className="race-count-bar" role="group" aria-label={L('Αριθμός ασκήσεων', 'Number of puzzles')}>
      <span className="faint small race-count-lbl">{L('Ασκήσεις:', 'Puzzles:')}</span>
      <div className="race-presets">
        {RACE_PRESETS.map((n) => (
          <button
            key={n}
            type="button"
            className={`race-preset-btn tnum${count === n && draft.trim() === String(n) ? ' on' : ''}`}
            aria-pressed={count === n && draft.trim() === String(n)}
            disabled={disabled}
            onClick={() => apply(n)}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="race-stepper">
        <button
          type="button"
          className="race-step-btn"
          disabled={disabled || count <= RACE_MIN_PUZZLES}
          aria-label="-1"
          onClick={() => step(-1)}
        >
          -
        </button>
        <input
          type="text"
          inputMode="numeric"
          className="input race-count-input tnum"
          disabled={disabled}
          value={draft}
          aria-label={L('Αριθμός ασκήσεων', 'Number of puzzles')}
          onChange={(e) => {
            const cleaned = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
            setDraft(cleaned);
            onDraftChange?.(cleaned);
          }}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              commit(draft);
              e.currentTarget.blur();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              step(1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              step(-1);
            }
          }}
        />
        <button
          type="button"
          className="race-step-btn"
          disabled={disabled || count >= RACE_MAX_PUZZLES}
          aria-label="+1"
          onClick={() => step(1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
