import { describe, expect, it } from 'vitest';
import { joinMoveRuns, parseBook, tokenize, type BookParagraph } from '../src/core/bookparse.ts';
import { Position, START_FEN } from '../src/core/chess.ts';

const para = (text: string, main = false): BookParagraph => ({ page: 1, indent: 0, heading: false, caption: false, runs: [{ text, main }], text });
const board = (placement: string, id: number, label: string | null = null): BookParagraph => ({ ...para(''), diagram: { placement, id, label, turn: 'w', caption: '' } });
const placement = (moves: string[]) => {
  const p = Position.start();
  for (const san of moves) p.makeMove(p.parseSan(san));
  return p.fen().split(' ')[0];
};
const moves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'];
const endgame = '7k/5Q2/6K1/8/8/8/8/8';

describe('Book import recovery', () => {
  it('does not choose a rook for a deferred standalone move without a source disambiguator', () => {
    const r = parseBook([board('7k/8/8/8/8/R7/8/R5K1', 0), para('1.Kf1 Kg8', true), para('Better is 3.Ra2.'), para('2.Ke1 Kf8', true)], { title: 'Ambiguous leaf', author: '', fixed: () => true, trusted: () => true });
    expect(r.stats.unplaced).toBeGreaterThan(0);
    expect(r.pgn).not.toContain('Forward variation');
  });
  it('resolves an explicitly recommended future leaf without inventing a continuation or promoting a see-reference', () => {
    const first = para('1.e4 e5 2.Nf3 Nc6', true), rest = para('3.Bc4 Bc5 4.O-O Nf6 5.d3 d6', true);
    const r = parseBook([{ ...para('Game 1'), heading: true }, first, para('Better is 5.Nc3.'), rest], { title: 'Future leaf', author: '' });
    expect(r.stats.unplaced).toBe(0);
    let node = r.games[0].root;
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O', 'Nf6']) node = node.children.find((n) => n.san === san)!;
    expect(node.children.map((n) => n.san)).toContain('Nc3');
    expect(node.children.map((n) => n.san)).toContain('d3');
    const reference = parseBook([{ ...para('Game 1'), heading: true }, first, para('See 5.Nc3.'), rest], { title: 'Reference', author: '' });
    expect(reference.pgn).not.toContain('Forward variation');
  });
  it('resolves an omitted piece disambiguator using at least three printed continuation plies', () => {
    const setup = board('7k/8/8/8/8/R7/8/R5K1', 0);
    const r = parseBook([setup, para('1.Ra2 Kg8 2.Ra1 Kf8 3.Ra2')], { title: 'Two rooks', author: '', fixed: () => true, trusted: () => true });
    expect(r.stats.unplaced).toBe(0);
    expect(r.games[0].root.children[0].move & 0x7f).toBe(0);
    const explicit = parseBook([board('7k/8/8/8/8/R7/8/R5K1', 1), para('1.R3a2 Kg8 2.Ra1 Kf8 3.Ra2')], { title: 'Written origin', author: '', fixed: () => true, trusted: () => true });
    expect(explicit.games[0].root.children[0].move & 0x7f).toBe(32);
  });
  it('resolves prose-specified castling in a side variation across a nested alternative', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.O-O Nf6', true), para('3.Bb5 Nf6 4.d3; besser als 4.d3 wäre die Rochade. Nach 4...Bc5 5.Nc3 d6 (5...a6) 6.d3.')], { title: 'Variation castling', author: '' });
    expect(r.stats.unplaced).toBe(0);
    let node = r.games[0].root;
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6', 'O-O', 'Bc5', 'Nc3', 'd6', 'd3']) {
      const next = node.children.find((n) => n.san === san);
      expect(next, san).toBeTruthy(); node = next!;
    }
  });
  it('keeps X rather than Y as the branch context for German statt explanations', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.O-O Nf6', true), para('3.Bb5 a6 4.Ba4 b5 5.Bb3. Auch 3.d4 statt 3.Bc4 wäre nach 3...exd4 4.Nxd4 Bc5 spielbar.')], { title: 'Alternative context', author: '' });
    expect(r.stats.unplaced).toBe(0);
    let node = r.games[0].root;
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'd4', 'exd4', 'Nxd4', 'Bc5']) {
      const next = node.children.find((n) => n.san === san);
      expect(next, san).toBeTruthy(); node = next!;
    }
  });
  it('reads whitespace inside complete algebraic moves', () => {
    const r = parseBook([para('1.e2 - e4 e7- e5 2.Ng1 – f3 Nb8- c6', true)], { title: 'Spaces', author: '' });
    expect(r.stats.moves).toBe(4);
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('1. e4 e5 2. Nf3 Nc6');
  });

  it('restores an opening explicitly shared with the previous game and validates the new continuation', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6 3.Bb5 a6', true), { ...para('Game 2'), heading: true }, para('Die ersten zwei Züge wie in der vorigen Partie. 3.Bf1-c4 Ng8-f6 4.d2-d3 Bf8-c5', true)], { title: 'Shared opening', author: '' });
    expect(r.stats.unplaced).toBe(0);
    expect(r.games[1].root.children[0].san).toBe('e4');
    expect(r.pgn.replace(/\s+/g, ' ')).toContain('3. Bc4 Nf6 4. d3 Bc5');
  });

  it('resolves abbreviated adjacent-file pawn captures only when unique', () => {
    const r = parseBook([para('1.e4 d5 2.exd Qxd5 3.Nc3', true)], { title: 'File capture', author: '' });
    expect(r.stats.moves).toBe(5);
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('exd5 Qxd5');
    const ambiguous = parseBook([board('7k/8/4p3/3P4/4p3/3P4/8/K7', 0), para('1.dxe')], { title: 'Two captures', author: '', fixed: () => true, trusted: () => true });
    expect(ambiguous.stats.moves).toBe(0);
    expect(tokenize([{ text: 'an axe', main: false }]).some((t) => t.k === 'move')).toBe(false);
  });
  it('does not mistake an annotated continuation for a lone backward reference', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.O-O Nf6', true), para('3.Bb5 a6 4.Ba4. (3.Bb5) 3...Nf6! Here 4.d3 would be met by 4...Bc5 5.O-O.')], { title: 'Delayed continuation', author: '' });
    expect(r.stats.unplaced).toBe(0);
    let node = r.games[0].root;
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6', 'd3', 'Bc5', 'O-O']) {
      const next = node.children.find((n) => n.san === san);
      expect(next, san).toBeTruthy(); node = next!;
    }
  });
  it('disambiguates a reply to a parenthesized setup using the later numbered continuation across prose', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.O-O Nf6', true), para('(3.Bb5) 3...a6 would be met by 4.Bxc6 dxc6 5.O-O.')], { title: 'Setup context', author: '' });
    expect(r.stats.unplaced).toBe(0);
    let node = r.games[0].root;
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Bxc6', 'dxc6', 'O-O']) {
      const next = node.children.find((n) => n.san === san);
      expect(next, san).toBeTruthy(); node = next!;
    }
  });
  it('starts a prose-introduced alternative before its nested, delayed continuation', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.O-O Nf6', true), para('3.Bb5 a6 4.Ba4 b5 5.Bb3; aber mit 3...Nf6 wäre eine andere Stellung möglich, z.B. 4.d3 (4.O-O Nd4) 4...Bc5 5.O-O.')], { title: 'Prose variation', author: '' });
    expect(r.stats.unplaced).toBe(0);
    let node = r.games[0].root;
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6']) {
      const next = node.children.find((n) => n.san === san);
      expect(next, san).toBeTruthy();
      node = next!;
    }
    expect(node.children.map((n) => n.san)).toContain('d3');
    expect(node.children.map((n) => n.san)).toContain('O-O');
  });
  it('reconstructs a missing reply when only one move permits the entire four-ply printed line', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4', true), para('2.exd5 Qxd5 3.Nc3 Qa5')], { title: 'Omitted reply', author: '' });
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('d5');
    expect(r.pgn).toContain('exd5 Qxd5 3. Nc3 Qa5');
    expect(r.pgn.replace(/\s+/g, ' ')).toContain('entire following printed continuation');
    const ambiguous = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4', true), para('2.Nf3 Nc6 3.Bb5 a6')], { title: 'Several replies', author: '' });
    expect(ambiguous.pgn.replace(/\s+/g, ' ')).not.toContain('entire following printed continuation');
  });

  it('recognizes adjacent long-notation moves when repairing a skipped move number', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e2-e4 e7-e5 3.Ng1-f3 Nb8-c6 4.Bf1-b5 a7-a6', true)], { title: 'Skipped number', author: '' });
    expect(r.stats.unplaced).toBe(0);
    expect(r.stats.moves).toBe(6);
    expect(r.pgn).toContain('2. Nf3 Nc6 3. Bb5 a6');
  });
  it('recovers a threat after the alternative prerequisite move is explained later', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.d4 Nf6 5.d5', true), para('The threat 5...exd4 6.Nxd4 Bxd4 could be avoided with 5.Nc3.')], { title: 'Reordered explanation', author: '' });
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('Nc3');
    expect(r.pgn).toContain('Nxd4 Bxd4');
  });

  it('does not choose between different positions fitting the same deferred continuation', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6', true), para('Later: 4.d3 Nf6 5.Nc3.'), para('3.Bc4 Bc5 (3.Bb5 Bc5 4.O-O d6) 4.O-O d6', true)], { title: 'Ambiguous explanation', author: '' });
    expect(r.stats.unplaced).toBeGreaterThan(0);
    expect(r.pgn).not.toContain('Forward variation');
  });
  it('reconstructs an omitted check reply only when it is the sole legal move', () => {
    const r = parseBook([board('5rkr/5pp1/8/R2N4/8/6K1/8/8', 0), para('1.Ne7+; 2.Rh5#')], { title: 'Forced reply', author: '', fixed: () => true, trusted: () => true });
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('Kh7');
    expect(r.pgn).toContain('Rh5#');
    expect(r.pgn).toContain('exactly one legal move');
    const ambiguous = parseBook([board('5rk1/5pp1/8/R2N4/8/6K1/8/8', 0), para('1.Ne7+; 2.Rh5#')], { title: 'Two replies', author: '', fixed: () => true, trusted: () => true });
    expect(ambiguous.pgn).not.toContain('exactly one legal move');
    const impossible = parseBook([board('5rkr/5pp1/8/R2N4/8/6K1/8/8', 0), para('1.Ne7+; 2.Kh8 Ra4 3.Kg8 Ra8')], { title: 'Impossible continuation', author: '', fixed: () => true, trusted: () => true });
    expect(impossible.pgn).not.toContain('omitted in the source');
  });
  it('detects moves inside German, French and English opening quotation marks', () => {
    const text = '„Nf3“ und ‚Ne7‘, «Bb5» and "Ra6".';
    expect(tokenize([{ text, main: false }]).filter((t) => t.k === 'move').map((t) => t.san)).toEqual(['Nf3', 'Ne7', 'Bb5', 'Ra6']);
  });
  it('does not merge atomic move fragments across different OCR origins', () => {
    const runs = joinMoveRuns([{ text: '2.Ng1-', main: true, ocr: false }, { text: 'f3 Nc6', main: true, ocr: true }]);
    expect(runs.map((r) => r.text)).toEqual(['2.Ng1-', 'f3 Nc6']);
    expect(runs.map((r) => r.ocr)).toEqual([false, true]);
  });
  it('retries a forward variation once its main-line position has been read', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6', true), para('A later alternative: 5.Nxe5 d6 6.Nf3 O-O.'), para('3.Bc4 Bc5 4.d3 Nf6 5.Nc3 d6 6.O-O', true)], { title: 'Forward variant', author: '' });
    expect(r.stats.unplaced).toBe(0);
    expect(r.stats.variations).toBeGreaterThan(0);
    expect(r.pgn).toContain('Nxe5');
    expect(r.pgn).toContain('Forward variation');
    const bad = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6', true), para('A later alternative: 5.Nxe5 d6 6.Ke5 O-O.'), para('3.Bc4 Bc5 4.d3 Nf6 5.Nc3 d6 6.O-O', true)], { title: 'Invalid forward variant', author: '' });
    expect(bad.stats.unplaced).toBeGreaterThan(0);
    expect(bad.pgn).not.toContain('Forward variation');
  });
  it('reads compact adjacent moves and double-check notation without losing the following continuation', () => {
    const r = parseBook([para('1.e4 e5 2.Bc4Nc6 3.Qh5Nf6 4.Qxf7++', true)], { title: 'Compact', author: '' });
    expect(r.stats.moves).toBe(7);
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('Qxf7#');
    const tokens = tokenize([{ text: '12.Nf6++ Kf8 13.Bh6#!', main: false }]);
    expect(tokens.filter((t) => t.k === 'move').map((t) => t.san)).toEqual(['Nf6', 'Kf8', 'Bh6']);
    expect(tokens.filter((t) => t.k === 'text').map((t) => t.raw).join('').trim()).toBe('');
    expect(tokenize([{ text: '6.c4dxc4', main: false }]).filter((t) => t.k === 'move').map((t) => t.san)).toEqual(['c4', 'dxc4']);
    expect(tokenize([{ text: '1.e2-e4 d7-d5 2.e4xd5', main: true }]).filter((t) => t.k === 'move').map((t) => t.san)).toEqual(['e2-e4', 'd7-d5', 'e4xd5']);
  });
  it('keeps diagram analysis before a return to the main game inside the same paragraph', () => {
    const mixed = para('');
    mixed.runs = [{ text: 'Analysis: 1.Qg7#. Back to the game: ', main: false }, { text: '3.Bc4 Nf6', main: true }];
    mixed.text = mixed.runs.map((r) => r.text).join('');
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Nf3 Nc6', true), board('7k/5Q2/6K1/8/8/8/8/8', 0), mixed], { title: 'Mixed paragraph', author: '', fixed: () => true, trusted: () => true });
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('Qg7#');
    expect(r.pgn).toContain('3. Bc4 Nf6');
  });
  it('recovers a unique piece-origin typo only with three legal main-line continuations and preserves the source warning', () => {
    const r = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Ne2-f3 Nc6 3.Bb5 a6', true)], { title: 'Source typo', author: '' });
    expect(r.stats.moves).toBe(6);
    expect(r.pgn).toContain('Nf3');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0].text).toContain('Ne2-f3');
    expect(r.warnings[0].text).toContain('confirmed');
    const short = parseBook([{ ...para('Game 1'), heading: true }, para('1.e4 e5 2.Ne2-f3 Nc6', true)], { title: 'Unconfirmed', author: '' });
    expect(short.pgn).not.toContain('Nf3');
  });

  it('uses prose-specified castling only when a unique castle confirms the following four moves', () => {
    const start = para('1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O Be7 6.Re1 b5 7.Bb3 d6 8.c3 h6', true);
    const r = parseBook([{ ...para('Game 1'), heading: true }, start, para('Besser war die Rochade. Nach 9.d4 Re8 10.Nbd2 Bf8 steht Schwarz sicher.')], { title: 'Castling', author: '' });
    expect(r.stats.unplaced).toBe(0);
    expect(r.pgn).toContain('8... O-O');
    expect(r.pgn).toContain('Castling specified');
    const negative = parseBook([{ ...para('Game 1'), heading: true }, start, para('Die Rochade ist nicht möglich. Nach 9.d4 Re8 10.Nbd2 Bf8 steht Schwarz sicher.')], { title: 'Negative', author: '' });
    expect(negative.pgn).not.toContain('8... O-O');
  });

  it('reads complete algebraic origins without accepting an incorrect pawn origin', () => {
    const r = parseBook([para('1.e2-e4 e7-e5 2.Ng1-f3 Nb8-c6 3.Bf1-b5 a7-a6', true)], { title: 'Long notation', author: '' });
    expect(r.stats.moves).toBe(6);
    expect(r.stats.unplaced).toBe(0);
    const bad = parseBook([{ ...para('Game 1'), heading: true }, para('1.e3-e4 e7-e5', true)], { title: 'Wrong origin', author: '' });
    expect(bad.stats.unplaced).toBeGreaterThan(0);
    expect(bad.pgn).not.toContain('1. e4 e5');
  });

  it('keeps parenthesized annotations out of the variation stack', () => {
    const r = parseBook([para('1.e2-e4 e7-e5 2.Ng1-f3(?) Nb8-c6 3.Bf1-b5 a7-a6', true)], { title: 'Notes', author: '' });
    expect(r.stats.moves).toBe(6);
    expect(r.stats.variations).toBe(0);
    expect(r.stats.nags).toBe(1);
    expect(r.pgn).toContain('Nf3 $2');
  });

  it('separates adjacent checked moves in a variation', () => {
    const tokens = tokenize([{ text: '12.Qxd7+Kxg6 13.Bd3!', main: false }]).filter((t) => t.k === 'move');
    expect(tokens.map((t) => t.san)).toEqual(['Qxd7', 'Kxg6', 'Bd3']);
  });
  it('recognizes compact castling while retaining raw text and annotations', () => {
    const tokens = tokenize([{ text: '12...00!? 13.000+', main: true }]).filter((t) => t.k === 'move');
    expect(tokens.map((t) => [t.san, t.raw, t.nags])).toEqual([['O-O', '12...00!?', '!?'], ['O-O-O', '13.000+', '']]);
    expect(tokenize([{ text: '100 2000 0.001 0000 12300', main: false }]).filter((t) => t.k === 'move')).toEqual([]);
  });

  it.each([
    ['1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.00 Be7 6.Re1 b5 7.Bb3 00', 14],
    ['1.d4 d5 2.Nc3 Nf6 3.Bf4 e6 4.Qd2 Be7 5.000 00 6.e4', 11],
  ])('continues a legal line through compact castling: %s', (text, count) => {
    const r = parseBook([para(text, true)], { title: 'Test', author: 'Test Author', shapes: false });
    expect(r.stats.unplaced).toBe(0);
    expect(r.stats.moves).toBe(count);
  });

  it.each([1900, 2000, 2006])('retains a game location followed by the year %s', (year) => {
    const r = parseBook([para('Alpha – Beta'), para(`Queenstown ${year}`), para('1.e4 e5 2.Nf3 Nc6', true)], { title: 'Test', author: 'Test Author', shapes: false });
    expect(r.games[0].headers.Site).toBe('Queenstown');
    expect(r.games[0].headers.Date).toBe(`${year}.??.??`);
  });

  it('recovers a new opening corroborated by the next trusted diagram', () => {
    const r = parseBook([board(endgame, 0), para('An earlier example.'), para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6', true), board(placement(moves), 1)],
      { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    expect(r.stats.unplaced).toBe(0);
    expect(r.games.some((g) => g.root.fen === START_FEN && g.root.children[0]?.san === 'e4')).toBe(true);
    expect(r.stats.moves).toBe(6);
  });

  it('recovers an inline opening while retaining the preceding example and its prose', () => {
    const p = {
      ...para(''),
      runs: [{ text: '1.Qg7#', main: true }, { text: ' A new opening follows: ', main: false }, { text: '1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6', main: true }],
    };
    p.text = p.runs.map((r) => r.text).join('');
    const r = parseBook([board(endgame, 0), p, board(placement(moves), 1)],
      { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    expect(r.stats.unplaced).toBe(0);
    expect(r.games.some((g) => g.root.children[0]?.san === 'Qg7#')).toBe(true);
    expect(r.games.some((g) => g.root.fen === START_FEN && g.root.children[0]?.san === 'e4')).toBe(true);
    expect(r.pgn).toContain('A new opening follows');
  });

  it('confirms the opening main line beyond long annotations and ignores bracketed alternatives', () => {
    const r = parseBook([
      board(endgame, 0), para('An earlier example.'), para('1.e4 e5', true),
      ...Array.from({ length: 10 }, () => para('An explanation of the opening.')),
      para('2.Nf3 Nc6 3.Bc4 (3.Bb5 a6) Nf6', true), board(placement(moves), 1),
    ], { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    expect(r.stats.unplaced).toBe(0);
    expect(r.games.some((g) => g.root.fen === START_FEN && g.root.children[0]?.san === 'e4')).toBe(true);
    expect(r.pgn).toContain('Bb5');
  });

  it('keeps a printed opening independent after a new heading', () => {
    const r = parseBook([board(endgame, 0), para('An earlier example.'), para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6', true),
      { ...para('A different example'), heading: true }, board(placement(moves), 1)],
    { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    // Upstream 4.0 imports the explicitly printed 1.e4 line as its own game.
    // It must not be attached to the preceding diagram.
    expect(r.games.some((g) => g.root.fen === START_FEN && g.root.children[0]?.san === 'e4')).toBe(true);
    expect(r.games.some((g) => g.root.fen.split(' ')[0] === endgame && g.root.children.some((n) => n.san === 'e4'))).toBe(false);
  });

  it.each([false, true])('keeps printed opening moves separate from an untrusted or mismatching diagram (%s)', (mismatch) => {
    const r = parseBook([board(endgame, 0), para('An earlier example.'), para('1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6', true), board(mismatch ? endgame : placement(moves), 1)],
      { title: 'Test', author: 'Test Author', shapes: false, trusted: (id) => mismatch || id === 0, fixed: (id) => mismatch || id === 0 });
    // Upstream 4.0 imports the explicitly printed 1.e4 line as its own game.
    // It must not be attached to the preceding diagram.
    expect(r.games.some((g) => g.root.fen === START_FEN && g.root.children[0]?.san === 'e4')).toBe(true);
    expect(r.games.some((g) => g.root.fen.split(' ')[0] === endgame && g.root.children.some((n) => n.san === 'e4'))).toBe(false);
  });

  it('links numbered solutions with prose before their first move in bare notation', () => {
    // Establish the book's numbering convention with a legal 20-move sequence.
    const opening = Array.from({ length: 20 }, (_, i) => `${i + 1} ${i % 2 ? 'Ng1 Ng8' : 'Nf3 Nf6'}`).join(' ');
    const r = parseBook([
      para(opening, true), board(endgame, 0, '101'), board('k7/2Q5/1K6/8/8/8/8/8', 1, '102'),
      { ...para('Solutions'), heading: true }, para('101. Mate in one. 1 Qg7#'), para('102. Finish the attack. 1 Qb7#'),
    ], { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    expect(r.stats.solved).toBe(2);
    expect(r.stats.unplaced).toBe(0);
    const exercises = r.games.filter((g) => g.headers.Exercise);
    expect(exercises.map((g) => g.root.children[0]?.san)).toEqual(['Qg7#', 'Qb7#']);
  });
  it('starts a mixed-format solution at its earliest bare move rather than a later dotted reply', () => {
    const opening = Array.from({ length: 20 }, (_, i) => `${i + 1} ${i % 2 ? 'Ng1 Ng8' : 'Nf3 Nf6'}`).join(' ');
    const r = parseBook([
      para(opening, true), board(endgame, 0, '101'), board('k7/2Q5/1K6/8/8/8/8/8', 1, '102'),
      { ...para('Solutions'), heading: true },
      para('101. Start with a check. 1 Qf6+ 1...Kg8 2 Qg7#.'),
      para('102. Start with a check. 1 Qc6+ 1...Kb8 2 Qb7#.'),
    ], { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    expect(r.stats.solved).toBe(2);
    expect(r.stats.unplaced).toBe(0);
    const exercises = r.games.filter((g) => g.headers.Exercise);
    expect(exercises.map((g) => g.root.children[0]?.san)).toEqual(['Qf6+', 'Qc6+']);
    expect(exercises.every((g) => g.root.fen.split(' ')[1] === 'w')).toBe(true);
  });

  it('does not attach unrelated numbered lists to named inline examples', () => {
    const a = board(endgame, 0, '101');
    const b = board('k7/2Q5/1K6/8/8/8/8/8', 1, '102');
    a.diagram!.caption = 'Position #101: White to play';
    b.diagram!.caption = 'Example #102: White to play';
    const r = parseBook([
      a, para('1.Qg7#', true), b, para('1.Qb7#', true),
      { ...para('An unrelated list'), heading: true },
      para('101. Another topic. 1.Qf6+'), para('102. Another topic. 1.Qc6+'),
    ], { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    const exercises = r.games.filter((g) => g.headers.Exercise);
    expect(exercises.map((g) => g.root.children[0]?.san)).toEqual(['Qg7#', 'Qb7#']);
    expect(exercises.every((g) => !g.root.comment.includes('Another topic'))).toBe(true);
  });

  it('still links solutions that explicitly name their position number', () => {
    const a = board(endgame, 0, '101');
    const b = board('k7/2Q5/1K6/8/8/8/8/8', 1, '102');
    a.diagram!.caption = 'Position #101: White to play';
    b.diagram!.caption = 'Position #102: White to play';
    const r = parseBook([a, b, { ...para('Solutions'), heading: true },
      para('Position 101. Mate in one. 1.Qg7#'), para('Position 102. Mate in one. 1.Qb7#')],
    { title: 'Test', author: 'Test Author', shapes: false, trusted: () => true, fixed: () => true });
    expect(r.stats.solved).toBe(2);
    expect(r.games.filter((g) => g.headers.Exercise).map((g) => g.root.children[0]?.san)).toEqual(['Qg7#', 'Qb7#']);
  });

});
