/**
 * What Ruru itself writes into the games of a book: names in place of a player ("Introduction", "Exercise 12")
 * and notes in the comments. The parser (bookparse.ts) writes these words, and recognizes them while it works,
 * in Greek; just before the games are saved or shown they are put in the language of the program.
 */
import type { Game } from './game.ts';
import type { AppLang } from './lang.ts';
import { ownName } from './ownNames.ts';

type Words = [el: string, en: string, pt: string];

/** In place of Black: what this part of the chapter is. */
const PARTS: Words[] = [
  ['Εισαγωγή', 'Introduction', 'Introdução'],
  ['Όλο το κεφάλαιο', 'Whole chapter', 'Capítulo inteiro'],
  ['Ασκήσεις', 'Exercises', 'Exercícios'],
  ['Από διάγραμμα', 'From a diagram', 'De um diagrama'],
];
/** A book without a title. */
const BOOK: Words = ['Βιβλίο', 'Book', 'Livro'];
const EXERCISE = /^Άσκηση (\S+)$/;

/** Whole sentences inside the comments; `$1`, `$2` are the text found in their place. */
const NOTES: Array<[re: RegExp, en: string, pt: string]> = [
  [
    /Η λύση είναι στη θεωρία του κεφαλαίου (.+?), σελίδα (\d+) του βιβλίου\./gs,
    'The solution is in the theory of chapter $1, page $2 of the book.',
    'A solução está na teoria do capítulo $1, página $2 do livro.',
  ],
  [/\(Η θέση του διαγράμματος δεν αναγνωρίστηκε\.\)/g, '(The position of the diagram was not recognized.)', '(A posição do diagrama não foi reconhecida.)'],
  [
    /\(Η λύση του βιβλίου δεν ταιριάζει στη θέση του διαγράμματος: λάθος του βιβλίου ή του PDF\.\)/g,
    '(The solution in the book does not fit the position of the diagram: a mistake in the book or in the PDF.)',
    '(A solução do livro não corresponde à posição do diagrama: erro do livro ou do PDF.)',
  ],
  [
    /Η θέση της άσκησης είναι διάγραμμα \(εικόνα\) στο βιβλίο· εδώ μένουν η ερώτηση και η λύση ως κείμενο\./g,
    'The position of this exercise is a diagram (picture) in the book; the question and the solution stay here as text.',
    'A posição deste exercício é um diagrama (imagem) no livro; a pergunta e a solução ficam aqui como texto.',
  ],
];

const find = (list: Words[], s: string) => list.find((w) => w[0] === s);

/** A name in place of Black that Ruru wrote for a part of a chapter ("Introduction", "Whole chapter", "Exercises"), in any language. */
export function isBookPart(name: string): boolean {
  return PARTS.slice(0, 3).some((w) => w.includes(name));
}

/** Puts Ruru's own words in the games of a book, in place, in the language of the program. */
export function translateBookWords(games: Game[], lang: AppLang): void {
  if (lang === 'el') return;
  const word = (w: Words) => ownName(lang, ...w);
  const note = (s: string) => NOTES.reduce((t, [re, en, pt]) => t.replace(re, ownName(lang, '', en, pt)), s);
  for (const g of games) {
    const h = g.headers;
    const rename = (key: 'White' | 'Black' | 'Event', to: string | undefined) => {
      const from = h[key];
      if (!from || !to) return;
      h[key] = to;
      // the chapter's name in the contents of the book is made of these names: "White - Black (Part 2)"
      if (h.BookChapter) h.BookChapter = h.BookChapter.split(/( - | \(Part \d+\)$)/).map((x) => (x === from ? to : x)).join('');
    };
    const own = (list: Words[], s: string | undefined) => {
      const w = s ? find(list, s) : undefined;
      return w && word(w);
    };
    const no = EXERCISE.exec(h.White ?? '')?.[1];
    rename('White', no ? ownName(lang, '', `Exercise ${no}`, `Exercício ${no}`) : own([BOOK, PARTS[3]], h.White));
    rename('Black', own(PARTS, h.Black));
    rename('Event', own([BOOK], h.Event));
    for (const n of g.allNodes()) {
      if (n.comment) n.comment = note(n.comment);
      if (n.preComment) n.preComment = note(n.preComment);
    }
  }
}
