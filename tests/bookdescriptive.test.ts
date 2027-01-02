import { describe, expect, it } from 'vitest';
import { Position } from '../src/core/chess.ts';
import { descriptiveMove, longMove, squeezeDescriptive } from '../src/core/descriptive.ts';
import { countTrappedMoves, extractTrappedVariations, normalizeBookText, parseBook, type BookParagraph } from '../src/core/bookparse.ts';
import { WinOcr } from '../src/server/books/ocr.ts';

const san = (fen: string, text: string) => {
  const pos = Position.fromFen(fen);
  const m = descriptiveMove(pos, text);
  return m ? pos.san(m) : null;
};
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

describe('περιγραφική σημειογραφία', () => {
  it('οι γραμμές μετρούν από τη μεριά αυτού που παίζει', () => {
    expect(san(START, 'P-K4')).toBe('e4');
    expect(san('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'P-K4')).toBe('e5');
    expect(san(START, 'Kt-KB3')).toBe('Nf3');
    expect(san(START, 'N-QB3')).toBe('Nc3');
  });

  it('στήλη χωρίς πλευρά (B3 = QB3 ή KB3): αποφασίζει η νομιμότητα', () => {
    // only the g1 knight can reach f3, only the f1 bishop can reach c4
    expect(san(START, 'Kt-B3')).toBeNull(); // Nc3 and Nf3: ambiguous
    expect(san('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'B-B4')).toBe('Bc4');
  });

  it('αιχμαλωσίες με το κομμάτι-στόχο, και διευκρινίσεις', () => {
    const fen = 'rnbqkbnr/ppp1pppp/8/3p4/2P1P3/8/PP1P1PPP/RNBQKBNR w KQkq - 0 3';
    expect(san(fen, 'PxP')).toBeNull(); // cxd5 or exd5
    expect(san(fen, 'BPxP')).toBe('cxd5');
    expect(san(fen, 'KPxP')).toBe('exd5');
    expect(san('rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', 'KtxP')).toBe('Nxe5');
  });

  it('ροκέ, προαγωγή, πύργοι με διευκρίνιση', () => {
    expect(san('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'Castles')).toBeNull(); // both legal
    expect(san('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'Castles(K)')).toBe('O-O');
    expect(san('4k3/1P6/8/8/8/8/8/4K3 w - - 0 1', 'P-Kt8(Q)')).toBe('b8=Q+');
    expect(san('4k3/1P6/8/8/8/8/8/4K3 w - - 0 1', 'P-Kt8=Kt')).toBe('b8=N');
    expect(san('4k3/8/8/8/8/8/8/R3K2R w - - 0 1', 'KR-Q1')).toBe('Rd1'); // disambiguation only applies when an ambiguity remains
    expect(san('4k3/8/8/8/8/8/8/R4RK1 w - - 0 1', 'KR-K1')).toBe('Rfe1+');
    expect(san('4k3/8/8/8/8/8/8/R4RK1 w - - 0 1', 'QR-K1')).toBe('Rae1+');
    expect(san('4k3/8/8/8/8/8/8/R4RK1 w - - 0 1', 'R(Q1)-K1')).toBeNull(); // no rook on d1
    expect(san('4k3/8/8/8/8/8/8/R4RK1 w - - 0 1', 'R(R1)-K1')).toBe('Rae1+');
  });

  it('τα λάθη του OCR: κενά, παύλες, «X», «I» αντί για 1', () => {
    expect(squeezeDescriptive('1. P—K 4 Kt — K B 3 2. Q x P P XP K—BI')).toBe('1. P-K4 Kt-KB3 2. QxP PxP K-B1');
    expect(normalizeBookText('I.Qa4+ wins')).toBe('1.Qa4+ wins');
  });

  it('παρτίδα σε περιγραφική γίνεται αλγεβρική', () => {
    const p = (text: string): BookParagraph => ({ page: 1, indent: 0, heading: false, caption: false, runs: [{ text, main: false }], text });
    const res = parseBook([p('1. P-K4 P-K4 2. Kt-KB3 Kt-QB3 3. B-Kt5 P-QR3 4. BxKt QPxB 5. Castles B-KKt5 6. P-KR3 P-KR4 7. PxB PxP 8. Kt-K1 Q-R5 9. P-KB3 P-Kt6 10. Q-K2 Q-R7 ch')], { title: 'T', author: '' });
    expect(res.stats.moves).toBe(20);
    expect(res.pgn.replace(/\s+/g, ' ')).toContain('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc6 dxc6 5. O-O Bg4 6. h3 h5 7. hxg4 hxg4 8. Ne1 Qh4 9. f3 g3 10. Qe2 Qh2#');
    expect(res.pgn).not.toContain('{ch}');
  });

  it('κίνηση του Μαύρου που έχασε τις τελείες («4. B—R 4», σχόλιο, «4. Kt—B 3»): απάντηση όταν ακολουθεί η επόμενη του Λευκού', () => {
    const p = (text: string, main = false): BookParagraph => ({ page: 1, indent: 0, heading: false, caption: false, runs: [{ text, main }], text });
    const game = (main: boolean, alt: string, next: string) =>
      parseBook(
        [p('1. P—K 4 P—K 4 2. Kt—K B 3 Kt—Q B 3 3. B—Kt 5 P—Q R 3', main), p('4. B—R 4', main), p('The usual retreat, keeping the pin.'), p(alt, main), p('A natural developing move.'), p(next, main)],
        { title: 'T', author: '' },
      )
        .pgn.replace(/\[[^\]]*\]\s*/g, '')
        .replace(/\s+/g, ' ');
    // without bold (OCR) and with bold
    for (const main of [false, true]) expect(game(main, '4. Kt—B 3', '5. Castles B—K 2 6. R—K 1 P—Q Kt 4')).toContain('4... Nf6 {A natural developing move.} 5. O-O Be7 6. Re1 b5');
    // an alternative for White followed by Black's reply (also legal for Black) stays a variation
    expect(game(true, '4. Kt—B 3 Kt—B 3', '4. ... Kt—B 3 5. Castles B—K 2')).toContain('4. Ba4 {The usual retreat, keeping the pin.} (4. Nc3 Nf6');
  });

  it('OCR στην περιγραφική: σκόρπιες τελείες στον αριθμό του Μαύρου, παύλα που χάθηκε ή ανακατεμένη («4. ....Kt—B 3», «KtK B 3», «Kt-—K B 3», «！»)', () => {
    const p = (text: string): BookParagraph => ({ page: 1, indent: 0, heading: false, caption: false, runs: [{ text, main: false }], text });
    for (const v of ['4. ....Kt—B 3', '4. . Kt—B 3', '4.. ..Kt—B 3', '4. . .. .Kt—B 3', '4. ...KtK B 3', '4. ... Kt-—K B 3', '4. ... Kt—B 3！']) {
      const res = parseBook([p('1. P—K 4 P—K 4 2. Kt—K B 3 Kt—Q B 3 3. B—Kt 5 P—Q R 3 4. B—R 4'), p(`Instead ${v}; 5. Castles, B—K 2 is a quiet line.`)], { title: 'T', author: '' });
      expect(res.pgn.replace(/\s+/g, ' ')).toMatch(/4\.\.\. Nf6 (?:\$1 )?5\. O-O Be7/);
    }
  });
});

describe('πλήρης αλγεβρική σημειογραφία', () => {
  const long = (fen: string, text: string) => {
    const pos = Position.fromFen(fen);
    const m = longMove(pos, text);
    return m ? pos.san(m) : null;
  };
  const p = (text: string): BookParagraph => ({ page: 1, indent: 0, heading: false, caption: false, runs: [{ text, main: false }], text });
  const moves = (pgn: string) => pgn.replace(/\[[^\]]*\]\s*/g, '').replace(/\s+/g, ' ').trim();

  it('η αφετηρία λέει το κομμάτι (το γράμμα αγνοείται), με προαγωγή και ροκέ', () => {
    expect(long(START, 'g1-f3')).toBe('Nf3');
    expect(long(START, 'Bg1-f3')).toBe('Nf3');
    expect(long(START, 'e2-e4')).toBe('e4');
    expect(long(START, 'e2-e5')).toBeNull();
    expect(long('4k3/1P6/8/8/8/8/8/4K3 w - - 0 1', 'b7-b8')).toBe('b8=Q+');
    expect(long('4k3/1P6/8/8/8/8/8/4K3 w - - 0 1', 'b7-b8N')).toBe('b8=N');
    expect(long('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1-g1')).toBe('O-O');
    // (αφετηρία διαβασμένη λάθος: η μόνη νόμιμη κίνηση προς τον προορισμό από την ίδια στήλη ή γραμμή)
    expect(long('rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 3', 'b2-c3')).toBe('Nc3');
  });

  it('παρτίδα σε πλήρη αλγεβρική γίνεται σύντομη (figurines, «x» και «:» για την αιχμαλωσία, μηδενικά στο ροκέ)', () => {
    const r = parseBook(
      [p('1. d2–d4 d7–d5 2. c2–c4 e7–e6 3. ♘b1–c3 ♘g8–f6 4. ♗c1–g5 ♘b8–d7 5. e2–e3 ♗f8–e7 6. ♘g1–f3 0–0 7. ♕d1–c2 b7–b6 8. c4xd5 e6:d5 9. ♗f1–d3 ♗c8–b7 10. 0–0–0 c7–c5 11. h2–h4 c5–c4')],
      { title: 'T', author: '' },
    );
    expect(moves(r.pgn)).toBe('1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Nbd7 5. e3 Be7 6. Nf3 O-O 7. Qc2 b6 8. cxd5 exd5 9. Bd3 Bb7 10. O-O-O c5 11. h4 c4 *');
  });

  it('το OCR: σύμβολα χαμένα ή μπερδεμένα, «l» για 1, «=» για παύλα, και κενό αντί για παύλα όταν το κείμενο είναι πλήρης αλγεβρική', () => {
    const r = parseBook([p('1. d2 d4 d7-d5 2.c2 c4 e7—e6 3. öb1—c3 Qg8—f6 4. Acl—g5 Qb8-d7 5. e2—e3 Af8-e7 6. hg1—f3 0-0 7. W/dI—c2 b7=b6')], { title: 'T', author: '' });
    expect(moves(r.pgn)).toBe('1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Nbd7 5. e3 Be7 6. Nf3 O-O 7. Qc2 b6 *');
  });

  it('χωρίς έντονα: οι παράγραφοι που αρχίζουν με κινήσεις σε πλήρη αλγεβρική είναι η παρτίδα, οι σύντομες του σχολίου βαριάντες', () => {
    const r = parseBook(
      [
        p('1. d2–d4 d7-d5 2. c2-c4 e7-e6 3.b1-c3 g8-f6 4.c1-g5 b8-d7 5. e2-e3 f8-e7 6.g1-f3 0-0 7.d1-c2 b7-b6'),
        p('The opponents continue their principled opening debate. As we have already mentioned, modern theory prefers 7...c5.'),
        p('8. c4xd5 e6xd5 9.f1–d3 c8-b7'),
      ],
      { title: 'T', author: '' },
    );
    const t = moves(r.pgn);
    expect(t).toContain('7. Qc2 b6');
    expect(t).toContain('7... c5)');
    expect(t).toContain('8. cxd5 exd5 9. Bd3 Bb7');
  });

  it('και όταν το OCR βρήκε έντονο μόνο ένα κομμάτι της γραμμής («1. d2-d4»)', () => {
    const first = '1. d2-d4 d7-d5 2. c2-c4 e7-e6 3.b1-c3 g8-f6';
    const r = parseBook(
      [
        { ...p(first), runs: [{ text: '1. d2-d4', main: true }, { text: first.slice(8), main: false }] },
        p('As we have already mentioned, modern theory prefers 3...c5.'),
        p('4.c1-g5 b8-d7'),
      ],
      { title: 'T', author: '' },
    );
    expect(moves(r.pgn)).toBe('1. d4 d5 2. c4 e6 3. Nc3 Nf6 ({As we have already mentioned, modern theory prefers} 3... c5) 4. Bg5 Nbd7 *');
  });

  it('σε βιβλίο με σύντομη σημειογραφία η διαδρομή μέσα στο κείμενο μένει σχόλιο, με το κομμάτι της', () => {
    const r = parseBook([p('1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 White plans Nf3-h4-f5 and Bb5-a4, with the bishop on the a1-h8 diagonal.')], { title: 'T', author: '' });
    expect(r.stats.moves).toBe(6);
    expect(r.pgn).toContain('Nf3-h4-f5 and Bb5-a4');
    expect(r.pgn).toContain('a1-h8 diagonal');
  });
});

describe.runIf(process.platform === 'win32')('OCR των Windows', () => {
  it('το script ξεκινά και βρίσκει γλώσσα', async () => {
    const ocr = new WinOcr(null);
    try {
      const r = await ocr.ready;
      expect(r.pages).toBe(0);
      expect(typeof r.lang).toBe('string');
    } finally {
      ocr.close();
    }
  }, 30000);
});

describe('πλήρης αλγεβρική: ολόκληρο βιβλίο από OCR', () => {
  const long = (fen: string, text: string) => {
    const pos = Position.fromFen(fen);
    const m = longMove(pos, text);
    return m ? pos.san(m) : null;
  };
  const p = (text: string, heading = false): BookParagraph => ({ page: 1, indent: 0, heading, caption: false, runs: [{ text, main: false }], text });
  /** παράγραφος σε γραμμές, όπως τη δίνει το OCR (`lineStarts`) */
  const lines = (...ls: string[]): BookParagraph => {
    const text = ls.join(' ');
    const lineStarts = ls.slice(0, -1).map((_, i) => ls.slice(0, i + 1).join(' ').length + 1);
    return { ...p(text), lineStarts };
  };
  /** η κύρια γραμμή μιας παρτίδας του PGN, χωρίς σχόλια, βαριάντες, NAG και «7...» μετά από σχόλιο */
  const mainLine = (pgn: string) => {
    let b = pgn.replace(/\[[^\]]*\]\s*/g, '').replace(/\{[^}]*\}/g, ' ');
    for (let k = 0; k < 10; k++) b = b.replace(/\([^()]*\)/g, ' ');
    return b.replace(/\d+\.\.\.|\$\d+/g, ' ').replace(/\s+/g, ' ').trim();
  };

  it('η αφετηρία που διάβασε λάθος το OCR: ίδια στήλη, ή ίδια γραμμή με γράμμα που μοιάζει, και αιχμαλωσία μόνο με «x»', () => {
    // («c8-c4» = c5–c4, «a5-h5» = ♕d5–h5)
    expect(long('4k3/8/8/2p5/8/8/8/4K3 b - - 0 1', 'c8-c4')).toBe('c4');
    expect(long('4k3/8/8/3q4/8/8/8/4K3 b - - 0 1', 'a5-h5')).toBe('Qh5');
    // (όχι ♕e7–f6 για «f7-f6», όχι e4–e5 για «f4xe5»)
    expect(long('4k3/4q3/8/8/8/8/8/4K3 b - - 0 1', 'f7-f6')).toBeNull();
    expect(long('4k3/8/8/8/4P3/8/8/4K3 w - - 0 1', 'f4xe5')).toBeNull();
  });

  it('η γραμμή των κινήσεων κολλημένη στο σχόλιο, και επικεφαλίδα του OCR που είναι κινήσεις', () => {
    const r = parseBook(
      [
        p('1. e2–e4 e7-e5 2.g1-f3 b8-c6 3.b1-c3 g8-f6 4.f1-b5 f8-c5'),
        p("A rare guest in Rubinstein's repertoire. At the beginning of his career, he usually played 4...b4; then he switched to his brainchild 4...d4 and only returned to 4...b4 in later tournaments. 5.f3xe5 c6-d4"),
        p('Black plays in gambit style. 5...xf2+ or 5...xe5 is inferior, whereas now Black has an initiative for the pawn. As would be established later, 6.e2 is the only way White can fight for an advantage. 6.b5–a4?! 0-0 7. d2-d3'),
        p('According to modern theory, neither does 7.d3 ensure White equality.'),
        p('7.... d7-d5! 8.c1-g5 c7-c6'),
        p('9.d1-d2 f8-e8'),
        p('10. f2–f4 b7-b5 11.a4–b3 h7-h6 12.g5-h4', true),
        p('The only move. After 12.xf6 gxf6! 13.f3 dxe4 14.dxe4 b4!, Black would have obtained a crushing attack.'),
      ],
      { title: 'T', author: '' },
    );
    expect(r.games).toHaveLength(1);
    expect(mainLine(r.pgn)).toBe('1. e4 e5 2. Nf3 Nc6 3. Nc3 Nf6 4. Bb5 Bc5 5. Nxe5 Nd4 6. Ba4 O-O 7. d3 d5 8. Bg5 c6 9. Qd2 Re8 10. f4 b5 11. Bb3 h6 12. Bh4 *');
  });

  it('η κίνηση του βιβλίου μετά από βαριάντα του σχολίου: αιχμαλωσία στην κύρια γραμμή, όχι στη βαριάντα', () => {
    const r = parseBook(
      [
        p('1. e2-e4 e7-e5 2. f2-f4 f8-c5 3.g1-f3 d7-d6 4.b1-c3 g8-f6 5.f1-c4 b8-c6 6. d2-d3 c8-g4 7. h2-h3 g4xf3 8.d1xf3 c6-d4 9.f3-g3 d8-e7'),
        p('However, opening manuals recommend 9...0–0 or else 9...exf4 and then 10.xg7 f8 11.d1 e7 12.f1 g8 13.h6 xg2 14.xf4 with complicated play.'),
        p('10. f4xe5 d6xe5 11.e1–d1!'),
      ],
      { title: 'T', author: '' },
    );
    expect(mainLine(r.pgn)).toMatch(/9\. Qg3 Qe7 10\. fxe5 dxe5 11\. Kd1 \*$/);
  });

  it('τα έντονα του OCR στο σχόλιο δεν είναι η κίνηση της παρτίδας· γραμμή μόνο με ροκέ', () => {
    const b = (text: string): BookParagraph => ({ ...p(text), runs: [{ text, main: true }] });
    const r = parseBook(
      [
        p('1. d2-d4 d7-d5'),
        p('2.c1-f4'),
        p('Today, this opening appears prehistoric.'),
        p('2.... g8-f6'),
        p('3.g1-f3 e7-e6'),
        p('4. e2-e3 c7-c5'),
        p('5. c2–c3 b8-c6'),
        p('6.f1–d3 d8-b6'),
        p('7.d1-cl'),
        p('There is no other defence, since 7.e2 would have been met by'),
        b('7... c4!'),
        p('7... c8-d7'),
        p('8.0-0 a8-c8'),
        p('9.b1-d2 f8-e7'),
        p('10.a1-b1'),
        p('Up to this point, the opponents were making natural moves. In our opinion, 10.b1 or 10.h3 should be preferred.'),
        p('10.... 0-0'),
        p('11.c1-d1 f8-d8'),
      ],
      { title: 'T', author: '' },
    );
    expect(mainLine(r.pgn)).toBe('1. d4 d5 2. Bf4 Nf6 3. Nf3 e6 4. e3 c5 5. c3 Nc6 6. Bd3 Qb6 7. Qc1 Bd7 8. O-O Rc8 9. Nbd2 Be7 10. Rb1 O-O 11. Qd1 Rfd8 *');
  });

  it('το OCR: εκθέτης για ψηφίο, υποσημείωση κολλημένη στην κίνηση, αριθμός που έχασε το πρώτο ψηφίο', () => {
    const r = parseBook(
      [p('1. d2-d4 d7-d5 2.g1-f3 c7-c5 3. c2–c4 e7-e6 4. c4xd5 e6xd5 5.b1-c3 b8-c6 6. g2-g3 g8-f6 7.f1-g² c5xd4 8.f3xd4 f8-c5 9.d4xc628 b7xc6')],
      { title: 'T', author: '' },
    );
    expect(mainLine(r.pgn)).toBe('1. d4 d5 2. Nf3 c5 3. c4 e6 4. cxd5 exd5 5. Nc3 Nc6 6. g3 Nf6 7. Bg2 cxd4 8. Nxd4 Bc5 9. Nxc6 bxc6 *');
    const s = parseBook(
      [
        p('1. d2-d4 g8-f6 2. c2–c4 e7-e6 3.b1-c3 f8-b4 4.d1-b3'),
        p('Later in his career, Rubinstein often played 4.e3 followed by g1-e2. 4.... c7-c5 5. d4xc5 b4xc5'),
        p('6.g1-f3 0-0 7. e2-e3 d7-d5'),
        p('A decent reply, but 7...b6 was worthy of serious consideration.'),
        p('8. c4xd5 e6xd5 9.f1-e2 c5-b6'),
        p('Before developing the c8-bishop, Black has to protect his b7-pawn. 9...c6 10.0–0 b8 would have solved the problem more naturally.'),
        p('0.0-0 c8-e6 11.f1-d1 d8-e7'),
      ],
      { title: 'T', author: '' },
    );
    expect(mainLine(s.pgn)).toBe('1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 4. Qb3 c5 5. dxc5 Bxc5 6. Nf3 O-O 7. e3 d5 8. cxd5 exd5 9. Be2 Bb6 10. O-O Be6 11. Rd1 Qe7 *');
  });

  it('αριθμημένη παρτίδα με το άνοιγμα στον τίτλο («No 1. Queen\'s Gambit Declined»): νέα παρτίδα με τους παίκτες της', () => {
    const r = parseBook(
      [
        lines("No 1. Queen's Gambit Declined", 'Rubinstein - Nikolaev', "3rd All-Russian Masters' Tournament", 'Kiev 1903'),
        p('1.d2-d4 d7-d5 2.c2-c4 e7-e6 3.b1-c3 g8-f6'),
        p("No 2. Queen's Gambit Declined"),
        p('Rubinstein - Teichmann'),
        p('Karlsbad 1907'),
        p('1. d2-d4 d7-d5 2.g1-f3 e7-e6 3. c2-c4 g8-f6'),
        lines("Nº 12. Queen's Gambit Declined", 'Schlechter-Rubinstein', 'St. Petersburg 1909'),
        p('This game was played in Round 3 and had a strong influence on the tournament.'),
        p('1. d2-d4 d7-d5 2.g1-f3 g8-f6 3. c2-c4 e7-e6'),
      ],
      { title: 'T', author: '' },
    );
    expect(r.games).toHaveLength(3);
    const h = r.games.map((g) => g.headers);
    expect(h.map((x) => [x.White, x.Black, x.Site, x.Date])).toEqual([
      ['Rubinstein', 'Nikolaev', 'Kiev', '1903.??.??'],
      ['Rubinstein', 'Teichmann', 'Karlsbad', '1907.??.??'],
      ['Schlechter', 'Rubinstein', 'St. Petersburg', '1909.??.??'],
    ]);
    expect(h[0].Event).toBe("3rd All-Russian Masters' Tournament");
    expect(r.games[2].root.comment).toMatch(/played in Round 3/);
    expect(mainLine(r.pgn.split(/\n(?=\[Event )/)[1])).toBe('1. d4 d5 2. Nf3 e6 3. c4 Nf6 *');
  });

  it('η ανάλυση μετά την εγκατάλειψη δεν συνεχίζει την παρτίδα', () => {
    const r = parseBook(
      [
        p('1. e2-e4 e7-e5 2.g1-f3 b8-c6 3.f1-b5 a7-a6 4.b5-a4 Black resigned.'),
        p('There is no hope. For instance: 4...Nf6 5.O-O Be7, with an easy game for White.'),
      ],
      { title: 'T', author: '' },
    );
    expect(mainLine(r.pgn)).toBe('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 *');
  });

  it('κίνηση χωρίς αριθμό μόνη της σε παράγραφο μετά από σχόλιο, και πίνακας κινήσεων κατά στήλες', () => {
    const r = parseBook(
      [
        p('1. e2-e4 e7-e5 2.g1-f3'),
        p('2.. 3.f1-b5 4.b5-a4 b8-c6 a7-a6 g8-f6'),
        p('5.b1-c3 6.d2-d3 f8-e7 b7-b5'),
        p('7.a4-b3'),
        p('7....'),
        p('A brilliant solution!'),
        p('d7-d6!!'),
        p('8.c1-g5 e8-g8'),
      ],
      { title: 'T', author: '' },
    );
    expect(mainLine(r.pgn)).toBe('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. Nc3 Be7 6. d3 b5 7. Bb3 d6 8. Bg5 O-O *');
  });

  it('λάθη του OCR στην πλήρη αλγεβρική: τελείες με κενά, «！», βέλος αντί για παύλα, τετράγωνα κολλητά, υποσημείωση μετά από «!»', () => {
    const r = parseBook(
      [
        p('1. e2-e4 e7-e5 2.g1-f3 b8-c6 3.f1-b5 a7-a6 4.b5-a4 g8-f6'),
        p('5. e1-g1 f8-e7'),
        p('6. f1-e1！ b7-b5'),
        p('7.a4-b3 d7-d6 8. c2-c3 e8-g8'),
        p('9. h2-h3 c6-a5!79'),
        p('10.b3c2 c7-c5 11.d2-d4 d8-c7 12.b1-d2 c5xd4'),
        p('13.c3xd4'),
        p('13. . . . a5←c6'),
      ],
      { title: 'T', author: '' },
    );
    expect(mainLine(r.pgn)).toBe(
      '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 11. d4 Qc7 12. Nbd2 cxd4 13. cxd4 Nc6 *',
    );
  });

  it('κεφαλίδα σε χωριστές παραγράφους με εισαγωγή, και η κίνηση της παρτίδας μετά από υποσημείωση στο σχόλιο', () => {
    const r = parseBook(
      [
        p("Nº 12. Queen's Gambit Declined"),
        p('Rubinstein - Em. Lasker'),
        p('St. Petersburg 1909'),
        p('This game was played in Round 3 and had a strong influence on the overall course of the tournament.'),
        p('1. d2-d4 d7-d5 2.g1-f3 g8-f6 3. c2-c4 e7-e6 4.c1-g5 c7-c5'),
        p('5. c4xd5 e6xd5 6.b1-c3 c5xd4'),
        p('7.f3xd4 b8-c6'),
        p('Now 8.Bxf6 Qxf6 9.Nxd5 Qxd4 10.Nc7+ Kd8 11.Nxa8 Bb4+ wins for Black, with an advantage to Black (Tarrasch).35 8. e2–e3 f8-e7'),
        p('9.f1–b5!'),
      ],
      { title: 'T', author: '' },
    );
    expect(r.games).toHaveLength(1);
    const h = r.games[0].headers;
    expect([h.White, h.Black, h.Site, h.Date]).toEqual(['Rubinstein', 'Lasker, Em.', 'St. Petersburg', '1909.??.??']);
    expect(mainLine(r.pgn)).toBe('1. d4 d5 2. Nf3 Nf6 3. c4 e6 4. Bg5 c5 5. cxd5 exd5 6. Nc3 cxd4 7. Nxd4 Nc6 8. e3 Be7 9. Bb5 *');
  });

  it('offline OCR cascade killers: glued moves, rank l/I -> 1 without touching prose, and old descriptive OCR', () => {
    // 1. Glued moves, castling, parens, and safe piece-rank l -> 1 (including figurines and glued pairs)
    expect(normalizeBookText('10.Nxd511.Bxd5')).toContain('10.Nxd5 11.Bxd5');
    expect(normalizeBookText('10.O-O11.Bxd5')).toContain('10.O-O 11.Bxd5');
    expect(normalizeBookText('(10.Be2)11.Bxd5')).toContain('(10.Be2) 11.Bxd5');
    expect(normalizeBookText('3.Kgl 4.Kal 6.Kfl 5.Rxgl 3.Kgl4.Nf3 3.\u2654gl')).toBe('3.Kg1 4.Ka1 6.Kf1 5.Rxg1 3.Kg1 4.Nf3 3.Kg1');
    // Must never alter English words or player names
    expect(normalizeBookText('Tal and Cal played in Kaliningrad and Belgrade with a real final plan.')).toBe(
      'Tal and Cal played in Kaliningrad and Belgrade with a real final plan.',
    );

    const gluedGame = parseBook(
      [p('1.e4e5 2.Nf3Nc6 3.Bb5a6 4.Ba4Nf6 5.O-OBe7 6.Re1b5 7.Bb3d6 8.c3O-O 9.d4Bg4 10.Be3exd4 11.cxd4Na5 12.Bc2c5')],
      { title: 'T', author: '' },
    );
    expect(mainLine(gluedGame.pgn)).toBe(
      '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. d4 Bg4 10. Be3 exd4 11. cxd4 Na5 12. Bc2 c5 *',
    );

    // 2. Old descriptive notation OCR: multi-dot leaders, Unicode minus, extra spaces, split Kt, bullets, glued move numbers
    expect(squeezeDescriptive('B\u2212R  4; K t  -  K B 3; P  \u00D7  P; R(Q 1) - K l')).toBe('B-R4; Kt-KB3; PxP; R(Q1)-K1');

    const descOcr = parseBook(
      [
        p('I. P-K 4, P-K 4; 2. K t-K B 3, Kt-Q B 3; 3. B-B 4, B-B 4; 4. P-B 3, Kt-B 3; 5. P-Q 4, P\u00D7P; 6. P\u00D7P'),
        p('6. ..... B\u2014Kt 5 ch; 7. B-Q 2, B\u00D7B ch; 8. QKt\u00D7B, P-Q 4; 9. P\u00D7P, KKt\u00D7P; 10. Q-Kt 3, Kt-R 4'),
        p('11. Q-B 2, Castles; 12. Castles, P-Q B 3; 13. KR-K l, P-Q Kt 3; 14. K-R 1\u2014solid.'),
      ],
      { title: 'T', author: '' },
    );
    expect(descOcr.stats.unplaced).toBe(0);
    expect(mainLine(descOcr.pgn)).toBe(
      '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2 d5 9. exd5 Nxd5 10. Qb3 Na5 11. Qc2 O-O 12. O-O c6 13. Rfe1 b6 14. Kh1 *',
    );
  });

  it('Wave 1: descriptive variations with comma/semicolon, 6+ dots, and inline parenthesized unnumbered subvariations', () => {
    const r = parseBook(
      [
        { ...p('1. P-K4, P-K4; 2. Kt-KB3, Kt-QB3; 3. B-Kt5, P-QR3; 4. B-R4, Kt-B3; 5. Castles, B-K2'), runs: [{ text: '1. P-K4, P-K4; 2. Kt-KB3, Kt-QB3; 3. B-Kt5, P-QR3; 4. B-R4, Kt-B3; 5. Castles, B-K2', main: true }] },
        p('5. ......P-KR3; 6. BxKt, QPxB; 7. P-Q3 (if instead Kt-B3, B-Q3)'),
      ],
      { title: 'T', author: '' },
    );
    expect(r.stats.unplaced).toBe(0);
    const pgn = r.pgn.replace(/\s+/g, ' ');
    // Variation 5... h6; 6. Bxc6 dxc6; 7. d3 attached cleanly at move 5 with inline (7. Nc3 Bd6) subvariation!
    expect(pgn).toContain('5. O-O Be7');
    expect(pgn).toContain('5... h6 6. Bxc6 dxc6');
    expect(pgn).toContain('7. Nc3');
    expect(pgn).toContain('7. d3');
    expect(pgn).toContain('Bd6');

    // Classic exchange sequence with inline "(if instead P-QKt4, B-Kt3)"
    const r2 = parseBook(
      [
        p('1. P-K4, P-K4; 2. Kt-KB3, Kt-QB3; 3. B-B4, Kt-B3; 4. P-Q3, B-B4; 5. Castles, P-Q3'),
        p('6. B-KKt5, P-KR3; 7. BxKt, QxB; 8. Kt-B3, B-K3; 9. B-Kt5, Castles; 10. BxKt, PxB'),
        p('11. P-KR3, Q-K2; 12. P-Q4, PxP; 13. KtxP, BxKt; 14. QxB (if instead P-QKt4, B-Kt3)'),
      ],
      { title: 'T', author: '' },
    );
    expect(r2.stats.unplaced).toBe(0);
    const pgn2 = r2.pgn.replace(/\s+/g, ' ');
    expect(pgn2).toContain('14. Qxd4');
    expect(pgn2).toContain('14. b4');
    expect(pgn2).toContain('Bb6');
  });

  it('Wave 1: captures without x (bc3, de5, Be7/Qe7, Nc3/Nc3) in mixed books & W -> Q OCR fallback (Wa5, Wxd5, Wa516.)', () => {
    // Mixed book: uses some "x" captures AND omits "x" in pawn captures (ed4, de5, bc3) and piece captures (Bf3 Qf3, Bc3 bc3), plus W -> Q (Wa5, Wxd5, Wa516.)
    const mixed = parseBook(
      [
        p('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. d4 ed4 10. cxd4 Bg4 11. Nc3 Na5 12. Bc2 c5 13. d5 Nc4 14. b3 Nb6 15. h3 Bf3 16. Qf3'),
      ],
      { title: 'T', author: '' },
    );
    expect(mixed.stats.unplaced).toBe(0);
    const flat = mixed.pgn.replace(/\s+/g, ' ');
    expect(flat).toContain('9. d4 exd4 10. cxd4 Bg4');
    expect(flat).toContain('15. h3 Bxf3 16. Qxf3');

    // Direct dc4 + Bc4 + cd4 + ed4 + Ne4 (Nxe4) + Be7 Qe7 (Bxe7 Qxe7) + de5 verification
    const wGame = parseBook(
      [
        p('1. d4 d5 2. c4 c6 3. Nc3 Nf6 4. e3 e6 5. Nf3 Nbd7 6. Bd3 dc4 7. Bc4 b5 8. Bd3 a6 9. O-O c5 10. a4 b4 11. Ne4 cd4 12. ed4 Bb7 13. Re1 Be7 14. Bg5 Ne4 15. Be7 Qe7'),
      ],
      { title: 'T', author: '' },
    );
    expect(wGame.stats.unplaced).toBe(0);
    const wMain = mainLine(wGame.pgn);
    expect(wMain).toContain('6. Bd3 dxc4 7. Bxc4 b5');
    expect(wMain).toContain('11. Ne4 cxd4 12. exd4 Bb7');
    expect(wMain).toContain('14. Bg5 Nxe4 15. Bxe7 Qxe7');

    // Direct de5 + W -> Q (Wxd4, Wa4, Wa511. ...) + bc3 + non-chess Wz9 stays untouched prose
    const queenW = parseBook(
      [p('1. e4 e5 2. d4 exd4 3. Wxd4 Nc6 4. Wa4 Nf6 5. Nc3 Bb4 6. Bd2 O-O 7. O-O-O Re8 8. f3 d6 9. a3 Bc3 10. bc3 Bd7 11. Wa512. Qg5')],
      { title: 'T', author: '' },
    );
    const qFlat = queenW.pgn.replace(/\s+/g, ' ');
    expect(qFlat).toContain('3. Qxd4 Nc6 4. Qa4 Nf6');
    expect(qFlat).toContain('9. a3 Bxc3 10. bxc3 Bd7');
    const de5Game = parseBook([p('1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. d4 Nf6 5. Nf3 c6 6. Ne5 Nbd7 7. Nc4 Qc7 8. Qf3 e5 9. de5')], { title: 'T', author: '' });
    expect(mainLine(de5Game.pgn)).toContain('8. Qf3 e5 9. dxe5');
    // Verify illegal W token stays in prose comment and never creates a bogus move
    const proseW = parseBook([p('1. e4 e5 2. Nf3 Nc6 (see Wz9 and Wa5 in prose).')], { title: 'T', author: '' });
    expect(proseW.games[0].mainline().map((n) => n.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
    expect(proseW.pgn).toContain('Wz9');
    expect(proseW.pgn).toContain('in prose');
  });

  it('Wave 2: theory subsections A), A1), A1a) 10.0-0-0?! with em-dash castling and A1b) after an illustrative game', () => {
    // Em-dash and spaced em-dash castling normalization
    expect(normalizeBookText('A1a) 10.0\u20140\u20140?!')).toBe('A1a) 10.O-O-O?!');
    expect(normalizeBookText('10.0 \u2014 0 \u2014 0 10...Rc8')).toBe('10.O-O-O 10...Rc8');

    const bold = (text: string, page = 1): BookParagraph => ({
      page,
      indent: 0,
      heading: false,
      caption: false,
      runs: [{ text, main: true }],
      text,
    });
    const head = (text: string, page = 1): BookParagraph => ({
      page,
      indent: 0,
      heading: true,
      caption: false,
      runs: [{ text, main: true }],
      text,
    });

    const paras: BookParagraph[] = [
      head('Chapter 1: Open Systems', 1),
      head('Game 1', 1),
      head('Alpha - Beta', 1),
      bold('1.e4 c5 2.Nf3 e6 3.d4 cxd4 4.Nxd4 Nc6 5.Nc3 d6 6.Be3 Nf6 7.f3 Be7 8.Qd2 O-O 9.Bc4 a6 10.O-O-O Qc7 11.Bb3 1-0', 1),
      // Theory section starts right after illustrative game with A), A1), A1a) em-dash castling, A1b)
      bold('A) 5.Nc3 a6 6.Be3 Nf6 7.f3 Be7 8.Qd2 O-O', 2),
      head('A1) 9.Bc4 Qc7', 2),
      head('A1a) 10.0\u20140\u20140?! b5 11.Bb3 Nxd4', 3),
      head('A1b) 10.O-O b5 11.Bb3 Bb7', 3),
    ];
    const res = parseBook(paras, { title: 'Opening Manual', author: '', fullBook: true });
    expect(res.stats.unplaced).toBe(0);
    expect(res.stats.trappedMoves).toBe(0);
    expect(res.games).toHaveLength(2);
    expect(res.games[0].headers.Result).toBe('1-0');
    const theoryPgn = res.pgn.split('\n\n').slice(1).join(' ').replace(/\s+/g, ' ');
    expect(theoryPgn).toContain('5. Nc3 a6 6. Be3 Nf6 7. f3 Be7 8. Qd2 O-O 9. Bc4 Qc7');
    expect(theoryPgn).toContain('10. O-O-O $6 (10. O-O b5 11. Bb3 Bb7) 10... b5 11. Bb3 Nxd4');
  });

  it('Wave 2: 2nd-line running opening-move header defense in parseBook strips repeated top-of-page headers', () => {
    const pgPara = (text: string, page: number, main = false): BookParagraph => ({
      page,
      indent: 0,
      heading: false,
      caption: false,
      runs: [{ text, main }],
      text,
    });
    const paras: BookParagraph[] = [
      pgPara('1.e4 c5 2.Nf3 e6 3.c3 Nf6', 1, true),
      pgPara('4.e5 Nd5 5.d4 cxd4 6.cxd4 d6', 1, true),
      pgPara('1.e4 c5 2.Nf3 e6 3.c3 Nf6', 2, false),
      pgPara('7.Bc4 Nc6 8.O-O Be7', 2, true),
      pgPara('1.e4 c5 2.Nf3 e6 3.c3 Nf6', 3, false),
      pgPara('9.Qe2 O-O 10.Nc3 Nxc3', 3, true),
    ];
    const res = parseBook(paras, { title: 'Opening Guide', author: '' });
    expect(res.stats.unplaced).toBe(0);
    expect(res.stats.trappedMoves).toBe(0);
    expect(mainLine(res.pgn)).toBe('1. e4 c5 2. Nf3 e6 3. c3 Nf6 4. e5 Nd5 5. d4 cxd4 6. cxd4 d6 7. Bc4 Nc6 8. O-O Be7 9. Qe2 O-O 10. Nc3 Nxc3 *');
  });

  it('Wave 2: 2-line White : Black : player headers and boldless prose mainline protection + countTrappedMoves', () => {
    const head = (text: string, page = 1): BookParagraph => ({
      page,
      indent: 0,
      heading: true,
      caption: false,
      runs: [{ text, main: true }],
      text,
    });
    const r = parseBook(
      [
        head('Game 13', 1),
        p('White : Black :'),
        p('A. A. North. B. South.'),
        p('London 1924'),
        p('1. P-Q4, Kt-KB3; 2. P-QB4, P-KKt3;'),
        // Commentary prose with refutation moves must stay a sideline and never hijack mainline or cursor
        p('After 2. P-QB4 it is not good on account of 3. Kt-QB3, B-Kt2; 4. Q-B2!'),
        p('3. P-KKt3, B-Kt2; 4. B-Kt2, Castles;'),
      ],
      { title: 'Classic Games', author: '', fullBook: true },
    );
    expect(r.games).toHaveLength(1);
    expect(r.games[0].headers.White).toBe('North, A. A.');
    expect(r.games[0].headers.Black).toBe('South, B.');
    expect(r.games[0].headers.Site).toBe('London');
    expect(r.games[0].headers.Date).toBe('1924.??.??');
    expect(r.stats.unplaced).toBe(0);
    expect(r.stats.trappedMoves).toBe(0);
    // True mainline stays 3. g3 Bg7 4. Bg2 O-O while 3. Nc3 Bg7 4. Qc2 is a clean variation
    expect(mainLine(r.pgn)).toBe('1. d4 Nf6 2. c4 g6 3. g3 Bg7 4. Bg2 O-O *');
    expect(r.pgn.replace(/\s+/g, ' ')).toMatch(/\([^)]*3\. Nc3 Bg7 4\. Qc2[^)]*\)/);

    // Direct countTrappedMoves check: ignores isolated mentions & same-ply lists, counts trapped chains >= 2
    const gClean = parseBook([p('1. e4 e5 2. Nf3 Nc6')], { title: 'T', author: '' }).games[0];
    gClean.mainlineEnd().comment = 'Instead of 3.Bb5, White could play 3.Bc4 or 3.d4 here.';
    expect(countTrappedMoves([gClean])).toBe(0);

    const gTrapped = parseBook([p('1. e4 e5 2. Nf3 Nc6')], { title: 'T', author: '' }).games[0];
    gTrapped.mainlineEnd().comment = 'Trapped analysis: 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1.';
    expect(countTrappedMoves([gTrapped])).toBe(4);
  });

  it('Wave 3: extractTrappedVariations extracts inline variations, short captures without x, glued NAG prose, and ignores mentions/transpositions', () => {
    // 1) Inline trapped variation with glued OCR ("Re8?!allows"), split move number, short captures without x, while preserving mainline children[0] and prose
    const g1 = parseBook(
      [p('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 11. d4 Qc7')],
      { title: 'Theory', author: '' },
    ).games[0];
    const after10c5 = g1.mainline()[19]; // 10... c5 (ply 20)
    after10c5.comment = 'Key central fight. 11. d4 Qc7 11... cxd4 12. cxd4 Bb7?!allows Black active play.';
    const after11Qc7 = g1.mainline()[21]; // 11... Qc7 (ply 22)
    after11Qc7.comment = 'Standard setup. 1 2. Nbd2 cd4 13. cd4 Nc6 14. Nb3! keeps control.';

    const ex1 = extractTrappedVariations([g1]);
    expect(ex1.addedMoves).toBeGreaterThanOrEqual(7);
    expect(ex1.addedVariations).toBeGreaterThanOrEqual(1);
    expect(countTrappedMoves([g1])).toBe(0);
    // Existing mainline children[0] MUST remain untouched!
    expect(g1.mainline().map((n) => n.san).slice(20, 22)).toEqual(['d4', 'Qc7']);
    const flat1 = g1.root.children.length ? parseBook([], { title: 'x', author: '' }) : null;
    expect(flat1).not.toBeNull();
    // Check variation under 11. d4: 11... cxd4 12. cxd4 Bb7?! with prose preserved!
    const d4Node = after10c5.children[0];
    expect(d4Node.san).toBe('d4');
    expect(d4Node.children.map((c) => c.san)).toEqual(['Qc7', 'cxd4']);
    const bb7Node = d4Node.children[1].children[0].children[0];
    expect(bb7Node.san).toBe('Bb7');
    expect(bb7Node.comment).toContain('allows Black active play');
    expect(after10c5.comment).toBe('Key central fight.');
    // Check short captures without x (cd4 -> cxd4) and split move number (1 2. -> 12.)
    expect(after11Qc7.children[0].san).toBe('Nbd2');
    expect(after11Qc7.children[0].children[0].san).toBe('cxd4');
    expect(after11Qc7.children[0].children[0].children[0].san).toBe('cxd4');
    expect(after11Qc7.comment).toBe('Standard setup.');

    // 2) Short piece captures without x ("6. Bf6 Bf6" = 6. Bxf6 Bxf6) extracted cleanly
    const gCap = parseBook(
      [p('1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 Nbd7')],
      { title: 'Theory', author: '' },
    ).games[0];
    const after5OO = gCap.mainline()[9]; // 5... O-O
    after5OO.comment = 'Alternatively 6. Bf6 Bf6 7. Nf3 c6 is completely equal.';
    const exCap = extractTrappedVariations([gCap]);
    expect(exCap.addedMoves).toBe(4);
    expect(after5OO.children.map((c) => c.san)).toEqual(['Nf3', 'Bxf6']);
    expect(after5OO.children[1].children[0].san).toBe('Bxf6');

    // 3) Cross-references ("transposes to ...") and isolated 1-move mentions MUST NOT be extracted
    const gRef = parseBook([p('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6')], { title: 'Theory', author: '' }).games[0];
    const endRef = gRef.mainlineEnd();
    endRef.comment = 'Instead of 4. Ba4, this transposes to 4. Bxc6 dxc6 5. O-O f6. Also see game 4. Bc4 Nf6.';
    const exRef = extractTrappedVariations([gRef]);
    expect(exRef.addedMoves).toBe(0);
    expect(endRef.children).toHaveLength(0);
    expect(endRef.comment).toContain('transposes to 4. Bxc6 dxc6 5. O-O f6');
  });

  it('Wave 3: endnotes multi-paragraph continuation, glued N/N+1 split, sibling variations, and quality gate', () => {
    const mk = (text: string, page: number, main = false, heading = false): BookParagraph => ({
      page,
      indent: 0,
      heading,
      caption: false,
      runs: [{ text, main }],
      text,
    });
    const res = parseBook(
      [
        mk('Chapter 1: Central Lines', 1, true, true),
        mk('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O', 1, true),
        mk('Notes', 2, true, true),
        // Note 1: sibling variations at the same initial ply (5...g6 ; 5...d6) + multi-paragraph continuation with open '(' across page break
        mk('1 5...g6 6. c3 Bg7 (6...d6 7. d4', 2),
        mk('Bg7 8. h3) is sharp; 5...d6 6. c3 Be7 7. d4', 3),
        // Note 2 & glued Note 3 in the same paragraph ("a5% 3 The immediate 6. d4 ...")
        mk('2 6. d3 b5 7. Bb3 d6 8. a4 a5% 3 The immediate 6. d4 exd4 7. e5 Ne4 is lively.', 3),
        // Note 4: >= 6 moves where only 1 move matches and the rest are illegal -> Quality Gate MUST reject & put in unlinkedEndnotes!
        mk('4 5...Be7 6. Qh8# 7. Qa1 8. Kb5 9. Ra8 10. Bh8 11. Nf8 is completely bogus.', 3),
      ],
      { title: 'Endnotes Book', author: '' },
    );
    expect(res.games).toHaveLength(1);
    const pgnFlat = res.pgn.replace(/\s+/g, ' ');
    // Both sibling variations of Note 1 attached under 5. O-O, plus continuation across page 2 -> 3
    expect(pgnFlat).toContain('5... g6 6. c3');
    expect(pgnFlat).toContain('6... Bg7');
    expect(pgnFlat).toContain('7. d4 Bg7 8. h3');
    expect(pgnFlat).toContain('5... d6 6. c3 Be7 7. d4');
    // Note 2 and split Note 3 both attached cleanly!
    expect(pgnFlat).toContain('6. d3 b5 7. Bb3 d6 8. a4');
    expect(pgnFlat).toContain('6. d4 exd4 7. e5 Ne4');
    // Note 4 rejected by Quality Gate and sent to unlinkedEndnotes (never corrupts tree!)
    expect(pgnFlat).not.toContain('Qh8');
    expect(res.unlinkedEndnotes?.some((u) => u.noteNum === 4)).toBe(true);
  });

  it('Wave 3: TOC dot-leader filter and Sideline Diagram Guard keep active game unified', () => {
    const mk = (text: string, page = 1, main = false, heading = false): BookParagraph => ({
      page,
      indent: 0,
      heading,
      caption: false,
      runs: [{ text, main }],
      text,
    });
    // Sideline diagram at move 15 (different position from move 8 mainline) inside an active game,
    // followed by TOC dot-leader junk and then move 9 continuing the active game!
    const sidelineDiag: BookParagraph = {
      page: 2,
      indent: 0,
      heading: false,
      caption: false,
      runs: [],
      text: '',
      diagram: {
        placement: 'r2q1rk1/1p1nbppp/p2pbn2/4p3/4P3/1NN1BP2/PPPQ2PP/2KR1B1R',
        turn: 'w',
        label: null,
        caption: '',
        fen: 'r2q1rk1/1p1nbppp/p2pbn2/4p3/4P3/1NN1BP2/PPPQ2PP/2KR1B1R w - - 2 15',
      },
    };
    const res = parseBook(
      [
        mk('Chapter 1: Open Sicilian', 1, true, true),
        mk('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7', 1, true),
        mk('... ....38 Part 3 Opening Survey ....100 Part 6 ... ... 75 Part 5', 2, false),
        sidelineDiag,
        mk('9. Qd2 O-O 10. O-O-O Nbd7 11. g4 b5', 2, true),
      ],
      { title: 'Sicilian Guide', author: '' },
    );
    // Must stay 1 unified game (NO split at move-15 sideline diagram!) and 0 TOC dot-leaders in comments!
    expect(res.games).toHaveLength(1);
    expect(res.stats.unplaced).toBe(0);
    expect(res.pgn).not.toContain('Part 3');
    expect(res.pgn).not.toContain('Part 6');
    expect(res.pgn).not.toContain('....100');
    expect(mainLine(res.pgn)).toBe(
      '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nbd7 11. g4 b5 *',
    );
  });
});
