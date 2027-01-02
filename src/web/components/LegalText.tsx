/**
 * Terms of use and privacy policy inside the app and on the relay page: same text as root TERMS.md
 * and PRIVACY.md (English, followed by Greek after <!-- el -->). Further languages: translations in
 * locales/legal (the English text prevails).
 */
import privacy from '../../../PRIVACY.md?raw';
import terms from '../../../TERMS.md?raw';
import privacyPt from '../locales/legal/privacy.pt.md?raw';
import termsPt from '../locales/legal/terms.pt.md?raw';
import { L, language } from '../i18n.ts';
import type { AppLang } from '../../core/lang.ts';

export type LegalDoc = 'terms' | 'privacy';

const TEXT: Record<LegalDoc, string> = { terms, privacy };
const TRANSLATED: Partial<Record<AppLang, Record<LegalDoc, string>>> = { pt: { terms: termsPt, privacy: privacyPt } };

export const legalTitle = (doc: LegalDoc) => (doc === 'terms' ? L('Όροι χρήσης', 'Terms of use') : L('Πολιτική απορρήτου', 'Privacy policy'));

export function LegalText({ doc }: { doc: LegalDoc }) {
  const [en, el] = TEXT[doc].replace(/\r\n/g, '\n').split('<!-- el -->');
  const own = TRANSLATED[language()]?.[doc]?.replace(/\r\n/g, '\n');
  const blocks = (own ?? (language() === 'el' ? el : en)).trim().split(/\n{2,}/);
  return (
    <div className="legal-text small">
      {blocks.map((b, i) => {
        if (b.startsWith('## ')) return <h3 key={i}>{b.slice(3)}</h3>;
        if (b.startsWith('# ')) return <h2 key={i}>{b.slice(2)}</h2>;
        if (b.startsWith('- '))
          return (
            <ul key={i}>
              {b.split('\n').map((x, j) => (
                <li key={j}>{x.slice(2)}</li>
              ))}
            </ul>
          );
        return <p key={i}>{b}</p>;
      })}
    </div>
  );
}
