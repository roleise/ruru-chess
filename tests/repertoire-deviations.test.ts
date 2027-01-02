import { describe, expect, it } from 'vitest';
import { parseGame } from '../src/core/pgn.ts';
import { addDeviationToGame, buildRepertoireIndex, findGameDeviation, ownerNames } from '../src/core/repertoire/deviations.ts';

describe('repertoire deviation detection', () => {
  const whiteRepPgn = `[Event "Repertoire White"]
[White "Repertoire"]
[Black "?"]
[Result "*"]

1. e4 c5 2. Nf3 d6 (2... Nc6 3. Bb5 g6) 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 *`;

  it('finds exact first deviation by opponent and by repertoire owner', () => {
    const repGame = parseGame(whiteRepPgn).game;
    const index = buildRepertoireIndex([{ id: 1, game: repGame }]);
    expect(index.detectedSide).toBe('white');

    // Opponent deviates at 2...e6 instead of 2...d6 / 2...Nc6
    const oppDevGame = parseGame('1. e4 c5 2. Nf3 e6 3. d4 cxd4 4. Nxd4 *').game;
    const d1 = findGameDeviation(index, oppDevGame);
    expect(d1).not.toBeNull();
    expect(d1!.ply).toBe(4);
    expect(d1!.moveLabel).toBe('2...e6');
    expect(d1!.deviator).toBe('black');
    expect(d1!.expected).toEqual(['d6', 'Nc6']);
    expect(d1!.played).toBe('e6');
    expect(d1!.continuationSans).toEqual(['e6', 'd4', 'cxd4', 'Nxd4']);
    expect(d1!.repGameId).toBe(1);

    // White (repertoire owner) deviates at 3. Bc4 instead of 3. d4
    const ownDevGame = parseGame('1. e4 c5 2. Nf3 d6 3. Bc4 Nf6 *').game;
    const d2 = findGameDeviation(index, ownDevGame);
    expect(d2).not.toBeNull();
    expect(d2!.ply).toBe(5);
    expect(d2!.moveLabel).toBe('3.Bc4');
    expect(d2!.deviator).toBe('white');
    expect(d2!.expected).toEqual(['d4']);
    expect(d2!.played).toBe('Bc4');
  });

  it('returns null when a game stays inside the repertoire until the end of the line or never enters', () => {
    const repGame = parseGame(whiteRepPgn).game;
    const index = buildRepertoireIndex([{ id: 1, game: repGame }]);

    // Follows book to leaf 5...a6, then plays 6. Be3 outside book depth
    const inBook = parseGame('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 *').game;
    expect(findGameDeviation(index, inBook)).toBeNull();

    // Completely unrelated opening (1. d4 d5) with default minMatchPly = 2
    const unrelated = parseGame('1. d4 d5 2. c4 e6 *').game;
    expect(findGameDeviation(index, unrelated)).toBeNull();
  });

  it('supports transpositions and excludes mistake-annotated moves when good moves exist', () => {
    const rep = parseGame('[Event "Repertoire Black"]\n\n1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 (3... c5 $4) *').game;
    const index = buildRepertoireIndex([{ id: 7, game: rep }]);
    expect(index.detectedSide).toBe('black');

    // Transposition via 1. c4 e6 2. d4 Nf6 3. Nc3 -> expects Bb4, NOT c5 ($4)
    const g = parseGame('1. c4 e6 2. d4 Nf6 3. Nc3 d5 *').game;
    const dev = findGameDeviation(index, g, { minMatchPly: 0 });
    expect(dev).not.toBeNull();
    expect(dev!.played).toBe('c4'); // ply 1 since minMatchPly=0 and rep starts with d4

    // Reaching same position in move order 1. d4 Nf6 2. c4 e6 3. Nc3 c5 flags c5 because c5 is marked ?? ($4)
    const blunderGame = parseGame('1. d4 Nf6 2. c4 e6 3. Nc3 c5 *').game;
    const dev2 = findGameDeviation(index, blunderGame);
    expect(dev2).not.toBeNull();
    expect(dev2!.expected).toEqual(['Bb4']);
    expect(dev2!.played).toBe('c5');
  });

  it('merges a deviation cleanly as a variation so re-checking reports no deviation', () => {
    const repGame = parseGame(whiteRepPgn).game;
    const idx1 = buildRepertoireIndex([{ id: 1, game: repGame }]);
    const g = parseGame('1. e4 c5 2. Nf3 e6 3. d4 cxd4 *').game;
    const dev = findGameDeviation(idx1, g)!;
    expect(dev).not.toBeNull();

    const merged = addDeviationToGame(repGame, dev.fenBefore, dev.continuationSans);
    expect(merged).toBe(true);

    // Existing mainline preserved intact
    expect(repGame.mainline().map((n) => n.san)).toEqual(['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6']);

    // Re-indexing after merge resolves the deviation
    const idx2 = buildRepertoireIndex([{ id: 1, game: repGame }]);
    expect(findGameDeviation(idx2, g)).toBeNull();
  });
});

describe('whose games these are', () => {
  const games = (...pairs: Array<[string, string]>) => pairs.map(([white, black]) => ({ white, black }));

  it('the accounts of the user, as the names are written in the games', () => {
    expect(ownerNames(games(['OwlFan', 'a'], ['b', 'owlfan'], ['c', 'Owl_2']), ['owlfan', 'owl_2']).sort()).toEqual(['OwlFan', 'Owl_2', 'owlfan']);
  });
  it('without accounts, the one who plays in most of them', () => {
    expect(ownerNames(games(['Ana', 'a'], ['b', 'Ana'], ['Ana', 'c'], ['d', 'e']), ['', 'somebody else'])).toEqual(['Ana']);
  });
  it('nobody in a collection of many players, in a match, or without names', () => {
    expect(ownerNames(games(['a', 'b'], ['c', 'd'], ['a', 'e'], ['f', 'g']), [])).toEqual([]);
    expect(ownerNames(games(['Ana', 'Bob'], ['Bob', 'Ana']), [])).toEqual([]);
    expect(ownerNames(games(['?', '?'], ['?', '?']), [''])).toEqual([]);
    expect(ownerNames([], ['ana'])).toEqual([]);
  });
});
