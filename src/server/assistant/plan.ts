import { randomUUID } from 'node:crypto';
import type { AssistantChatMessage, ComparisonSource } from '../../core/assistant/types.ts';
import { parseGames } from '../../core/pgn.ts';
import { comparisonNode, selectedNode } from '../../core/assistant/boardNavigation.ts';
import { pathOf } from '../../core/share.ts';
import type { Library } from '../library.ts';
import type { AgentTurnInput } from './agent.ts';
import type { AnalysisArchive } from './analysisArchive.ts';
import { findReferences } from './references.ts';
import { localized, sourcePgn } from './verifiedGame.ts';

const question = /^(?:warum ist dieser plan besser|why is this plan better|γιατί είναι καλύτερο αυτό το σχέδιο)[.?!;;]*$/iu;
const search = /^(?:bitte +)?(?:(?:zeige?|suche|finde) +(?:mir +)?)?(?:vergleichspartien zu dieser stellung|(?:show |find )?comparison games (?:for|in) this position|συγκριτικές παρτίδες για αυτή τη θέση)(?: +(?:aus|in|from|από) +(.+?))?[.?!;;]*$/iu;

export async function planTurn(lib: Library, archive: AnalysisArchive, input: AgentTurnInput): Promise<AssistantChatMessage | undefined> {
  const message = input.message.trim();
  const match = search.exec(message);
  if (!match && !question.test(message)) return;
  const lang = /[Α-Ωα-ω]/u.test(message) ? 'el' : /\b(?:plan besser|vergleichspartien)\b/i.test(message) ? 'de' : 'en';
  const say = (de: string, en: string, el: string) => localized(lang, de, en, el);
  const reply: AssistantChatMessage = { id: randomUUID(), role: 'assistant', createdAt: Date.now(), text: '' };
  const board = input.board;
  if (board?.playing) throw Error(say('Bitte zuerst die laufende Partie beenden.', 'Finish the game first.', 'Ολοκληρώστε πρώτα την παρτίδα.'));
  const context = input.comparison;
  const source: ComparisonSource | undefined = context?.request?.source ?? (input.analysisId ? { analysisId: input.analysisId } :
    board?.sourceDbId && board.sourceGameId ? { dbId: board.sourceDbId, gameId: board.sourceGameId } : undefined);
  const saved = source && 'analysisId' in source ? await archive.load(source.analysisId) : undefined;
  const game = saved?.game ?? (source && 'dbId' in source ?
    parseGames(sourcePgn(lib, source.dbId, source.gameId))[0]?.game : undefined);
  const nodes = game ? [game.root, ...game.mainline()] : [];
  const points = saved?.saved.report.points;
  const ply = context?.request?.ply ?? input.selectedPly ?? board?.ply ?? points?.find(point => point.forcedMate)?.ply ?? points?.[0]?.ply;
  const node = !game || ply === undefined ? undefined : context ? comparisonNode(game, context.request) :
    board && !input.selectedPly && board.ply === ply ? selectedNode(game, board) : nodes[ply];
  if (!context && board && !input.selectedPly && game && !node)
    throw Error(say('Bitte die passende Partie und Stellung auswählen.', 'Select the matching game and position.', 'Επιλέξτε την αντίστοιχη παρτίδα και θέση.'));
  if (!context && board && !input.selectedPly && node && node.fen !== board.fen)
    throw Error(say('Bitte die passende Partie und Stellung auswählen.', 'Select the matching game and position.', 'Επιλέξτε την αντίστοιχη παρτίδα και θέση.'));
  if (match) {
    const fen = context?.position ?? (input.selectedPly ? node?.fen : board?.fen ?? node?.fen);
    if (!fen) throw Error(say('Bitte zuerst eine Stellung auswählen.', 'Select a position first.', 'Επιλέξτε πρώτα μια θέση.'));
    const name = match[1]?.toLowerCase();
    const db = name ? lib.entries.find(entry => entry.name.toLowerCase() === name) :
      lib.entries.find(entry => entry.kind === 'imported') ?? lib.entries.find(entry => entry.name === 'Annotated Games');
    if (!db) throw Error(say('Bitte die Datenbank auswählen.', 'Choose a database.', 'Επιλέξτε μια βάση δεδομένων.'));
    reply.references = await findReferences(lib, archive, fen, db.id, source, input.signal);
    reply.referenceSource = source;
    reply.text = say('Vergleichspartien zu dieser Stellung', 'Comparison games for this position', 'Συγκριτικές παρτίδες για αυτή τη θέση');
    return reply;
  }
  if (!node?.parent || !source || !game) {
    reply.text = say('Wähle im Zugvergleich eine Partie und einen Halbzug.', 'Select a game and a half-move in Move comparison.',
      'Επιλέξτε παρτίδα και ημικίνηση στη σύγκριση κινήσεων.');
    return reply;
  }
  const request = context?.request ?? { source, ply: node.ply, fen: node.parent.fen, played: node.san, first: node.san,
    movePath: node.isMainline() ? undefined : pathOf(node) };
  const checked = await archive.compare(request, input.signal ?? new AbortController().signal, lang);
  const title = game.headers.White + ' – ' + game.headers.Black;
  reply.text = title + '\n' + (checked.plan?.text ?? say('Die Prüfung zeigt keinen eindeutigen Vorteil für einen der beiden Pläne.',
    'The search shows no clear advantage for either plan.', 'Η αναζήτηση δεν δείχνει σαφές πλεονέκτημα για κανένα σχέδιο.'));
  reply.plan = { ...request, second: checked.lines[1]?.san };
  reply.tools = [{ name: 'verified_plan_comparison', labelEn: 'Plan comparison', labelEl: 'Σύγκριση σχεδίων', ok: true }];
  if ('analysisId' in source) reply.reviewedMove = { id: source.analysisId, ply: node.ply };
  return reply;
}
