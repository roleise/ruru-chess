import { describe, expect, it } from 'vitest';
import { cleanName, duplicateNames, nameKey } from '../../src/core/tournament/names.ts';

describe('names', () => {
  it('spaces, case, accents and final sigma do not make a different name', () => {
    expect(cleanName('  Νίκος   Κ.  ')).toBe('Νίκος Κ.');
    const same = ['Νίκος', ' ΝΙΚΟΣ ', 'νικος', 'Νικος', 'ΝΊΚΟΣ'];
    expect(new Set(same.map(nameKey)).size).toBe(1);
    expect(nameKey('Ζωή')).toBe(nameKey('ζωη'));
    expect(nameKey('Ναταλία')).toBe(nameKey('ΝΑΤΑΛΙΑ'));
    expect(nameKey('Ευφροσύνη')).toBe(nameKey('Ευφροσυνη'));
    expect(nameKey('Νίκος')).not.toBe(nameKey('Νίκος Κ.'));
    expect(nameKey('Léa')).toBe(nameKey('LEA'));
  });

  it('duplicates are given once each, as first written', () => {
    expect(duplicateNames(['Νίκος', 'Άννα', 'νικος', 'ΑΝΝΑ ', 'Ζωή', ' Νίκος'])).toEqual(['Νίκος', 'Άννα']);
    expect(duplicateNames(['Νίκος', 'Νίκος Κ.'])).toEqual([]);
  });
});
