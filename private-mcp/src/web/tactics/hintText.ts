import { L, LT } from '../i18n.ts';
import type { Hint } from './api.ts';

/** Κείμενο υπόδειξης με τη μορφή του κομματιού που δίνει η πηγή. */
export function hintPieceText(h: Hint): string {
  const article = h.piece.letter === 'P' ? 'Το' : h.piece.letter === 'Q' ? 'Η' : 'Ο';
  const piece = L(`${article} ${h.piece.el.toLowerCase()}`, `The ${h.piece.en.toLowerCase()}`);
  return LT('{piece} στο {square}', '{piece} on {square}', { piece, square: h.from });
}

export function hintDestinationText(square: string): string {
  return LT('Πηγαίνει στο {square}', 'It goes to {square}', { square });
}
