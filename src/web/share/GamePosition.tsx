/**
 * «From a game», for a question of Wise Owl: pick the game (from a database or a PGN file) and go to the position.
 * The others see nothing of it before the question starts.
 */
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { nextMove } from '../../core/quiz.ts';
import { Board } from '../components/Board.tsx';
import { SetupDialog } from '../components/GameDialogs.tsx';
import { Notation, type NotationStyle } from '../components/Notation.tsx';
import { Dialog } from '../components/ui.tsx';
import { GameController, useController, useMoveSounds } from '../gameModel.ts';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { ownsKey } from '../tactics/common.tsx';
import { DbPicker, FilePicker, rowText } from './GamePicker.tsx';
import type { PickPosition, QuizPosition } from './QuizAsk.tsx';
import './share.css';

/** The two ways to another position for a question: set it up, or take it from a game. */
export function usePickPosition(): PickPosition {
  const [game, setGame] = useState<GameController | null>(null);
  return (from, at, done) =>
    from === 'setup' ? (
      <SetupDialog initialFen={at} onClose={() => done(null)} onDone={(x) => done({ fen: x })} />
    ) : (
      <GamePositionDialog game={game} onGame={setGame} onClose={() => done(null)} onDone={done} />
    );
}

function GamePositionDialog({
  game,
  onGame,
  onClose,
  onDone,
}: {
  /** the game of the last question, where it was left: the next question may come from it too */
  game: GameController | null;
  onGame: (game: GameController | null) => void;
  onClose: () => void;
  onDone: (p: QuizPosition) => void;
}) {
  const toast = useApp((s) => s.toast);
  const load = (pgn: string) => {
    const { ctrl, error } = GameController.fromPgn(pgn);
    if (error) toast(error, 'error');
    if (!error || ctrl.game.root.children.length) onGame(ctrl);
  };
  return (
    <Dialog
      title={L('Θέση από παρτίδα', 'Position from a game')}
      onClose={onClose}
      width={860}
      footer={
        <>
          {game && (
            <button type="button" className="gpos-other" onClick={() => onGame(null)}>
              <ChevronLeft size={14} aria-hidden /> {L('Άλλη παρτίδα', 'Another game')}
            </button>
          )}
          <button type="button" onClick={onClose}>
            {L('Άκυρο', 'Cancel')}
          </button>
          {game && (
            <button type="button" className="primary" onClick={() => onDone({ fen: game.node.fen, next: nextMove(game.node) })}>
              {L('Πάρε αυτή τη θέση', 'Use this position')}
            </button>
          )}
        </>
      }
    >
      {game ? (
        <GameMoves ctrl={game} />
      ) : (
        <>
          <FilePicker onPick={load} />
          <DbPicker onPick={load} />
        </>
      )}
    </Dialog>
  );
}

function GameMoves({ ctrl }: { ctrl: GameController }) {
  useController(ctrl);
  useMoveSounds(ctrl);
  const style = ((useApp((s) => s.settings?.ui) as Record<string, unknown> | undefined)?.notation as NotationStyle | undefined) ?? 'figurine';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ownsKey(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'ArrowRight') ctrl.forward();
      else if (e.key === 'ArrowLeft') ctrl.back();
      else if (e.key === 'Home') ctrl.toStart();
      else if (e.key === 'End') ctrl.toEnd();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ctrl]);
  const { node, game } = ctrl;
  const { White, Black, Event } = game.headers;
  return (
    <div className="gpos">
      <div className="gpos-board">
        <Board fen={node.fen} orientation="white" movable="none" lastMove={node.isRoot ? undefined : node.move} animationMs={120} frame={false} />
        <div className="gpos-nav">
          <button type="button" className="icon-btn" disabled={node.isRoot} title={L('Αρχή (Home)', 'Start (Home)')} aria-label={L('Αρχή (Home)', 'Start (Home)')} onClick={() => ctrl.toStart()}>
            <ChevronsLeft size={18} aria-hidden />
          </button>
          <button type="button" className="icon-btn" disabled={node.isRoot} title={L('Πίσω (←)', 'Back (←)')} aria-label={L('Πίσω (←)', 'Back (←)')} onClick={() => ctrl.back()}>
            <ChevronLeft size={18} aria-hidden />
          </button>
          <button type="button" className="icon-btn" disabled={!node.children.length} title={L('Επόμενο (→)', 'Next (→)')} aria-label={L('Επόμενο (→)', 'Next (→)')} onClick={() => ctrl.forward()}>
            <ChevronRight size={18} aria-hidden />
          </button>
          <button type="button" className="icon-btn" disabled={!node.children.length} title={L('Τέλος (End)', 'End (End)')} aria-label={L('Τέλος (End)', 'End (End)')} onClick={() => ctrl.toEnd()}>
            <ChevronsRight size={18} aria-hidden />
          </button>
        </div>
      </div>
      <div className="gpos-moves">
        <b className="ellipsis">{rowText(White ?? '', Black ?? '')}</b>
        {Event && Event !== '?' && <span className="faint small ellipsis">{Event}</span>}
        <div className="gpos-list">
          <Notation ctrl={ctrl} style={style} />
        </div>
        <p className="faint small">
          {L(
            'Πήγαινε στη θέση που θα δουν όλοι. Η επόμενη κίνηση της παρτίδας μπαίνει ως σωστή απάντηση, εκτός αν έχει σημάδι λάθους (?).',
            'Go to the position that everyone will see. The next move of the game becomes the right answer, unless it is marked as a mistake (?).',
          )}
        </p>
      </div>
    </div>
  );
}
