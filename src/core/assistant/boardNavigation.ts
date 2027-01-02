import { variationRoot, type Game, type GameNode } from '../game.ts';
import { nodeAt } from '../share.ts';
import type { AssistantUiAction, ChatBoardContext, ComparisonRequest } from './types.ts';

type Navigation = Extract<AssistantUiAction, { kind: 'navigate' }>;

export function isVariationTarget(target: string): target is 'mainline' | 'nextVariation' {
  return target === 'mainline' || target === 'nextVariation';
}

/** Never infer a different branch from the same half-move number. */
export function comparisonNode(game: Game, request: Pick<ComparisonRequest, 'ply' | 'movePath'>) {
  const { ply, movePath } = request;
  if (movePath === undefined) return game.mainline()[ply - 1];
  if (!Array.isArray(movePath) || movePath.length !== ply || movePath.some(move => typeof move !== 'string')) return;
  const node = nodeAt(game, movePath);
  return node.ply === ply ? node : undefined;
}

/** Match the selected branch even when two move orders reach the same position. */
export function selectedNode(game: Game, board: ChatBoardContext): GameNode | undefined {
  const matches = (node: GameNode) => node.fen === board.fen &&
    (board.ply === undefined || node.ply === board.ply) &&
    (!board.lastMoveSan || node.san === board.lastMoveSan);
  if (Array.isArray(board.movePath)) {
    const node = nodeAt(game, board.movePath);
    if (node.ply === board.movePath.length && matches(node)) return node;
  }
  const candidates = game.allNodes().filter(matches);
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** From inside a variation, use the nearest branch point, even several moves into the line. */
function nextVariation(current: GameNode): GameNode {
  let branch = current;
  while (branch.parent && branch.parent.children.length === 1) branch = branch.parent;
  if (branch === current || !branch.isMainline()) {
    const choices = branch.parent?.children;
    if (choices && choices.length > 1) return choices[choices.indexOf(branch) + 1] ?? current;
  }
  return current.children[1] ?? current;
}

/** Absolute ply numbers refer to the main line. Relative navigation follows the selected branch. */
export function navigationTarget(game: Game, current: GameNode, action: Navigation): GameNode {
  if (action.target === 'start') return game.root;
  if (action.target === 'mainline') return variationRoot(current)?.parent?.children[0] ?? current;
  if (action.target === 'nextVariation') return nextVariation(current);
  if (action.target === 'ply') {
    const line = [game.root, ...game.mainline()];
    const index = Math.max(0, Math.min(line.length - 1, action.ply ?? 0));
    return line[index] ?? current;
  }
  let node = current;
  const steps = action.target === 'end' ? Infinity : Math.max(1, action.steps ?? 1);
  for (let i = 0; i < steps; i++) {
    const next = action.target === 'back' ? node.parent : node.children[0];
    if (!next) break;
    node = next;
  }
  return node;
}
