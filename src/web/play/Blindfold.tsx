/** Blindfold chess: what a game with an owl and a game with a friend have in common. */
import type { ReactNode } from 'react';
import { Eye, EyeOff, Volume2, VolumeX } from 'lucide-react';
import { Segmented } from '../components/ui/Segmented.tsx';
import { L } from '../i18n.ts';
import type { BlindfoldMode } from './session.ts';

export const blindfoldLabel = (): string => L('Στα τυφλά (Blindfold)', 'Blindfold');

export function BlindfoldChoice({ value, onChange, kb }: { value: BlindfoldMode; onChange: (mode: BlindfoldMode) => void; kb?: boolean }) {
  return (
    <Segmented<BlindfoldMode>
      kb={kb}
      label={blindfoldLabel()}
      value={value}
      onChange={onChange}
      options={[
        { value: 'off', label: L('Όχι', 'Off') },
        { value: 'board', label: L('Άδεια σκακιέρα', 'No pieces') },
        { value: 'full', label: L('Χωρίς σκακιέρα', 'No board') },
      ]}
    />
  );
}

export function PeekButton({ peeking = false, onClick }: { peeking?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="btn btn-secondary btn-sm" onClick={onClick}>
      {peeking ? <EyeOff className="ic ic-sm" aria-hidden /> : <Eye className="ic ic-sm" aria-hidden />}
      {peeking ? L('Κρύψε ξανά τη σκακιέρα', 'Hide board again') : L('Ματιά στη σκακιέρα', 'Peek at the board')}
    </button>
  );
}

/** Whether the moves of the opponent are said, and the last move once more. */
export function SpeakMoves({ on, onToggle, onRepeat }: { on: boolean; onToggle: () => void; onRepeat: (() => void) | null }) {
  return (
    <div className="play-speech-row">
      <button type="button" className={`btn btn-sm ${on ? 'btn-secondary' : 'btn-ghost'}`} aria-pressed={on} onClick={onToggle} title={L('Εκφώνηση κίνησης αντιπάλου', 'Speak opponent’s move')}>
        {on ? <Volume2 className="ic ic-sm" aria-hidden /> : <VolumeX className="ic ic-sm" aria-hidden />}
        {L('Εκφώνηση κινήσεων', 'Speak moves')}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!onRepeat} onClick={onRepeat ?? undefined} title={L('Εκφώνηση τελευταίας κίνησης', 'Speak last move')}>
        <Volume2 className="ic ic-sm" aria-hidden />
        {L('Επανάληψη τελευταίας κίνησης', 'Repeat last move')}
      </button>
    </div>
  );
}

/** "No board": what stands in its place. `onHear`: says the last move again. `children`: the microphone and the peek. */
export function BlindStage({ ply, san, input, onHear, children }: { ply: number; san: string; input: ReactNode; onHear?: () => void; children: ReactNode }) {
  return (
    <div className="blind-stage" role="region" aria-label={L('Παρτίδα στα τυφλά', 'Blindfold game')}>
      <span className="blind-stage-badge">{L('Στα τυφλά (χωρίς σκακιέρα)', 'Blindfold (no board)')}</span>
      <div className="blind-stage-last tnum">{ply ? `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '…'} ${san}` : L('Αρχική θέση', 'Starting position')}</div>
      {ply > 0 && onHear && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onHear}>
          <Volume2 className="ic ic-sm" aria-hidden />
          {L('Άκουσε ξανά', 'Hear again')}
        </button>
      )}
      <div className="blind-stage-input">{input}</div>
      <div className="blind-stage-tools">{children}</div>
    </div>
  );
}
