/** "Print" (mockup 12): choose the sheets, see them as they come out, then the browser's print window. */
import { useState } from 'react';
import { ChevronLeft, Printer } from 'lucide-react';
import { L, Lv, language } from '../i18n.ts';
import { openPrint } from '../print.ts';
import { esc, partsOf, sheetsOf, SHEET_CSS } from './sheets.ts';
import type { OpenDoc } from './store.ts';

/** A CSS string. */
const cssText = (x: string) => `\x22${x.replace(/[\\\x22]/g, (c) => `\\${c}`)}\x22`;

/** "Page 2 of 3" for the margin of a printed page: the page counters in place of the numbers. */
function pageOf(): string {
  return Lv('Σελίδα {n} από {m}', 'Page {n} of {m}', { n: '\x01', m: '\x02' })
    .split(/([\x01\x02])/)
    .filter(Boolean)
    .map((x) => (x === '\x01' ? 'counter(page)' : x === '\x02' ? 'counter(pages)' : cssText(x)))
    .join(' ');
}

/**
 * Opens the browser's print window with the sheets, each from a new page. A long sheet takes more than one page of
 * paper, so the page number goes in the margin of every page, counted by the browser, in place of the sheet footer.
 */
function printSheets(title: string, sheets: string[]): void {
  const margin = 'font:10px Segoe UI,system-ui,sans-serif;color:#777';
  openPrint(`<!doctype html><html lang=${language()}><head><meta charset=utf-8><title>${esc(title)}</title>
<style>${SHEET_CSS}
@page{size:A4;margin:14mm;@bottom-left{content:${cssText('Ruru Chess')};${margin}}@bottom-right{content:${pageOf()};${margin}}}
body{margin:0;background:#fff}
.tp-sheet+.tp-sheet{break-before:page}
@media screen{body{background:#e8e8e8;padding:12px 0}.tp-sheet{max-width:182mm;margin:0 auto 12px;padding:14mm;box-shadow:0 1px 4px rgba(0,0,0,.2)}}
@media print{.tp-sheet footer{display:none}}
</style></head><body>
${sheets.map((h) => `<section class=tp-sheet>${h}</section>`).join('\n')}
<script>setTimeout(function(){window.print()},300)</script>
</body></html>`);
}

export function PrintView({ doc, onBack }: { doc: OpenDoc; onBack: () => void }) {
  const parts = partsOf(doc);
  // what was ticked or not; a choice that comes up while the page is open (results came in) starts as it would
  const [on, setOn] = useState<Record<string, boolean>>({});
  const sel = Object.fromEntries(parts.map((p) => [p.key, on[p.key] ?? p.def]));
  const sheets = sheetsOf(doc, sel);
  return (
    <>
      <header className="tour-head tight">
        <div>
          <h1 className="kb-title">{L('Εκτύπωση', 'Print')}</h1>
          <p className="tour-sub">{doc.state.name}</p>
        </div>
        <div className="tour-hact">
          <button type="button" className="kb-btn" onClick={onBack}>
            <ChevronLeft aria-hidden />
            {L('Πίσω', 'Back')}
          </button>
          <button type="button" className="kb-btn primary" disabled={!sheets.length} onClick={() => printSheets(doc.state.name, sheets)}>
            <Printer aria-hidden />
            {L('Εκτύπωση…', 'Print…')}
          </button>
        </div>
      </header>
      <section className="kb-card">
        <div className="tour-prbar">
          <b>{L('Τι τυπώνεις:', 'What you print:')}</b>
          {parts.map((p) => (
            <label key={p.key} className="kb-check">
              <input type="checkbox" checked={sel[p.key]} onChange={(e) => setOn({ ...on, [p.key]: e.target.checked })} />
              {p.label}
            </label>
          ))}
          <span className="tour-muted small tour-prnote">{L('Από το παράθυρο εκτύπωσης βγαίνει και PDF.', 'A PDF comes out of the print window too.')}</span>
        </div>
        <div className="tour-sheets">
          <style>{SHEET_CSS}</style>
          {sheets.length ? (
            sheets.map((h, i) => <div key={i} className="tp-sheet" dangerouslySetInnerHTML={{ __html: h }} />)
          ) : (
            <p className="tour-note">
              {parts.length
                ? L('Διάλεξε τι θα τυπώσεις.', 'Choose what to print.')
                : L('Δεν υπάρχει ακόμα κάτι για εκτύπωση: βγάλε πρώτα τα ζευγάρια του γύρου 1.', 'There is nothing to print yet: pair round 1 first.')}
            </p>
          )}
        </div>
      </section>
    </>
  );
}
