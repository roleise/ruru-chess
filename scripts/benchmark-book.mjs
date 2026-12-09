/** Run the real book import without changing the library. Outputs metrics, not book prose.
 * node scripts/benchmark-book.mjs book.pdf 143 154 /tmp/book-metrics.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readPdfBook } from '../src/server/books/pdf.ts';
import { parseWithBoards } from '../src/server/books/pieces.ts';
import { bookVerdict } from '../src/core/bookquality.ts';

const [file, from = '1', to = from, output] = process.argv.slice(2);
const first = Number(from);
const last = Number(to);
if (!file || !Number.isInteger(first) || first < 1 || !Number.isInteger(last) || last < first) {
  console.error('Usage: node scripts/benchmark-book.mjs book.pdf first-page last-page [metrics.json]');
  process.exit(1);
}
const started = performance.now();
let scan;
const book = await readPdfBook(file, {
  range: [first, last],
  onText: (s) => { scan = { ...s }; },
  onOcr: (done, total) => process.stderr.write(`OCR ${done}/${total}\n`),
});
if (first > book.pages) throw new Error('The requested range starts beyond the end of the PDF.');
const result = parseWithBoards(book.paragraphs, book.boards, { title: book.title || path.basename(file), author: book.author });
const diagrams = book.paragraphs.flatMap((p) => p.diagram ? [p.diagram] : []);
const stats = { ...result.stats, diagrams: result.diagrams, verified: result.verified, ocrPages: book.ocrPages };
const pages = Math.min(last, book.pages) - first + 1;
const metrics = {
  file: path.basename(file),
  sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  range: [first, Math.min(last, book.pages)],
  pages,
  stats,
  labelledDiagrams: diagrams.filter((d) => d.label !== null).length,
  warningCount: result.warnings.length,
  warningPages: result.warnings.map((w) => w.page),
  verdict: bookVerdict(stats, pages, result.warnings, scan),
  seconds: Math.round((performance.now() - started) / 100) / 10,
};
const json = `${JSON.stringify(metrics, null, 2)}\n`;
if (output) fs.writeFileSync(output, json);
process.stdout.write(json);
