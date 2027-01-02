import type { PlanReplies, PlanSelection, TrainingCard } from '../../core/assistant/types.ts';
import type { Game } from '../../core/game.ts';
import { Position } from '../../core/chess.ts';
import { comparisonNode } from '../../core/assistant/boardNavigation.ts';
import { localized } from './verifiedGame.ts';

function selectedReplies(data: PlanReplies, selection: PlanSelection[]) {
  if (!Array.isArray(selection) || !selection.length || selection.length > 6) throw Error('Select positions first.');
  const marked = new Set(selection.map(item => item?.branch + '/' + item?.uci));
  // The order of the saved variations follows the ranking, even when the
  // checkboxes were selected in the opposite order.
  const chosen = data.branches.flatMap((branch, index) => branch.moves
    .filter(reply => marked.has(index + '/' + reply.uci))
    .map(reply => ({ branch, reply })));
  if (chosen.length !== selection.length) throw Error('Invalid candidate for this position.');
  return chosen;
}

export type PlanExercise = Pick<TrainingCard, 'fen' | 'side' | 'title' | 'label'> & {
  plan: NonNullable<TrainingCard['plan']> & { reference: string[] };
};

/** The exercise starts one ply after the prediction, with the original
 * player's side to move. Only the server keeps the expected continuation. */
export function planExercises(game: Game, ply: number, data: PlanReplies, selection: PlanSelection[], movePath?: string[]): PlanExercise[] {
  const start = comparisonNode(game, { ply, movePath })?.parent;
  if (!start || start.fen !== data.initial) throw Error('The position has changed.');
  const title = game.headers.White + ' – ' + game.headers.Black;
  const first = start.position();
  const prefix = first.fullmove + (first.turn === 0 ? '.' : '…');
  const rating = first.turn === 0 ? data.profile.blackRating : data.profile.whiteRating;
  return selectedReplies(data, selection).map(({ branch, reply }) => {
    const pos = Position.fromFen(branch.fen);
    const move = pos.parseUci(reply.uci);
    if (!move || pos.san(move) !== reply.san || reply.score.pv[0] !== reply.san) throw Error('Board mismatch.');
    const label = prefix + branch.san + ' · ' + pos.fullmove + (pos.turn === 0 ? '.' : '…') + reply.san;
    pos.makeMove(move);
    if (pos.status() !== 'ongoing' || reply.score.pv.length < 2) throw Error('The selected reply ends the game.');
    return { title, label, fen: pos.fen(), side: pos.turn === 0 ? 'Weiß' : 'Schwarz',
      plan: { label, rating, probability: reply.probability, reference: reply.score.pv.slice(1) } };
  });
}

/** Reuse shared moves and append new variations after the existing ones. */
export function annotatePlan(game: Game, ply: number, data: PlanReplies, selection: PlanSelection[], language: string, movePath?: string[]) {
  const start = comparisonNode(game, { ply, movePath })?.parent;
  if (!start || start.fen !== data.initial) throw Error('The position has changed.');
  const { profile } = data;
  const rating = start.position().turn === 0 ? profile.blackRating : profile.whiteRating;
  const perspective = localized(language, 'Weiß', 'White', 'Λευκά');
  const depth = localized(language, 'Tiefe', 'depth', 'βάθος');
  const control = profile.timeControl === 'Classical' ? localized(language, 'Klassisch', 'Classical', 'Κλασικό') : profile.timeControl;
  const decimal = (n: number) => language === 'en' ? n.toFixed(2) : n.toFixed(2).replace('.', ',');
  const copy = game.clone();
  const parent = comparisonNode(copy, { ply, movePath })!.parent!;
  for (const { branch, reply } of selectedReplies(data, selection)) {
    if (reply.score.pv[0] !== reply.san) throw Error('Board mismatch.');
    const move = parent.position().parseSan(branch.san);
    if (!move) throw Error('Board mismatch.');
    let node = copy.addMove(parent, move);
    if (node.fen !== branch.fen) throw Error('Board mismatch.');
    for (const [i, san] of reply.score.pv.entries()) {
      const pos = node.position();
      const next = pos.parseSan(san);
      if (!next || pos.san(next) !== san || (!i && pos.moveToUci(next) !== reply.uci)) throw Error('Board mismatch.');
      node = copy.addMove(node, next);
      if (i) continue;
      const { score } = reply;
      const evaluation = score.type === 'mate' ? (score.value < 0 ? '−' : '+') + 'M' + Math.abs(score.value)
        : (score.value > 0 ? '+' : '') + decimal(score.value / 100);
      const note = 'Toby ' + rating + ' Elo (' + profile.source + ' · ' + control + ') · ' +
        decimal(reply.probability * 100) + ' % · Stockfish ' + evaluation + ' (' + perspective + ' · ' + depth + ' ' + score.depth + ')';
      if (!node.comment.includes(note)) node.comment = [node.comment, note].filter(Boolean).join(' ');
    }
  }
  return copy;
}
