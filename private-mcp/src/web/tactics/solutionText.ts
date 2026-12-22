import { L, LT } from '../i18n.ts';

type Color = 'white' | 'black';
const side = (color: Color, form: 'heading' | 'article' | 'bare') => color === 'white'
  ? L(form === 'heading' ? 'Τα λευκά' : form === 'article' ? 'τα λευκά' : 'λευκά', 'White')
  : L(form === 'heading' ? 'Τα μαύρα' : form === 'article' ? 'τα μαύρα' : 'μαύρα', 'Black');

/** Κείμενα καθοδήγησης στη βασική γραμμή και στις υποβαριάντες. */
export function variationTitle(index: number, total: number): string {
  return LT('Υποβαριάντα {index} από {total} της λύσης', 'Sub-variation {index} of {total} of the solution', { index, total });
}
export function variationPrompt(color: Color, move: string, intro: boolean): string {
  return intro
    ? LT('Σωστά! Πίσω στη λύση: τι γίνεται αν {side} παίξουν {move};', 'Correct! Back to the solution: what if {side} plays {move}?', { side: side(color, 'article'), move })
    : LT('{side} έπαιξαν {move} αντί για την κύρια γραμμή. Βρες τη συνέχεια.', '{side} played {move} instead of the main line. Find the continuation.', { side: side(color, 'heading'), move });
}
export function turnPrompt(opponent: Color, player: Color, intro: boolean, lastMove: string | null | undefined): string {
  if (intro) return LT('{side} παίζουν…', '{side} is moving…', { side: side(opponent, 'heading') });
  if (lastMove) return LT('{side} μόλις έπαιξαν {move}.', '{side} just played {move}.', { side: side(opponent, 'heading'), move: lastMove });
  return LT('Παίζουν {side}.', '{side} to move.', { side: side(player, 'bare') });
}

export function variationCompletion(total: number): string {
  return total === 1
    ? L('Μαζί με την υποβαριάντα της λύσης.', 'Together with the sub-variation of the solution.')
    : LT('Μαζί με τις {total} υποβαριάντες της λύσης.', 'Together with the {total} sub-variations of the solution.', { total });
}
