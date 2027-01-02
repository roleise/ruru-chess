/**
 * Shared pure core types, model presets, and strict URL validation for Ruru Assistant (Phase 2).
 * Zero Node/browser dependencies.
 */
import type { PersonalizedEndgameDrill } from '../repertoire/endgames.ts';
import type { RepertoireSide } from '../repertoire/types.ts';
import type { TobyAnalysis, TobyMoment, TobyProfile } from '../toby.ts';

export type AssistantProviderId = 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'ollama' | 'lmstudio' | 'custom';

export interface AssistantProviderPreset {
  id: AssistantProviderId;
  labelEl: string;
  labelEn: string;
  needsKey: boolean;
  needsBaseUrl: boolean;
  defaultBaseUrl: string;
  defaultModel: string;
  models: readonly string[];
  localOnly?: boolean;
}

export const ASSISTANT_PROVIDERS: readonly AssistantProviderPreset[] = [
  {
    id: 'gemini',
    labelEl: 'Google Gemini (Δωρεάν tier / AI Studio)',
    labelEn: 'Google Gemini (Free tier / AI Studio)',
    needsKey: true,
    needsBaseUrl: false,
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-3.5-flash-lite',
    models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
  },
  {
    id: 'openai',
    labelEl: 'OpenAI (ChatGPT API)',
    labelEn: 'OpenAI (ChatGPT API)',
    needsKey: true,
    needsBaseUrl: false,
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6-luna',
    models: ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'],
  },
  {
    id: 'anthropic',
    labelEl: 'Anthropic Claude',
    labelEn: 'Anthropic Claude',
    needsKey: true,
    needsBaseUrl: false,
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-5-6',
    models: ['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-5-6'],
  },
  {
    id: 'openrouter',
    labelEl: 'OpenRouter',
    labelEn: 'OpenRouter',
    needsKey: true,
    needsBaseUrl: false,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-3.5-flash-lite',
    models: ['google/gemini-3.5-flash-lite', 'anthropic/claude-sonnet-5.6', 'openai/gpt-6-luna'],
  },
  {
    id: 'ollama',
    labelEl: 'Ollama (Τοπικό, 100% offline)',
    labelEn: 'Ollama (Local, 100% offline)',
    needsKey: false,
    needsBaseUrl: true,
    defaultBaseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'gemma4:12b',
    models: ['gemma4:12b', 'qwen3:8b', 'gpt-oss:20b'],
    localOnly: true,
  },
  {
    id: 'lmstudio',
    labelEl: 'LM Studio (Τοπικό, 100% offline)',
    labelEn: 'LM Studio (Local, 100% offline)',
    needsKey: false,
    needsBaseUrl: true,
    defaultBaseUrl: 'http://127.0.0.1:1234',
    defaultModel: 'local-model',
    models: ['local-model'],
    localOnly: true,
  },
  {
    id: 'custom',
    labelEl: 'Custom OpenAI-compatible',
    labelEn: 'Custom OpenAI-compatible',
    needsKey: true,
    needsBaseUrl: true,
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6-luna',
    models: [],
  },
];

export function providerPreset(id: AssistantProviderId): AssistantProviderPreset {
  return ASSISTANT_PROVIDERS.find((p) => p.id === id) ?? ASSISTANT_PROVIDERS[0];
}

/**
 * Public configuration returned to the browser.
 * SECURITY: NEVER includes the raw API key (only `hasKey` + `keyLast4`).
 */
export interface AssistantPublicConfig {
  enabled: boolean;
  provider: AssistantProviderId;
  model: string;
  baseUrl: string;
  hasKey: boolean;
  keyLast4: string;
}

/**
 * Validate provider base URL against SSRF / cleartext remote leakage:
 * - `ollama` / `lmstudio`: strictly `http://127.0.0.1` or `http://localhost` ONLY.
 * - `custom`: strictly `https://` OR `http://127.0.0.1` / `http://localhost`.
 * - Fixed cloud providers always return their official HTTPS base URL.
 */
export function validateProviderUrl(provider: AssistantProviderId, rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  const preset = providerPreset(provider);
  if (!preset.needsBaseUrl) {
    return { ok: true, url: preset.defaultBaseUrl };
  }
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: true, url: preset.defaultBaseUrl };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Μη έγκυρο URL διακομιστή.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Δεν επιτρέπονται credentials μέσα στο URL.' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  if (preset.localOnly) {
    if (parsed.protocol !== 'http:' || !isLoopback) {
      return { ok: false, error: 'Για Ollama/LM Studio επιτρέπονται μόνο διευθύνσεις 127.0.0.1 ή localhost.' };
    }
    return { ok: true, url: trimmed };
  }
  // Custom OpenAI-compatible endpoint
  if (parsed.protocol === 'https:') {
    return { ok: true, url: trimmed };
  }
  if (parsed.protocol === 'http:' && isLoopback) {
    return { ok: true, url: trimmed };
  }
  return { ok: false, error: 'Για custom endpoint επιτρέπεται μόνο https:// ή http://127.0.0.1 / localhost.' };
}

export interface ChatBoardContext {
  fen: string;
  pgn?: string;
  ply?: number;
  totalPlies?: number;
  lastMoveSan?: string;
  /** UCI moves from the root to the selected node, including any variations. */
  movePath?: string[];
  variationDialog?: boolean;
  variationNavigationBlocked?: boolean;
  currentComment?: string;
  currentNags?: number[];
  white?: string;
  black?: string;
  event?: string;
  result?: string;
  orientation?: 'white' | 'black';
  panes?: { engine: boolean; tree: boolean; review: boolean; symbols: boolean };
  sourceDbId?: string;
  sourceGameId?: number;
  eco?: string;
  openingName?: string;
  tabId?: string;
  sessionId?: string;
  coachPlayer?: 'white' | 'black';
  targetElo?: number;
  /** The colour of the user, when this is the board of a game against a bot and not one for analysis (`result`: it is over). */
  playing?: 'white' | 'black';
}

export type AssistantShapeColor = 'R' | 'G' | 'Y' | 'B';

export type AssistantAppTab =
  | 'library'
  | 'tactics'
  | 'bots'
  | 'tournaments'
  | 'minigames'
  | 'books'
  | 'friend'
  | 'share'
  | 'watch'
  | 'prep'
  | 'otb'
  | 'settings'
  | 'notes'
  | 'new_board';

export type AssistantUiAction =
  | { kind: 'play_moves'; ucis: string[]; asVariation?: boolean }
  | { kind: 'navigate'; target: 'start' | 'end' | 'back' | 'forward' | 'ply' | 'mainline' | 'nextVariation'; ply?: number; steps?: number }
  | { kind: 'set_comment'; text: string; mode?: 'replace' | 'append'; before?: boolean }
  | { kind: 'set_nags'; nags: number[]; mode?: 'add' | 'replace' | 'clear' }
  | { kind: 'remove_last'; count: number }
  | { kind: 'draw_shapes'; shapes: Array<{ color: AssistantShapeColor; from: number; to: number }>; clearFirst?: boolean }
  | { kind: 'edit_tree'; op: 'promote' | 'make_mainline' | 'delete_variation' | 'delete_remaining' | 'undo' | 'redo' | 'strip_comments' | 'strip_variations' | 'strip_all' }
  | { kind: 'load_game'; fen?: string; pgn?: string; orientation?: 'white' | 'black'; newTab?: boolean; title?: string }
  | { kind: 'set_headers'; headers: Record<string, string> }
  | {
      kind: 'board_view';
      flip?: boolean;
      orientation?: 'white' | 'black';
      panes?: Partial<Record<'engine' | 'tree' | 'review' | 'symbols', boolean>>;
      layoutMode?: 'full' | 'columns' | 'below' | 'moves' | 'board';
      boardSize?: 'max' | 'large' | 'default' | 'compact';
      pdfPanel?: boolean;
      pdfFile?: { url: string; name: string };
      pdfPage?: number;
      pdfSearch?: string;
      bookView?: boolean;
      videoPanel?: boolean;
      videoUrl?: string;
      uiPatch?: Record<string, unknown>;
      startFullAnalysis?: { preset?: 'fast' | 'normal' | 'deep'; sides?: 'both' | 'white' | 'black' };
    }
  | { kind: 'copy_clipboard'; format: 'fen' | 'pgn' }
  | { kind: 'update_settings'; patch?: Record<string, unknown>; uiPatch?: Record<string, unknown> }
  | { kind: 'open_app_tab'; tab: AssistantAppTab; fen?: string; pgn?: string; engine?: boolean; title?: string; booksView?: 'study' | 'db' }
  | { kind: 'open_db_tab'; dbId: string; title: string; fen?: string; filter?: Record<string, unknown> }
  | { kind: 'open_db_game'; dbId: string; gameId: number; title: string; ply?: number }
  | { kind: 'start_prep'; name: string }
  | { kind: 'sync_my_games' }
  | {
      kind: 'start_training';
      page: 'tactics' | 'openings' | 'endgame' | 'strategy' | 'coordinates';
      mode?: 'rated' | 'review' | 'storm' | 'streak' | 'rush' | 'woodpecker' | 'daily';
      theme?: string;
      difficulty?: 'easier' | 'normal' | 'harder';
      endgameView?: 'course' | 'play' | 'practice';
      blind?: boolean;
    }
  | { kind: 'open_drill'; drill: PersonalizedEndgameDrill }
  | {
      kind: 'start_bot_game';
      botId: string;
      elo?: number;
      color?: 'white' | 'black' | 'random';
      tc?: string;
      fen?: string;
      blindfold?: 'off' | 'empty' | 'none';
    }
  | {
      kind: 'start_shared_analysis';
      fen?: string;
      pgn?: string;
      /** the move of the PGN to open at */
      ply?: number;
      title?: string;
      inviteFriends?: string[];
      quizPuzzles?: number;
      quizLevel?: 'easy' | 'medium' | 'hard';
      quizSeconds?: number;
    }
  | { kind: 'open_book_study'; dbId?: string; gameId?: number; pdf?: boolean; pdfUrl?: string; pdfName?: string; pdfPage?: number; pdfSearch?: string; title: string }
  | {
      kind: 'start_wise_owl_quiz';
      count: number;
      level: 'easy' | 'medium' | 'hard';
      seconds: number;
      inviteFriends?: string[];
      title?: string;
      customQuestion?: { fen: string; text: string; options: string[]; right: string[]; seconds: number };
    }
  | {
      kind: 'start_night_flight';
      mode: 'solo' | 'friends';
      count: number;
      level: 'easy' | 'medium' | 'hard';
      /** owls to fly against in a solo race (1 to 7) */
      bots?: number;
      inviteFriends?: string[];
    }
  | {
      kind: 'start_friend_match';
      tc: string;
      color: 'white' | 'black' | 'random';
      inviteFriends?: string[];
    }
  | {
      kind: 'open_live_game';
      gameId: string;
      roundId?: string;
      title: string;
      orientation?: 'white' | 'black';
      shared?: boolean;
      engine?: boolean;
    }
  | { kind: 'open_watch_round'; roundId: string; query?: string }
  | {
      kind: 'apply_otb_filters';
      filters: Record<string, unknown>;
      selectedId?: string;
      showOngoing?: boolean;
      openFiltersPanel?: boolean;
      resetFirst?: boolean;
    }
  | { kind: 'stop_voice' };

export interface AssistantToolBadge {
  name: string;
  labelEl: string;
  labelEn: string;
  ok: boolean;
  summary?: string;
}

export interface AssistantStepProgress {
  requestId?: string;
  step: number;
  maxSteps: number;
  tool: string;
  labelEl: string;
  labelEn: string;
  status: 'running' | 'ok' | 'error';
  summary?: string;
}

export type ConfirmationActionKind =
  | 'save_repertoire_to_db'
  | 'annotate_repertoire_with_ai'
  | 'open_endgame_drill'
  | 'translate_database_comments'
  | 'save_active_game'
  | 'create_database'
  | 'rename_database'
  | 'delete_database_or_games'
  | 'create_private_tournament'
  | 'mcp_ui_action'
  | 'private_mcp'
  | 'save_verified_analysis'
  | 'open_database_game';

export interface ConfirmationCard {
  id: string;
  kind: ConfirmationActionKind;
  titleEl: string;
  titleEn: string;
  summaryEl: string;
  summaryEn: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'confirmed' | 'cancelled' | 'error';
  resultMessage?: string;
  openedDb?: { id: string; name: string };
}

/** The connection for AI programs on this computer (server: assistant/mcp.ts). */
export interface McpInfo {
  enabled: boolean;
  url: string;
  key: string;
  /** for programs that start a command; null where Ruru has no lasting path */
  command: { command: string; args: string[] } | null;
  /** a change that waits for the user's answer */
  asking: ConfirmationCard | null;
}

export type ComparisonSource = { analysisId: string } | { dbId: string; gameId: number };

export interface ComparisonRequest {
  source: ComparisonSource;
  ply: number;
  /** Exact UCI path for a move off the main line. */
  movePath?: string[];
  fen: string;
  played: string;
  first: string;
  second?: string;
  replyRating?: number;
}

export interface PlanSelection {
  branch: number;
  uci: string;
}

export interface PlanReplies {
  saveId?: string;
  initial: string;
  profile: TobyProfile;
  branches: Array<{
    san: string;
    fen: string;
    moves: TobyMoment['moves'];
    terminal?: boolean;
  }>;
}

export interface PlanExplanation {
  text: string;
  preferred: number;
  fields: number[];
}

export interface ReferenceGame {
  id: number;
  white: string;
  black: string;
  event: string;
  date: number;
  ply: number;
  next: string[];
}

export interface ReferenceSearch {
  dbId: string;
  database: string;
  fen: string;
  total: number;
  limited: boolean;
  sameGame: number;
  copies: ReferenceGame[];
  fullScan: boolean;
  games: ReferenceGame[];
}

export interface TrainingEntry {
  id: string;
  gameId: string;
  title: string;
  label: string;
  phase: string;
  side: string;
  loss: number;
  before: string;
  after: string;
  ply: number;
  motif: string;
  detail: string;
  error: boolean;
  chance?: { type: string; gain?: number; hint: string };
  canVerify: boolean;
  fields: string[];
  fen: string;
  original: string;
  origin: string;
  source: string;
  evidence?: string;
  flags: string[];
  proof: {
    played: { label: string; fen: string };
    alternative: Array<{ label: string; fen: string }>;
    actual: Array<{ label: string; fen: string }>;
    engine: Array<{ label: string; fen: string }>;
    possible: Array<{ label: string; fen: string }>;
  };
}

export interface TrainingCard {
  id: string;
  fen: string;
  title: string;
  label: string;
  side: string;
  attempts: number;
  review: boolean;
  successes: number;
  plan?: { label: string; rating: number; probability: number };
}

export interface OpeningProgress {
  dbId: string;
  title: string;
  color: 'white' | 'black';
  fen: string;
  ok: number;
  bad: number;
  due: number;
  box: number;
}

export interface MemoryCard {
  id: string;
  source: 'opening' | 'profile' | 'collection';
  title: string;
  label: string;
  fen: string;
  side: 'white' | 'black';
  difficult: boolean;
  successes: number;
  attempts: number;
}

export interface MemoryResult {
  total: number;
  correct: number;
  missing: string[];
  wrong: string[];
  extra: string[];
}

export interface ProofJob {
  id: string;
  names: string[];
  games: Array<{ id: string; title: string }>;
  critical: boolean;
  done: number;
  total: number;
  running: boolean;
  engine?: string;
}

export interface PersonalProfile {
  proofJob?: ProofJob;
  proofGames: Array<{ id: string; title: string; missing: number; critical: number }>;
  count: number;
  proven: number;
  players: string[];
  names: string[];
  entries: TrainingEntry[];
  phases: Array<{ side: string; phase: string; games: number; rated: number; errors: number }>;
  cards: TrainingCard[];
  openings: OpeningProgress[];
  skipped: number;
}

export interface ExerciseResult {
  translations?: Partial<Record<string, ExerciseResult>>;
  played: string;
  playedFen: string;
  playedScore: string;
  feedback: string;
  success: boolean;
  reply: Array<{ label: string; fen: string }>;
  hint?: string;
  moreHint?: string;
}

export interface ExerciseSolution {
  translations?: Partial<Record<string, ExerciseSolution>>;
  best: string;
  bestFen: string;
  bestScore: string;
  line: string;
  original?: string;
  planLine?: string;
  simple: { text: string; quality: AnswerQuality };
  club: { text: string; quality: AnswerQuality };
}

export interface AnswerQuality {
  total: number;
  earned: number;
  checked: number;
  correct: number;
  missing: string[];
  coverage: number;
  precision: number;
  deduction: number;
  score: number;
}

export type AnswerLevel = 'simple' | 'club';
export type QualityLevels = Record<AnswerLevel, AnswerQuality>;
export type QualityCase = { title: string } & Record<AnswerLevel, { text: string; quality: AnswerQuality }>;

export interface CoachAdvice {
  translations?: Partial<Record<string, CoachAdvice>>;
  move: string;
  afterFen: string;
  line: string;
  evaluation: string;
  depth: number;
  from: string;
  to: string;
  answer: Record<AnswerLevel, string>;
  quality: QualityLevels;
}

export interface StudyRow {
  ply: number;
  toby?: TobyAnalysis;
  explanation?: string;
  explanations?: Partial<Record<string, string>>;
  phase: string;
  evaluation: string;
  value: number | null;
  mate: number | null;
  chanceLoss?: number;
  mistake: boolean;
  before: number | null;
  clock: number | null;
  spent: number | null;
  pressure: boolean | null;
  threshold?: number;
  recorded: boolean;
}

export type StudyTask = 'candidates' | 'deep' | 'sacrifice' | 'syzygy' | 'reply';
export interface VariationCheck {
  index: number;
  fen: string;
  original: string;
  changed: boolean;
  scores: Array<{ type: 'cp' | 'mate'; value: number; depth: number; pv: string[] }>;
}

export interface VariationDepth {
  index: number;
  fen: string;
  engine: string;
  score: VariationCheck['scores'][number];
}

export interface GuidedPosition {
  fen: string;
  assessment: string;
  detail: string;
  actual?: string;
  response?: string;
  steps: Array<{ label: string; fen: string; move: number; idea?: string; side?: string }>;
  start: string;
  score?: string;
  depth?: number;
  quality?: QualityLevels;
}

export interface StudyResult {
  translations?: Partial<Record<string, StudyResult>>;
  fen: string;
  lines: Array<{ evaluation: string; depth: number; moves: string[]; explanation?: string }>;
  outcome?: string;
  detail?: string;
}

export interface CheckedComparison {
  translations?: Partial<Record<string, CheckedComparison>>;
  explanations?: Partial<Record<'why' | 'missed' | 'motif' | 'hint', Record<AnswerLevel, string>>>;
  quality: { summary: QualityLevels; judgement?: QualityLevels };
  plan?: PlanExplanation;
  initial: string;
  lines: Array<{
    san: string;
    evaluation: string;
    steps: Array<{ label: string; fen: string; move: number }>;
  }>;
  summary: { simple: string; club: string };
  judgement?: { simple: string; club: string };
  changes: string[];
  archived: boolean;
}

export type QueueSource = { dbId: string; gameId: number };
export interface QueueItem extends QueueSource {
  database: string;
  title: string;
  plies: number;
  analysisId?: string;
  toby?: TobyAnalysis;
}
export interface AnalysisQueueStatus {
  id: string;
  state: 'running' | 'paused' | 'completed' | 'error';
  items: QueueItem[];
  index: number;
  stage: string;
  done: number;
  total: number;
  positions: number;
  comments: number;
  toby?: TobyAnalysis;
  error?: string;
}

export interface ArchivedGame {
  id: string;
  title: string;
  createdAt: number;
  plies: number;
  source: string;
}

export interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  tools?: AssistantToolBadge[];
  confirmations?: ConfirmationCard[];
  uiActions?: AssistantUiAction[];
  reviewedMove?: { id: string; ply: number };
  boardChoices?: Array<{ id: string; label: string }>;
  requestedAction?: string;
  plan?: ComparisonRequest;
  references?: ReferenceSearch;
  referenceSource?: ComparisonSource;
  verifiedMoves?: Array<{ san: string; uci: string; from: number; to: number }>;
  /** Full checked game, returned as a read-only attachment rather than a database write. */
  verifiedTranslations?: Partial<Record<string, { text: string; moves: Array<{ ply: number; label: string; before: string; after: string; comment: string }> }>>;
  verifiedAnalysis?: {
    suggestedPly?: number;
    toby?: TobyAnalysis;
    id: string;
    title: string;
    pgn: string;
    moves: Array<{ ply: number; label: string; before: string; after: string; comment: string }>;
  };
  warning?: string;
  /** The list that the tools gave for this answer. It goes back with the next message, so that "open the third one" can be done */
  found?: string;
}

/** Structured JSON node metadata sent to LLM for AI Coach repertoire annotation (LLM NEVER writes raw PGN!). */
export interface RepertoireAnnotationPromptNode {
  nodeId: string;
  ply: number;
  moveNum: string;
  san: string;
  isOurs: boolean;
  isMainline: boolean;
  isLeaf: boolean;
  nags: number[];
  fenBefore: string;
  fenAfter: string;
  factsSummary: string;
}

export interface AiChapterAnnotationResult {
  chapterIdea?: string;
  notes: Array<{ nodeId: string; comment: string }>;
}

export interface AiAnnotateRepertoireStats {
  chapters: number;
  appliedNotes: number;
  rejectedNotes: number;
  side: RepertoireSide;
}

/** The download of the speech model for spoken moves. */
export interface ModelDownload {
  status: 'downloading' | 'done' | 'error';
  got: number;
  total: number;
  error?: string;
}

/** Can this computer hear spoken moves? */
export interface MoveEarsStatus {
  ready: boolean;
  /** size of the speech model if it is missing */
  missingModelBytes: number;
  /** the Scan Pack, which has the program that runs the model */
  missingRuntime: boolean;
  /** something is stored about this voice */
  learned: boolean;
}
