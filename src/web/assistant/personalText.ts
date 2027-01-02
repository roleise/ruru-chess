import type { TrainingEntry } from '../../core/assistant/types.ts';
import { language } from '../i18n.ts';

const words: Record<string, [string, string]> = {
  'Mattchance': ['Mating opportunity', 'Ευκαιρία για ματ'],
  'Figurengewinn': ['Winning a piece', 'Κέρδος κομματιού'],
  'Bauerngewinn': ['Winning a pawn', 'Κέρδος πιονιού'],
  'Springergabel': ['Knight fork', 'Πιρούνι ίππου'],
  'Mattchance ohne vollständigen Nachweis': ['Mating line incomplete', 'Ελλιπής συνέχεια ματ'],
  'Matt in einem Zug zugelassen': ['Allowed mate in one', 'Δόθηκε ματ σε μία κίνηση'],
  'Matt zugelassen': ['Allowed mate', 'Δόθηκε ματ'],
  'Gefahr nicht beseitigt': ['Threat left unanswered', 'Απειλή που δεν αντιμετωπίστηκε'],
  'Figur eingestellt': ['Piece left en prise', 'Ακάλυπτο κομμάτι'],
  'Möglicher Figurengewinn': ['Possible material gain', 'Πιθανό κέρδος υλικού'],
  'Springergabel zugelassen': ['Allowed a knight fork', 'Επιτράπηκε πιρούνι ίππου'],
  'Fesselung zugelassen': ['Allowed a pin', 'Επιτράπηκε κάρφωμα'],
  'Spieß zugelassen': ['Allowed a skewer', 'Επιτράπηκε σούβλα'],
  'Bewertungsverlust in der Eröffnung': ['Opening setback', 'Απώλεια στο άνοιγμα'],
  'Bewertungsverlust im Mittelspiel': ['Middlegame setback', 'Απώλεια στη μέση παρτίδα'],
  'Bewertungsverlust im Endspiel': ['Endgame setback', 'Απώλεια στο φινάλε'],
  'In der Partie ausgeführt': ['Played in the game', 'Παίχτηκε στην παρτίδα'],
  'In der Variante bestätigt': ['Confirmed in the line', 'Επιβεβαιώθηκε στη συνέχεια'],
  'Verpasste Chance': ['Missed chance', 'Χαμένη ευκαιρία'],
  'Nur möglich': ['Possible reply', 'Πιθανή απάντηση'],
  'Bereits gefährdet': ['Already under threat', 'Ήδη υπό απειλή'],
  'Neu gefährdet': ['New threat', 'Νέα απειλή'],
  'Nachweis fehlt': ['Missing evidence', 'Λείπει η τεκμηρίωση'],
};
const say = (en: string, el: string) => language() === 'el' ? el : en;
export function findingLabel(text: string): string {
  if (language() === 'de') return text;
  if (text.endsWith(' verpasst')) return say('Missed chance', 'Χαμένη ευκαιρία') + ' · ' + findingLabel(text.slice(0, -9));
  const entry = words[text];
  return entry ? say(...entry) : text;
}

export const cardId = (fen: string) => fen.split(' ').slice(0, 4).join(' ');

export function moveText(text: string) {
  if (language() === 'de') return text.replace(/([0-9.…])([QRBN])|(?<==)[QRBN]/g, move =>
    move.slice(0, -1) + ({ Q: 'D', R: 'T', B: 'L', N: 'S' } as Record<string, string>)[move.at(-1)!]);
  const letters: Record<string, string> = { D: 'Q', T: 'R', L: 'B', S: 'N' };
  return text.replace(/^Vor /, say('Before ', 'Πριν από ')).replace(/(?:^|\s)[\d.…]+[DTLS]|(?<==)[DTLS]/g,
    move => move.slice(0, -1) + letters[move.at(-1)!]);
}

export function scoreText(text: string) {
  if (language() === 'de') return text;
  const match = /^Matt für (Weiß|Schwarz) in (\d+)$/.exec(text);
  if (match) {
    const color = match[1] === 'Weiß' ? say('White', 'τα λευκά') : say('Black', 'τα μαύρα');
    return say(color + ' mates in ' + match[2], 'Ματ σε ' + match[2] + ' για ' + color);
  }
  if (text === 'Keine Bewertung') return say('No evaluation', 'Χωρίς αξιολόγηση');
  if (text === 'Matt') return say('Checkmate', 'Ματ');
  return language() === 'en' ? text.replace(',', '.') : text;
}

export function evidenceSource(text: string) {
  if (language() === 'de') return text;
  return text.replace('PGN · gespielte Hauptlinie', say('PGN · main line', 'PGN · κύρια γραμμή'))
    .replace('Stockfish-Variante in der PGN', say('Stockfish line in the PGN', 'Συνέχεια Stockfish στο PGN'))
    .replace('Vorher: ', say('Before: ', 'Πριν: ')).replace('Antwort: ', say('Reply: ', 'Απάντηση: '))
    .replace('neu geprüft', say('rechecked', 'επανελεγμένο'));
}

export function findingTitle(entry: TrainingEntry) {
  if (language() === 'de' || !entry.chance) return findingLabel(entry.motif);
  return say('Missed chance', 'Χαμένη ευκαιρία') + ' · ' + findingLabel(entry.chance.type);
}

export function findingDetail(entry: TrainingEntry) {
  if (language() === 'de') return entry.detail;
  const alternative = entry.proof.alternative;
  const move = moveText(entry.label);
  if (entry.chance && alternative.length) {
    const first = moveText(alternative[0].label);
    const last = moveText(alternative[alternative.length - 1].label);
    if (entry.chance.type === 'Mattchance') return say(
      'The checked line starts with ' + first + ' and ends in mate with ' + last + '.',
      'Η ελεγμένη συνέχεια αρχίζει με ' + first + ' και καταλήγει σε ματ με ' + last + '.'
    );
    return say('The line starting with ' + first + ' gains material worth ' + entry.chance.gain + ' pawn units.',
      'Η συνέχεια που αρχίζει με ' + first + ' αποφέρει υλικό αξίας ' + entry.chance.gain + ' πιονιών.');
  }
  if (entry.canVerify) return say('The saved evaluation indicates a mating opportunity. The full line is still missing.',
    'Η αποθηκευμένη αξιολόγηση δείχνει ευκαιρία για ματ. Λείπει η πλήρης συνέχεια.');
  if (entry.evidence) {
    const reply = moveText('1.' + entry.evidence).slice(2);
    return say('After ' + move + ' the opponent can play ' + reply + '. Check the marked squares.',
      'Μετά την κίνηση ' + move + ' ο αντίπαλος μπορεί να παίξει ' + reply + '. Εξετάστε τα σημειωμένα τετράγωνα.');
  }
  if (entry.motif === 'Matt zugelassen') return say('The evaluation indicates a mating threat. Check the opponent’s continuation.',
    'Η αξιολόγηση δείχνει απειλή ματ. Εξετάστε τη συνέχεια του αντιπάλου.');
  return say('The evaluation dropped after ' + move + '. No specific tactical motif was established.',
    'Η αξιολόγηση χειροτέρεψε μετά την κίνηση ' + move + '. Δεν τεκμηριώθηκε συγκεκριμένο τακτικό μοτίβο.');
}
