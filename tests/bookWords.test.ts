/**
 * The words that Ruru itself writes into the games of a book: the parser writes them in Greek, the database gets
 * them in the language of the program.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';
import { isBookPart, translateBookWords } from '../src/core/bookWords.ts';
import { Game } from '../src/core/game.ts';
import { APP_LANGS } from '../src/core/lang.ts';
import { parseGames, writeGame } from '../src/core/pgn.ts';

const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;

function game(headers: Record<string, string>, comment = ''): Game {
  const g = new Game();
  Object.assign(g.headers, headers);
  g.root.comment = comment;
  return g;
}

/** Every Greek text in the parser that is not a pattern or a comparison: what it can write into a game or a warning. */
function written(): string[] {
  type Ast = Record<string, any>;
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'core', 'bookparse.ts'), 'utf8');
  const out = new Set<string>();
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!n || typeof n !== 'object') return;
    const node = n as Ast;
    if (node.type === 'NewExpression' && node.callee.name === 'RegExp') return;
    if (node.type === 'BinaryExpression' && /^[!=]==$/.test(node.operator)) return;
    const text = node.type === 'TemplateLiteral' ? node.quasis.map((q: Ast) => q.value.cooked).join('7') : node.type === 'Literal' ? String(node.value) : '';
    if (/[\u0370-\u03ff\u1f00-\u1fff]{4}/.test(text) && !node.regex) out.add(text);
    Object.values(node).forEach(visit);
  };
  visit(parseAst(src, { lang: 'ts' }));
  return [...out];
}

describe('words of Ruru in the games of a book', () => {
  it('everything the parser writes in Greek has its English and Portuguese', () => {
    const texts = written().filter((t) => !t.includes('ασκήσεις ή ενότητες δεν μπήκαν')); // a warning of the window (i18n.test.ts)
    expect(texts.length).toBeGreaterThanOrEqual(9);
    for (const lang of ['en', 'pt'] as const) {
      const left = texts.filter((t) => {
        const g = game({ White: t, Black: t, Event: t }, t);
        translateBookWords([g], lang);
        return [g.headers.White, g.headers.Black, g.headers.Event, g.root.comment].every((x) => GREEK.test(x));
      });
      expect(left, lang).toEqual([]);
    }
  });

  it('names in place of the players, and the name of the chapter made of them', () => {
    const of = (headers: Record<string, string>, lang: 'en' | 'pt' | 'de' | 'el' = 'en') => {
      const g = game(headers);
      translateBookWords([g], lang);
      return [g.headers.White, g.headers.Black, g.headers.Event, g.headers.BookChapter];
    };
    const intro = { White: '3. The Wing Attack', Black: 'Εισαγωγή', Event: 'A Book', BookChapter: '3. The Wing Attack' };
    expect(of(intro)).toEqual(['3. The Wing Attack', 'Introduction', 'A Book', '3. The Wing Attack']);
    expect(of(intro, 'pt')[1]).toBe('Introdução');
    // no words of its own yet: English, as for every name that Ruru saves
    expect(of(intro, 'de')[1]).toBe('Introduction');
    expect(of(intro, 'el')[1]).toBe('Εισαγωγή');
    expect(of({ White: 'Άσκηση 12', Black: '4. Pins', Event: 'Βιβλίο', BookChapter: 'Άσκηση 12 - 4. Pins' })).toEqual(['Exercise 12', '4. Pins', 'Book', 'Exercise 12 - 4. Pins']);
    expect(of({ White: 'Pins', Black: 'Από διάγραμμα', Event: 'A Book', BookChapter: 'Pins - Από διάγραμμα (Part 2)' })).toEqual(['Pins', 'From a diagram', 'A Book', 'Pins - From a diagram (Part 2)']);
    expect(of({ White: 'Βιβλίο', Black: 'Όλο το κεφάλαιο', Event: 'Βιβλίο', BookChapter: 'Βιβλίο' })).toEqual(['Book', 'Whole chapter', 'Book', 'Book']);
  });

  it('a book in Greek keeps its own text', () => {
    const g = game({ White: 'Εισαγωγή στο σκάκι', Black: 'Άσκηση με δύο λύσεις', Event: 'Βιβλίο ασκήσεων', BookChapter: 'Εισαγωγή στο σκάκι' }, 'Η θέση του λευκού είναι καλύτερη.');
    const before = writeGame(g);
    translateBookWords([g], 'en');
    expect(writeGame(g)).toBe(before);
  });

  it('notes inside the comments, anywhere in the game, with the text around them untouched', () => {
    const g = parseGames('1. e4 e5 (1... c5) *')[0].game;
    g.root.comment = 'White to play.\n\n(Η θέση του διαγράμματος δεν αναγνωρίστηκε.) Και αυτό μένει.';
    const e4 = g.root.children[0];
    const c5 = e4.children[1];
    e4.comment = 'Η λύση είναι στη θεωρία του κεφαλαίου 5 (Attack: the $1, page 3), σελίδα 112 του βιβλίου. Good.';
    c5.preComment = '(Η λύση του βιβλίου δεν ταιριάζει στη θέση του διαγράμματος: λάθος του βιβλίου ή του PDF.)';
    translateBookWords([g], 'en');
    expect(g.root.comment).toBe('White to play.\n\n(The position of the diagram was not recognized.) Και αυτό μένει.');
    expect(e4.comment).toBe('The solution is in the theory of chapter 5 (Attack: the $1, page 3), page 112 of the book. Good.');
    expect(c5.preComment).toBe('(The solution in the book does not fit the position of the diagram: a mistake in the book or in the PDF.)');
  });

  it('the contents of the book hide the part of the chapter in every language', () => {
    for (const { code } of APP_LANGS) {
      for (const part of ['Εισαγωγή', 'Όλο το κεφάλαιο', 'Ασκήσεις']) {
        const g = game({ Black: part });
        translateBookWords([g], code);
        expect(isBookPart(g.headers.Black), `${code} ${part}`).toBe(true);
      }
    }
    expect(isBookPart('From a diagram')).toBe(false);
    expect(isBookPart('Capablanca')).toBe(false);
  });
});
