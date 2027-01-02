import { describe, expect, it } from 'vitest';
import { findDiagrams, type Item } from '../src/server/books/diagrams.ts';
import { parseBook, type BookDiagram, type BookParagraph } from '../src/core/bookparse.ts';

// Board in Alpha/Merida font as returned by pdf.js: U+F0xx characters, without spaces (light squares)
const pua = (s: string) => [...s].map((c) => String.fromCharCode(0xf000 + c.charCodeAt(0))).join('');
function boardItems(rows: string[], x: number, top: number, cell = 18): Item[] {
  const items: Item[] = [];
  rows.forEach((r, i) => {
    for (const m of r.matchAll(/\S+/g)) items.push({ str: pua(m[0]), x: x + m.index * cell, y: top - i * cell, w: m[0].length * cell, size: cell, font: 'diagram' });
  });
  return items;
}
// 6k1/5ppp/8/8/8/8/8/R5K1: frame, coordinates (À…Ç, È…Ï), pieces on light (lowercase) and dark (uppercase) squares
const ROWS = ['1222222223', 'Ç + + +l+5', 'Æ+ + +oOo5', 'Å + + + +5', 'Ä+ + + + 5', 'Ã + + + +5', 'Â+ + + + 5', 'Á + + + +5', 'ÀR + + K 5', '7ÈÉÊËÌÍÎÏ9'];

const text = (t: string, x: number, y: number): Item => ({ str: t, x, y, w: t.length * 5, size: 10, font: 'text' });
const para = (t: string, extra: Partial<BookParagraph> = {}): BookParagraph => ({ page: 2, indent: 0, heading: false, caption: false, runs: [{ text: t, main: false }], text: t, ...extra });
const diagram = (d: Partial<BookDiagram> & { placement: string }, page = 1): BookParagraph => ({ ...para('', { page }), diagram: { turn: null, label: null, caption: '', ...d } });

describe('Βιβλία ασκήσεων', () => {
  it('διάγραμμα σε γραμματοσειρά σκακιού: θέση, αριθμός, επικεφαλίδα, ποιος παίζει', () => {
    const items = [...boardItems(ROWS, 40, 600), text('1', 20, 584), text('Smith – Jones, London 1900', 40, 620), { str: pua('r'), x: 202, y: 456, w: 12, size: 15, font: 'marker' }, text('Some prose under the board.', 40, 380)];
    const { diagrams, rest } = findDiagrams(items);
    expect(diagrams).toHaveLength(1);
    expect(diagrams[0].diagram).toMatchObject({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '1', caption: 'Smith – Jones, London 1900', turn: 'w' });
    expect(rest.map((i) => i.str)).toEqual(['Some prose under the board.']);
  });

  it('οι λύσεις στο τέλος του βιβλίου ενώνονται με τις ασκήσεις τους (FEN, κινήσεις, αποτέλεσμα)', () => {
    const res = parseBook(
      [
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '1', caption: 'Smith – Jones, London 1900', turn: 'w' }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '2', caption: 'Brown – Green, Paris 1910', turn: 'b' }),
        para('Solutions', { heading: true }),
        para('1. John Smith – Bill Jones, London 1900 30.Ra8 mate 1–0'),
        para('2. Tom Brown – Joe Green, Paris 1910 Black mates on the back rank: 25...Ra1 mate'),
      ],
      { title: 'Test', author: '' },
    );
    const ex = res.games.filter((g) => g.headers.Exercise);
    expect(ex.map((g) => [g.headers.Exercise, g.headers.White, g.headers.Black, g.headers.Site, g.headers.Date, g.headers.Result])).toEqual([
      ['1', 'Smith, John', 'Jones, Bill', 'London', '1900.??.??', '1-0'],
      ['2', 'Brown, Tom', 'Green, Joe', 'Paris', '1910.??.??', '*'],
    ]);
    expect(res.pgn).toContain('[FEN "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 30"]');
    expect(res.pgn).toContain('30. Ra8# 1-0');
    expect(res.pgn).toContain('[FEN "6k1/8/8/8/8/8/r4PPP/6K1 b - - 0 25"]');
    expect(res.pgn).toContain('{Black mates on the back rank:} 25... Ra1#');
  });

  it('η λύση βρίσκει την άσκησή της και από τους παίκτες της λεζάντας (αριθμοί που πήγαν στη διπλανή σκακιέρα)', () => {
    const res = parseBook(
      [
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '2', caption: 'Smith – Jones, London 1900', turn: 'w' }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '1', caption: 'Brown – Green, Paris 1910', turn: 'b' }),
        para('Solutions', { heading: true }),
        para('1. John Smith – Bill Jones, London 1900 30.Ra8 mate 1–0'),
        para('2. Tom Brown – Joe Green, Paris 1910 Black mates on the back rank: 25...Ra1 mate'),
      ],
      { title: 'Test', author: '' },
    );
    expect(res.pgn).toContain('30. Ra8# 1-0');
    expect(res.pgn).toContain('25... Ra1#');
  });

  it('διάγραμμα-εικόνα χωρίς αριθμό και λεζάντα: η λύση το βρίσκει από τους παίκτες της γραμμής από πάνω του', () => {
    const res = parseBook(
      [
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '1', caption: 'Brown – Green, Paris 1910', turn: 'b', id: 0 }),
        para('Smith – Jones, London 1900', { page: 1 }),
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', turn: 'w', id: 1 }),
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '3', caption: 'White – Black, Rome 1950', turn: 'w', id: 2 }),
        para('Solutions', { heading: true }),
        para('1. Tom Brown – Joe Green, Paris 1910 Black mates on the back rank: 25...Ra1 mate'),
        para('2. John Smith – Bill Jones, London 1900 30.Ra8 mate 1–0'),
      ],
      { title: 'Test', author: '' },
    );
    expect(res.pgn).toContain('25... Ra1#');
    expect(res.pgn).toContain('30. Ra8# 1-0');
  });

  it('κωδικοί ασκήσεων κάτω από το διάγραμμα («W», «E3.01 **/»): οι λύσεις στο τέλος με τον ίδιο κωδικό', () => {
    const ex = (placement: string, code: string, id: number) => [diagram({ placement, id }), para('W', { page: 1 }), para(`${code} **/`, { page: 1 }), para('How does White win?', { page: 1 })];
    const res = parseBook(
      [
        ...ex('6k1/5ppp/8/8/8/8/8/R5K1', 'E3.01', 0),
        ...ex('7k/8/6K1/8/8/8/8/1Q6', 'E3.02', 1),
        ...ex('7k/8/6K1/8/8/8/8/R7', 'E3.03', 2),
        para('Solutions', { heading: true }),
        para('E3.01 A. Smith – B. Jones, London 1900 1 Ra8 mate'),
        para('E3.02 1 Qb8 mate'),
      ],
      { title: 'Test', author: '' },
    );
    expect(res.pgn).toContain('1. Ra8#');
    expect(res.pgn).toContain('1. Qb8#');
  });

  it('αριθμοί με τυπογραφικό λάθος στη σελίδα (625, 262, 267, 628…) διορθώνονται από τη σειρά· οι ασκήσεις με αριθμητική σειρά', () => {
    const p = '6k1/5ppp/8/8/8/8/8/R5K1';
    const at = (label: string, x: number, y: number) => diagram({ placement: p, label, x, y });
    const res = parseBook([at('625', 60, 600), at('628', 280, 600), at('262', 60, 400), at('629', 280, 400), at('267', 60, 200), at('630', 280, 200)], { title: 'T', author: '' });
    expect(res.games.map((g) => g.headers.Exercise)).toEqual(['625', '626', '627', '628', '629', '630']);
  });

  it('οι βαριάντες της λύσης (κύρια γραμμή σε έντονα): «x» στη σωστή θέση, κίνηση πιο πίσω που ξεκινά γραμμή, «a)/b)» μέσα στην παράγραφο', () => {
    // pieces with alternating regular / bold letters
    const sol = (...parts: string[]): BookParagraph => ({ ...para(''), runs: parts.map((text, i) => ({ text, main: i % 2 === 1 })), text: parts.join('') });
    const res = parseBook(
      [
        diagram({ placement: '6k1/5ppp/5q2/8/8/5N2/5PPP/3Q2K1', label: '1', caption: 'Example – Sample, Athens 2001', turn: 'b' }),
        diagram({ placement: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR', label: '2', caption: 'Test – Trial, Volos 2002', turn: 'w' }),
        para('Solutions', { heading: true }),
        // "2.Nxh4" after 1...Qh4 (piece on h4), not after 1...Qh6 which was read more recently
        sol('1. Ann Example – Bob Sample, Athens 2001 ', '1...Qh4!', ' 1...Qh6 defends the h-pawn. However, Black should avoid: 1...Qa1? 2.Qxa1', ' 2.Qe2', ' Simple. 2.Nxh4 wins the queen.', ' 2...Qe4'),
        sol(
          '2. Carl Test – Dan Trial, Volos 2002 ',
          '2.Nf3! Nc6 3.Bc4',
          ' 3.Bb5 a6 4.Ba4 Nf6 5.O-O is the Ruy Lopez. Relatively best is 2...d6 when White plays 3.d4 exd4 4.Qxd4 or 3...Nf6 4.dxe5. But 2...f5 is trickier. White has two options: a) 3.exf5 e4 is messy. b) 3.Nxe5 (or 3.d3) 3...Qf6 4.d4 d6 5.Nc4 wins.',
          ' 3...Bc5',
        ),
      ],
      { title: 'T', author: '' },
    );
    const bare = (g: number) => res.pgn.split(/\n(?=\[Event )/)[g].replace(/^\[.*\n/gm, '').replace(/\{[^}]*\}\s*/g, '').replace(/\s+/g, ' ').replace(/ \)/g, ')').trim();
    expect(bare(0)).toBe('1... Qh4 $1 (1... Qh6) (1... Qa1 $2 2. Qxa1) 2. Qe2 (2. Nxh4) 2... Qe4 *');
    expect(bare(1)).toBe('2. Nf3 $1 Nc6 (2... d6 3. d4 exd4 (3... Nf6 4. dxe5) 4. Qxd4) (2... f5 3. exf5 (3. Nxe5 Qf6 4. d4 d6 5. Nc4) (3. d3) 3... e4) 3. Bc4 (3. Bb5 a6 4. Ba4 Nf6 5. O-O) 3... Bc5 *');
    expect(res.stats.unplaced).toBe(0);
  });
});

describe('βιβλία ασκήσεων: διαγράμματα δίπλα δίπλα, λύσεις με επικεφαλίδα, διάγραμμα βαριάντας', () => {
  const sol = (...parts: string[]): BookParagraph => ({ ...para(''), runs: parts.map((text, i) => ({ text, main: i % 2 === 1 })), text: parts.join('') });

  it('δύο σκακιέρες στην ίδια σειρά, με ~2 κελιά ανάμεσα στα πλαίσια, διαβάζονται χωριστά', () => {
    const right = 40 + 9 * 18 + 39;
    const { diagrams } = findDiagrams([...boardItems(ROWS, 40, 600), ...boardItems(ROWS, right, 600)]);
    expect(diagrams.map((d) => d.diagram!.placement)).toEqual(['6k1/5ppp/8/8/8/8/8/R5K1', '6k1/5ppp/8/8/8/8/8/R5K1']);
  });

  it('δύο σκακιέρες της ίδιας γραμματοσειράς με άλλο μέγεθος κελιού (15 και 18pt) στην ίδια σελίδα', () => {
    const { diagrams } = findDiagrams([...boardItems(ROWS, 40, 700, 15), ...boardItems(ROWS, 40, 400, 18)]);
    expect(diagrams).toHaveLength(2);
  });

  it('λύση με επικεφαλίδα που επαναλαμβάνει τον τίτλο της άσκησης· το πλαίσιο στο περιθώριο γίνεται σχόλιο', () => {
    const res = parseBook(
      [
        para('Anna Bell 1950 Carl Dean 1960', { heading: true, page: 1 }),
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '1', turn: 'w' }),
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '2', turn: 'w' }),
        para('Solutions', { heading: true }),
        para('1. Anna Bell 1950', { heading: true }),
        // margin box merged with the first paragraph of the solution
        { ...sol('There is 1 extra exercise. 1) After ', '1.Kf1?', ' h5: go to Exercise 9. ', '1.Ra8#', ' The back rank.'), indent: 150 },
        // numbered heading that is not an exercise title: not a solution
        para('2. Rook endgames', { heading: true }),
        sol('', '1.Kf1', ' A quiet move.'),
      ],
      { title: 'T', author: '' },
    );
    const ex = res.games.filter((g) => g.headers.Exercise);
    expect(ex.map((g) => g.headers.Exercise)).toEqual(['1', '2']);
    const first = res.pgn.split(/\n(?=\[Event )/).find((g) => g.includes('[Exercise "1"]'))!.replace(/\s+/g, ' ');
    expect(first).toContain('There is 1 extra exercise. 1) After 1.Kf1? h5: go to Exercise 9.}');
    expect(first).toContain('1. Ra8#');
    expect(first).not.toContain('1. Kf1');
  });

  it('διάγραμμα με τη θέση στο τέλος μιας βαριάντας: η παρτίδα συνεχίζει (όχι νέο απόσπασμα) και η επόμενη παράγραφος συνεχίζει τη βαριάντα', () => {
    const res = parseBook(
      [
        para('Chapter 1', { heading: true, page: 1 }),
        sol('', '1.e4 e5 2.Nf3', ' A study-like alternative is 2.Nc3 Nf6 3.f4'),
        diagram({ placement: 'rnbqkb1r/pppp1ppp/5n2/4p3/4PP2/2N5/PPPP2PP/R1BQKBNR', turn: 'b' }),
        sol('3...d5 4.fxe5 is also fine.'),
        sol('', '2...Nc6', ' Natural.'),
      ],
      { title: 'T', author: '' },
    );
    expect(res.games).toHaveLength(1);
    const moves = res.pgn.replace(/^\[.*\n/gm, '').replace(/\{[^}]*\}\s*/g, '').replace(/\s+/g, ' ').replace(/ \)/g, ')').trim();
    expect(moves).toBe('1. e4 e5 2. Nf3 (2. Nc3 Nf6 3. f4 d5 4. fxe5) 2... Nc6 *');
  });
});

describe('ασκήσεις με ετικέτα «Ex. 1-1» και σελίδα λύσεων', () => {
  const book = () =>
    parseBook(
      [
        para('Ex. 1-1', { page: 1 }),
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', turn: 'w' }),
        para('>Ex. 1-2<', { page: 1 }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', turn: 'b' }),
        para('Ex. 1-3 ★', { page: 1 }),
        diagram({ placement: '7k/8/6K1/8/8/8/8/R7', turn: 'w' }),
        para('Ex. 1-4', { page: 1 }),
        diagram({ placement: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR', turn: 'w' }),
        para('Solutions', { heading: true }),
        para('Ex. 1-1'),
        para('A.Smith-B.Jones London 1900', { lineStarts: [16] }),
        para('1.Ra8# (1 point)'),
        para('Ex.1-2 1...Ra1# Mate. Ex. 1-3 C.Brown-D.Green Paris 1910 1.Ra8#'),
        para('Ex. 1-4'),
        para('E.White-F.Black Rome 1950'),
        para('1.e4 e5 2.Nf3 Nc6'),
      ],
      { title: 'Test', author: '' },
    );

  it('κάθε λύση πάει στο διάγραμμα με την ίδια ετικέτα, με παίκτες, τόπο και χρονιά· και όταν είναι κολλημένη στην προηγούμενη', () => {
    const ex = book().games.filter((g) => g.headers.Exercise);
    expect(ex.map((g) => [g.headers.Exercise, g.headers.White, g.headers.Black, g.headers.Site, g.headers.Date])).toEqual([
      ['1-1', 'A.Smith', 'B.Jones', 'London', '1900.??.??'],
      ['1-2', '?', '?', '?', '????.??.??'],
      ['1-3', 'C.Brown', 'D.Green', 'Paris', '1910.??.??'],
      ['1-4', '?', '?', '?', '????.??.??'],
    ]);
    expect(ex.map((g) => g.mainline().map((n) => n.san).join(' '))).toEqual(['Ra8#', 'Ra1#', 'Ra8#', '']);
  });

  it('λύση που είναι ολόκληρη η παρτίδα από την κίνηση 1 δεν παίζεται στο διάγραμμα: χωριστή παρτίδα με την κεφαλίδα της', () => {
    const res = book();
    const game = res.games.find((g) => g.mainline().map((n) => n.san).join(' ') === 'e4 e5 Nf3 Nc6');
    expect(game && [game.headers.Exercise, game.headers.White, game.headers.Black, game.headers.Site, game.headers.Date]).toEqual([undefined, 'E.White', 'F.Black', 'Rome', '1950.??.??']);
  });
});

describe('τάβλες μετά την τελευταία λύση, χωρίς επικεφαλίδα ανάμεσα', () => {
  it('δεν είναι ασκήσεις: το κείμενο κάτω από την καθεμία μένει δικό της και οι παρτίδες δεν χάνονται', () => {
    const res = parseBook(
      [
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '1', caption: 'Smith – Jones, London 1900', turn: 'w' }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '2', caption: 'Brown – Green, Paris 1910', turn: 'b' }),
        para('1. John Smith – Bill Jones, London 1900 30.Ra8 mate 1–0'),
        para('2. Tom Brown – Joe Green, Paris 1910 25...Ra1 mate 0–1'),
        para('Count one point for each correct answer.'),
        diagram({ placement: '8/8/4k3/8/8/4K3/4P3/8', turn: 'w', id: 7 }, 3),
        para('The king in front of its pawn wins.', { page: 3 }),
        diagram({ placement: '8/8/8/3k4/8/8/3K4/R7', turn: 'w', id: 8 }, 3),
        para('The rook mates alone.', { page: 3 }),
      ],
      { title: 'Test', author: '', trusted: () => true },
    );
    const comment = (fen: string) => res.games.find((g) => g.headers.FEN?.startsWith(fen))?.root.comment;
    expect(comment('8/8/4k3/8/8/4K3/4P3/8')).toMatch(/in front of its pawn/);
    expect(comment('8/8/8/3k4/8/8/3K4/R7')).toMatch(/mates alone/);
  });
});

describe('λύσεις ενός τεστ με κωδικούς γράμματος («F-2 Tactics/Chapter 20 …»)', () => {
  it('κάθε λύση πηγαίνει στην τάβλα με τον κωδικό της, και όταν αρχίζει μέσα στην προηγούμενη', () => {
    const res = parseBook(
      [
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: 'F-1', turn: 'w' }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: 'F-2', turn: 'b' }),
        diagram({ placement: '8/8/4k3/8/8/4K3/4P3/8', label: 'F-3', turn: 'w' }),
        para('Solutions', { heading: true }),
        para('F-1 Tactics/Chapter 2 J.Smith - B.Jones London 1900 30.Ra8 mate (1 point) F-2 Strategy/Chapter 5 T.Brown - J.Green Paris 1910 25...Ra1 mate'),
      ],
      { title: 'Test', author: '' },
    );
    const game = (code: string) => res.games.find((g) => g.headers.Exercise === code);
    expect(game('F-1')?.headers.White).toBe('J.Smith');
    expect(game('F-1')?.root.children[0]?.san).toBe('Ra8#');
    expect(game('F-2')?.headers.Black).toBe('J.Green');
    expect(game('F-2')?.root.children[0]?.san).toBe('Ra1#');
    expect(game('F-1')?.headers.White).not.toMatch(/Chapter/);
  });
});

describe('τάβλες που ήρθαν με τον αριθμό της άσκησης («1-2»), χωρίς παράγραφο ετικέτας', () => {
  it('οι λύσεις «Ex. 1-2 …» πηγαίνουν στις τάβλες τους', () => {
    const res = parseBook(
      [
        diagram({ placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '1-1', turn: 'w' }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '1-2', turn: 'b' }),
        diagram({ placement: '8/8/4k3/8/8/4K3/4P3/8', label: '1-3', turn: 'w' }),
        para('Solutions', { heading: true }),
        para('Ex. 1-1'),
        para('J.Smith - B.Jones London 1900'),
        para('1.Ra8 mate (1 point)'),
        para('Ex. 1-2'),
        para('T.Brown - J.Green Paris 1910'),
        para('1...Ra1 mate (1 point)'),
      ],
      { title: 'Test', author: '' },
    );
    const game = (code: string) => res.games.find((g) => g.headers.Exercise === code);
    expect(game('1-1')?.root.children[0]?.san).toBe('Ra8#');
    expect(game('1-2')?.headers.White).toBe('T.Brown');
    expect(game('1-2')?.root.children[0]?.san).toBe('Ra1#');
  });
});

describe('άσκηση κεφαλαίου ανοιγμάτων: η λύση είναι όλη η παρτίδα από την αρχή', () => {
  const book = (mark: string) =>
    parseBook(
      [
        diagram({ placement: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R', label: '1-1', turn: 'w' }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '1-2', turn: 'b' }),
        diagram({ placement: '8/8/4k3/8/8/4K3/4P3/8', label: '1-3', turn: 'w' }),
        para('Solutions', { heading: true }),
        para('Ex. 1-1'),
        para('J.Smith - B.Jones London 1900'),
        para(`1.e4 e5 2.Nf3 Nc6 ${mark} 3.Bb5! (2 points) 3...a6 4.Ba4`),
        para('Ex. 1-2'),
        para('T.Brown - J.Green Paris 1910'),
        para('1...Ra1 mate (1 point)'),
      ],
      { title: 'Test', author: '' },
    );

  it('με «Diagram Ex. 1-1» εκεί που φτάνει στη θέση: η παρτίδα από την αρχική θέση, με τους παίκτες της', () => {
    const g = book('Diagram Ex. 1-1').games.find((x) => x.headers.Exercise === '1-1')!;
    expect(g.headers.White).toBe('J.Smith');
    expect(g.headers.FEN).toBeUndefined();
    expect(g.root.children[0]?.san).toBe('e4');
    const sans: string[] = [];
    for (let n = g.root.children[0]; n; n = n.children[0]) sans.push(n.san);
    expect(sans).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4']);
  });

  it('χωρίς το σημάδι: η άσκηση μένει χωρίς λύση, όπως πριν', () => {
    const g = book('').games.find((x) => x.headers.Exercise === '1-1')!;
    expect(g.root.children.length).toBe(0);
  });
});

describe('παρτίδα ανοίγματος με χαλασμένο λάθος πριν από τη θέση της άσκησης', () => {
  it('η λύση συνεχίζει από την τάβλα, στο «Diagram Ex. 1-1», και τα προηγούμενα μένουν ως σχόλιο', () => {
    const res = parseBook(
      [
        diagram({ placement: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R', label: '1-1', turn: 'w' }),
        diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '1-2', turn: 'b' }),
        diagram({ placement: '8/8/4k3/8/8/4K3/4P3/8', label: '1-3', turn: 'w' }),
        para('Solutions', { heading: true }),
        para('Ex. 1-1'),
        para('J.Smith - B.Jones London 1900'),
        // (ο αναγνώστης χάλασε το «3.Bc4»)
        para('1.e4 e5 2.Nf3 Nc6 3..?c4 Nf6 Diagram Ex. 1-1 4.Ng5! (2 points) 4...d5 5.exd5 Na5 6.Bb5+ c6 7.dxc6 bxc6'),
        para('Ex. 1-2'),
        para('T.Brown - J.Green Paris 1910'),
        para('1...Ra1 mate (1 point)'),
      ],
      { title: 'Test', author: '' },
    );
    const g = res.games.find((x) => x.headers.Exercise === '1-1')!;
    expect(g.headers.White).toBe('J.Smith');
    expect(g.root.children[0]?.san).toBe('Ng5');
  });
});

describe('σημάδι «Diagram 1-1» χωρίς «Ex.» στη λύση που είναι όλη η παρτίδα', () => {
  const others = [
    diagram({ placement: '6k1/8/8/8/8/8/r4PPP/6K1', label: '1-2', turn: 'b' }),
    diagram({ placement: '8/8/4k3/8/8/4K3/4P3/8', label: '1-3', turn: 'w' }),
  ];
  const rest = [para('Ex. 1-2'), para('T.Brown - J.Green Paris 1910'), para('1...Ra1 mate (1 point)')];
  const line = (g: { root: { children: Array<{ san: string; children: unknown[] }> } }) => {
    const sans: string[] = [];
    for (let n = g.root.children[0] as { san: string; children: unknown[] } | undefined; n; n = n.children[0] as typeof n) sans.push(n.san);
    return sans;
  };

  it('μόνο του σε κεντραρισμένη γραμμή, μετά από βαριάντα: η παρτίδα συνεχίζει από τη θέση της τάβλας', () => {
    const res = parseBook(
      [
        diagram({ placement: 'r1bqkb1r/ppp2ppp/2n5/3np1N1/2B5/8/PPPP1PPP/RNBQK2R', label: '1-1', turn: 'w' }),
        ...others,
        para('Solutions', { heading: true }),
        para('Ex. 1-1'),
        para('J.Smith - B.Jones London 1900'),
        para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6 4.Ng5 d5 5.exd5 Nxd5? (5...Na5)'),
        para('Diagram 1-1', { centered: true }),
        para('6.Nxf7! (2 points) 6...Kxf7 7.Qf3+ Ke6'),
        ...rest,
      ],
      { title: 'Test', author: '' },
    );
    const g = res.games.find((x) => x.headers.Exercise === '1-1')!;
    expect(g.headers.White).toBe('J.Smith');
    expect(line(g)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5', 'Nxd5', 'Nxf7', 'Kxf7', 'Qf3+', 'Ke6']);
  });

  it('το πρώτο κίνημα παίζεται κατά τύχη και στην τάβλα: η λύση από την τάβλα, στο σημάδι', () => {
    const res = parseBook(
      [
        diagram({ placement: 'rn1qkb1r/ppp1pppp/5n2/3pNb2/3P4/8/PPP1PPPP/RNBQKB1R', label: '1-1', turn: 'w' }),
        ...others,
        para('Solutions', { heading: true }),
        para('Ex. 1-1'),
        para('J.Smith - B.Jones London 1900'),
        para('1.Nf3 d5 2.Ne5 Nf6 3.d4 Bf5 Diagram 1-1 4.c4! (1 point) 4...e6 5.Nc3 c6 6.Qb3'),
        ...rest,
      ],
      { title: 'Test', author: '' },
    );
    const g = res.games.find((x) => x.headers.Exercise === '1-1')!;
    expect(line(g)).toEqual(['c4', 'e6', 'Nc3', 'c6', 'Qb3']);
    expect(g.root.comment).toMatch(/1\.Nf3 d5/);
  });
});
