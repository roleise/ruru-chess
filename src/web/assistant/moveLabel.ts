import { WHITE } from '../../core/chess.ts';
import type { GameNode } from '../../core/game.ts';
import { language } from '../i18n.ts';

export function notation(san: string) {
  if (language() !== 'de') return san;
  const pieces: Record<string, string> = { Q: 'D', R: 'T', B: 'L', N: 'S' };
  return san.replace(/[QRBN]/g, piece => pieces[piece]);
}

export function moveLabel(node: GameNode) {
  const pos = node.parent!.position();
  return pos.fullmove + (pos.turn === WHITE ? '.' : '…') + notation(node.san);
}
