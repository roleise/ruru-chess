/**
 * The tools that a model on this computer (Ollama, LM Studio) gets in one turn: its context is too small for all of them.
 * An online model always gets every tool, so nothing depends on the words of the message.
 */
import { normalizeSearchText } from '../../core/otb.ts';
import type { LlmToolSchema } from './providers.ts';
import type { RegisteredTool } from './registry.ts';

/** Always-available core board control, inspection, and app navigation tools. */
const CORE_BOARD_TOOLS = [
  'get_current_position',
  'board_play_moves',
  'board_navigate',
  'board_annotate',
  'board_draw_shapes',
  'board_edit_game',
  'board_controls',
  'open_app_section',
] as const;

const ENGINE_TOOLS = [
  'verify_with_stockfish',
  'ask_leela_analysis',
  'ask_maia_prediction',
  'get_position_facts',
  'lookup_opening',
  'compare_moves_deep',
  'audit_game_report',
] as const;

/**
 * The words are compared with the message in lower case and without accents («Άσκηση» = «ασκηση», «ς» = «σ»).
 * Few tools in a group, because about half of them all fit, and what is asked most comes first.
 */
const GROUPS: ReadonlyArray<{ words: RegExp; tools: readonly string[] }> = [
  {
    words:
      /\b(stockfish|leela|lc0|neural|maia|humans?|elo|engine|eval|evaluate|evaluation|best|better|win|winning|losing|draw|hold|sound|threats?|threaten\w*|plans?|ideas?|explain|why|wrong|mistakes?|errors?|blunders?|tactics?|candidates?|compare|versus|vs\.?|or|openings?|gambit|defen[cs]e|eco|structure|weakness(?:es)?|check|mate|analy[sz]e|analysis|review|report|diagnostic|audit|acpl|accuracy|phases?|socratic|quiz\s+me|test\s+me|spoil|spoiler|hint|beginner|club\s+player|find\s+this\s+move|how\s+did\s+i|should\s+i|can\s+i|is\s+it)\b|μηχαν|ανθρωπ|αρχαρι|αξιολογ|καλυτερ|πλαν|σχεδι|ιδε|εξηγ|γιατι|λαθ|θεσ|απειλ|ανοιγμ|αμυν|γκαμπι|δομ|στρατηγ|αναλυσ|συγκριν|διαγνωσ|φαση|φασεισ|δοκιμασ|χωρισ.*λυση|τεσταρ|επαιξα|\bwhat\b.{0,40}\bplay\b|\b(?:show|give|suggest)\b.{0,20}\bmoves?\b|τι\s+να\s+παιξ|δειξ.{0,20}κινησ/,
    tools: ENGINE_TOOLS,
  },
  {
    words:
      /\b(database|databases|db|pgn|search|find|games?|tree|book\s+moves|stats|statistics|performance|better\s+with|filter|where\s+did\s+i|vs\s+me|collection|win\s?rate|wins?|won|beat|loss|losses|lost|draws|score|record|ever|played|often|common|people|gms?|reply|theory|most|favou?rite|my\s+best|worst|popular|masters?|improving|how\s+am\s+i|(?:last|latest|open\s+the\s+\w+)\s+(?:one|game)|sync|update|refresh|lichess|chess\.?com|save|store|keep|players?|blunders?|mistakes?)\b|βασ|αναζητ|ψαξ|βρεσ|παρτιδ|δεντρ|στατιστικ|ποσοστ|σκορ|νικ|ηττ|εχασ|κερδισ|λαθ|χειροτερ|περισσοτερ|δημοφιλ|συχν|παιξει|θεωρι|τα\s+παω|συγχρον|αποθηκ|σωσ|παικτ/,
    tools: ['list_databases', 'search_games', 'open_game_from_db', 'query_opening_tree', 'get_player_stats', 'sync_my_games', 'save_active_game', 'analyze_last_game_blunder'],
  },
  {
    words:
      /\b(tactics?|puzzles?|solve|forks?|pins?|skewers?|sacrifices?|mates?|get\s+better|improve|warm|challenge\s+me|something\s+to|storm|streak|rush|woodpecker|daily|coordinates?|vision|train|training|trainer|exercises?|coach|study|strategy|positional|lessons?|blindfold|practi[cs]e|endgames?|endings?|weak|weakest|deck|drills?|errors?|mistakes?|blunders?)\b|τακτικ|ασκησ|γριφ|παζλ|ματ\s+σε|συντεταγμεν|προπονη|στρατηγικ|μαθημ|τυφλ|φιναλ|λαθ|αδυναμ/,
    tools: ['start_training_session', 'build_mistake_puzzle_deck', 'analyze_my_endgames', 'open_endgame_drill'],
  },
  {
    words:
      /\b(play|bots?|owls?|pip|computer|maia|leela|human|opponents?|against|beat|blindfold|rematch|challenge|spar|fight|quick\s+game|fancy\s+a|more\s+game|vs\.?|bullet|blitz|rapid|classical|(?:new|start|play|\w+fold|as)\s+(?:a\s+)?(?:\w+\s+)?game)\b|μποτ|κουκουβαγι|τυφλ|παι[ζξ]|παιχνιδ|υπολογιστ|αντιπαλ|κοντρα|(?:παμε|θελω|ξεκινα|νεα).{0,15}παρτιδ|παρτιδα.{0,20}\sμε\s/,
    tools: ['start_bot_game'],
  },
  {
    words:
      /\b(theme|dark(?:er)?|light(?:er)?|eyes|colou?r|pieces?|wood(?:en)?|frame|coordinates?|dots?|highlight|one-?click|notation|letters|figurines?|font|text|size|small|zoom|animations?|instant|speed|faster|one\s+click|bright|quiet|silent|clipboard|copy|youtube|twitch|kick|video|language|greek|english|german|french|spanish|russian|turkish|sounds?|mute|audio|voice|hands-?free|push-?to-?talk|snow|settings?|appearance|display|layout|bigger|larger|smaller|hide|show)\b|θεμ|σκοτειν|σκουρ|φωτειν|χρωμ|κομματ|ξυλ|κορνιζ|συντεταγμ|κουκκιδ|παρτιτουρ|γραμματ|φιγουρ|μεγεθ|ζουμ|κινησ.*(?:ταχυτ|γρηγορ)|στιγμια|αντιγρα[φψ]|βιντεο|γλωσσ|(?:ελλην|αγγλ|γερμαν|γαλλ|ισπαν|ρωσ|ουκραν|τουρκ|ουζμπεκ|πορτογαλ|κινεζ)ικα|ηχ|σιγασ|φων|χιον|ρυθμισ|εμφανισ|διαταξ|μεγαλ|μικρ|κρυψ|δειξ|\bboard\s+(?:\w+\s+)?(?:blue|green|brown|gr[ae]y|slate)\b|\b(?:blue|green|brown|gr[ae]y|slate)\s+board\b|σκακιερα\s+(?:σε\s+)?(?:μπλε|πρασιν|καφε|γκρι|γαλαζι)|(?:μπλε|πρασιν\S*|καφε|γκρι|γαλαζι\S*)\s+σκακιερα/,
    tools: ['change_app_settings'],
  },
  {
    words:
      /\b(repertoire|cozio|sicilian|najdorf|london|french|caro|italian|ruy|spanish|grunfeld|slav|petrov|catalan|scotch|berlin|openings?|recommend|suggest|against|lines|system|file|how\s+do\s+i\s+meet|book|gms?|grandmasters?|experts?|top\s+players|specialists?|deviations?|deviated?|follow(?:ed)?|left|leave|prep)\b|ρεπερτορ|απεναντι|εναντι|κοντρα|προτειν|χτισ|φτιαξ|ανοιγμ|αμυν|γκαμπι|γκρανμετρ|ειδικ|αποκλισ|ξεφυγ|συγκριν/,
    tools: ['build_repertoire_preview', 'save_repertoire_to_db', 'find_gm_specialists', 'find_repertoire_deviations'],
  },
  {
    words: /\b(books?|pdf|epub|read|reading|study|convert|page)\b|βιβλι|μελετ|διαβασ|μετατρεψ|σελιδ/,
    tools: ['list_books', 'open_book_study'],
  },
  {
    words:
      /\b(prep|prepare|opponents?|against|beat|rivals?|homework|vs\.?|tomorrow|download|does\s+\w+\s+play|scout|scouting|weakness(?:es)?)\b|προετοιμασ|αντιπαλ|αδυναμ|παιζει\s+[οη]\s|κερδισ/,
    tools: ['start_opponent_prep', 'scout_opponent_weaknesses'],
  },
  {
    words:
      /\b(friends?|buddy|brother|sister|dad|coach|trainer|collaborate|pupils|questions|1v1|students?|class|classes|team|together|online|shared?|room|link|invite|send|live|quiz|wise\s*owl|night\s*flight|flight|fly|race|moon|minigames?|match)\b|κοινη|δωματι|φιλ|προσκλησ|καλεσ|κουιζ|σοφη|νυχτεριν|πτησ|μαθητ|ταξ/,
    tools: ['start_friend_match', 'start_shared_analysis', 'start_wise_owl_quiz', 'start_night_flight'],
  },
  {
    words:
      /\b(create|an?\s+(?:new\s+)?(?:database|db)|new\s+database|collection|folder|import|rename|named?|call(?:ed)?|delete|remove|trash|wipe|erase|get\s+rid|translate|translation|comments|notes|annotations)\b|δημιουργ|φτιαξ.*βασ|νεα\s+βασ|μετονομασ|ονομα|διαγρα[φψ]|σβησ|μεταφρασ|σχολι/,
    tools: ['create_database', 'rename_database', 'delete_database_or_games', 'translate_database_comments'],
  },
  {
    words:
      /\b(otb|over\s+the\s+board|tournaments?|events?|festivals?|upcoming|opens|open\s+(?:near|in|tournaments?)|near\s+(?:me|\w+)|weekend|week|month|summer|autumn|winter|trip|travel|back-?to-?back|budget|balkans|mediterranean|europe|fide|norms?|fees?|euros?|prizes?|classical|rapid|blitz|filters?|hotel|accommodation|greece|cyprus|bulgaria|romania|turkey|germany|spain|italy|france|portugal|serbia|croatia|austria|hungary|czechia|poland|england|uk|usa|india|brochure)\b|τουρνουα|σαββατοκυριακ|ταξιδ|βαλκαν|μεσογει|ευρωπ|νορμ|παραβολ|επαθλ|κλασικ|ραπιντ|μπλιτσ|φιλτρ|παραμετρ|διαμον|ξενοδοχ|δωρεαν|προσφορ|ευρω|ελλαδ|κυπρ|γερμαν|ισπαν|ιταλ|γαλλ|σερβι|αυστρι|ουγγαρ/,
    tools: ['search_otb_tournaments', 'plan_otb_trip'],
  },
  {
    words:
      /\b(tournaments?|swiss|knockout|round[-\s]?robin|rounds?|pairings?|standings|championship|club|class|classes)\b|τουρνουα|πρωταθλ|ελβετικ|ταξ|μαθητ/,
    tools: ['list_private_tournaments', 'create_private_tournament'],
  },
  {
    words:
      /\b(watch|live|right\s+now|being\s+played|broadcasts?|stream|streaming|ongoing|follow|grandmasters\s+play\w*|interesting\s+game|gm\s+game|top\s+game|championship|lichess\s+tv)\b|ζωνταν|παγκοσμι|τωρα|ταμπλο|μεταδοσ|παρακολουθ|ενδιαφερ.*παρτιδ/,
    tools: ['list_live_broadcasts', 'open_live_game'],
  },
];

const RE_PURE_BOARD_ONLY =
  /^(?:(?:play|move|go|back|forward|start|end|flip|rotate|undo|redo|clear|arrow|arrows|highlight|comment|annotate|mark|promote|delete\s+variation|open\s+engine|close\s+engine|full\s+analysis)\b|παιξε|κινηση|πηγαινε|πισω|μπροστα|αρχη|τελοσ|γυρνα|αναποδα|αναιρεσ|βελακ|σημειωσ|σχολι|βαλε)/;

const RE_ARROWS = /\barrows?\b|βελακ|βελη|βελοσ/;
const RE_SQUARE = /\b[a-h][1-8]\b/;

/** Arrows, ideas or plans without a named square: the assistant picks the moves itself, so it needs the engine. */
export const picksOwnMoves = (message: string): boolean => {
  const said = normalizeSearchText(message);
  return !RE_SQUARE.test(said) && (RE_ARROWS.test(said) || GROUPS[0].words.test(said));
};

function addGroup(out: Map<string, RegisteredTool>, all: Map<string, RegisteredTool>, names: readonly string[]): void {
  for (const name of names) {
    const t = all.get(name);
    if (t) out.set(name, t);
  }
}

/** What the model calls when the words of the message did not bring the tool it needs. */
export const moreTools = (left: string[]): LlmToolSchema => ({
  name: 'more_tools',
  description:
    'You see only the tools that fit the words of the last message. When you need another one, call this first with its name: you get it at once and can use it in your next step. Never say that something cannot be done before you have looked here.',
  parameters: {
    type: 'object',
    properties: { names: { type: 'array', items: { type: 'string', enum: left }, description: 'The tools you need' } },
    required: ['names'],
  },
});

/** How many letters of tools fit in the context of a model on this computer, next to the board and the conversation. */
const TOOLS_LIMIT = 25_000;

/**
 * The board always, then the groups whose words are in the message or in the last two, those with the most words first,
 * as long as there is room. Whatever is missing, the model asks for with `moreTools`.
 */
export function selectToolsForTurn(
  message: string,
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  allTools: Map<string, RegisteredTool>,
): RegisteredTool[] {
  const selected = new Map<string, RegisteredTool>();
  addGroup(selected, allTools, CORE_BOARD_TOOLS);

  const said = normalizeSearchText(message.trim());
  const before = normalizeSearchText(history.slice(-2).map((h) => h.text.slice(0, 200)).join('\n'));
  // A word of this message counts more than one of the messages before it
  const hits = (words: RegExp) => {
    const every = new RegExp(words.source, 'g');
    return (said.match(every) ?? []).length * 3 + (before.match(every) ?? []).length;
  };
  const groups = GROUPS.map(({ words, tools }) => ({ tools, hits: hits(words) }))
    .filter((g) => g.hits > 0)
    .sort((a, b) => b.hits - a.hits);

  // A pure short board command ("flip board", "go back 2 moves") needs nothing else
  if (!groups.length && !picksOwnMoves(message) && RE_PURE_BOARD_ONLY.test(said)) return [...selected.values()];
  const room = () => JSON.stringify([...selected.values()].map((t) => t.schema)).length < TOOLS_LIMIT;
  // No word that it knows (another language, an unusual one): what is asked most, as much as fits
  for (const { tools } of groups.length ? groups : GROUPS) if (room()) addGroup(selected, allTools, tools);
  if (room()) addGroup(selected, allTools, ENGINE_TOOLS);
  return [...selected.values()];
}
