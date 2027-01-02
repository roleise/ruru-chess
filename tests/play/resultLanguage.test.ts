import { afterEach, describe, expect, it } from 'vitest';
import { reasonText, type EndReason } from '../../src/web/play/session.ts';
import { setLanguage, setLocaleDict } from '../../src/web/i18n.ts';
import privateDe from '../../src/web/locales/private/de.json';
import de from '../../src/web/locales/de.json';

describe('Spielausgang in der Oberfläche', () => {
  afterEach(() => setLanguage('en'));
  const outcomes: Array<[EndReason, boolean, string]> = [
    ['checkmate', true, 'Schachmatt'],
    ['stalemate', true, 'Patt'],
    ['insufficient', true, 'Ungenügendes Material'],
    ['repetition', true, 'Dreifache Stellungswiederholung'],
    ['fifty', true, '50-Züge-Regel'],
    ['resign', true, 'Du hast aufgegeben'],
    ['resign', false, 'Der Bot hat aufgegeben'],
    ['agreement', true, 'Remis durch Vereinbarung'],
    ['flag', true, 'Du hast die Zeit überschritten'],
    ['flag', false, 'Der Bot hat die Zeit überschritten'],
  ];
  it.each(outcomes)('zeigt %s für Verlierer %s auf Deutsch', (reason, loserIsUser, expected) => {
    setLocaleDict('de', { ...de, ...privateDe });
    setLanguage('de');
    expect(reasonText(reason, loserIsUser)).toBe(expected);
  });
  it('bewahrt die griechischen Ausgaben', () => {
    setLanguage('el');
    expect(reasonText('resign', true)).toBe('Εγκατέλειψες');
    expect(reasonText('resign', false)).toBe('Το bot εγκατέλειψε');
    expect(reasonText('agreement', true)).toBe('Ισοπαλία με συμφωνία');
  });
});
