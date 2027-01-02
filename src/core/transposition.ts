import type { Game, GameNode } from './game.ts';

function key(node: GameNode): string {
  return node.fen.split(' ').slice(0, 4).join(' ');
}

/** Build the change on a copy so a rejected transposition leaves the board untouched. */
export function promoteTransposition(game: Game, original: GameNode) {
  if (original.isMainline()) throw new Error('Choose a move in a variation.');
  const copy = game.clone();
  let selected = copy.root;
  for (const move of game.pathTo(original)) {
    selected = selected.children[move.parent!.children.indexOf(move)];
  }
  const main = copy.mainline();
  const ancestors = new Set(copy.pathTo(selected));
  const candidates = main.filter(n => !ancestors.has(n) && key(n) === key(selected));
  const samePly = candidates.find(n => n.ply === selected.ply);
  const old = samePly ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (!old) throw new Error('No unique transposition to the main line.');
  if (copy.pathTo(old).includes(selected)) throw new Error('Invalid transposition.');
  const continuation = old.children;
  const existing = new Set(selected.children.map(n => n.move));
  if (continuation.some(n => existing.has(n.move))) throw new Error('The two continuations overlap. Resolve the duplicate move first.');
  old.children = [];
  selected.children = [...continuation, ...selected.children];
  const pending = continuation.map(node => ({ parent: selected, node }));
  while (pending.length) {
    const { parent, node } = pending.pop()!;
    const position = parent.position();
    if (!position.legalMoves().includes(node.move)) throw new Error('Illegal continuation.');
    node.parent = parent;
    node.ply = parent.ply + 1;
    node.san = position.san(node.move);
    position.makeMove(node.move);
    node.fen = position.fen();
    for (const child of node.children) pending.push({ parent: node, node: child });
  }
  copy.makeMainline(selected);
  return { game: copy, selected };
}
