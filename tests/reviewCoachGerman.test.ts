import { afterEach, describe, expect, it } from 'vitest';
import { coachMove, coachSegments, type CoachInput } from '../src/core/coach.ts';
import { loadLanguage, setLanguage } from '../src/web/i18n.ts';
import { reviewCoach } from '../src/web/reviewReason.ts';
import { translateCoachGerman } from '../src/web/reviewCoachGerman.ts';

const coach = (fen: string, uci: string, options: Partial<CoachInput> = {}) => coachMove({
  fen, uci, cls: 'best', best: [], reply: [], before: { cp: 0, mate: null }, after: { cp: 0, mate: null }, phase: 'middlegame', ply: 40, ...options,
});
afterEach(() => setLanguage('en'));

describe('complex Ruru comments', () => {
  it('translates a real two-sentence mate warning and keeps the best move clickable', async () => {
    const result = coach('6k1/5ppp/8/n7/8/8/8/R5K1 b - - 0 1', 'a5c4', { cls: 'blunder', reply: ['a1a8'], best: ['h7h6'], after: { cp: null, mate: 1 } });
    expect(result.en).toBe('Allows mate in 1: the back rank is weak. ⟨h6⟩ was better.');
    await loadLanguage('de');
    const text = reviewCoach(result);
    expect(text).toBe('Erlaubt Matt in 1: Die Grundreihe ist schwach. ⟨h6⟩ war besser.');
    expect(coachSegments(text)).toContainEqual({ san: 'h6' });
    await loadLanguage('el'); expect(reviewCoach(result)).toBe(result.el);
  });

  it('preserves both moves and targets in an actually generated ignored fork', async () => {
    const result = coach('r3k3/7p/8/1N6/8/8/8/4K3 b - - 0 1', 'h7h6', { cls: 'blunder', reply: ['b5c7', 'e8d8', 'c7a8', 'd8c8'], best: ['e8d7'], after: { cp: 500, mate: null }, prev: { uci: 'a3b5', capture: false, nag: 0 }, prevFen: 'r3k3/7p/8/8/8/N7/8/4K3 w - - 0 1' });
    expect(result.en).toBe('Ignores the threat set up by ⟨Nb5⟩: ⟨Nc7+⟩ forks the king and the rook. ⟨Kd7⟩ was better.');
    await loadLanguage('de');
    const text = reviewCoach(result);
    expect(text).toBe('Ignoriert die Drohung durch ⟨Nb5⟩: ⟨Nc7+⟩ greift den König und den Turm zugleich an. ⟨Kd7⟩ war besser.');
    expect(coachSegments(text).filter((x) => 'san' in x)).toEqual([{ san: 'Nb5' }, { san: 'Nc7+' }, { san: 'Kd7' }]);
  });

  it('translates generated openings, development, threats and changes of evaluation', async () => {
    const book = coach('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', 'f1c4', { cls: 'book', phase: 'opening', ply: 5, lastBook: true, opening: { eco: 'C50', name: 'Italian Game', pgn: '' } });
    const decline = coach('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'h7h6', { cls: 'mistake', best: ['e7e5'], before: { cp: 24, mate: null }, after: { cp: 82, mate: null }, phase: 'opening', ply: 2 });
    await loadLanguage('de');
    expect(reviewCoach(book)).toBe('Eröffnung: C50 Italian Game. Entwickelt den Läufer nach c4.');
    expect(reviewCoach(decline)).toBe('Deine Stellung ist jetzt etwas schlechter (zuvor ausgeglichen). ⟨e5⟩ wäre besser gewesen und hätte das Zentrum besetzt.');
  });

  it('translates real strategic activation and sacrifice comments', async () => {
    const activation = coach('5r2/6kb/4B1pp/8/8/8/8/6K1 b - - 0 25', 'h7g8', { reply: ['e6g8', 'f8g8'] });
    const sac = coach('8/4qpk1/6p1/7p/3NP3/6N1/8/6K1 w - - 0 30', 'g3h5', { reply: ['g6h5', 'd4f5', 'g7f8', 'f5e7', 'f8e7'], after: { cp: 500, mate: null } });
    await loadLanguage('de');
    expect(reviewCoach(activation)).toBe('Aktiviert den passiven Läufer von h7 und fordert den Läufer auf e6 heraus.');
    expect(reviewCoach(sac)).toBe('Ein taktisches Springeropfer, das zu ⟨Nf5+⟩ führt und Material gewinnt.');
    await loadLanguage('el');
    expect(reviewCoach(activation)).toBe(activation.el);
  });

  it('translates real discovered attacks, passed pawns and free material', async () => {
    const discovered = coach('4k2r/8/8/8/3N4/8/1B6/4K3 w - - 0 1', 'd4f5', { reply: ['e8f7', 'b2h8', 'f7g6'] });
    const passed = coach('4k3/8/8/2p5/3P4/8/8/4K3 w - - 0 1', 'd4c5');
    const free = coach('4k3/8/8/3n4/8/8/8/3QK3 w - - 0 1', 'd1d5', { reply: ['e8e7'] });
    await loadLanguage('de');
    expect(reviewCoach(discovered)).toBe('Ein Abzugsangriff: der Läufer auf b2 greift nun den Turm auf h8 an.');
    expect(reviewCoach(passed)).toBe('Schafft einen Freibauern auf c5.');
    expect(reviewCoach(free)).toBe('Gewinnt den Springer auf d5 ohne Gegenleistung.');
    await loadLanguage('el'); expect(reviewCoach(discovered)).toBe(discovered.el);
  });

  it('keeps opening abbreviations inside their name and still translates the following comment', () => {
    expect(translateCoachGerman('Opening: E43 Nimzo-Indian Defense, St. Petersburg Variation.')).toBe('Eröffnung: E43 Nimzo-Indian Defense, St. Petersburg Variation.');
    expect(translateCoachGerman('Opening: C12 French Defense, Dr. Olland Variation. Develops the bishop to b5.')).toBe('Eröffnung: C12 French Defense, Dr. Olland Variation. Entwickelt den Läufer nach b5.');
    expect(translateCoachGerman('Opening: St. George Defense. Unknown detail.')).toBeNull();
  });

  it('handles additional sentence patterns without altering moves or squares', () => {
    const cases: Array<[string, string]> = [
      ['Allows a discovered attack: ⟨Nf5⟩ uncovers an attack on the rook on h8.', 'Erlaubt einen Abzugsangriff: ⟨Nf5⟩ eröffnet einen Angriff auf den Turm auf h8.'],
      ['Double check: the rook on e1 and the knight together!', 'Doppelschach: der Turm auf e1 und der Springer bieten gemeinsam Schach!'],
      ['⟨Nf5⟩ would have pinned the bishop on c6 to the king.', '⟨Nf5⟩ hätte den Läufer auf c6 an den König gefesselt.'],
      ['Brings the bishop into play (c4).', 'Bringt den Läufer ins Spiel (c4).'],
      ['The best move was ⟨Rd1⟩, bringing the rook to the open d-file.', 'Am besten wäre ⟨Rd1⟩ gewesen; der Zug hätte den Turm auf die offene d-Linie gebracht.'],
      ['The opponent is left with doubled pawns on the f-file.', 'Der Gegner behält Doppelbauern auf der f-Linie.'],
    ];
    for (const [en, de] of cases) expect(translateCoachGerman(en)).toBe(de);
  });

  it('retains the tactical roles, squares and moves in recognized patterns', () => {
    const cases: Array<[string, string]> = [
      ['Allows ⟨Qe4⟩, threatening mate with ⟨Qh7#⟩.', 'Erlaubt ⟨Qe4⟩, das Matt durch ⟨Qh7#⟩ androht.'],
      ['Allows ⟨Qe4⟩, threatening unstoppable mate with ⟨Qh7#⟩.', 'Erlaubt ⟨Qe4⟩, das unaufhaltsames Matt durch ⟨Qh7#⟩ androht.'],
      ['Allows a fork: ⟨Nc7+⟩ hits the king and the rook.', 'Erlaubt eine Gabel: ⟨Nc7+⟩ greift den König und den Turm an.'],
      ['Sets up a fork: ⟨Qb4⟩ would hit the bishop and the bishop.', 'Bereitet eine Gabel vor: ⟨Qb4⟩ würde beide Läufer angreifen.'],
      ['Allows a fork: ⟨Nd6⟩ hits the rook and the rook.', 'Erlaubt eine Gabel: ⟨Nd6⟩ greift beide Türme an.'],
      ['Allows a pin: ⟨Bb5⟩ pins the knight to the king.', 'Erlaubt eine Fesselung: ⟨Bb5⟩ fesselt den Springer an den König.'],
      ['Leaves the pawn on a5 underdefended: ⟨Nxa5⟩ wins it.', 'Lässt den Bauern auf a5 unzureichend gedeckt: ⟨Nxa5⟩ gewinnt den Bauern.'],
      ['Allows the tactical ⟨Bxb6⟩, after which ⟨Qxe7⟩ wins the bishop on e7.', 'Erlaubt den taktischen Zug ⟨Bxb6⟩, wonach ⟨Qxe7⟩ den Läufer auf e7 gewinnt.'],
      ['After ⟨g3⟩, the knight on f4 is driven away and the pawn on d5 falls.', 'Nach ⟨g3⟩ wird der Springer auf f4 vertrieben, und der Bauer auf d5 geht verloren.'],
      ['Missed win: your position goes from winning to equal.', 'Verpasster Gewinn: deine Stellung ist jetzt ausgeglichen (zuvor gewonnen).'],
    ];
    for (const [en, de] of cases) expect(translateCoachGerman(en)).toBe(de);
  });

  it('translates real castling and promotion without changing the piece', async () => {
    const castle = coach('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1g1');
    const promotion = coach('4k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7a8q');
    await loadLanguage('de');
    expect(reviewCoach(castle)).toBe('Rochiert: Der König steht sicher, und der Turm kommt ins Spiel.');
    expect(reviewCoach(promotion)).toBe('Wandelt in eine Dame um!');
    await loadLanguage('el'); expect(reviewCoach(promotion)).toBe(promotion.el);
  });

  it('preserves values, pieces and moves in hypothetical explanations', () => {
    const cases: Array<[string, string]> = [
      ['Wins material (+3).', 'Gewinnt Material (+3).'],
      ['⟨Nf5⟩ would have won material (+3).', '⟨Nf5⟩ hätte Material (+3) gewonnen.'],
      ['⟨e8=N⟩ would have promoted the pawn to a knight.', '⟨e8=N⟩ hätte den Bauern in einen Springer umgewandelt.'],
      ['Ignores the threat set up by ⟨Qh5⟩: ⟨Qxf7#⟩ is mate.', 'Ignoriert die Drohung durch ⟨Qh5⟩: ⟨Qxf7#⟩ ist Matt.'],
      ['Ignores the threat: ⟨Rxe7⟩ wins the queen on e7.', 'Ignoriert die Drohung: ⟨Rxe7⟩ gewinnt die Dame auf e7.'],
      ['After ⟨g3⟩, the pawn on d5 falls (⟨Qxd5⟩).', 'Nach ⟨g3⟩ geht der Bauer auf d5 verloren (⟨Qxd5⟩).'],
      ['You give away a little ground; the position stays equal.', 'Du verlierst etwas Boden; die Stellung bleibt ausgeglichen.'],
      ['From clearly better, your position becomes slightly worse.', 'Deine zuvor klar bessere Stellung ist jetzt etwas schlechter.'],
      ['From clearly worse, your position becomes lost.', 'Deine zuvor klar schlechtere Stellung ist jetzt verloren.'],
      ['⟨Nf5⟩ would have given a discovered check.', '⟨Nf5⟩ hätte Abzugsschach geboten.'],
      ['⟨Rd1⟩ was better, opening the line for the rook on d1 to defend the pawn on d5.', '⟨Rd1⟩ wäre besser gewesen und hätte die Linie für den Turm auf d1 geöffnet, damit die Figur den Bauern auf d5 verteidigen kann.'],
      ['⟨Qd8⟩ would have led to a queen trade while ahead in material.', '⟨Qd8⟩ hätte bei Materialvorteil zum Damentausch geführt.'],
      ['⟨Bb5⟩ would have skewered the king and the rook behind it.', '⟨Bb5⟩ hätte den König und den Turm dahinter aufgespießt.'],
    ];
    for (const [en, de] of cases) expect(translateCoachGerman(en)).toBe(de);
  });

  it('keeps hypothetical piece roles and tactical sacrifice continuations', () => {
    const cases: Array<[string, string]> = [
      ['⟨Kg2⟩ was better, stepping the king off the same line as the rook on g8.', '⟨Kg2⟩ wäre besser gewesen und hätte den König aus der Linie des Turms auf g8 gebracht.'],
      ['Steps the king off the same diagonal as the bishop on b7.', 'Bringt den König aus der Diagonale des Läufers auf b7.'],
      ['⟨Bxh7+⟩ was a tactical bishop sacrifice leading to ⟨Ng5+⟩ and winning material.', '⟨Bxh7+⟩ wäre ein taktisches Läuferopfer gewesen, das zu ⟨Ng5+⟩ geführt und Material gewonnen hätte.'],
      ['⟨Nf3⟩ was better, freeing the walled-in knight on h2.', '⟨Nf3⟩ wäre besser gewesen und hätte den Springer auf h2 aus der beengten Stellung befreit.'],
      ['⟨Nd6⟩ would have forked the rook and the rook.', '⟨Nd6⟩ hätte beide Türme zugleich angegriffen.'],
      ['⟨Nf3⟩ was better, activating the walled-in knight on h2 to challenge the knight on f4.', '⟨Nf3⟩ wäre besser gewesen und hätte den Springer auf h2 aktiviert, um den Springer auf f4 herauszufordern.'],
      ['⟨Rxe6⟩ was a tactical sacrifice of the rook that pays off in material.', '⟨Rxe6⟩ wäre ein taktisches Opfer des Turms gewesen, das Material gewonnen hätte.'],
    ];
    for (const [en, de] of cases) expect(translateCoachGerman(en)).toBe(de);
  });

  it('translates real evaluation trends and a lost advantage', async () => {
    const fen = '4k3/8/8/8/8/8/8/4K3 w - - 0 1';
    const build = coach(fen, 'e1d2', { trend: [20, 60, 100], after: { cp: 150, mate: null } });
    const lost = coach(fen, 'e1d2', { cls: 'mistake', trend: [150, 180, 200], before: { cp: 200, mate: null }, after: { cp: 30, mate: null } });
    await loadLanguage('de');
    expect(reviewCoach(build)).toBe('Baut Schritt für Schritt einen Vorteil auf.');
    expect(reviewCoach(lost)).toBe('Verspielt den zuvor erarbeiteten Vorteil: deine Stellung ist jetzt ausgeglichen (zuvor klar besser).');
    await loadLanguage('el'); expect(reviewCoach(lost)).toBe(lost.el);
  });

  it('translates only complete alternative-move and sacrifice explanations', () => {
    const cases: Array<[string, string]> = [
      ['Right idea to move the knight, but ⟨Nf3⟩ was more active.', 'Die Idee, den Springer zu ziehen, war richtig; ⟨Nf3⟩ wäre aber aktiver gewesen.'],
      ['The bishop was the right piece, but ⟨Bc4⟩ was better.', 'Der Läufer war die richtige Figur; ⟨Bc4⟩ wäre aber besser gewesen.'],
      ['A sacrifice (−2) that holds.', 'Ein Opfer (−2), das die Stellung hält.'],
      ['Missed win: throws away the advantage built up: your position goes from winning to equal.', 'Verpasster Gewinn: verspielt den zuvor erarbeiteten Vorteil: deine Stellung ist jetzt ausgeglichen (zuvor gewonnen).'],
    ];
    for (const [en, de] of cases) expect(translateCoachGerman(en)).toBe(de);
    expect(translateCoachGerman('Right idea to move the knight, but ⟨Nf3⟩ was better: unknown detail.')).toBeNull();
  });

  it('translates real better-square advice and recognized compound details', async () => {
    const result = coach('4k3/8/8/8/8/8/8/4KB2 w - - 0 1', 'f1e2', { cls: 'inaccuracy', best: ['f1c4'] });
    await loadLanguage('de');
    expect(reviewCoach(result)).toBe('Die Idee, den Läufer zu ziehen, war richtig; ⟨Bc4⟩ wäre aber aktiver gewesen.');
    const en = 'Right idea to move the knight, but ⟨Nf3⟩ was more active: develops the knight to f3.';
    expect(translateCoachGerman(en)).toBe('Die Idee, den Springer zu ziehen, war richtig; ⟨Nf3⟩ wäre aber aktiver gewesen. Entwickelt den Springer nach f3.');
    expect(translateCoachGerman('A tactical sacrifice of the queen that pays off in material.')).toBe('Ein taktisches Opfer der Dame, das Material gewinnt.');
    expect(translateCoachGerman('⟨Nxf7⟩ was a tactical sacrifice of the knight that pays off in material.')).toBe('⟨Nxf7⟩ wäre ein taktisches Opfer des Springers gewesen, das Material gewonnen hätte.');
    await loadLanguage('el'); expect(reviewCoach(result)).toBe(result.el);
  });

  it('translates complete audit positions without losing tactical conditions', async () => {
    const cases: Array<[ReturnType<typeof coach>, string]> = [
      [coach('4k3/p7/1q6/8/8/1N6/3Q4/4K3 b - - 0 19', 'a7a5', { cls: 'mistake', reply: ['b3a5', 'e8e7', 'a5b3', 'b6d6'], best: ['b6b5'], after: { cp: 220, mate: null } }), 'Lässt den Bauern auf a5 unzureichend gedeckt: ⟨Nxa5⟩ gewinnt den Bauern. ⟨Qb5⟩ war besser.'],
      [coach('3q1rk1/5p2/6pp/8/3Q4/8/2B5/6K1 b - - 0 16', 'g6g5', { cls: 'blunder', reply: ['d4e4', 'f7f5', 'e4e6'], best: ['d8d4'], before: { cp: 0, mate: null }, after: { cp: 838, mate: null } }), 'Erlaubt ⟨Qe4⟩, das Matt durch ⟨Qh7#⟩ androht. Du hast die Dame auf d4 übersehen: ⟨Qxd4+⟩ hätte die Dame gewonnen.'],
      [coach('7k/p6p/8/8/8/5Q2/7P/6RK b - - 0 1', 'a7a6', { cls: 'blunder', reply: ['f3f7', 'a6a5', 'f7g7'], best: ['h7h6'], before: { cp: 0, mate: null }, after: { cp: 1000, mate: null } }), 'Erlaubt ⟨Qf7⟩, das unaufhaltsames Matt durch ⟨Rg8#⟩ androht. ⟨h6⟩ war besser.'],
      [coach('6k1/8/3p4/8/4Pn2/8/6P1/6K1 b - - 0 29', 'd6d5', { cls: 'inaccuracy', reply: ['g2g3', 'f4e6', 'e4d5', 'g8f7'], best: ['g8f7'], after: { cp: 180, mate: null } }), 'Nach ⟨g3⟩ wird der Springer auf f4 vertrieben, und der Bauer auf d5 geht verloren. ⟨Kf7⟩ war besser.'],
    ];
    await loadLanguage('de');
    for (const [result, expected] of cases) expect(reviewCoach(result)).toBe(expected);
    await loadLanguage('el');
    for (const [result] of cases) expect(reviewCoach(result)).toBe(result.el);
  });

  it('translates a standalone missed-win lead with the complete following explanation', () => {
    const en = 'Missed win. Throws away the advantage built up: your position goes from winning to equal. ⟨Nc3⟩ was better.';
    expect(translateCoachGerman(en)).toBe('Verpasster Gewinn. Verspielt den zuvor erarbeiteten Vorteil: deine Stellung ist jetzt ausgeglichen (zuvor gewonnen). ⟨Nc3⟩ war besser.');
    const unknown = 'Missed win. A new unrecognized explanation.';
    expect(translateCoachGerman(unknown)).toBeNull();
  });

  it('translates passive-knight findings from local PGN audits without dropping squares', () => {
    expect(translateCoachGerman('Activates the passive knight from e7.')).toBe('Aktiviert den passiven Springer von e7.');
    expect(translateCoachGerman('Activates the passive knight from f1.')).toBe('Aktiviert den passiven Springer von f1.');
    expect(translateCoachGerman('Activates the passive knight from f1 and challenges the knight on e3.')).toBe('Aktiviert den passiven Springer von f1 und fordert den Springer auf e3 heraus.');
    expect(translateCoachGerman('Activates the passive knight from x9.')).toBeNull();
  });

  it('distinguishes suggested moves from moves actually played', () => {
    const cases: Array<[string, string]> = [
      ['⟨Nxe5⟩ was better, capturing the pawn on e5.', '⟨Nxe5⟩ wäre besser gewesen und hätte den Bauern auf e5 geschlagen.'],
      ['⟨Bg8⟩ was better, freeing the walled-in bishop on h7.', '⟨Bg8⟩ wäre besser gewesen und hätte den eingesperrten Läufer auf h7 befreit.'],
      ['⟨d5⟩ was better, striking dynamically in the centre and attacking the knight on c6.', '⟨d5⟩ wäre besser gewesen: Der Zug hätte dynamisch im Zentrum angegriffen und den Springer auf c6 bedroht.'],
    ];
    for (const [en, de] of cases) expect(translateCoachGerman(en)).toBe(de);
  });

  it('refuses partial or unrecognized translations and preserves the original', async () => {
    await loadLanguage('de');
    const en = 'Allows mate in 1. Unknown tactical explanation ⟨Qh7#⟩.';
    expect(translateCoachGerman(en)).toBeNull();
    expect(reviewCoach({ en, el: 'ελληνικό' })).toBe(en);
    await loadLanguage('en');
    expect(reviewCoach({ en, el: 'ελληνικό' })).toBe(en);
  });
});
