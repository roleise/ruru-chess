import { afterEach, describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../src/core/chess.ts';
import { reviewGame, type GameEval } from '../src/core/review.ts';
import { loadLanguage, setLanguage } from '../src/web/i18n.ts';
import { reviewSummary } from '../src/web/reviewSummaryGerman.ts';

afterEach(() => setLanguage('en'));
function makeReview(moves: string[], spec: Record<number, { cp?: number; mate?: number; best?: string[] }>, names?: { white?: string; black?: string }, sides?: 'white' | 'black') {
  const pos = Position.fromFen(START_FEN);
  const evals: GameEval[] = [];
  for (let i = 0; i <= moves.length; i++) {
    const e = spec[i] ?? {};
    evals.push({ ply: i, fen: pos.fen(), cp: e.mate === undefined ? e.cp ?? 0 : null, mate: e.mate ?? null, depth: 20, best: [], bestUci: e.best ?? (moves[i] ? [moves[i]] : []) });
    if (moves[i]) pos.makeMove(pos.parseUci(moves[i]));
  }
  return reviewGame({ startFen: START_FEN, moves, evals, names, sides });
}

function storyGame(cps: number[], result: string, endgame = false) {
  const start = endgame ? '4k3/7p/8/8/8/8/P7/4K3 w - - 0 1' : START_FEN;
  const cycle = endgame ? ['e1d1', 'e8d8', 'd1e1', 'd8e8'] : ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  const moves = cps.slice(1).map((_, i) => cycle[i % 4]);
  const pos = Position.fromFen(start); const evals: GameEval[] = [];
  for (let i = 0; i < cps.length; i++) {
    let best = moves[i] ? [moves[i]] : [];
    if (i + 1 < cps.length && (i % 2 === 0 ? cps[i] - cps[i + 1] : cps[i + 1] - cps[i]) >= 30) best = [endgame ? (i % 2 === 0 ? 'a2a3' : 'h7h6') : (i % 2 === 0 ? 'b1c3' : 'b8c6')];
    evals.push({ ply: i, fen: pos.fen(), cp: cps[i], mate: null, depth: 20, best: [], bestUci: best });
    if (moves[i]) pos.makeMove(pos.parseUci(moves[i]));
  }
  return reviewGame({ startFen: start, moves, evals, result });
}
const fill = (values: number[], n: number) => [...values, ...Array<number>(n + 1 - values.length).fill(values.at(-1)!)];

describe('German Ruru summary', () => {
  it('translates a generated balanced game and preserves original Greek', async () => {
    const review = makeReview(['e2e4', 'e7e5', 'g1f3'], {});
    await loadLanguage('de');
    expect(reviewSummary(review.summary, { white: '', black: '' })).toBe('Beide Seiten spielten ähnlich genau (Weiß 100 %, Schwarz 100 %). Eine ausgeglichene Partie von Anfang bis Ende: Keine Seite erreichte einen klaren Vorteil.');
    await loadLanguage('el'); expect(reviewSummary(review.summary, { white: '', black: '' })).toBe(review.summary.el);
  });
  it('retains a player name with a period and handles one-sided analysis', async () => {
    const review = makeReview(['e2e4', 'e7e5', 'g1f3'], {}, { white: 'A. Sample' }, 'white');
    await loadLanguage('de');
    expect(reviewSummary(review.summary, { white: 'A. Sample', black: '' })).toBe('Weiß (A. Sample) spielte mit 100 % Genauigkeit (ACPL 0). Keine schweren Fehler – eine saubere Partie.');
    expect(reviewSummary(review.summary, { white: 'Other', black: '' })).toBe(review.summary.en);
  });
  it('preserves a real generated move, mate reason and error count', async () => {
    const moves = ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'];
    const review = makeReview(moves, { 5: { cp: 0, best: ['g7g6'] }, 6: { mate: 1, best: ['h5f7'] }, 7: { cp: 0 } });
    await loadLanguage('de');
    expect(reviewSummary(review.summary, { white: '', black: '' })).toBe('Weiß spielte genauer: 27 % gegenüber 22 %. Die Partie entschied sich bei 3... Nf6?? – erlaubt Matt in 1. Insgesamt 1 grober Fehler.');
  });
  it('translates generated turnarounds, lost advantages and later swings without changing evaluations', async () => {
    const built = [0, 0, 50, 50, 120, 120, 160, 160, 200, 200, 200, 200, 200, 0];
    const turn = storyGame(fill([0, 0, 0, 0, 350, 350, 350, 350, 350, -400], 16), '0-1');
    const draw = storyGame(fill(built, 20), '1/2-1/2');
    const more = storyGame(fill([...built, 400, 400, 400, 0, 400, 400, 400, 0], 26), '1/2-1/2');
    await loadLanguage('de');
    const names = { white: '', black: '' };
    expect(reviewSummary(turn.summary, names)).toContain('Große Wende: Weiß hatte eine Gewinnstellung (bis +3,5 im 2. Zug). Durch 5. Nf3?? schlug die Partie zugunsten von Schwarz um, und Schwarz gewann schließlich.');
    expect(reviewSummary(draw.summary, names)).toContain('Weiß baute einen klaren Vorteil auf (bis +2,0 im 4. Zug), nutzte ihn aber nicht: nach 7. Nf3?? war die Stellung wieder ausgeglichen; die Partie endete remis.');
    expect(reviewSummary(more.summary, names)).toContain('Danach folgten weitere Wendungen; der schwerwiegendste Fehler: 7... Nf6?? – die Stellung ist jetzt verloren (zuvor ausgeglichen).');
    await loadLanguage('el'); expect(reviewSummary(turn.summary, names)).toBe(turn.summary.el);
  });
  it('translates generated decisive mistakes, endgames and gradual conversion', async () => {
    const mistake = storyGame(fill([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400], 16), '1-0');
    const endgame = storyGame(fill([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400], 16), '1-0', true);
    const growth = storyGame(fill([0, 0, 40, 40, 80, 80, 120, 120, 160, 160, 200, 200, 240, 240, 280, 280, 320, 320, 400], 22), '1-0');
    await loadLanguage('de'); const names = { white: '', black: '' };
    expect(reviewSummary(mistake.summary, names)).toContain('Bis Zug 5 war die Partie ausgeglichen; der Fehler 5... Nf6?? entschied, und Weiß nutzte die Chance.');
    expect(reviewSummary(endgame.summary, names)).toContain('Bis zum Endspiel war die Partie ausgeglichen; dort entschied 5... Kd8?? zugunsten von Weiß.');
    expect(reviewSummary(growth.summary, names)).toContain('Weiß gewann durch schrittweisen Aufbau: Ohne plötzlichen Fehler des Gegners und bei gleichem Material war der Vorteil spätestens im 4. Zug klar und wurde sauber verwertet.');
  });

  it('translates an actual generated tactical material loss and preserves the move', async () => {
    const cycle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
    const moves = ['e2e4', 'e7e5', 'f1a6', 'b7a6', ...Array.from({ length: 12 }, (_, i) => cycle[i % 4])];
    const spec: Record<number, { cp?: number; best?: string[] }> = { 2: { cp: 0, best: ['g1f3'] } };
    for (let i = 3; i <= moves.length; i++) spec[i] = { cp: -350 };
    const pos = Position.fromFen(START_FEN); const evals: GameEval[] = [];
    for (let i = 0; i <= moves.length; i++) {
      const x = spec[i] ?? {};
      evals.push({ ply: i, fen: pos.fen(), cp: x.cp ?? 0, mate: null, depth: 20, best: [], bestUci: x.best ?? (moves[i] ? [moves[i]] : []) });
      if (moves[i]) pos.makeMove(pos.parseUci(moves[i]));
    }
    const review = reviewGame({ startFen: START_FEN, moves, evals, result: '0-1' });
    await loadLanguage('de');
    expect(reviewSummary(review.summary, { white: '', black: '' })).toContain('ein taktischer Schlag entschied: 2. Ba6?? verlor den Läufer, und Schwarz nutzte die Chance.');
  });
  it('translates generated sacrifice highlights and rejects unknown details', async () => {
    const startFen = 'r1bq1rk1/pppn1ppp/4p3/3pP3/3P4/3B1N2/PPP2PPP/RNBQK2R w KQ - 0 8';
    const pos = Position.fromFen(startFen); const uci = 'd3h7';
    const before: GameEval = { ply: 0, fen: startFen, cp: 100, mate: null, depth: 20, best: [], bestUci: [uci], second: { cp: -50, mate: null, uci: [], san: [] } };
    pos.makeMove(pos.parseUci(uci));
    const after: GameEval = { ply: 1, fen: pos.fen(), cp: 150, mate: null, depth: 20, best: [], bestUci: ['g8h7', 'f3g5', 'h7g8'] };
    const review = reviewGame({ startFen, moves: [uci], evals: [before, after] });
    await loadLanguage('de');
    expect(reviewSummary(review.summary, { white: '', black: '' })).toContain('Der Höhepunkt: das Opfer 8. Bxh7+!!');
    const noErrors = { el: '', en: 'No serious mistakes — a clean game. The highlight: the sacrifice 8. Bxh7+!!.' };
    expect(reviewSummary(noErrors, { white: '', black: '' })).toBe('Keine schweren Fehler – eine saubere Partie. Der Höhepunkt: das Opfer 8. Bxh7+!!');
    const withErrors = { el: '', en: 'No serious mistakes — a clean game. The highlight: the sacrifice 8. Bxh7+!!; in total 1 mistake.' };
    expect(reviewSummary(withErrors, { white: '', black: '' })).toBe('Keine schweren Fehler – eine saubere Partie. Der Höhepunkt: das Opfer 8. Bxh7+!!; insgesamt 1 Fehler.');
    const unknown = { el: 'ελληνικά', en: 'No serious mistakes — a clean game. The highlight: a new unrecognized case.' };
    expect(reviewSummary(unknown, { white: '', black: '' })).toBe(unknown.en);
  });

  it('preserves a gradual comeback, draw and only-move statistics', async () => {
    await loadLanguage('de');
    const en = "A big turnaround: Black had a winning position (on move 8), but the advantage slipped away (level again on move 10) and with 11... Qh1+ the game turned in White's favour, although the game ended in a draw. 2 only moves found (□); in total 1 blunder, 2 inaccuracies.";
    const translated = reviewSummary({ el: 'ελληνικά', en }, { white: '', black: '' });
    expect(translated).toBe('Große Wende: Schwarz hatte eine Gewinnstellung (im 8. Zug). Der Vorteil ging allmählich verloren (im 10. Zug wieder ausgeglichen). Durch 11... Qh1+ schlug die Partie zugunsten von Weiß um, obwohl die Partie remis endete. 2 einzig richtige Züge gefunden; insgesamt 1 grober Fehler, 2 Ungenauigkeiten.');
  });

  it('keeps the amount of tactical material loss and rejects unknown variations', async () => {
    await loadLanguage('de');
    const known = { el: 'ελληνικά', en: 'Level until move 12; a tactical blow decided it: 12... Rxe4?? lost material (−3), and White took the chance. In total 1 blunder.' };
    expect(reviewSummary(known, { white: '', black: '' })).toBe('Bis Zug 12 war die Partie ausgeglichen; ein taktischer Schlag entschied: 12... Rxe4?? verlor Material (−3), und Weiß nutzte die Chance. Insgesamt 1 grober Fehler.');
    const unknown = { el: 'ελληνικά', en: 'Level until move 12; a tactical blow decided it: 12... Rxe4?? lost unknown material, and White took the chance.' };
    expect(reviewSummary(unknown, { white: '', black: '' })).toBe(unknown.en);
  });

  it('keeps negative evaluations, delayed equalization and endgame accuracy', async () => {
    await loadLanguage('de');
    const names = { white: '', black: '' };
    const built = { el: 'ελληνικά', en: "Black built a clear advantage (up to −2.1 on move 8) but didn't make it count: from 10... Nf6? on, the position levelled out again (on move 14); in the end White won." };
    expect(reviewSummary(built, names)).toBe('Schwarz baute einen klaren Vorteil auf (bis −2,1 im 8. Zug), nutzte ihn aber nicht: ab 10... Nf6? glich sich die Stellung wieder aus (im 14. Zug); schließlich gewann Weiß.');
    const endgame = { el: 'ελληνικά', en: 'Level until the endgame, where Black played more accurately (88% vs 70%) and 40. Kf1? decided the game.' };
    expect(reviewSummary(endgame, names)).toBe('Bis zum Endspiel war die Partie ausgeglichen; dort spielte Schwarz genauer (88 % gegenüber 70 %), und 40. Kf1? entschied die Partie.');
    const reversal = { el: 'ελληνικά', en: 'A big turnaround; the game turned on 7... Qh1+?? — loses the rook. In total 1 blunder.' };
    expect(reviewSummary(reversal, names)).toBe('Große Wende: Die Partie entschied sich bei 7... Qh1+?? – verliert den Turm. Insgesamt 1 grober Fehler.');
  });

  it('falls back to the whole original for unknown or partially matched text', async () => {
    const unknown = { el: 'Ελληνικό κείμενο', en: 'Both sides played at a similar level (White 90%, Black 90%). A complex unrecognized story.' };
    await loadLanguage('de'); expect(reviewSummary(unknown, { white: '', black: '' })).toBe(unknown.en);
    await loadLanguage('en'); expect(reviewSummary(unknown, { white: '', black: '' })).toBe(unknown.en);
  });
});
