import {BLACK, WHITE, parseSquare, pieceColor, pieceType} from '../src/core/chess.ts';
import type {Game, GameNode} from '../src/core/game.ts';
import type {Position} from '../src/core/chess.ts';

const letters = ['p', 'n', 'b', 'r', 'q', 'k'];

function counts(value: unknown): ReadonlyMap<number, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid attack counts');
  return new Map(Object.entries(value).map(([piece, count]) => {
    const type = letters.indexOf(piece) + 1;
    if (!type || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 64) {
      throw new Error('Invalid attack count');
    }
    return [type, count];
  }));
}

export function compileAttackPredicate(input: unknown): (node: GameNode) => boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid attack block');
  const block = input as Record<string, unknown>;
  if (block.type !== 'attacks' || Object.keys(block).some(k => !['type', 'attacks'].includes(k))) {
    throw new Error('Invalid attack block');
  }
  const attacks = block.attacks as Record<string, unknown>;
  if (!attacks || typeof attacks !== 'object' || Array.isArray(attacks) ||
      Object.keys(attacks).some(k => !['targetPiece', 'targetColor', 'square', 'attackedBy', 'defendedBy', 'exact'].includes(k))) {
    throw new Error('Unsupported attack filter');
  }
  if (typeof attacks.targetPiece !== 'string' || !letters.includes(attacks.targetPiece) ||
      (attacks.targetColor !== 'w' && attacks.targetColor !== 'b') ||
      typeof attacks.square !== 'string' || !/^[a-h][1-8]$/.test(attacks.square) ||
      typeof attacks.exact !== 'boolean') {
    throw new Error('Invalid attack target');
  }
  const targetType = letters.indexOf(attacks.targetPiece) + 1;
  const targetColor = attacks.targetColor === 'w' ? WHITE : BLACK;
  const targetSquare = parseSquare(attacks.square);
  const attackers = counts(attacks.attackedBy);
  const defenders = counts(attacks.defendedBy);
  const exact = attacks.exact;
  function matches(position: Position): boolean {
    const target = position.board[targetSquare];
    if (!target || pieceType(target) !== targetType || pieceColor(target) !== targetColor) return false;
    const attackCounts = Array<number>(7).fill(0);
    const defenseCounts = Array<number>(7).fill(0);
    for (let square = 0; square < 128; square++) {
      if (square & 0x88) { square += 7; continue; }
      const piece = position.board[square];
      if (!piece || square === targetSquare || !position.pieceAttacks(square, targetSquare)) continue;
      const tally = pieceColor(piece) === targetColor ? defenseCounts : attackCounts;
      tally[pieceType(piece)]++;
    }
    function matchesCounts(required: ReadonlyMap<number, number>, actual: number[]): boolean {
      return exact
        ? actual.slice(1).every((count, index) => count === (required.get(index + 1) ?? 0))
        : [...required].every(([type, count]) => actual[type] >= count);
    }
    return matchesCounts(attackers, attackCounts) && matchesCounts(defenders, defenseCounts);
  }
  return node => matches(node.position());
}

export function compileAttackBlock(input: unknown): (game: Game) => boolean {
  const matches = compileAttackPredicate(input);
  return game => game.allNodes().some(matches);
}
