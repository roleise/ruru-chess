import { randomUUID } from 'node:crypto';
import type { AssistantChatMessage } from '../../core/assistant/types.ts';
import type { TobyAnalysis } from '../../core/toby.ts';
import { decodeGame } from '../../core/codec.ts';
import { writeGame } from '../../core/pgn.ts';
import type { Library } from '../library.ts';
import { resolveDb } from './dbOtbTools.ts';
import type { AgentTurnInput } from './agent.ts';
import type { PrivateMcp } from './privateMcp.ts';
import type { RegisteredTool, ToolRunContext } from './registry.ts';

type Fields = Record<string, unknown>;
type Progress = (stage: string, done: number, total: number) => void;
interface Point {
  ply: number;
  label: string;
  before: string;
  after: string;
  reason: string;
  preferred: string;
  continuation: string;
  comment: string;
  forcedMate: boolean;
}
export interface Report {
  evidence: unknown[];
  title: string;
  pgn: string;
  result: string;
  plies: number;
  engine: string;
  commentary?: 'board' | 'mixed';
  toby?: TobyAnalysis;
  rechecked: number;
  variations: number;
  verified: number;
  outcome: string;
  ending: string;
  points: Point[];
  moves: Array<{ ply: number; label: string; before: string; after: string; comment: string }>;
}
interface AnalysisModule {
  checkedGame: (report: Report) => import('../../core/game.ts').Game;
  verifiedAnalysis: (pgn: string, progress: Progress, signal?: AbortSignal, state?: Record<string, unknown>) => Promise<Report>;
}

const moduleUrl = new URL('../../../private-mcp/mcp/verified/partie.mjs', import.meta.url).href;
export const analysisModule = (): Promise<AnalysisModule> => import(moduleUrl);
const toolName = 'analyze_verified_game';
const labelEn = 'Verified game analysis';
const labelEl = 'Επαληθευμένη ανάλυση παρτίδας';

export function localized(language: string, de: string, en: string, el: string) {
  return language === 'de' ? de : language === 'el' ? el : en;
}

export function sourcePgn(lib: Library, dbId: string, gameId: number) {
  const record = lib.handle(dbId).db.getGame(gameId);
  if (!record) throw Error('Game not found.');
  const game = decodeGame(record.tokens, record.comments, record.fen ?? undefined);
  game.headers = { ...game.headers, ...record.headers };
  return writeGame(game, { maxLine: 0 });
}

export async function renderReport(report: Report, language: string, game?: import('../../core/game.ts').Game): Promise<Report> {
  if (language === 'de') return report;
  const { displayReport } = await import(new URL('../../../private-mcp/mcp/verified/displayAnalysis.mjs', import.meta.url).href);
  return displayReport(game ?? (await analysisModule()).checkedGame(report), report, language);
}

export function formatReport(report: Report, language: string) {
  const label = (de: string, en: string, el: string) => localized(language, de, en, el);
  const title = report.title + ' · ' + report.result;
  const summary = label(
    report.plies + ' Halbzüge · ' + report.verified + ' geprüfte Brettnachweise · ' + report.variations + ' neue Varianten',
    report.plies + ' half-moves · ' + report.verified + ' verified board records · ' + report.variations + ' new variations',
    report.plies + ' ημικινήσεις · ' + report.verified + ' επαληθευμένα στοιχεία · ' + report.variations + ' νέες βαριάντες'
  );
  const points = report.points.slice().sort((a,b) => a.ply - b.ply).map(point => {
    const lines = [point.label + ' · ' + point.before + ' → ' + point.after];
    if (point.preferred) lines.push(label('Alternative', 'Alternative', 'Εναλλακτική') + ' ' + point.preferred);
    if (point.continuation) lines.push(label('Nach dem Partiezug', 'After the move played', 'Μετά την κίνηση') + ' ' + point.continuation);
    return lines.join('\n');
  });
  const result = report.ending ? label('Mattfolge', 'Checkmate', 'Ματ') + ' ' + report.ending : '';
  const author = report.commentary === 'board' ? 'Ruru Chess' : report.commentary === 'mixed' ? 'Qwen3.5 4B + Ruru Chess' : 'Qwen3.5 4B';
  return [title, summary, ...points, result, report.engine + ' · ' + author].filter(Boolean).join('\n\n');
}

export function verifiedGameTool(lib: Library, mcp: PrivateMcp, archive: import('./analysisArchive.ts').AnalysisArchive): RegisteredTool {
  return {
    tier: 'read', labelEl, labelEn,
    schema: {
      name: toolName,
      description: 'Analyse an entire game with the verified Stockfish pipeline. Use the open game, or give the database name and internal game ID. Returns a checked analysis, never moves a piece or saves a game.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { database: { type: 'string' }, gameId: { type: 'integer', minimum: 1 } }, required: []
      }
    },
    execute: async (args, ctx) => {
      const requested = ctx.userMessage ?? '';
      const named = lib.entries.filter(db => requested.toLowerCase().includes(db.name.toLowerCase()));
      const library = typeof args.database === 'string' ? args.database : named[0]?.id ??
        (ctx.sessionId ? undefined : ctx.board?.sourceDbId);
      if (named.length > 1 && !args.database) throw Error('Bitte eine Datenbank auswählen.');
      let gameId = Number(args.gameId ?? (library === ctx.board?.sourceDbId ? ctx.board?.sourceGameId : undefined));
      const pair = requested.match(/([\p{L}][\p{L}'’.-]+)\s*[–—-]\s*([\p{L}][\p{L}'’.-]+)(?=\s|[.,;?!]|$)/u);
      if (pair && library && args.gameId == null) {
        const db = resolveDb(lib, { dbId: library, dbName: library });
        if (!db) throw Error('Database unavailable.');
        const ids = lib.handle(db.id).db.search({ white: pair[1], black: pair[2], ignoreColors: true });
        if (ids.length !== 1) throw Error(localized(lib.settings.language,
          'Bitte die Partienummer nennen. Die Spielernamen ergeben keinen eindeutigen Treffer.',
          'Enter the game ID. The player names do not identify a unique game.',
          'Δώστε τον αριθμό παρτίδας. Τα ονόματα δεν προσδιορίζουν μία μοναδική παρτίδα.'));
        gameId = ids[0];
      }
      const { client } = await mcp.catalogue(ctx.signal);
      const list = await client.call('list_databases', {});
      if (!Array.isArray(list)) throw Error('Invalid database list.');
      const current = library && Number.isSafeInteger(gameId) && gameId > 0;
      if (!current && (args.gameId != null || args.database != null || named.length || pair))
        throw Error('Bitte die Partie in dieser Datenbank öffnen oder die Partienummer angeben.');
      let text: string;
      let source: { name: string; dbId: string; gameId: number } | undefined;
      let verifySource: () => Promise<string>;
      if (current) {
        const db = resolveDb(lib, { dbId: library, dbName: library });
        if (!db || !list.some(row => row.id === db.id && row.available)) throw Error('Database unavailable.');
        source = { name: db.name, dbId: db.id, gameId };
        verifySource = async () => sourcePgn(lib, db.id, gameId);
        text = await verifySource();
      } else {
        const sessions = await client.call('list_sessions', {});
        const session = Array.isArray(sessions) && (ctx.sessionId
          ? sessions.find(item => item.id === ctx.sessionId) : sessions.length === 1 ? sessions[0] : undefined);
        if (!session)
          throw Error(localized(lib.settings.language, 'Bitte zuerst die gewünschte Partie öffnen.', 'Open the game to analyse first.', 'Ανοίξτε πρώτα την παρτίδα.'));
        verifySource = async () => {
          const pos = await client.call('get_position', { sessionId: session.id, includePgn: true, allMoves: true }) as Fields;
          if (pos.gameUri !== session.gameUri || typeof pos.pgn !== 'string') throw Error('The board has changed.');
          return pos.pgn;
        };
        text = await verifySource();
      }
      const responseLanguage = lib.settings.language;
      const report = await archive.analyze(text, (stage, done, total) => {
        ctx.progress?.(stage + ' ' + done + ' / ' + total);
      }, ctx.signal);
      ctx.signal?.throwIfAborted();
      if (await verifySource() !== text) throw Error('The original game changed during analysis.');
      const attachment = await archive.store(report, text, source, ctx.signal);
      const display = await archive.reopen(attachment.id, responseLanguage, true);
      return { result: display.text, report: display.verifiedAnalysis, verifiedTranslations: display.verifiedTranslations };
    }
  };
}

// Reserve whole-game analysis for the checked pipeline. A request to explain
// an individual move, compare lines or analyse a position stays in the chat.
export function wantsGameAnalysis(message: string) {
  const value = message.trim().toLowerCase();
  if (/\b(?:nicht|kein(?:e|en)?|do not|don't|never|not|save|speicher\w*|importier\w*|export\w*|lösch\w*)\b|(?:μην|αποθήκευσε)/iu.test(value)) return false;
  if (/\b(?:ohne stockfish|ohne engine|without stockfish|without engine)\b/iu.test(value)) return false;
  if (/\b(?:halbz(?:ug|üge)|vollz(?:ug|üge)|stellung|position|variation|variante|move|moves|zug|züge|eröffnung|opening|endspiel|endgame|spielplan|spielweise)\b|(?:κίνηση|θέση|βαριάντα)/iu.test(value)) return false;
  return /(?:analysier\w*|partieanalyse|analyse|analyze|analysis|ανάλυσ)/iu.test(value) &&
    /(?:partie|game|παρτίδ|match|spiel\b)/iu.test(value);
}

export async function runVerifiedGameTurn(tool: RegisteredTool, input: AgentTurnInput, sessionId?: string): Promise<AssistantChatMessage> {
  const ctx: ToolRunContext = {
    lang: input.lang, signal: input.signal, board: input.board, sessionId, seenFens: new Set(),
    confirmations: [], badges: [], userMessage: input.message,
    progress: summary => input.onProgress?.({
      step: 1, maxSteps: 1, tool: toolName, labelEn, labelEl, status: 'running', summary
    })
  };
  const id = input.message.match(/(?:partie|game|παρτίδα)\s*(?:nr\.?|id|#)?\s*(\d+)/iu);
  const args = id ? { gameId: Number(id[1]) } : {};
  const data = await tool.execute(args, ctx) as { result: string; report: AssistantChatMessage['verifiedAnalysis']; verifiedTranslations: AssistantChatMessage['verifiedTranslations'] };
  return {
    id: 'msg_' + randomUUID(), role: 'assistant', createdAt: Date.now(), text: data.result,
    tools: [{ name: toolName, labelEl, labelEn, ok: true }],
    verifiedAnalysis: data.report, verifiedTranslations: data.verifiedTranslations
  };
}
