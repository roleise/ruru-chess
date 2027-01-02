import { describe, expect, it } from 'vitest';
import { parseGame, parseGames, writeGame, writeMovetext, findGameStarts, parseComment } from '../src/core/pgn.ts';
import { encodeGame, decodeGame, encodeMovetext, createIndexSink, replayMainline, GF_VARIATIONS, GF_COMMENTS } from '../src/core/codec.ts';
import { Position, START_FEN } from '../src/core/chess.ts';

const SAMPLE = `[Event "Test, \\"quoted\\""]
[Site "Θεσσαλονίκη"]
[Date "2024.05.01"]
[Round "1"]
[White "Παπαδόπουλος, Γιώργος"]
[Black "Smith, John"]
[Result "1-0"]
[WhiteElo "2100"]

{Σχόλιο παρτίδας} 1. e4 e5 2. Nf3 {[%csl Rd4][%cal Gf3e5] ο ίππος} Nc6 (2... d6 {Philidor} 3. d4 (3. Bc4 Be7) 3... exd4 $6) (2... Nf6 3. Nxe5) 3. Bb5 a6!? 4. Ba4 $1 Nf6 5. O-O {[%clk 0:59:30]} Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 1-0`;

describe('PGN', () => {
  it('διαβάζει κεφαλίδες, βαριάντες, σχόλια, σύμβολα και γραφικά', () => {
    const { game, error } = parseGame(SAMPLE);
    expect(error).toBeNull();
    expect(game.headers.Event).toBe('Test, "quoted"');
    expect(game.headers.White).toBe('Παπαδόπουλος, Γιώργος');
    expect(game.root.comment).toBe('Σχόλιο παρτίδας');
    const main = game.mainline();
    expect(main.length).toBe(17);
    expect(main[2].san).toBe('Nf3');
    expect(main[2].comment).toBe('ο ίππος');
    expect(main[2].shapes).toEqual([
      { color: 'R', from: 0x33, to: 0x33 },
      { color: 'G', from: 0x25, to: 0x44 },
    ]);
    // variations after 2.Nf3
    expect(main[2].children.map((c) => c.san)).toEqual(['Nc6', 'd6', 'Nf6']);
    const d6 = main[2].children[1];
    expect(d6.comment).toBe('Philidor');
    expect(d6.children[0].children.map((c) => c.san)).toEqual(['exd4', 'Be7'].slice(0, 1).concat([]));
    expect(d6.children.map((c) => c.san)).toEqual(['d4', 'Bc4']);
    expect(d6.children[0].children[0].nags).toEqual([6]);
    expect(main[5].nags).toEqual([5]);
    expect(main[6].nags).toEqual([1]);
    expect(main[8].clock).toBe('0:59:30');
  });

  it('στρογγυλό ταξίδι PGN → δέντρο → PGN', () => {
    const { game } = parseGame(SAMPLE);
    const out = writeGame(game);
    const again = parseGame(out).game;
    expect(writeGame(again)).toBe(out);
    expect(out.split('\n').every((l) => l.length <= 80)).toBe(true);
    const flat = writeGame(game, { maxLine: 0 });
    expect(flat).toContain('(2... d6 {Philidor} 3. d4 (3. Bc4 Be7) 3... exd4 $6)');
    expect(flat).toContain('{[%csl Rd4] [%cal Gf3e5] ο ίππος}');
  });

  it('χωρίζει πολλές παρτίδες και αντέχει σχόλια με αγκύλες', () => {
    const text = SAMPLE + '\n\n[Event "B"]\n[Result "*"]\n\n1. d4 {σχόλιο\n[%clk 0:01:00] συνέχεια} d5 *\n\n[Event "C"]\n\n1. c4 *\n';
    expect(findGameStarts(text).length).toBe(3);
    const games = parseGames(text);
    expect(games.map((g) => g.game.headers.Event)).toEqual(['Test, "quoted"', 'B', 'C']);
    expect(games[1].game.mainline()[0].clock).toBe('0:01:00');
  });

  it('σταματά σε άκυρη κίνηση με μήνυμα', () => {
    const r = parseGame('[Event "x"]\n\n1. e4 e5 2. Ke3 Nc6 *');
    expect(r.error).toContain('Ke3');
    expect(r.game.mainline().length).toBe(2);
  });

  it('λέξη όπως «toString» ανάμεσα στις κινήσεις δεν γίνεται σύμβολο (NAG)', () => {
    const r = parseGame('[Event "x"]\n\n1. e4 toString e5 *');
    expect(r.error).toContain('toString');
    expect(r.game.mainline().map((n) => n.nags)).toEqual([[]]);
    expect(writeMovetext(r.game)).not.toContain('function');
  });

  it('θέση FEN και κολλητοί αριθμοί κινήσεων', () => {
    const r = parseGame('[FEN "8/8/8/8/8/5k2/8/4K2R w K - 0 40"]\n[SetUp "1"]\n\n40.O-O Kg4 41.Kh2 *');
    expect(r.error).toBeNull();
    // the rook on f1 gives check to the king on f3
    expect(r.game.mainline().map((n) => n.san)).toEqual(['O-O+', 'Kg4', 'Kh2']);
    expect(writeGame(r.game)).toContain('40. O-O+ Kg4 41. Kh2 *');
  });

  it('ετικέτα με μη λατινικό όνομα: κρατιέται, και οι επόμενες ετικέτες και οι κινήσεις διαβάζονται', () => {
    const pgn = '[Event "E"]\n[Σχόλιο "x y"]\n[Ελο_2 "5"]\n[White "Λευκός"]\n[Result "1-0"]\n\n1. e4 e5 1-0';
    const { game, error } = parseGame(pgn);
    expect(error).toBeNull();
    expect(game.headers['Σχόλιο']).toBe('x y');
    expect(game.headers['Ελο_2']).toBe('5');
    expect(game.headers.White).toBe('Λευκός');
    expect(game.headers.Result).toBe('1-0');
    expect(game.mainline().map((n) => n.san)).toEqual(['e4', 'e5']);
    expect(writeGame(game)).toContain('[Σχόλιο "x y"]');
  });

  it('καθαρίζει αόρατους και ειδικούς Unicode χαρακτήρες από επικόλληση (Lichess/web)', () => {
    const dirty =
      '\uFEFF\u200B[Event "Pasted"]\n[White "A"]\n[Black "B"]\n[Result "1-0"]\n\n' +
      '\u200C1.\u00A0e4\u2800e5\u200B 2.\u00A0Nf\u200D3 Nc6 3. Bb5\u200B a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. d4\u2020 Bg4 10. h3 Bh5 1-0';
    const { game, error } = parseGame(dirty);
    expect(error).toBeNull();
    expect(game.headers.Event).toBe('Pasted');
    expect(game.mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7',
      'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O', 'd4', 'Bg4', 'h3', 'Bh5',
    ]);

    const mateDagger = '1. f3\u00A0e5 2. g4\u2800Qh4\u2021 0-1';
    const r2 = parseGame(mateDagger);
    expect(r2.error).toBeNull();
    expect(r2.game.mainline().map((n) => n.san)).toEqual(['f3', 'e5', 'g4', 'Qh4#']);
  });

  it('εντολές σχολίων', () => {
    const c = parseComment('κείμενο [%eval 0.35] [%emt 0:00:05] τέλος');
    expect(c.text).toBe('κείμενο τέλος');
    expect(c.evalText).toBe('0.35');
    expect(c.emt).toBe('0:00:05');
  });
});

describe('codec', () => {
  it('δέντρο → tokens → δέντρο', () => {
    const { game } = parseGame(SAMPLE);
    const enc = encodeGame(game);
    expect(enc.flags & GF_VARIATIONS).toBeTruthy();
    expect(enc.flags & GF_COMMENTS).toBeTruthy();
    const back = decodeGame(enc.tokens, enc.comments, START_FEN);
    back.headers = game.headers;
    expect(writeGame(back)).toBe(writeGame(game));
  });

  it('γρήγορη κωδικοποίηση από PGN = κωδικοποίηση δέντρου', () => {
    const { game } = parseGame(SAMPLE);
    const body = SAMPLE.indexOf('{Σχόλιο');
    const pos = new Position();
    const sink = createIndexSink(40);
    const fast = encodeMovetext(SAMPLE, body, SAMPLE.length, null, pos, sink);
    expect(fast.error).toBeNull();
    expect(fast.plies).toBe(17);
    expect(fast.result).toBe('1-0');
    const decoded = decodeGame(fast.tokens, fast.comments, START_FEN);
    decoded.headers = game.headers;
    expect(writeGame(decoded)).toBe(writeGame(game));
    // index: positions before each move + final position
    expect(sink.count).toBe(18);
    const p = Position.start();
    expect([sink.hashHi[0], sink.hashLo[0]]).toEqual([p.hashHi, p.hashLo]);
    // main line replay
    const seen: number[] = [];
    replayMainline(fast.tokens, new Position(), null, (_pos, ply) => {
      seen.push(ply);
    });
    expect(seen.length).toBe(18);
  });

  it('παραλείπει άκυρη βαριάντα χωρίς να χαλάσει την κύρια γραμμή', () => {
    const text = '1. e4 (1. Ke2 Ke7) (1. d4 Kxx 2. c4) e5 2. Nf3 *';
    const r = encodeMovetext(text, 0, text.length, null, new Position(), null);
    expect(r.error).toBeNull();
    const g = decodeGame(r.tokens, r.comments);
    expect(g.mainline().map((n) => n.san)).toEqual(['e4', 'e5', 'Nf3']);
    expect(g.root.children.map((n) => n.san)).toEqual(['e4', 'd4']);
  });
});

describe('moves copied from a page or a book', () => {
  const moves = (text: string) => {
    const [r] = parseGames(text);
    return { sans: r.game.mainline().map((n) => n.san), error: r.error };
  };

  it('reads figurines as pieces, and never as pawn moves', () => {
    expect(moves('1. ♘f3 d5 2. g3 ♞f6 3. ♗g2 e6 4. O-O ♝e7').sans).toEqual(['Nf3', 'd5', 'g3', 'Nf6', 'Bg2', 'e6', 'O-O', 'Be7']);
    expect(moves('1.♙e4 ♟e5 2.♘\uFE0Ef3').sans).toEqual(['e4', 'e5', 'Nf3']);
  });

  it('reads a black move after dots without a number', () => {
    expect(moves('1. d4 ...Nf6 2. c4 …e6').sans).toEqual(['d4', 'Nf6', 'c4', 'e6']);
  });

  it('ignores signs that are not seen, and takes thin spaces and long dashes for plain ones', () => {
    const want = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O', 'Nf6'];
    const text = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O Nf6 1-0';
    for (const hidden of ['\u200B', '\u200E', '\u200F', '\u202A', '\u2060', '\u2066', '\uFEFF']) {
      expect(moves(hidden + text + hidden)).toEqual({ sans: want, error: null });
      expect(moves(text.replaceAll(' ', ` ${hidden}`))).toEqual({ sans: want, error: null });
    }
    for (const space of ['\u00A0', '\u2009', '\u202F', '\u3000']) expect(moves(text.replaceAll(' ', space))).toEqual({ sans: want, error: null });
    for (const dash of ['\u2011', '\u2013', '\u2014', '\u2212']) {
      const r = parseGames(text.replaceAll('-', dash))[0];
      expect(r.error).toBeNull();
      expect(r.game.headers.Result).toBe('1-0');
      expect(r.game.mainline().map((n) => n.san)).toEqual(want);
    }
  });

  it('reads a draw written with the sign for a half', () => {
    for (const draw of ['½-½', '½\u2013½', '½', '1/2', '1/2-1/2']) {
      const r = parseGames(`1. e4 e5 ${draw}`)[0];
      expect([r.error, r.game.headers.Result]).toEqual([null, '1/2-1/2']);
    }
  });

  it('stops at an unknown letter instead of playing a pawn move', () => {
    for (const text of ['1. e4 e5 2. \u0399f3', '1. e4 e5 2. nf3', '1. e4 e5 2. zf3']) {
      const r = moves(text);
      expect(r.sans).toEqual(['e4', 'e5']);
      expect(r.error).toContain('f3');
    }
  });
});
