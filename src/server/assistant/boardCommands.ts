import { randomUUID } from 'node:crypto';
import { isVariationTarget, selectedNode } from '../../core/assistant/boardNavigation.ts';
import type { AssistantChatMessage } from '../../core/assistant/types.ts';
import { numberedMove } from '../../core/assistant/verify.ts';
import { germanVariationCommand } from '../../core/assistant/voiceChess.ts';
import { parseGames } from '../../core/pgn.ts';
import type { AgentTurnInput } from './agent.ts';
import { createBoardTools } from './boardTools.ts';
import type { ToolRunContext } from './registry.ts';
import { localized } from './verifiedGame.ts';

const forward = /^(?:bitte )?(?:(?:gehe?|springe?|zeige?|spiele?) (?:mir )?)?(?:(?:zum |den )?nächste[nr]? (?:halb)?zug|(?:einen? (?:halb)?zug )?(?:weiter|vorwärts|vor))(?: bitte)?[.!]*$/iu;
const back = /^(?:bitte )?(?:gehe? )?(?:einen? (?:halb)?zug )?zurück(?: bitte)?[.!]*$/iu;

function moveLabel(move: string) {
  return move.replace('... ', '…').replace('. ', '.').replace(/[NBRQ]/g, piece => ({ N: 'S', B: 'L', R: 'T', Q: 'D' })[piece]!);
}

/** Use the verified tool result verbatim for boundaries and rejected moves. */
export function boardCommandText(input: AgentTurnInput, name: string, result: Record<string, unknown>): string | undefined {
  const german = input.uiLanguage === 'Deutsch' || germanVariationCommand(input.message) || forward.test(input.message) || back.test(input.message) ||
    /\b(?:weiter|vorwärts|zurück|zug|spiele?|nächsten?)\b/iu.test(input.message);
  const say = (de: string, en: string, el: string) => localized(german ? 'de' : input.lang, de, en, el);
  if (name === 'board_navigate') {
    if (typeof result.target === 'string' && isVariationTarget(result.target)) {
      const move = german ? moveLabel(String(result.lastMove)) : String(result.lastMove);
      if (result.target === 'mainline') {
        return result.moved
          ? say(`Zurück in der Hauptvariante bei ${move}.`, `Back on the main line at ${move}.`, `Επιστροφή στην κύρια γραμμή στη θέση ${move}.`)
          : say('Du bist bereits in der Hauptvariante.', 'You are already on the main line.', 'Είσαι ήδη στην κύρια γραμμή.');
      }
      if (!result.moved) return say('Hier gibt es keine weitere Variante.', 'There is no further variation here.', 'Δεν υπάρχει άλλη βαριάντα εδώ.');
      const message = say(`Nächste Variante mit ${move}.`, `Next variation at ${move}.`, `Επόμενη βαριάντα με ${move}.`);
      return result.atEnd ? message + say(' Hier endet die Nebenvariante.', ' The variation ends here.', ' Η βαριάντα τελειώνει εδώ.') : message;
    }
    if (result.variationChoices) return say('Bitte wähle eine Fortsetzung auf dem Brett.', 'Choose a continuation on the board.', 'Επίλεξε συνέχεια στη σκακιέρα.');
    if (result.atEnd && result.lastMove) {
      const move = german ? moveLabel(String(result.lastMove)) : String(result.lastMove);
      return result.inVariation
        ? say(`Die Nebenvariante endet nach ${move}. Es ist kein weiterer Zug eingetragen.`,
          `The variation ends after ${move}. No further move is recorded.`, `Η βαριάντα τελειώνει μετά την κίνηση ${move}.`)
        : say(`Die Partie endet nach ${move}.`, `The game ends after ${move}.`, `Η παρτίδα τελειώνει μετά την κίνηση ${move}.`);
    }
  }
  if (name !== 'board_play_moves' || typeof result.illegalMove !== 'string') return;
  const move = result.illegalMove;
  const illegal = say(`Der Zug ${move} ist in dieser Stellung nicht legal.`, `${move} is illegal in this position.`, `Η κίνηση ${move} δεν επιτρέπεται σε αυτή τη θέση.`);
  const board = input.board;
  if (!german || !board?.pgn || result.illegalFen !== board.fen) return illegal;
  const parsed = parseGames(board.pgn)[0];
  if (!parsed || parsed.error) return illegal;
  const game = parsed.game;
  const node = selectedNode(game, board);
  if (!node || node.isMainline() || node.children.length) return illegal;
  const last = moveLabel(numberedMove(node.fen, node.san));
  const next = game.mainline()[node.ply];
  const hint = next?.san === move && next.parent
    ? ` In der Hauptvariante folgt ${move} auf ${moveLabel(numberedMove(next.parent.fen, next.parent.san))}.`
    : '';
  return `Die Nebenvariante endet nach ${last}. ${illegal}${hint}`;
}

/** Short commands from the microphone and the keyboard work without a language model. */
export async function boardCommand(input: AgentTurnInput): Promise<AssistantChatMessage | undefined> {
  const board = input.board;
  const text = input.message.trim();
  const variation = germanVariationCommand(text);
  if (!board?.pgn || board.playing || (variation && board.variationNavigationBlocked)) {
    if (variation) return { id: randomUUID(), role: 'assistant', createdAt: Date.now(), text: 'Öffne eine Partie zur Analyse, um die Variante zu wechseln.' };
    return;
  }
  const target = variation ?? (forward.test(text) ? 'forward' : back.test(text) ? 'back' : undefined);
  const capture = /^(?:(?:bitte )?spiele? )?(?:\d+\.\s*)?([a-h]x[a-h][1-8][+#]?)[.!]*$/i.exec(text)?.[1];
  if (!target && !capture) return;
  const name = target ? 'board_navigate' : 'board_play_moves';
  const tool = createBoardTools().find(t => t.schema.name === name)!;
  const ctx: ToolRunContext = {
    board, lang: input.lang, userMessage: text, seenFens: new Set(), confirmations: [], badges: [], uiActions: [],
  };
  const result = await tool.execute(target ? { target } : { moves: [capture?.toLowerCase()] }, ctx);
  if (!target && result.ok) return;
  const reply = boardCommandText(input, name, result) ??
    (result.ok ? moveLabel(String(result.lastMove || 'Ausgangsstellung')) : 'Die aktuelle Stellung konnte in der Notation nicht eindeutig gefunden werden.');
  return {
    id: randomUUID(), role: 'assistant', createdAt: Date.now(), text: reply,
    tools: [{ name, labelEl: tool.labelEl, labelEn: tool.labelEn, ok: result.ok !== false }],
    ...(ctx.uiActions?.length ? { uiActions: ctx.uiActions } : {}),
  };
}
