import type {Game, GameNode} from '../src/core/game.ts';
import {validFenSyntax} from './fen-syntax.ts';

const pieceKeys = ['wp','wn','wb','wr','wq','wk','bp','bn','bb','br','bq','bk'];
const castlingMasks = {none:0, king:1, queen:2, both:3};

/** A filter FEN can describe a partial arrangement, so kings are optional. */
function expandBoard(board: string): string {
  return board.replaceAll('/', '').replace(/[1-8]/g, count => '.'.repeat(Number(count)));
}

export function compilePositionPredicate(input: unknown): (node: GameNode) => boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid position block');
  const block = input as Record<string, unknown>;
  if (block.type !== 'board' || !['exact','contains','excludes'].includes(String(block.mode)) ||
      typeof block.position !== 'string' || !Array.isArray(block.pieces)) throw new Error('Invalid position block');
  if (Object.keys(block).some(key => !['type','mode','position','pieces','sideToMove','moveNumber','epFile','castling','tag'].includes(key))) {
    throw new Error('Unsupported position block option');
  }
  if (block.tag !== undefined && block.tag !== 'explorer') throw new Error('Invalid position tag');
  const pieces = block.pieces as unknown[];
  if (!pieces.length || pieces.some(piece => typeof piece !== 'string' || !pieceKeys.includes(piece)) || new Set(pieces).size !== pieces.length) {
    throw new Error('Invalid position piece types');
  }
  if (!validFenSyntax(block.position)) throw new Error('Invalid position filter');
  const selected = new Set((pieces as string[]).map(piece => piece[0] === 'w' ? piece[1].toUpperCase() : piece[1]));
  const target = expandBoard(block.position.split(' ')[0]);
  const mode = block.mode;
  if (block.sideToMove !== undefined && block.sideToMove !== 'w' && block.sideToMove !== 'b') throw new Error('Invalid side to move');
  if (block.epFile !== undefined && (typeof block.epFile !== 'string' || !/^([a-h]|none)$/.test(block.epFile))) throw new Error('Invalid en-passant file');
  const range = block.moveNumber as {min?:number;max?:number}|undefined;
  if (range !== undefined && (!range || typeof range !== 'object' || Array.isArray(range) ||
      Object.entries(range).some(([key,value]) => !['min','max'].includes(key) || !Number.isSafeInteger(value) || (value as number)<1) ||
      (range.min !== undefined && range.max !== undefined && range.min > range.max))) throw new Error('Invalid move-number range');
  let castling: number|undefined;
  if (block.castling !== undefined) {
    const rights = block.castling as {white?:keyof typeof castlingMasks;black?:keyof typeof castlingMasks};
    if (!rights || typeof rights !== 'object' || Array.isArray(rights) || Object.keys(rights).length !== 2 ||
        !rights.white || !rights.black || !Object.hasOwn(castlingMasks,rights.white) || !Object.hasOwn(castlingMasks,rights.black)) throw new Error('Invalid castling filter');
    castling = castlingMasks[rights.white] | (castlingMasks[rights.black] << 2);
  }
  return node => {
    const [board,turn,,ep,,full] = node.fen.split(' ');
    if (block.sideToMove !== undefined && turn !== block.sideToMove) return false;
    if (block.epFile !== undefined && (ep === '-' ? 'none' : ep[0]) !== block.epFile) return false;
    const move = Number(full);
    if ((range?.min !== undefined && move < range.min) || (range?.max !== undefined && move > range.max)) return false;
    if (castling !== undefined && node.position().castling !== castling) return false;
    const actual = expandBoard(board);
    for (let square=0; square<64; square++) {
      const wanted = selected.has(target[square]) ? target[square] : '.';
      const found = selected.has(actual[square]) ? actual[square] : '.';
      if (mode === 'exact' && found !== wanted) return false;
      if (mode === 'contains' && wanted !== '.' && found !== wanted) return false;
      if (mode === 'excludes' && wanted !== '.' && found === wanted) return false;
    }
    return true;
  };
}

export function compilePositionBlock(input: unknown): (game: Game) => boolean {
  const matches = compilePositionPredicate(input);
  return game => game.allNodes().some(matches);
}
