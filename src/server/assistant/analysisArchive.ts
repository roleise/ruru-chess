import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CheckedComparison, ComparisonRequest, ArchivedGame, AssistantChatMessage, ConfirmationCard, PlanReplies, PlanSelection } from '../../core/assistant/types.ts';
import type { Game } from '../../core/game.ts';
import { comparisonNode } from '../../core/assistant/boardNavigation.ts';
import type { TobyAnalysis } from '../../core/toby.ts';
import type { AnalysisManager } from '../analysis.ts';
import { tobyProfile } from '../toby.ts';
import { analyzeToby, planReplies, verifyToby } from './tobyAnalysis.ts';
import { parseGames, writeGame } from '../../core/pgn.ts';
import { annotatePlan, planExercises } from './planAnnotations.ts';
import { APP_DIR } from '../paths.ts';
import type { Library } from '../library.ts';
import type { PrivateMcp } from './privateMcp.ts';
import type { AgentTurnInput } from './agent.ts';
import { localized, analysisModule, formatReport, renderReport, sourcePgn, type Report } from './verifiedGame.ts';

type Source = { name: string; dbId: string; gameId: number };
type Saved = { version: 1; entry: ArchivedGame; source?: Source; sourceHash: string; report: Report };
type Pending = { id: string; digest: string; target: string; expires: number };
type VerifiedPlan = { request: ComparisonRequest; data: PlanReplies; hash: string };
export interface AnalysisWork {
  engine?: { scores: unknown[] };
  annotation?: { comments: string[] };
  toby?: TobyAnalysis;
}
const targetName = 'Annotated Games';
const validId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const duplicateUrl = new URL('../../../private-mcp/mcp/verified/duplikate.mjs', import.meta.url).href;

function attachment({ entry, report }: Saved): NonNullable<AssistantChatMessage['verifiedAnalysis']> {
  const moves = report.moves.map(({ ply, label, before, after, comment }) => ({ ply, label, before, after, comment }));
  const suggestedPly = report.points.find(point => point.forcedMate)?.ply ?? report.points[0]?.ply;
  return { id: entry.id, title: entry.title, pgn: report.pgn, moves, suggestedPly, toby: report.toby };
}

export class AnalysisArchive {
  private readonly pending = new Map<string, Pending>();
  private readonly plans = new Map<string, VerifiedPlan>();
  private readonly lib: Library;
  private readonly mcp: PrivateMcp;
  private readonly directory: string;
  private readonly analysis?: AnalysisManager;
  constructor(lib: Library, mcp: PrivateMcp, directory = join(APP_DIR, 'analysis-archive'), analysis?: AnalysisManager) {
    this.lib = lib;
    this.mcp = mcp;
    this.directory = directory;
    this.analysis = analysis;
  }

  async analyze(text: string, progress: (stage: string, done: number, total: number) => void,
      signal = new AbortController().signal, work: AnalysisWork = {}) {
    const module = await analysisModule();
    const profile = work.toby?.profile ?? tobyProfile(this.lib);
    const report = await module.verifiedAnalysis(text, progress, signal, work as Record<string, unknown>);
    signal.throwIfAborted();
    if (profile && this.analysis && report.points.length) {
      const game = module.checkedGame(report);
      work.toby ??= { profile, moments: [], unavailable: [] };
      report.toby = await analyzeToby(game, report, this.analysis, profile, progress, signal, work.toby);
    }
    return report;
  }

  async store(report: Report, text: string, source?: Source, signal?: AbortSignal, id: string = randomUUID()) {
    const entry = {
      id, createdAt: Date.now(), title: report.title, plies: report.plies,
      source: source ? source.name + ' · #' + source.gameId : ''
    };
    const saved: Saved = { version: 1, entry, report, source, sourceHash: digest(text) };
    if (!validId.test(id)) throw Error('Invalid analysis ID.');
    const game = (await analysisModule()).checkedGame(report);
    if (report.toby) verifyToby(game, report, report.toby);
    const data = JSON.stringify(saved);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, entry.id + '.json');
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify({ data, digest: digest(data) }), { flag: 'wx', mode: 0o600 });
      signal?.throwIfAborted();
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    return attachment(saved);
  }

  // A queue can be interrupted between the archive rename and its next checkpoint.
  async alreadyStored(id: string, source: Source, sourceHash: string) {
    const existing = await this.load(id).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!existing) return false;
    const saved = existing.saved;
    if (saved.sourceHash !== sourceHash || saved.source?.dbId !== source.dbId || saved.source.gameId !== source.gameId)
      throw Error('The saved analysis belongs to a different game.');
    return true;
  }

  private async read(id: string) {
    if (!validId.test(id)) throw Error('Invalid analysis ID.');
    const file = await readFile(join(this.directory, id + '.json'), 'utf8');
    const { data, digest: checksum } = JSON.parse(file);
    if (digest(data) !== checksum) throw Error('Die Analyseablage ist beschädigt.');
    const saved: Saved = JSON.parse(data);
    if (saved.version !== 1 || saved.entry.id !== id) throw Error('Invalid archived analysis.');
    return { saved, checksum };
  }

  async list() {
    const files = await readdir(this.directory).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const entries: ArchivedGame[] = [];
    for (const file of files) {
      const id = file.slice(0, -5);
      if (!file.endsWith('.json') || !validId.test(id)) continue;
      const { saved } = await this.read(id);
      entries.push(saved.entry);
    }
    return entries.sort((a, b) => b.createdAt - a.createdAt);
  }

  async load(id: string) {
    const { saved, checksum } = await this.read(id);
    const game = (await analysisModule()).checkedGame(saved.report);
    if (saved.report.toby) verifyToby(game, saved.report, saved.report.toby);
    return { saved, game, checksum };
  }

  async reopen(id: string, lang: string, translated = false): Promise<AssistantChatMessage> {
    const { saved, game } = await this.load(id);
    const report = await renderReport(saved.report, lang, game);
    const translations: AssistantChatMessage['verifiedTranslations'] = {};
    if (translated) {
      for (const language of ['de', 'en', 'el']) {
        const view = language === lang ? report : await renderReport(saved.report, language, game);
        translations[language] = { text: formatReport(view, language), moves: attachment({ ...saved, report: view }).moves };
      }
    }
    return { id: randomUUID(), role: 'assistant', createdAt: Date.now(),
      verifiedTranslations: translated ? translations : undefined, text: formatReport(report, lang), verifiedAnalysis: attachment({ ...saved, report }) };
  }

  private async withComparison<T>(request: ComparisonRequest, signal: AbortSignal,
      run: (game: Game, saved?: Saved) => Promise<T>): Promise<T> {
    const { source, ply, first, second } = request;
    if (!source || typeof source !== 'object' || !Number.isSafeInteger(ply) || ply < 1 || typeof first !== 'string' ||
        (second !== undefined && typeof second !== 'string')) throw Error('Invalid comparison.');
    if ('analysisId' in source) {
      if (typeof source.analysisId !== 'string') throw Error('Invalid analysis ID.');
      const { saved, game } = await this.load(source.analysisId);
      signal.throwIfAborted();
      return run(game, saved);
    }
    const { dbId, gameId } = source;
    if (typeof dbId !== 'string' || !Number.isSafeInteger(gameId) || gameId < 1) throw Error('Invalid game.');
    const { client } = await this.mcp.catalogue(signal);
    const databases = await client.call('list_databases', {});
    if (!Array.isArray(databases) || !databases.some(row => row.id === dbId && row.available))
      throw Error('Database unavailable.');
    const original = sourcePgn(this.lib, dbId, gameId);
    const [parsed] = parseGames(original);
    if (!parsed || parsed.error || parsed.game.root.position().chess960) throw Error('Unsupported game.');
    signal.throwIfAborted();
    const result = await run(parsed.game);
    if (sourcePgn(this.lib, dbId, gameId) !== original) throw Error('The game has changed during analysis.');
    return result;
  }

  async compare(request: ComparisonRequest, signal: AbortSignal, lang = this.lib.settings.language): Promise<CheckedComparison> {
    const moduleUrl = new URL('../../../private-mcp/mcp/verified/rueckfragen.mjs', import.meta.url).href;
    const { compareAtBoard } = await import(moduleUrl);
    return this.withComparison(request, signal, (game, saved) => {
      const node = comparisonNode(game, request);
      if (!node?.parent) throw Error('The game has changed.');
      return compareAtBoard(game, node.isMainline() ? saved?.report : undefined, request, lang, signal, node);
    });
  }

  async planReplies(request: ComparisonRequest, signal: AbortSignal) {
    const profile = tobyProfile(this.lib);
    const analysis = this.analysis;
    if (!profile || !analysis) throw Error('Toby is not installed.');
    const { replyRating, first, second } = request;
    if (!second || (replyRating !== undefined && (!Number.isInteger(replyRating) || replyRating < 1 || replyRating > 3600)))
      throw Error('Invalid comparison.');
    const verified = await this.withComparison(request, signal, async game => {
      const node = comparisonNode(game, request);
      if (!node?.parent || node.parent.fen !== request.fen || node.san !== request.played)
        throw Error('The position has changed.');
      if (replyRating !== undefined) {
        profile[node.parent.position().turn === 0 ? 'blackRating' : 'whiteRating'] = replyRating;
      }
      const data = await planReplies(game, node.parent, [first, second], analysis, profile, signal);
      return { request, data, hash: digest(writeGame(game, { maxLine: 0 })) };
    });
    signal.throwIfAborted();
    const saveId = randomUUID();
    this.plans.set(saveId, verified);
    if (this.plans.size > 128) this.plans.delete(this.plans.keys().next().value!);
    return { ...verified.data, saveId };
  }

  private async verifiedPlan(saveId: string, signal: AbortSignal) {
    const plan = this.plans.get(saveId);
    if (!plan) throw Error('Recalculate the replies before saving.');
    return this.withComparison(plan.request, signal, async (game, saved) => {
      if (digest(writeGame(game, { maxLine: 0 })) !== plan.hash) throw Error('The game has changed.');
      return { plan, game, saved };
    });
  }

  async planExercises(saveId: string, selection: PlanSelection[], signal: AbortSignal) {
    const { plan, game } = await this.verifiedPlan(saveId, signal);
    return planExercises(game, plan.request.ply, plan.data, selection, plan.request.movePath);
  }

  async savePlan(saveId: string, selection: PlanSelection[], language: string, signal: AbortSignal) {
    const target = await this.target();
    const { plan, game, saved } = await this.verifiedPlan(saveId, signal);
    let originalGame = game;
    if (saved?.source?.dbId === target.id) {
      const original = sourcePgn(this.lib, target.id, saved.source.gameId);
      if (digest(original) !== saved.sourceHash) throw Error('The game has changed.');
      const [parsed] = parseGames(original);
      const line = game.mainline();
      if (!parsed || parsed.error || parsed.game.plyCount() !== line.length ||
          parsed.game.mainline().some((node, i) => node.fen !== line[i].fen)) throw Error('Board mismatch.');
      originalGame = parsed.game;
    }
    const copy = annotatePlan(originalGame, plan.request.ply, plan.data, selection, language, plan.request.movePath);
    const { sameAnalysis }: { sameAnalysis: (a: Game, b: Game) => boolean } = await import(duplicateUrl);
    signal.throwIfAborted();
    const checked = this.checkCopy(copy, target, sameAnalysis);
    return this.writeCopy(checked, writeGame(copy, { maxLine: 0 }), copy.headers.White + ' – ' + copy.headers.Black);
  }

  async followup(input: AgentTurnInput): Promise<AssistantChatMessage | undefined> {
    const { message, analysisId, selectedPly, board, signal } = input;
    if (!analysisId) return;
    const language = this.lib.settings.language;
    const save = /^(?:bitte )?(?:speicher\w*|save|αποθήκευσε)(?:\s|$)/iu.test(message) && /annotated games/i.test(message);
    if (!save && !/^(?:bitte )?(?:warum|wieso|weshalb|war |ist |vergleich|erklär|was (?:wäre|ist|ändert|verändert|passiert|habe)|wie geht es|why |what |compare |explain |is this|was this|γιατί|σύγκρινε|εξήγησε|τι αλλάζει)/iu.test(message)) return;
    if (/^(?:warum|wieso|weshalb) (?:ist|sind) (?:der|die|das) (?:mcp|server|app|modell)/iu.test(message)) return;
    if (!save && !/(?:zug|fehler|besser|patzer|variante|halbzug|vergleich|übersehen|move|mistake|better|blunder|compare|κίνηση|λάθος|καλύτερ|σύγκρινε|\d+\s*(?:\.|…)|(?:[KDTLSQRBN]?[a-h][1-8])\b)/iu.test(message)) return;
    const { saved, game } = await this.load(analysisId);
    if (board?.playing) throw Error(localized(language, 'Bitte zuerst die laufende Partie beenden.',
      'Finish the game in progress first.', 'Ολοκληρώστε πρώτα την τρέχουσα παρτίδα.'));
    const pair = message.match(/([\p{L}]+)\s*[–—-]\s*([\p{L}]+)/u);
    if (pair && !pair.slice(1).every(name => saved.entry.title.toLowerCase().includes(name.toLowerCase())))
      throw Error(localized(language, 'Bitte zuerst die passende Analyse auswählen.', 'Select the matching analysis first.', 'Επιλέξτε πρώτα την αντίστοιχη ανάλυση.'));
    if (save) return this.prepare(analysisId, language);
    if (board && !selectedPly && board.sourceGameId && saved.source &&
        (board.sourceGameId !== saved.source.gameId || board.sourceDbId !== saved.source.dbId) &&
        game.mainline()[Number(board.ply) - 1]?.fen !== board.fen)
      throw Error(localized(language, 'Bitte zuerst die passende Analyse auswählen.', 'Select the matching analysis first.', 'Επιλέξτε πρώτα την αντίστοιχη ανάλυση.'));
    const reviewUrl = new URL('../../../private-mcp/mcp/verified/rueckfragen.mjs', import.meta.url).href;
    const { review } = await import(reviewUrl);
    const question = pair ? message.replace(pair[0], '') : message;
    const result = await review(game, saved.report, question, selectedPly, board, language, signal);
    return {
      id: randomUUID(), role: 'assistant', createdAt: Date.now(), text: saved.entry.title + '\n' + result.text,
      reviewedMove: { id: analysisId, ply: result.ply },
      tools: [{ name: 'verified_move_review', labelEn: 'Verified move review', labelEl: 'Ελεγμένη κίνηση', ok: true }]
    };
  }

  private async target(targetId?: string) {
    const { client } = await this.mcp.catalogue();
    const databases = await client.call('list_databases', {});
    if (targetId !== undefined && (typeof targetId !== 'string' || !targetId)) throw Error('Invalid database.');
    const matches = this.lib.entries.filter(db => targetId ? db.id === targetId : db.name === targetName);
    const db = matches[0];
    if (matches.length !== 1 || db.kind !== 'user' || this.lib.busy(db.id) ||
        !Array.isArray(databases) || !databases.some(row => row.id === db.id && row.available &&
          row.canSaveCopy !== false && !row.readOnly))
      throw Error(localized(this.lib.settings.language, 'Bitte eine eindeutig beschreibbare Datenbank auswählen.',
        'Choose an available writable database.', 'Επιλέξτε διαθέσιμη βάση με δικαίωμα εγγραφής.'));
    return db;
  }

  private async check(id: string, targetId?: string) {
    const { saved, game, checksum } = await this.load(id);
    const { sameAnalysis }: { sameAnalysis: (a: Game, b: Game) => boolean } = await import(duplicateUrl);
    const target = await this.target(targetId);
    const source = saved.source;
    if (source && digest(sourcePgn(this.lib, source.dbId, source.gameId)) !== saved.sourceHash)
      throw Error('Die Quellpartie wurde geändert. Bitte erneut analysieren.');
    return { saved, checksum, ...this.checkCopy(game, target, sameAnalysis) };
  }

  private checkCopy(game: Game, target: ReturnType<Library['find']>, sameAnalysis: (a: Game, b: Game) => boolean) {
    const db = this.lib.handle(target.id).db;
    const matches = (gameId: number) => {
      const [copy] = parseGames(sourcePgn(this.lib, target.id, gameId));
      return copy && !copy.error && sameAnalysis(game, copy.game);
    };
    const plies = game.plyCount();
    const candidates = db.search({ minPlies: plies, maxPlies: plies, deleted: false });
    const duplicate = candidates.find(matches);
    return { target, matches, duplicate };
  }

  async prepare(id: string, language: string, targetId?: string): Promise<AssistantChatMessage> {
    const { saved, checksum, target, duplicate } = await this.check(id, targetId);
    const { title, plies, source } = saved.entry;
    const reply: AssistantChatMessage = { id: randomUUID(), role: 'assistant', createdAt: Date.now(), text: title };
    if (duplicate) {
      reply.text += ' · ' + localized(language, 'Bereits gespeichert', 'Already saved', 'Ήδη αποθηκευμένη') +
        ' · ' + target.name + ' · #' + duplicate;
      return reply;
    }
    const now = Date.now();
    for (const [key, request] of this.pending) if (request.expires < now) this.pending.delete(key);
    const token = randomUUID();
    this.pending.set(token, { id, digest: checksum, target: target.id, expires: now + 600000 });
    const summary = [source, plies + ' ' + localized(language, 'Halbzüge', 'half-moves', 'ημικινήσεις') +
      ' · ' + saved.report.variations + ' ' +
      (language === 'de' ? 'Varianten' : language === 'el' ? 'βαριάντες' : 'variations')].filter(Boolean).join(' · ');
    const card: ConfirmationCard = {
      id: token, kind: 'save_verified_analysis', payload: { id: token }, status: 'pending',
      titleEn: 'Save a new copy to ' + target.name + '?',
      titleEl: 'Αποθήκευση νέου αντιγράφου στις ' + target.name + ';', summaryEn: summary, summaryEl: summary
    };
    reply.confirmations = [card];
    return reply;
  }

  async confirm(token: string) {
    const request = this.pending.get(token);
    this.pending.delete(token);
    if (!request || request.expires < Date.now()) throw Error('Please confirm saving again.');
    const checked = await this.check(request.id, request.target);
    const { saved, checksum, target } = checked;
    if (request.digest !== checksum || request.target !== target.id) throw Error('The analysis or destination has changed.');
    return this.writeCopy(checked, saved.report.pgn, saved.entry.title);
  }

  private writeCopy({ target, matches, duplicate }: ReturnType<AnalysisArchive['checkCopy']>, pgn: string, title: string) {
    let gameId = duplicate;
    if (!gameId) {
      if (!this.lib.addPgn) throw Error('PGN import unavailable.');
      this.lib.addPgn(target.id, pgn, ids => {
        if (ids.length !== 1 || !matches(ids[0])) throw Error('The saved game differs from the analysis.');
        gameId = ids[0];
      });
    }
    return { ok: true, dbId: target.id, dbName: target.name, gameId, title, duplicate: !!duplicate };
  }
}
