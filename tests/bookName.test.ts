import { describe, expect, it } from 'vitest';
import { bookName } from '../src/web/books/bookName.ts';

describe('the name of a book on the shelf', () => {
  it('leaves a title as it is', () => {
    for (const t of ['Rook endings', 'Rook endings (2)', '[2019] Rook endings', 'Attack! Vol. 2', 'Rook endings (Ann Author)', 'Πύργοι στο φινάλε', 'A. Author - Rook-endings', 'Endings 1950-1960', 'Repertoire 1.e4 e5!', 'Notes', '1001', 'Rook endings (vol.ii)', 'books.test guide to rook endings'])
      expect(bookName(t)).toBe(t);
  });

  it('takes away the site a file came from', () => {
    expect(bookName('Rook endings (Ann Author) (books.test, b.test, c-d.test)')).toBe('Rook endings (Ann Author)');
    expect(bookName('Rook endings [www.books.test] (3)')).toBe('Rook endings (3)');
    expect(bookName('books.test_Rook endings')).toBe('Rook endings');
  });

  it('writes the address of a page as words', () => {
    expect(bookName('books.test-rook-endings-for-everyone-1a2b3c4d5e6f7a8b9c0d')).toBe('Rook endings for everyone');
    expect(bookName('books.test_rook-endings-9781234567897-ann-author (2)')).toBe('Rook endings ann author (2)');
    expect(bookName('rook_endings_of_1950_compress')).toBe('Rook endings of 1950');
    // two words with one dash can be a title
    expect(bookName('Rook-endings')).toBe('Rook-endings');
  });

  it('never leaves a book without a name', () => {
    for (const t of ['books.test-1a2b3c4d5e6f7a8b', '(books.test)', '', '12-34-56']) expect(bookName(t)).toBe(t);
  });
});
