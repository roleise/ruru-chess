/**
 * Συγχώνευση παρτίδων (π.χ. κεφάλαια ενός βιβλίου σπασμένα σε πολλές παρτίδες): η 1η δίνει την κύρια γραμμή και οι
 * επόμενες μπαίνουν στο δέντρο της ως βαριάντες εκεί όπου αποκλίνουν, μαζί με όλες τις δικές τους βαριάντες
 * (αναδρομικά). Ίδια κίνηση στο ίδιο σημείο: μία, με τα σχόλια, τα σύμβολα και τα γραφικά και των δύο. Μόνο παρτίδες
 * από την ίδια αρχική θέση.
 */
import { Game, GameNode } from './game.ts';
import { nagGroup } from './nag.ts';

/** το πολύ τόσες παρτίδες σε μία συγχώνευση */
export const MAX_MERGE = 50;

/** η θέση χωρίς τους μετρητές κινήσεων (ίδια θέση και με άλλον αριθμό κίνησης) */
const placement = (fen: string) => fen.split(' ').slice(0, 4).join(' ');

/** Σχόλιο των δύο παρτίδων: μία φορά όταν είναι ίδιο (ή ήδη μέσα), αλλιώς και τα δύο. */
const joinText = (a: string, b: string) => (!b || a.includes(b) ? a : a ? `${a} ${b}` : b);

/** Τα σχόλια, τα σύμβολα και τα γραφικά του `src` στο `dst`· σύμβολο της ίδιας ομάδας (π.χ. ! και ?) μένει της 1ης. */
function mergeNotes(dst: GameNode, src: GameNode): void {
  dst.comment = joinText(dst.comment, src.comment);
  dst.preComment = joinText(dst.preComment, src.preComment);
  for (const n of src.nags) if (!dst.nags.some((m) => m === n || nagGroup(m) === nagGroup(n))) dst.nags.push(n);
  for (const s of src.shapes) if (!dst.shapes.some((t) => t.from === s.from && t.to === s.to)) dst.shapes.push({ ...s });
  dst.clock ||= src.clock;
  dst.emt ||= src.emt;
  dst.evalText ||= src.evalText;
}

/** Οι κινήσεις μετά το `src` στο `dst`: η ίδια κίνηση συγχωνεύεται (αναδρομικά), η νέα μπαίνει ως βαριάντα. */
function mergeInto(dst: GameNode, src: GameNode): void {
  mergeNotes(dst, src);
  for (const c of src.children) {
    const same = dst.children.find((d) => d.move === c.move);
    if (same) mergeInto(same, c);
    else {
      const n = new GameNode();
      n.parent = dst;
      n.move = c.move;
      n.san = c.san;
      n.fen = c.fen;
      n.ply = c.ply;
      dst.children.push(n);
      mergeInto(n, c);
    }
  }
}

/**
 * Νέα παρτίδα από τις `games` με αυτή τη σειρά (οι αρχικές μένουν ανέγγιχτες). Οι ετικέτες από την 1η· `event`, αν
 * δοθεί, στη θέση του Event. Σφάλμα όταν κάποια ξεκινά από άλλη θέση.
 */
export function mergeGames(games: Game[], event?: string): Game {
  if (games.length < 2) throw new Error('Χρειάζονται τουλάχιστον 2 παρτίδες για συγχώνευση.');
  const out = games[0].clone();
  const start = placement(out.startFen);
  games.slice(1).forEach((g, i) => {
    if (placement(g.startFen) !== start)
      throw new Error(`Η παρτίδα ${i + 2} ξεκινά από άλλη αρχική θέση (FEN): συγχωνεύονται μόνο παρτίδες από την ίδια θέση.`);
  });
  for (const g of games.slice(1)) mergeInto(out.root, g.root);
  if (event?.trim()) out.headers.Event = event.trim();
  return out;
}
