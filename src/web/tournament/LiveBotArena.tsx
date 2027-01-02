/**
 * Live Bot Broadcast Arena for Private Tournaments (connected to persistent `useLiveBotStore`).
 * Leaving this screen ("Back to tournament") keeps all bot games running live in the background;
 * re-opening it (or clicking any live board) jumps straight to the exact live move without restarting!
 */
import { useState } from 'react';
import { Activity, ArrowLeft, Bot, Check, Grid2x2, Maximize2, Pause, Play, Square, X } from 'lucide-react';
import { makeMoveCode, parseSquare } from '../../core/chess.ts';
import { Board } from '../components/Board.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { L } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';
import { useBoardSettings } from '../tactics/common.tsx';
import { useLiveBotStore, type LiveBoardView, type LiveSpeedMode } from './liveBotStore.ts';

function uciToCode(u: string | undefined): number | undefined {
  if (!u || u.length < 4) return undefined;
  const from = parseSquare(u, 0);
  const to = parseSquare(u, 2);
  return from >= 0 && to >= 0 ? makeMoveCode(from, to) : undefined;
}

function fmtEval(cp: number | null): string {
  if (cp === null) return '';
  if (Math.abs(cp) >= 9000) return cp > 0 ? '+M' : '-M';
  const v = cp / 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
}

export function LiveBotArena({
  tournamentId,
  tournamentName,
  initialFocusKey,
  onClose,
}: {
  tournamentId: string;
  tournamentName: string;
  initialFocusKey?: string | null;
  onClose: () => void;
}) {
  const bs = useBoardSettings();
  const session = useLiveBotStore((st) => st.sessions[tournamentId]);
  const setSpeed = useLiveBotStore((st) => st.setSpeed);
  const togglePause = useLiveBotStore((st) => st.togglePause);
  const clearError = useLiveBotStore((st) => st.clearError);
  const stopSession = useLiveBotStore((st) => st.stopSession);

  const views = session?.views ?? [];
  const speed = session?.speed ?? 'live';
  const paused = session?.paused ?? false;
  const error = session?.error ?? '';

  const [focusKey, setFocusKey] = useState<string | null>(initialFocusKey ?? (views.length === 1 ? views[0]?.spec.key ?? null : null));

  const doneCount = views.filter((v) => v.result !== null).length;
  const allDone = views.length > 0 && doneCount === views.length;
  const focused = focusKey ? views.find((v) => v.spec.key === focusKey) ?? null : null;

  const openAnalyse = (v: LiveBoardView) => {
    if (!v.pgn) return;
    useApp.getState().openTab({
      id: newTabId('game'),
      kind: 'game',
      title: `${v.spec.white.name} - ${v.spec.black.name}`,
      pgn: v.pgn,
    });
  };

  return (
    <div className="kb-page tour-page wide tour-arena">
      <header className="tour-head tight">
        <div className="tour-arena-left">
          <button type="button" className="kb-btn" onClick={onClose}>
            <ArrowLeft size={15} aria-hidden />
            {L('Πίσω στο τουρνουά', 'Back to tournament')}
          </button>
          <div>
            <h1 className="kb-title tour-arena-title">
              {!allDone && session?.running && <span className="live-badge">LIVE</span>}
              {tournamentName}
            </h1>
            <div className="tour-muted small">
              {allDone
                ? L('Όλες οι παρτίδες των bots ολοκληρώθηκαν και αποθηκεύτηκαν.', 'All bot games finished and were saved.')
                : `${L('Ολοκληρωμένες παρτίδες:', 'Completed games:')} ${doneCount}/${views.length}`}
            </div>
          </div>
        </div>
        <div className="tour-hact">
          <Segmented<LiveSpeedMode>
            kb
            label={L('Ταχύτητα', 'Speed')}
            value={speed}
            onChange={(next) => setSpeed(tournamentId, next)}
            options={[
              { value: 'live', label: L('Live 1x', 'Live 1x') },
              { value: 'fast', label: L('Γρήγορα', 'Fast') },
              { value: 'instant', label: L('Άμεσα', 'Instant') },
            ]}
          />
          {!allDone && session?.running && (
            <>
              <button type="button" className="kb-btn" onClick={() => togglePause(tournamentId)}>
                {paused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
                {paused ? L('Συνέχεια', 'Resume') : L('Παύση', 'Pause')}
              </button>
              <button
                type="button"
                className="kb-btn"
                title={L('Διακοπή παρτίδων bots', 'Stop bot games')}
                onClick={() => {
                  stopSession(tournamentId);
                  onClose();
                }}
              >
                <Square size={13} aria-hidden />
                {L('Διακοπή', 'Stop')}
              </button>
            </>
          )}
          {views.length > 1 && focused && (
            <button type="button" className="kb-btn" onClick={() => setFocusKey(null)}>
              <Grid2x2 size={14} aria-hidden />
              {L('Όλες οι σκακιέρες', 'All boards')}
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="kb-callout danger" role="alert">
          <span>{error}</span>
          <button type="button" className="kb-btn icon sm" onClick={() => clearError(tournamentId)}>
            <X size={14} aria-hidden />
          </button>
        </div>
      )}

      {focused ? (
        <div className="tour-arena-focus">
          <div className="tour-arena-boardcol">
            <div className="tour-arena-pbar">
              <span>
                <Bot size={14} className="tour-bot-ic" aria-hidden />
                <b>{focused.spec.black.name}</b>
                {focused.spec.black.rating ? <span className="tour-muted small">{` (${focused.spec.black.rating})`}</span> : null}
              </span>
              {focused.result ? (
                <span className="kb-pill ok">{focused.result === '1/2' ? '½-½' : focused.result}</span>
              ) : (
                <span className="tour-muted small">{fmtEval(focused.scoreCp)}</span>
              )}
            </div>
            <div className="tour-arena-bigboard">
              <Board
                fen={focused.fen}
                orientation="white"
                movable="none"
                lastMove={uciToCode(focused.lastMove)}
                theme={bs.theme}
                pieceSet={bs.pieceSet}
                coordinates={bs.coordinates}
                animationMs={speed === 'instant' ? 0 : 140}
              />
            </div>
            <div className="tour-arena-pbar">
              <span>
                <Bot size={14} className="tour-bot-ic" aria-hidden />
                <b>{focused.spec.white.name}</b>
                {focused.spec.white.rating ? <span className="tour-muted small">{` (${focused.spec.white.rating})`}</span> : null}
              </span>
              <span className="tour-muted small">{`${L('Κίνηση', 'Move')} ${Math.max(1, Math.ceil(focused.sans.length / 2))}`}</span>
            </div>
          </div>
          <aside className="kb-card tour-arena-side">
            <div className="kb-card-h">
              <h2>{`${L('Σκακιέρα', 'Board')} ${focused.spec.boardNo}`}</h2>
              {focused.pgn && (
                <button type="button" className="kb-btn sm primary" onClick={() => openAnalyse(focused)}>
                  <Activity size={13} aria-hidden />
                  {L('Ανάλυση', 'Analyse')}
                </button>
              )}
            </div>
            <div className="tour-arena-moves">
              {focused.sans.length === 0 ? (
                <span className="tour-muted small">{L('Έναρξη παρτίδας…', 'Starting game…')}</span>
              ) : (
                Array.from({ length: Math.ceil(focused.sans.length / 2) }, (_, i) => (
                  <div key={i} className="tour-arena-mrow">
                    <span className="tour-muted">{`${i + 1}.`}</span>
                    <span>{focused.sans[i * 2] ?? ''}</span>
                    <span>{focused.sans[i * 2 + 1] ?? ''}</span>
                  </div>
                ))
              )}
            </div>
            {views.length > 1 && (
              <div className="tour-arena-switch">
                {views.map((v) => (
                  <button
                    key={v.spec.key}
                    type="button"
                    className={`kb-btn sm${v.spec.key === focused.spec.key ? ' primary' : ''}`}
                    onClick={() => setFocusKey(v.spec.key)}
                  >
                    {`#${v.spec.boardNo} ${v.spec.white.name.split(' ')[0]} - ${v.spec.black.name.split(' ')[0]}`}
                    {v.result ? ` (${v.result})` : ''}
                  </button>
                ))}
              </div>
            )}
          </aside>
        </div>
      ) : (
        <div className="tour-arena-grid">
          {views.map((v) => (
            <div key={v.spec.key} className="kb-card tour-arena-card">
              <div className="tour-arena-cardhead">
                <span className="tour-arena-pname" title={v.spec.black.name}>
                  <span className="tour-muted small">{`#${v.spec.boardNo}`}</span>
                  <Bot size={13} className="tour-bot-ic" aria-hidden />
                  <b>{v.spec.black.name}</b>
                </span>
                {v.result ? (
                  <span className="kb-pill ok">
                    {v.saved && <Check size={11} aria-hidden />}
                    {v.result === '1/2' ? '½-½' : v.result}
                  </span>
                ) : (
                  <span className="tour-muted small">{fmtEval(v.scoreCp) || 'LIVE'}</span>
                )}
              </div>
              <button
                type="button"
                className="tour-arena-minibtn"
                title={L('Μεγέθυνση σκακιέρας', 'Expand board')}
                onClick={() => setFocusKey(v.spec.key)}
              >
                <Board
                  fen={v.fen}
                  orientation="white"
                  movable="none"
                  lastMove={uciToCode(v.lastMove)}
                  theme={bs.theme}
                  pieceSet={bs.pieceSet}
                  coordinates={false}
                  animationMs={speed === 'instant' ? 0 : 120}
                  frame={false}
                />
              </button>
              <div className="tour-arena-cardfoot">
                <span className="tour-arena-pname" title={v.spec.white.name}>
                  <Bot size={13} className="tour-bot-ic" aria-hidden />
                  <b>{v.spec.white.name}</b>
                </span>
                <div className="tour-arena-cardact">
                  <button
                    type="button"
                    className="kb-btn ghost icon sm"
                    title={L('Μεγέθυνση σκακιέρας', 'Expand board')}
                    onClick={() => setFocusKey(v.spec.key)}
                  >
                    <Maximize2 size={13} aria-hidden />
                  </button>
                  {v.pgn && (
                    <button
                      type="button"
                      className="kb-btn ghost icon sm"
                      title={L('Ανάλυση', 'Analyse')}
                      onClick={() => openAnalyse(v)}
                    >
                      <Activity size={13} aria-hidden />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
