import { describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../src/core/chess.ts';
import { writeGame } from '../src/core/pgn.ts';
import { GameController } from '../src/web/gameModel.ts';

describe('νέα παρτίδα και «Αποθήκευση;»', () => {
  it('η κενή νέα παρτίδα στην αρχική θέση δεν θέλει αποθήκευση', () => {
    const c = new GameController();
    c.newGame();
    expect(c.dirty).toBe(false);
    c.newGame(START_FEN);
    expect(c.dirty).toBe(false);
  });

  it('θέση από διάγραμμα του PDF, χωρίς κινήσεις: θέλει αποθήκευση', () => {
    const c = new GameController();
    c.newGame('8/1KP5/p7/8/6k1/8/5r2/2R5 b - - 0 1', true);
    expect(c.dirty).toBe(true);
    expect(c.game.root.children).toHaveLength(0);
    expect(c.game.isStandardStart).toBe(false);
    // after saving, or with a new empty game, clean again
    c.markSaved();
    expect(c.dirty).toBe(false);
    c.newGame('8/1KP5/p7/8/6k1/8/5r2/2R5 b - - 0 1', true);
    c.newGame();
    expect(c.dirty).toBe(false);
  });
});

describe('καθαρισμός χρόνων και αξιολογήσεων', () => {
  const PGN = '[Event "?"]\n\n1. e4 {[%eval 0.3] [%clk 0:05:00] καλή} e5 {[%clk 0:04:59.3]} (1... c5 {[%eval 0.4] [%clk 0:04:58]}) 2. Nf3 {[%eval 0.25]} *';
  const nodes = (c: GameController) => {
    const out: Array<{ clock: string; evalText: string; comment: string }> = [];
    const walk = (n: GameController['game']['root']) => {
      out.push({ clock: n.clock, evalText: n.evalText, comment: n.comment });
      n.children.forEach(walk);
    };
    walk(c.game.root);
    return out;
  };

  it('«Χρόνων» σβήνει μόνο τα [%clk] (και στις βαριάντες), με αναίρεση', () => {
    const c = new GameController();
    expect(c.loadPgn(PGN)).toBeNull();
    c.strip({ clocks: true });
    expect(nodes(c).every((n) => !n.clock)).toBe(true);
    expect(nodes(c).filter((n) => n.evalText).length).toBe(3);
    expect(nodes(c).some((n) => n.comment === 'καλή')).toBe(true);
    c.undo();
    expect(nodes(c).filter((n) => n.clock).length).toBe(3);
  });

  it('«Αξιολογήσεων» σβήνει μόνο τα [%eval], με αναίρεση', () => {
    const c = new GameController();
    c.loadPgn(PGN);
    c.strip({ evals: true });
    expect(nodes(c).every((n) => !n.evalText)).toBe(true);
    expect(nodes(c).filter((n) => n.clock).length).toBe(3);
    expect(c.pgn()).not.toContain('%eval');
    expect(c.pgn()).toContain('%clk');
    c.undo();
    expect(nodes(c).filter((n) => n.evalText).length).toBe(3);
  });
});

describe('παρτίδα με τη μηχανή', () => {
  const sans = (c: GameController) => c.game.mainline().map((n) => n.san).join(' ');
  const move = (c: GameController, uci: string) => c.play(Position.fromFen(c.node.fen).parseUci(uci), { asMainline: true });

  it('η νέα κίνηση γίνεται η παρτίδα, και όσες ακολουθούσαν μένουν βαριάντα', () => {
    const c = GameController.fromPgn('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *').ctrl;
    c.goTo(c.game.mainline()[2]);
    move(c, 'g8f6');
    expect(sans(c)).toBe('e4 e5 Nf3 Nf6');
    expect(c.pgn()).toContain('(2... Nc6 3. Bb5 a6)');
    // the old move again: it is the game again, with everything after it
    c.back();
    move(c, 'b8c6');
    expect(sans(c)).toBe('e4 e5 Nf3 Nc6 Bb5 a6');
    expect(c.node.children.length).toBe(1);
    c.undo();
    expect(sans(c)).toBe('e4 e5 Nf3 Nf6');
  });

  it('οι κινήσεις ως μια θέση γίνονται δική τους παρτίδα, χωρίς σχόλια και βαριάντες', () => {
    const { game } = GameController.fromPgn('1. e4 {good} e5 (1... c5 2. Nf3 d6 3. d4) 2. Nf3 Nc6 *').ctrl;
    const variation = game.mainline()[0].children[1].children[0];
    expect(writeGame(game.lineTo(variation))).toMatch(/\n1\. e4 c5 2\. Nf3 \*\s*$/);
    expect(game.mainline().length).toBe(4);
    const fen = '4k3/8/8/8/8/8/4P3/4K3 b - - 0 40';
    const ending = GameController.fromPgn(`[SetUp "1"]\n[FEN "${fen}"]\n\n40... Kd7 41. e4 *`).ctrl.game;
    const own = ending.lineTo(ending.mainline()[0]);
    expect([own.startFen, own.headers.FEN]).toEqual([fen, fen]);
    expect(own.mainline().map((n) => n.san)).toEqual(['Kd7']);
  });
});
