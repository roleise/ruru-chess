/** Playing against bots: move selection by taste, draws, results, repetition, thinking time, and the owls themselves. */
import { describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { acceptsDraw, addOutcome, allowsRepetition, avoidRepetition, isLimited, liking, limitNodes, lineScore, outcomeFor, pickBotMove, pickHuman, repetitions, styledMove, thinkMs, thinkStyle, weighted, type Taste } from '../../src/core/play/bots.ts';
import { bookMoves } from '../../src/core/play/openings.ts';
import { LEELA_BOT, OWLS, customBot, nextRival, owl } from '../../src/core/play/owls.ts';
import { clockMovetime, threatFen } from '../../src/web/play/session.ts';
import { feeling } from '../../src/web/play/faces.tsx';
import { botSpecFor } from '../../src/web/tournament/botMatch.ts';

const line = (uci: string, cp: number, san = uci) => ({ cp, mate: null, uci: [uci], san: [san] });

describe('bots', () => {
  it('lineScore: από την πλευρά που παίζει, το ματ μετρά πάνω από κάθε αξιολόγηση', () => {
    expect(lineScore({ cp: 50, mate: null }, true)).toBe(50);
    expect(lineScore({ cp: 50, mate: null }, false)).toBe(-50);
    expect(lineScore({ cp: null, mate: 3 }, true)).toBe(9997);
    expect(lineScore({ cp: null, mate: -2 }, true)).toBe(-9998);
    expect(lineScore({ cp: null, mate: -2 }, false)).toBe(9998);
  });

  it('με όριο δύναμης παίζει την κίνηση που διάλεξε η μηχανή, όχι την καλύτερη από τις γραμμές της', () => {
    // MultiPV lines keep full strength: until v4.2 the bots chose among them and a "1500" played like 2200
    const lines = [line('e2e4', 60), line('d2d4', 55), line('g1f3', 50), line('g2g4', -180)];
    const fens = [START_FEN, START_FEN.replace(' 0 1', ' 2 2')].map((f) => f.replace('PPPPPPPP', 'PPPPPPP1'));
    for (const bot of [...OWLS.filter((b) => b.id !== 'full'), customBot({ elo: 1500 }), customBot({ skill: 8 }), botSpecFor({ botId: 'custom', elo: 1500 }), botSpecFor({ botId: 'custom', elo: 900 })])
      for (const own of ['g2g4', 'a2a3']) for (let i = 0; i < 20; i++) expect(pickBotMove({ bestmove: own, lines }, bot, START_FEN, fens), bot.id).toBe(own);
    // full strength (and level 20): varies among equal moves, never the bad one
    for (const bot of [owl('full'), customBot({ skill: 20 }), LEELA_BOT]) {
      const got = new Set<string | null>();
      for (let i = 0; i < 100; i++) got.add(pickBotMove({ bestmove: 'e2e4', lines }, bot, START_FEN, fens));
      expect([...got].sort(), bot.id).toEqual(['d2d4', 'e2e4', 'g1f3']);
    }
    expect(pickBotMove({ bestmove: null, lines: [] }, OWLS[0], START_FEN, [])).toBeNull();
  });

  it('γούστο: ο επιθετικός προτιμά σαχ και αιχμαλωσίες, ο ήρεμος το ροκέ, αλλά ποτέ κίνηση καλύτερη από τη δική του', () => {
    const pos = Position.fromFen('r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
    const lines = [line('f3g5', 90, 'Ng5'), line('b1c3', 30, 'Nc3'), line('c4f7', 20, 'Bxf7+'), line('e1g1', 15, 'O-O'), line('f3e5', -200, 'Nxe5')];
    const pick = (own: string, taste: Taste, window = 70) => styledMove(own, lines, { taste, window }, pos, () => 0);
    expect(pick('b1c3', { check: 0.6, capture: 0.6 })).toBe('c4f7');
    expect(pick('b1c3', { castle: 1 }, 35)).toBe('e1g1');
    expect(pick('b1c3', { knight: 1 })).toBe('b1c3');
    // outside the window, unknown, no taste, or a mate: its own move
    expect(pick('b1c3', { castle: 1 }, 5)).toBe('b1c3');
    expect(pick('a2a3', { castle: 1 })).toBe('a2a3');
    expect(styledMove('b1c3', lines, { window: 70 }, pos, () => 0)).toBe('b1c3');
    expect(styledMove('h5f7', [{ cp: null, mate: 1, uci: ['h5f7'], san: ['Qxf7#'] }, ...lines], { taste: { capture: 1 }, window: 70 }, pos, () => 0)).toBe('h5f7');
  });

  it('τι αρέσει σε κάθε χαρακτήρα: αλλαγές, κύμα πιονιών, επίθεση στον βασιλιά, ροκέ', () => {
    const pos = Position.fromFen('r2q1rk1/ppp2ppp/2n5/3n4/3P4/2N2N2/PPPQ1PPP/R3K2R w KQ - 0 10');
    expect(liking({ trade: 1 }, pos, 'c3d5', 'Nxd5')).toBe(1);
    expect(liking({ capture: 1, knight: 0.5 }, pos, 'c3d5', 'Nxd5')).toBe(1.5);
    expect(liking({ storm: 1 }, pos, 'h2h4', 'h4')).toBe(1);
    expect(liking({ storm: 1 }, pos, 'b2b3', 'b3')).toBe(1);
    expect(liking({ storm: 1 }, pos, 'f3e5', 'Ne5')).toBe(0);
    expect(liking({ attack: 1 }, pos, 'f3g5', 'Ng5')).toBe(0);
    expect(liking({ attack: 1, queen: 1 }, pos, 'd2h6', 'Qh6')).toBe(2);
    expect(liking({ castle: 1 }, pos, 'e1c1', 'O-O-O')).toBe(1);
    expect(liking({ castle: 1 }, pos, 'e1e9', '?')).toBe(0);
  });

  it('ανθρώπινες κινήσεις: όσο συχνά τις παίζει ο κόσμος, με κλίση προς όσες του αρέσουν, ποτέ τα τυχαία', () => {
    const moves = [
      { uci: 'e2e4', san: 'e4', p: 0.6 },
      { uci: 'g1f3', san: 'Nf3', p: 0.2 },
      { uci: 'a2a4', san: 'a4', p: 0.004 },
    ];
    const share = (bot: Parameters<typeof pickHuman>[1], uci: string) => {
      let n = 0;
      for (let i = 0; i < 1000; i++) if (pickHuman(moves, bot, START_FEN, () => (i + 0.5) / 1000) === uci) n++;
      return n / 1000;
    };
    expect(share({ human: { elo: 1500, temperature: 1 } }, 'e2e4')).toBeCloseTo(0.75, 2);
    expect(share({ human: { elo: 1500, temperature: 0.5 } }, 'e2e4')).toBeCloseTo(0.9, 2);
    expect(share({ human: { elo: 1500, temperature: 1 }, taste: { knight: 1.1 } }, 'g1f3')).toBeCloseTo(0.5, 1);
    expect(share({ human: { elo: 1500, temperature: 3 } }, 'a2a4')).toBe(0);
    expect(pickHuman([], { human: { elo: 1500, temperature: 1 } }, START_FEN)).toBeNull();
  });

  it('με όριο δύναμης αφήνει την κίνησή του μόνο όταν ξαναφέρνει θέση ή οδηγεί σε νεκρή ισοπαλία', () => {
    // the king has already been on h1 and h2: the engine's move would repeat the position
    const kings = ['7k/8/8/8/8/8/5PP1/R6K w - - 0 1', '7k/8/8/8/8/8/5PPK/R7 b - - 1 1', '6k1/8/8/8/8/8/5PPK/R7 w - - 2 2'];
    const lines = [line('a1a7', 600), line('a1b1', 590), line('h2h1', 580)];
    const bot = owl('oracle');
    const back = [...kings, '6k1/8/8/8/8/8/5PP1/R6K b - - 3 2'];
    expect(pickBotMove({ bestmove: 'h2h1', lines }, bot, kings[2], kings, () => 0)).toBe('h2h1');
    expect(pickBotMove({ bestmove: 'h2h1', lines }, bot, kings[2], back, () => 0)).toBe('a1a7');
    // worse: the repetition is welcome
    const bad = lines.map((l) => ({ ...l, cp: l.cp - 900 }));
    expect(pickBotMove({ bestmove: 'h2h1', lines: bad }, bot, kings[2], back, () => 0)).toBe('h2h1');
  });

  it('weighted: πιθανότητες ανάλογες των βαρών', () => {
    expect(weighted([1, 1, 2], () => 0)).toBe(0);
    expect(weighted([1, 1, 2], () => 0.99)).toBe(2);
    expect(weighted([0, 0], () => 0.5)).toBe(0);
  });

  it('ισοπαλία, αποτέλεσμα και ρεκόρ ανά bot', () => {
    expect(acceptsDraw(-20, 40)).toBe(true);
    expect(acceptsDraw(80, 40)).toBe(false);
    // no quick draws: early on only when clearly worse
    expect([20, 0, -100].map((score) => acceptsDraw(score, 10))).toEqual([false, false, false]);
    expect(acceptsDraw(-200, 10)).toBe(true);
    expect(acceptsDraw(0, 4, true)).toBe(false);
    expect(acceptsDraw(null, 40)).toBe(false);
    expect(acceptsDraw(5, 40, true)).toBe(true);
    expect(outcomeFor('1-0', 'white')).toBe('win');
    expect(outcomeFor('1-0', 'black')).toBe('loss');
    expect(outcomeFor('1/2-1/2', 'black')).toBe('draw');
    expect(outcomeFor('*', 'black')).toBeNull();
    expect(addOutcome(undefined, 'win')).toEqual({ w: 1, d: 0, l: 0 });
    expect(addOutcome({ w: 1, d: 2, l: 3 }, 'loss')).toEqual({ w: 1, d: 2, l: 4 });
  });

  it('το πρόσωπο ακολουθεί την παρτίδα: ξάφνιασμα στην ξαφνική αλλαγή, μετά όποιος είναι καλύτερα', () => {
    expect(feeling(null, null)).toBe('calm');
    expect(feeling(null, 40)).toBe('calm');
    expect(feeling(300, 320)).toBe('happy');
    expect(feeling(-300, -320)).toBe('worried');
    expect(feeling(300, -100)).toBe('surprised');
    expect(feeling(-300, 300)).toBe('happy');
  });
});

describe('οι κουκουβάγιες', () => {
  it('είκοσι, με δικό της id και όνομα η καθεμία, σε αύξουσα δύναμη, με φράσεις σε δύο γλώσσες', () => {
    expect(OWLS.length).toBe(20);
    expect(new Set(OWLS.map((b) => b.id)).size).toBe(20);
    expect(new Set(OWLS.map((b) => b.name[1])).size).toBe(20);
    // the ids of the older bots: saved results and tournaments point to them
    for (const id of ['beginner', 'kid', 'cafe', 'student', 'club', 'attacker', 'solid', 'expert', 'master', 'full']) expect(owl(id).id).toBe(id);
    OWLS.forEach((b, i) => {
      if (i) expect(b.elo, b.id).toBeGreaterThan(OWLS[i - 1].elo);
      for (const p of [b.name, b.blurb, b.says.hi, b.says.won, b.says.lost]) expect(p[0] && p[1], b.id).toBeTruthy();
      // little text on the path
      expect(b.blurb[0].length, b.id).toBeLessThanOrEqual(45);
      if (b.strength.elo !== undefined) expect(b.strength.elo, b.id).toBeGreaterThanOrEqual(1320);
      // random moves only where the engine cannot go lower
      if (b.elo >= 1320) expect(b.blunder, b.id).toBe(0);
      expect(b.blunder, b.id).toBeLessThan(0.35);
      expect(isLimited(b), b.id).toBe(b.id !== 'full');
    });
  });

  it('κάθε ρεπερτόριο έχει μόνο νόμιμες κινήσεις και απαντά στην πρώτη κίνηση με τα δύο χρώματα', () => {
    for (const b of OWLS) {
      if (b.id === 'full') continue;
      // (an illegal move in any line throws)
      expect(bookMoves(b.openings!, START_FEN).length, b.id).toBeGreaterThan(0);
      for (const san of ['e4', 'd4', 'c4', 'Nf3']) {
        const p = Position.fromFen(START_FEN);
        p.makeMove(p.parseSan(san));
        const replies = bookMoves(b.openings!, p.fen());
        // the two weakest do not know everything
        if (OWLS.indexOf(b) > 1) expect(replies.length, `${b.id} 1.${san}`).toBeGreaterThan(0);
        for (const uci of replies) expect(p.parseUci(uci), `${b.id} 1.${san} ${uci}`).not.toBe(0);
      }
    }
  });

  it('η Mimi αντιγράφει: της αρέσει το κομμάτι που στέκεται απέναντι από το ίδιο του αντιπάλου', () => {
    const p = Position.fromFen(START_FEN);
    for (const san of ['e4', 'e5', 'Nf3']) p.makeMove(p.parseSan(san));
    const likes = (san: string) => liking({ mirror: 1 }, p, p.moveToUci(p.parseSan(san)), san);
    expect(likes('Nf6')).toBe(1);
    expect(likes('Nc6')).toBe(0);
    expect(likes('d5')).toBe(0);
    // whatever she sees first, she answers with the same
    for (const san of ['e4', 'd4', 'c4', 'Nf3', 'g3', 'b3', 'Nc3']) {
      const q = Position.fromFen(START_FEN);
      const m = q.parseSan(san);
      const uci = q.moveToUci(m);
      q.makeMove(m);
      expect([...new Set(bookMoves(owl('mimic').openings!, q.fen()))]).toEqual([uci.replace(/\d/g, (d) => String(9 - Number(d)))]);
    }
  });

  it('το ρεπερτόριο βρίσκει τη θέση και με άλλη σειρά κινήσεων', () => {
    const rep = { white: [], black: ['d4 d5 c4 e6'] };
    const at = (sans: string[]) => {
      const p = Position.fromFen(START_FEN);
      for (const s of sans) p.makeMove(p.parseSan(s));
      return bookMoves(rep, p.fen());
    };
    expect(at(['d4', 'd5', 'c4'])).toEqual(['e7e6']);
    expect(at(['c4', 'd5', 'd4'])).toEqual(['e7e6']);
    expect(at(['e4'])).toEqual([]);
    expect(() => bookMoves({ white: ['e5'], black: [] }, START_FEN)).toThrow();
  });

  it('θέσεις ανά κίνηση: περισσότερες όσο ανεβαίνει η δύναμη, σταθερές σε κάθε υπολογιστή, χωρίς όριο μόνο η τελευταία', () => {
    const nodes = OWLS.map((b) => limitNodes(b.strength));
    expect(nodes.at(-1)).toBe(0);
    for (let i = 1; i < nodes.length - 1; i++) expect(nodes[i]).toBeGreaterThanOrEqual(nodes[i - 1]);
    expect(limitNodes({ elo: 1320 })).toBeGreaterThanOrEqual(671);
    expect(limitNodes({ elo: 2100 })).toBeGreaterThanOrEqual(8499);
    expect(limitNodes({ elo: 2700 })).toBeGreaterThanOrEqual(50580);
    expect(limitNodes({ skill: 20 })).toBe(0);
    expect(limitNodes({})).toBe(0);
  });

  it('επόμενος αντίπαλος: μετά την πιο δυνατή που νίκησες, ύστερα όσες έμειναν πίσω', () => {
    const won = { w: 1, d: 0, l: 0 };
    expect(nextRival({})?.id).toBe('chick');
    expect(nextRival({ chick: won, mimic: { w: 0, d: 2, l: 5 } })?.id).toBe('mimic');
    expect(nextRival({ cafe: won })?.id).toBe('student');
    expect(nextRival({ full: won })?.id).toBe('chick');
    // not much weaker than the user, when their strength is known
    expect([100, 1230, 1650, 9999].map((elo) => nextRival({}, elo)?.id)).toEqual(['chick', 'cafe', 'sprinter', 'full']);
    expect([{ chick: won }, { sprinter: won }, { wall: won }].map((stats) => nextRival(stats, 1650)?.id)).toEqual(['sprinter', 'attacker', 'romantic']);
    expect(nextRival(Object.fromEntries(OWLS.map((b) => [b.id, won])))).toBeNull();
  });
});

describe('αποφυγή επανάληψης', () => {
  it('όταν δεν είναι χειρότερα, αφήνει την κίνηση που ξαναφέρνει θέση για ισοδύναμη καινούργια', () => {
    const c = [
      { uci: 'a1a2', score: 0, seen: 2 },
      { uci: 'a1a3', score: -5, seen: 0 },
      { uci: 'h2h4', score: -150, seen: 0 },
    ];
    for (let i = 0; i < 20; i++) expect(avoidRepetition(c, 12, Math.random)).toBe('a1a3');
  });
  it('ανάμεσα σε ίσες καινούργιες κινήσεις δεν διαλέγει πάντα την πρώτη', () => {
    const c = [
      { uci: 'a1a2', score: 0, seen: 0 },
      { uci: 'a1a3', score: 0, seen: 0 },
      { uci: 'a1a4', score: 0, seen: 0 },
    ];
    const got = new Set<string | null>();
    for (let i = 0; i < 60; i++) got.add(avoidRepetition(c, 12, Math.random));
    expect(got.size).toBeGreaterThan(1);
  });
  it('όταν είναι χειρότερα ή βλέπει ματ, κρατά τη δική του επιλογή', () => {
    expect(avoidRepetition([{ uci: 'a1a2', score: -80, seen: 2 }, { uci: 'a1a3', score: -85, seen: 0 }], 12)).toBeNull();
    expect(avoidRepetition([{ uci: 'h5f7', score: 9990, seen: 0 }], 12)).toBeNull();
    expect(avoidRepetition([], 12)).toBeNull();
  });

  it('όποια κερδίζει δεν αφήνει ούτε τον βασιλιά που φεύγει από τα σαχ να κάνει την τρίτη επανάληψη', () => {
    const game =
      'e4 e5 Nc3 Nf6 Nf3 Bb4 a3 Bxc3 Qe2 Bd4 Nxd4 exd4 e5 Nd5 c4 Ne7 c5 O-O Qd3 Nbc6 Qe4 Ng6 d3 Re8 h4 Rxe5 Qxe5 Ngxe5 Bf4 d6 cxd6 Qxd6 f3 Bf5 Be2 Re8 O-O-O Qc5+ Kd2 Qa5+ Kc2 Qc5+ Kd2 Qa5+ Kc1';
    const p = Position.fromFen(START_FEN);
    const fens = [p.fen()];
    for (const san of game.split(' ')) {
      p.makeMove(p.parseSan(san));
      fens.push(p.fen());
    }
    // the position after ...Qc5+ has been there only once: it is the one after Kd2 that would come for the third time
    const draws = allowsRepetition(p.fen(), fens);
    expect(draws('a5c5')).toBe(true);
    expect(['e5d3', 'c6b4', 'a5a4'].filter(draws)).toEqual([]);
    expect(allowsRepetition(START_FEN, [START_FEN])('e2e4')).toBe(false);
  });
});

describe('παιχνίδι', () => {
  it('τριπλή επανάληψη: μετρά τη θέση χωρίς τους μετρητές κινήσεων', () => {
    const p = Position.fromFen(START_FEN);
    const fens = [p.fen()];
    for (const u of ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8']) {
      p.makeMove(p.parseUci(u));
      fens.push(p.fen());
    }
    expect(repetitions(fens)).toBe(3);
    expect(repetitions(fens.slice(0, 5))).toBe(2);
    expect(repetitions([])).toBe(0);
  });

  it('απειλή: η ίδια θέση με τον αντίπαλο στη σειρά, όχι όταν υπάρχει σαχ', () => {
    expect(threatFen(START_FEN)?.split(' ')[1]).toBe('b');
    expect(threatFen('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3')).toBeNull();
  });

  it('χρόνος σκέψης με ρολόι: λίγος όταν μένει λίγος, ποτέ κάτω από 100 ms', () => {
    expect(clockMovetime(300_000, 0, 500)).toBeLessThanOrEqual(750);
    expect(clockMovetime(5_000, 0, 500)).toBeLessThan(500);
    expect(clockMovetime(100, 0, 500)).toBe(100);
  });
});

describe('ρυθμός σκέψης', () => {
  const mid = () => 0.5; // no randomness
  const base = { legal: 30, ply: 24 };

  it('κάθε χαρακτήρας έχει τον δικό του ρυθμό: ο Rocky γρήγορα, η Selma πιο αργά', () => {
    expect(thinkMs(thinkStyle(owl('cafe')), base, mid)).toBeLessThan(thinkMs(thinkStyle(owl('solid')), base, mid));
    for (const b of OWLS) {
      const s = thinkStyle(b);
      const t = thinkMs(s, base, mid);
      expect(t).toBeGreaterThanOrEqual(s.min);
      expect(t).toBeLessThanOrEqual(s.max);
    }
  });

  it('γρήγορα στη θεωρία, στη μόνη κίνηση και όταν ξαναπαίρνει κομμάτι· αργότερα στις δύσκολες θέσεις', () => {
    const s = thinkStyle(owl('expert'));
    const normal = thinkMs(s, { ...base, scores: [20, -60] }, mid);
    expect(thinkMs(s, { ...base, book: true }, mid)).toBeLessThan(normal);
    expect(thinkMs(s, { ...base, legal: 1 }, mid)).toBeLessThan(normal);
    expect(thinkMs(s, { ...base, scores: [20, -60], recapture: true }, mid)).toBeLessThan(normal);
    // many equal choices or a single saving move: thinks longer
    expect(thinkMs(s, { ...base, scores: [20, 10, 0, -5] }, mid)).toBeGreaterThan(normal);
    expect(thinkMs(s, { ...base, scores: [20, -250] }, mid)).toBeGreaterThan(normal);
    expect(thinkMs(s, { ...base, scores: [20, -60], prevScore: 250 }, mid)).toBeGreaterThan(normal);
  });

  it('με ρολόι δεν κινδυνεύει η σημαία', () => {
    const s = thinkStyle(owl('master'));
    expect(thinkMs(s, { ...base, scores: [20, 10, 0, -5], clock: { left: 10_000, inc: 0 } }, mid)).toBeLessThanOrEqual(400);
    expect(thinkMs(s, { ...base, clock: { left: 1000, inc: 0 } }, mid)).toBe(150);
  });
});
