/** Inspect a local EPUB without changing the app library.
 * node scripts/benchmark-epub.mjs book.epub [output-directory]
 * Optional exports contain source annotations: keep them local, outside Git.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readEpubBook } from '../src/server/books/epub.ts';
import { parseWithBoards } from '../src/server/books/pieces.ts';
import { normalizeBookText, tokenize } from '../src/core/bookparse.ts';
import { parseGames } from '../src/core/pgn.ts';

const [file, output] = process.argv.slice(2);
if (!file) throw new Error('Usage: node scripts/benchmark-epub.mjs book.epub [output-directory]');
const started = performance.now();
const b = await readEpubBook(file, { onPage: (done, total) => { if (done % 100 === 0 || done === total) process.stderr.write(`Diagrams ${done}/${total}\n`); } });
const result = parseWithBoards(b.paragraphs, b.boards, { title: b.title, author: b.author, year: b.year });
const invalid = parseGames(result.pgn).filter((g) => g.error);
const inferenceAnnotations = { forcedReplies: 0, continuationConfirmedReplies: 0, proseCastling: 0, recoveredVariations: 0 };
const inspect = (node) => {
  const comment = `${node.preComment ?? ''} ${node.comment ?? ''}`;
  if (comment.includes('Forced reply omitted in the source')) inferenceAnnotations.forcedReplies++;
  if (comment.includes('only this legal move fits the entire following printed continuation')) inferenceAnnotations.continuationConfirmedReplies++;
  if (comment.includes('Castling specified in the preceding prose')) inferenceAnnotations.proseCastling++;
  if (comment.includes('Forward variation from source page')) inferenceAnnotations.recoveredVariations++;
  for (const child of node.children) inspect(child);
};
for (const game of result.games) inspect(game.root);
let detected = 0, explicitLongMoves = 0, missedLongMoves = 0, explicitShortPieceMoves = 0, missedShortPieceMoves = 0;
for (const p of b.paragraphs) {
  const text = normalizeBookText(p.text);
  const moves = tokenize(p.runs).filter((t) => t.k === 'move');
  detected += moves.length;
  const remaining = moves.map((m) => m.san);
  const longMatches = [...text.matchAll(/(?:[KQRBN])?[a-h][1-8][-x–—−:][a-h][1-8](?:=?[QRBN])?/g)];
  // Routes (Ne4-d2-f3) and compound prose words are plans, not alternating lines.
  for (const m of longMatches) {
    if (text[m.index - 1] === '-' || /^[-x×][A-Za-z]/.test(text.slice(m.index + m[0].length))) continue;
    explicitLongMoves++;
    const index = remaining.indexOf(m[0]);
    if (index >= 0) remaining.splice(index, 1);
    else missedLongMoves++;
  }
  const shortTokens = moves.map((m) => m.san);
  for (const m of text.matchAll(/(^|[^\p{L}\d_])([KQRBN][a-h]?[1-8]?x?[a-h][1-8])(?![\p{L}\d])/gu)) {
    const at = m.index + m[1].length;
    if (longMatches.some((l) => at >= l.index && at < l.index + l[0].length)) continue;
    explicitShortPieceMoves++;
    const index = shortTokens.indexOf(m[2]);
    if (index >= 0) shortTokens.splice(index, 1);
    else missedShortPieceMoves++;
  }
}
const report = {
  file: path.basename(file), sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  pages: b.pages, stats: result.stats, diagrams: result.diagrams, verified: result.verified,
  detectedMoveTokens: detected, explicitLongMoves, missedLongMoves, explicitShortPieceMoves, missedShortPieceMoves,
  warningCount: result.warnings.length, invalidExportedGames: invalid.length,
  inferenceAnnotations,
  sourceRepairWarnings: result.warnings.filter((w) => w.text.startsWith('Source origin')).length,
  seconds: Math.round((performance.now() - started) / 100) / 10,
};
if (output) {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'import.pgn'), result.pgn);
  fs.writeFileSync(path.join(output, 'report.json'), `${JSON.stringify({ ...report, warnings: result.warnings }, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (invalid.length || missedLongMoves || missedShortPieceMoves) process.exitCode = 1;
