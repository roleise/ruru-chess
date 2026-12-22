import type {Game, GameNode} from '../src/core/game.ts';

const validOptions = new Set(['sameBishops', 'oppositeBishops', 'oneWing', 'bothWings']);

export function compileMaterialPredicate(input: unknown): (node: GameNode) => boolean {
  const block = input as Record<string, unknown>;
  if (!block || block.type !== 'material' || Object.keys(block).some(k => !['type', 'counts', 'options'].includes(k))) {
    throw new Error('Invalid material block');
  }
  if (!block.counts || typeof block.counts !== 'object' || Array.isArray(block.counts)) throw new Error('Invalid material counts');
  if (!Array.isArray(block.options) || block.options.some(option => !validOptions.has(option))) throw new Error('Unsupported material option');
  const options = new Set<string>(block.options);
  const ranges = Object.entries(block.counts).map(([piece, values]) => {
    if (!/^[wb][pnbrq]$/.test(piece) || !Array.isArray(values) || values.length > 2 ||
        values.some(n => !Number.isSafeInteger(n) || n < 0) || (values.length === 2 && values[0] > values[1])) {
      throw new Error('Invalid material range');
    }
    const symbol = piece[0] === 'w' ? piece[1].toUpperCase() : piece[1];
    return {symbol, min: values[0] ?? 0, max: values[1] ?? values[0] ?? Infinity};
  });
  return node => {
    const counts: Record<string, number> = {};
    const bishops: Record<string, number[]> = {B: [], b: []};
    const wings = new Set<number>();
    let rank = 0, file = 0;
    for (const symbol of node.fen.split(' ', 1)[0]) {
      if (symbol === '/') { rank++; file = 0; continue; }
      if (symbol >= '1' && symbol <= '8') { file += Number(symbol); continue; }
      counts[symbol] = (counts[symbol] ?? 0) + 1;
      if (symbol === 'B' || symbol === 'b') bishops[symbol].push((file + rank) % 2);
      if (symbol === 'P' || symbol === 'p') wings.add(file < 4 ? 0 : 1);
      file++;
    }
    if (!ranges.every(({symbol, min, max}) => (counts[symbol] ?? 0) >= min && (counts[symbol] ?? 0) <= max)) return false;
    if (options.has('oneWing') && wings.size !== 1 || options.has('bothWings') && wings.size !== 2) return false;
    if (options.has('sameBishops') || options.has('oppositeBishops')) {
      if (bishops.B.length !== 1 || bishops.b.length !== 1) return false;
      const same = bishops.B[0] === bishops.b[0];
      if (options.has('sameBishops') && !same || options.has('oppositeBishops') && same) return false;
    }
    return true;
  };
}

export function compileMaterialBlock(input: unknown): (game: Game) => boolean {
  const matches = compileMaterialPredicate(input);
  return game => game.allNodes().some(matches);
}
