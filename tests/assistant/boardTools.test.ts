import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { START_FEN } from '../../src/core/chess.ts';
import { parseGames } from '../../src/core/pgn.ts';
import { pathOf } from '../../src/core/share.ts';
import { navigationTarget } from '../../src/core/assistant/boardNavigation.ts';
import { boardCommand } from '../../src/server/assistant/boardCommands.ts';
import { detectMessageLanguage, verifySanMentions } from '../../src/core/assistant/verify.ts';
import type { AssistantUiAction, ConfirmationCard } from '../../src/core/assistant/types.ts';
import { buildFenFromPieces, createBoardTools, parseMoveTokens, resolveNagToken } from '../../src/server/assistant/boardTools.ts';
import { findLocalBookFile } from '../../src/server/books/localFiles.ts';
import type { Library } from '../../src/server/library.ts';
import type { ToolRunContext } from '../../src/server/assistant/registry.ts';

function makeCtx(overrides: Partial<ToolRunContext> = {}): ToolRunContext & { uiActions: AssistantUiAction[] } {
  return {
    lang: 'el',
    seenFens: new Set([START_FEN]),
    confirmations: [] as ConfirmationCard[],
    badges: [],
    uiActions: [] as AssistantUiAction[],
    board: {
      fen: START_FEN,
      pgn: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 *',
      ply: 0,
      totalPlies: 7,
      tabId: 'game-1',
      white: 'Alpha',
      black: 'Beta',
    },
    virtualFen: START_FEN,
    ...overrides,
  };
}

describe('Phase 1 Full-Hands Assistant: board & navigation tools', () => {
  const tools = new Map(createBoardTools().map((t) => [t.schema.name, t]));

  it('parses SAN/UCI tokens and resolves Greek/English NAG aliases cleanly', () => {
    expect(parseMoveTokens('1. e4! c5 2. Nf3?! d6 1-0')).toEqual(['e4', 'c5', 'Nf3', 'd6']);
    expect(resolveNagToken('!')).toBe(1);
    expect(resolveNagToken('!!')).toBe(3);
    expect(resolveNagToken('□')).toBe(7);
    expect(resolveNagToken('+=')).toBe(14);
    expect(resolveNagToken('blunder')).toBe(4);
    expect(resolveNagToken('μοναδική')).toBe(7);
    expect(resolveNagToken('$146')).toBe(146);
  });

  it('board_play_moves verifies legality, advances virtualFen, and attaches optional comment + symbols', async () => {
    const ctx = makeCtx();
    const res = await tools.get('board_play_moves')!.execute(
      { moves: ['e4', 'c5', 'Nf3'], comment: 'Sicilian Open', symbols: ['!', '+='] },
      ctx,
    );
    expect(res.ok).toBe(true);
    expect(res.playedSan).toEqual(['e4', 'c5', 'Nf3']);
    expect(res.playedUci).toEqual(['e2e4', 'c7c5', 'g1f3']);
    expect(ctx.virtualFen).toBe(res.resultingFen);
    expect(ctx.uiActions).toEqual([
      { kind: 'play_moves', ucis: ['e2e4', 'c7c5', 'g1f3'] },
      { kind: 'set_comment', text: 'Sicilian Open', mode: 'replace' },
      { kind: 'set_nags', nags: [1, 14], mode: 'add' },
    ]);

    // Illegal move must be rejected without emitting any UI action
    const ctxBad = makeCtx();
    const bad = await tools.get('board_play_moves')!.execute({ moves: ['e4', 'Ke2'] }, ctxBad);
    expect(bad.ok).toBe(false);
    expect(ctxBad.uiActions).toEqual([]);
  });

  it('board_navigate jumps by ply or moveNumber and updates virtualFen from PGN', async () => {
    const ctx = makeCtx();
    const res = await tools.get('board_navigate')!.execute({ target: 'ply', moveNumber: 2, side: 'white' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.ply).toBe(3);
    expect(res.currentPly).toBe(3);
    expect(res.lastMove).toBe('2. Nf3');
    expect(ctx.virtualFen).toContain('5N2');
    expect(ctx.uiActions[0]).toEqual({ kind: 'navigate', target: 'ply', ply: 3 });
    // "go to move 3" as a model says it
    const third = makeCtx();
    expect(await tools.get('board_navigate')!.execute({ target: 'moveNumber', moveNumber: 3 }, third)).toMatchObject({ ok: true, ply: 5 });
    expect(await tools.get('board_navigate')!.execute({ target: 'moveNumber', moveNumber: 3, side: 'black' }, third)).toMatchObject({ ok: true, ply: 6 });
    expect(await tools.get('board_navigate')!.execute({ target: 'moveNumber' }, third)).toMatchObject({ ok: false });
  });

  it('stops at the end of the selected variation and reports the recorded move in German', async () => {
    const pgn = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 O-O 8. c3 d6 9. d4 Bg4 10. Be3 exd4 (10... d5) 11. cxd4 *';
    const game = parseGames(pgn)[0].game;
    const node = game.mainline()[18].children[1];
    const board = { pgn, fen: node.fen, ply: node.ply, movePath: pathOf(node) };
    const ctx = makeCtx({ board, virtualFen: node.fen });
    const navigate = tools.get('board_navigate')!;
    expect(await navigate.execute({ target: 'forward' }, ctx)).toMatchObject({
      currentPly: 20, lastMove: '10... d5', moved: false, atEnd: true, inVariation: true, resultingFen: node.fen,
    });
    expect(ctx.uiActions).toEqual([]);
    expect(ctx.virtualFen).toBe(node.fen);
    const ask = (message: string) => boardCommand({ history: [], lang: 'en', board, message });
    expect(await ask('Weiter.')).toMatchObject({ text: 'Die Nebenvariante endet nach 10…d5. Es ist kein weiterer Zug eingetragen.' });
    const rejected = await ask('Spiele cxd4.');
    expect(rejected?.text).toContain('In der Hauptvariante folgt cxd4 auf 10…exd4.');
    expect(rejected?.uiActions).toBeUndefined();
    expect(await navigate.execute({ target: 'ply', ply: 21 }, ctx)).toMatchObject({ lastMove: '11. cxd4', inVariation: false });
  });

  it('switches alternatives at their fork and returns from a nested line to the main game', async () => {
    const pgn = '1. e4 e5 (1... c5 2. Nf3 d6 (2... Nc6 3. Bb5) 3. d4) (1... e6 2. d4) 2. Nf3 *';
    const game = parseGames(pgn)[0].game;
    const [main, first, second] = game.mainline()[0].children;
    const nested = first.children[0].children[1].children[0];
    const ask = (node: typeof main, message: string) => boardCommand({
      message, history: [], lang: 'en', board: { pgn, fen: node.fen, ply: node.ply, movePath: pathOf(node) },
    });
    const next = await ask(first.children[0], 'Nächste Variante');
    const back = await ask(nested, 'Zurück zur Hauptvariante.');
    const action = next?.uiActions?.[0];
    const returnAction = back?.uiActions?.[0];
    if (action?.kind !== 'navigate' || returnAction?.kind !== 'navigate') throw Error('Expected navigation actions');
    expect(navigationTarget(game, first.children[0], action)).toBe(second);
    expect(navigationTarget(game, nested, returnAction)).toBe(main);
    expect(next?.text).toContain('1…e6');
    expect(back?.text).toContain('1…e5');
    expect((await ask(second, 'Nächste Variante'))?.uiActions).toBeUndefined();
    expect((await ask(main, 'Zurück zur Hauptvariante'))?.uiActions).toBeUndefined();
    expect((await ask(main, 'Nächste Variante'))?.uiActions).toEqual([{ kind: 'navigate', target: 'nextVariation' }]);
  });

  it('follows the selected move order across transpositions, including consecutive tool calls', async () => {
    const pgn = '1. Nf3 (1. g3 g6 2. Nf3 Nf6 3. d3 d6 4. Bg2 d5) 1... Nf6 2. g3 g6 3. d3 d6 4. Bg2 Bg7 *';
    const game = parseGames(pgn)[0].game;
    const node = game.allNodes().find(n => n.san === 'Bg2' && !n.isMainline())!;
    expect(node.fen).toBe(game.mainline()[6].fen);
    const board = { pgn, fen: node.fen, ply: node.ply, movePath: pathOf(node) };
    const ctx = makeCtx({ board, virtualFen: node.fen });
    const navigate = tools.get('board_navigate')!;
    expect(await navigate.execute({ target: 'forward' }, ctx)).toMatchObject({ lastMove: '4... d5', inVariation: true });
    expect(await navigate.execute({ target: 'back', steps: 2 }, ctx)).toMatchObject({ lastMove: '3... d6', inVariation: true });
    expect(await navigate.execute({ target: 'end' }, ctx)).toMatchObject({ lastMove: '4... d5', atEnd: true, inVariation: true });
  });

  it('board_play_moves shows a line from move 1 on a new board, whatever is on the open one', async () => {
    const ctx = makeCtx({ virtualFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3' });
    const res = await tools.get('board_play_moves')!.execute({ moves: '1. d4 Nf6 2. c4 g6 3. Nc3 d5', fromStart: true, asVariation: true }, ctx);
    expect(res.ok).toBe(true);
    expect(ctx.uiActions).toEqual([
      { kind: 'load_game', fen: START_FEN, newTab: true },
      { kind: 'play_moves', ucis: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'd7d5'] },
    ]);
  });

  it('board_annotate sets comments and NAG symbols (add/replace/clear)', async () => {
    const ctx = makeCtx();
    const r1 = await tools.get('board_annotate')!.execute(
      { comment: 'Strong center control', commentMode: 'append', symbols: ['!!', '+-'] },
      ctx,
    );
    expect(r1.ok).toBe(true);
    expect(ctx.uiActions).toEqual([
      { kind: 'set_comment', text: 'Strong center control', mode: 'append' },
      { kind: 'set_nags', nags: [3, 18], mode: 'add' },
    ]);

    const ctxClear = makeCtx();
    const r2 = await tools.get('board_annotate')!.execute({ nagMode: 'clear' }, ctxClear);
    expect(r2.ok).toBe(true);
    expect(ctxClear.uiActions).toEqual([{ kind: 'set_nags', nags: [], mode: 'clear' }]);
  });

  it('board_draw_shapes validates squares, supports arrows/highlights/clearFirst, and rejects bad coords', async () => {
    const ctx = makeCtx();
    const res = await tools.get('board_draw_shapes')!.execute(
      {
        arrows: [{ from: 'e4', to: 'd5', color: 'green' }],
        squares: [{ square: 'f7', color: 'red' }],
        clearFirst: true,
      },
      ctx,
    );
    expect(res.ok).toBe(true);
    expect(res.drawn).toBe(2);
    expect(ctx.uiActions).toEqual([
      {
        kind: 'draw_shapes',
        clearFirst: true,
        shapes: [
          { color: 'G', from: 0x34, to: 0x43 },
          { color: 'R', from: 0x65, to: 0x65 },
        ],
      },
    ]);

    const ctxBad = makeCtx();
    const bad = await tools.get('board_draw_shapes')!.execute({ squares: [{ square: 'z9' }] }, ctxBad);
    expect(bad.ok).toBe(false);
    expect(ctxBad.uiActions).toEqual([]);
  });

  it('board_draw_shapes draws its own ideas only after an engine looked at the position', async () => {
    const draw = tools.get('board_draw_shapes')!;
    const idea = { arrows: [{ from: 'g1', to: 'f3' }] };
    for (const userMessage of ['Δείξε μου 2 ιδέες με βελάκια πάνω στη σκακιέρα', 'δείξε μου με βελάκια τι να παίξω', 'show me two ideas with arrows on the board']) {
      const ctx = makeCtx({ userMessage });
      const early = await draw.execute(idea, ctx);
      expect(early, userMessage).toMatchObject({ ok: false, needsEngineCheck: true });
      expect(ctx.uiActions).toEqual([]);
      ctx.badges.push({ name: 'verify_with_stockfish', labelEl: 'Stockfish', labelEn: 'Stockfish', ok: true });
      expect((await draw.execute(idea, ctx)).drawn, userMessage).toBe(1);
      expect(ctx.uiActions.length).toBe(1);
    }
    // the user named the squares, only highlights, or only cleaning: nothing to check
    expect((await draw.execute({ arrows: [{ from: 'e4', to: 'd5' }] }, makeCtx({ userMessage: 'Βάλε πράσινο βελάκι από e4 στο d5' }))).drawn).toBe(1);
    expect((await draw.execute({ squares: [{ square: 'd5' }] }, makeCtx({ userMessage: 'δείξε μου τα αδύναμα τετράγωνα στη θέση' }))).drawn).toBe(1);
    expect((await draw.execute({ clearFirst: true }, makeCtx({ userMessage: 'σβήσε τα βελάκια' }))).ok).toBe(true);
  });

  it('board_draw_shapes finds the squares of a move, and draws no arrow that its piece cannot go', async () => {
    const draw = tools.get('board_draw_shapes')!;
    const drawn = async (arrow: object, userMessage: string) => {
      const ctx = makeCtx({ userMessage, badges: [{ name: 'verify_with_stockfish', labelEl: 'Stockfish', labelEn: 'Stockfish', ok: true }] });
      const r = await draw.execute({ arrows: [arrow] }, ctx);
      const action = ctx.uiActions[0];
      return r.ok && action?.kind === 'draw_shapes' ? action.shapes.map((x) => [x.from, x.to].map((sq) => 'abcdefgh'[sq & 7] + ((sq >> 4) + 1)).join('')) : r.error;
    };
    const idea = 'show me the better move with an arrow';
    expect(await drawn({ move: 'Nf3' }, idea)).toEqual(['g1f3']);
    expect(await drawn({ from: 'e2', to: 'e4' }, idea)).toEqual(['e2e4']);
    expect(await drawn({ from: 'c1', to: 'g5' }, idea)).toEqual(['c1g5']); // a plan: the pawn moves first
    expect(await drawn({ from: 'e4', to: 'e5' }, idea)).toEqual(['e4e5']); // the next step of a plan
    expect(await drawn({ from: 'c1', to: 'c5' }, idea)).toContain('the piece on c1 does not move to c5');
    expect(await drawn({ move: 'Nf6' }, idea)).toContain('No valid arrows');
    // the user wants exactly this
    expect(await drawn({ from: 'c1', to: 'c5' }, 'draw an arrow from c1 to c5')).toEqual(['c1c5']);
  });

  it('change_app_settings knows the real board themes and sends dark/light to the app theme', async () => {
    const set = tools.get('change_app_settings')!;
    // the web component cannot be loaded without a browser: its theme names are read from the source
    const source = fs.readFileSync(new URL('../../src/web/components/Board.tsx', import.meta.url), 'utf8');
    const ids = [...source.split('export const BOARD_THEMES')[1].split('\n};')[0].matchAll(/^  '?([\w-]+)'?: \{/gm)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(5);
    const schema = set.schema.parameters as { properties: { boardTheme: { enum: string[] } } };
    expect(schema.properties.boardTheme.enum).toEqual(ids);
    for (const id of ids) {
      const ctx = makeCtx();
      expect((await set.execute({ boardTheme: id }, ctx)).ok).toBe(true);
      expect(ctx.uiActions).toEqual([{ kind: 'update_settings', patch: { boardTheme: id } }]);
    }
    const dark = makeCtx();
    await set.execute({ boardTheme: 'Dark' }, dark);
    expect(dark.uiActions).toEqual([{ kind: 'update_settings', uiPatch: { theme: 'dark' } }]);
    const both = makeCtx();
    await set.execute({ theme: 'velvet', boardTheme: 'dark' }, both);
    expect(both.uiActions).toEqual([{ kind: 'update_settings', uiPatch: { theme: 'velvet' } }]);
    const unknown = makeCtx();
    const res = await set.execute({ boardTheme: 'walnut', sound: false }, unknown);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('wood-grain');
    expect(unknown.uiActions).toEqual([]);
  });

  it('board_edit_game validates FEN/PGN, filters headers, and supports tree ops', async () => {
    const ctx = makeCtx();
    const ok = await tools.get('board_edit_game')!.execute(
      {
        loadFen: '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1',
        headers: { White: 'Player A', Black: 'Player B', UnsafeTag: 'drop' },
        treeOp: 'promote',
      },
      ctx,
    );
    expect(ok.ok).toBe(true);
    expect(ctx.uiActions).toEqual([
      { kind: 'load_game', fen: '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1' },
      { kind: 'set_headers', headers: { White: 'Player A', Black: 'Player B' } },
      { kind: 'edit_tree', op: 'promote' },
    ]);

    const ctxBad = makeCtx();
    const bad = await tools.get('board_edit_game')!.execute({ loadFen: 'not-a-fen' }, ctxBad);
    expect(bad.ok).toBe(false);
    expect(ctxBad.uiActions).toEqual([]);
  });

  it('says that eight moves are eight of each side', async () => {
    const play = async (moves: string[], userMessage: string) => (await tools.get('board_play_moves')!.execute({ moves, fromStart: true }, makeCtx({ userMessage }))).note;
    expect(await play(['d4', 'Nf6', 'c4', 'g6'], 'show me the first 4 moves of the main line')).toContain('only at move 2');
    expect(await play(['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'd5', 'cxd5', 'Nxd5'], 'show me the first 4 moves of the main line')).toBeUndefined();
    expect(await play(['d4', 'Nf6'], 'show me the King\'s Indian')).toBeUndefined();
  });

  it('removes the last moves of the game and says where that leaves the board', async () => {
    const ctx = makeCtx();
    const res = await tools.get('board_edit_game')!.execute({ removeLast: 2 }, ctx);
    expect(res).toMatchObject({ ok: true, removed: 2, lastMoveNow: '3. d4' });
    expect(ctx.uiActions).toEqual([{ kind: 'remove_last', count: 2 }]);
    expect(ctx.virtualFen).toBe(res.resultingFen);

    // more than there are: the board is empty of moves
    expect(await tools.get('board_edit_game')!.execute({ removeLast: 50 }, makeCtx())).toMatchObject({ removed: 7, resultingFen: START_FEN });
  });

  it('board_controls and open_app_section emit clean UI actions', async () => {
    const ctx = makeCtx();
    const c1 = await tools.get('board_controls')!.execute(
      { flip: true, openEngine: true, startFullAnalysis: true, analysisPreset: 'normal' },
      ctx,
    );
    expect(c1.ok).toBe(true);
    expect(ctx.uiActions[0]).toEqual({
      kind: 'board_view',
      flip: true,
      panes: { engine: true, review: true },
      startFullAnalysis: { preset: 'normal', sides: 'both' },
    });

    const c2 = await tools.get('open_app_section')!.execute({ section: 'otb' }, ctx);
    expect(c2.ok).toBe(true);
    expect(ctx.uiActions[1]).toEqual({ kind: 'open_app_tab', tab: 'otb' });

    const ctxLayout = makeCtx();
    const c3 = await tools.get('board_controls')!.execute(
      { layoutMode: 'below', boardSize: 'max', gameHeader: false, pdfPanel: true },
      ctxLayout,
    );
    expect(c3.ok).toBe(true);
    expect(ctxLayout.uiActions[0]).toEqual({
      kind: 'board_view',
      layoutMode: 'below',
      boardSize: 'max',
      pdfPanel: true,
      uiPatch: { gameHeader: false },
    });

    const ctxSet = makeCtx();
    const c4 = await tools.get('change_app_settings')!.execute(
      { theme: 'dark', showCoordinates: true, notation: 'figurine' },
      ctxSet,
    );
    expect(c4.ok).toBe(true);
    expect(ctxSet.uiActions[0]).toEqual({
      kind: 'update_settings',
      patch: { showCoordinates: true },
      uiPatch: { theme: 'dark', notation: 'figurine' },
    });
  });

  it('in a game against a bot the AI plays only the move of the user, and opens no panels', async () => {
    const at = (board: object) => makeCtx({ board: { fen: START_FEN, playing: 'white', ply: 0, totalPlies: 0, ...board }, virtualFen: START_FEN });
    const play = async (moves: string[], board = {}, more = {}) => {
      const ctx = at(board);
      const r = await tools.get('board_play_moves')!.execute({ moves, ...more }, ctx);
      return [r.ok, r.error, ctx.uiActions.map((a) => a.kind)];
    };
    expect(await play(['e4'])).toEqual([true, undefined, ['play_moves']]);
    expect(await play(['e4', 'e5'])).toEqual([false, expect.stringContaining('one move at a time'), []]);
    expect(await play(['e4'], { playing: 'black' })).toEqual([false, expect.stringContaining('turn of the bot'), []]);
    expect(await play(['e4'], { totalPlies: 4 })).toEqual([false, expect.stringContaining('earlier position'), []]);
    // a line to look at gets a board of its own
    expect(await play(['e4', 'e5'], {}, { fromStart: true })).toEqual([true, undefined, ['load_game', 'play_moves']]);

    const look = async (args: object, board = {}) => {
      const ctx = at(board);
      return [(await tools.get('board_controls')!.execute({ ...args }, ctx)).ok, ctx.uiActions];
    };
    expect(await look({ flip: true })).toEqual([true, [{ kind: 'board_view', flip: true }]]);
    for (const args of [{ openEngine: true }, { flip: true, layoutMode: 'below' }, { evalGraph: true }]) expect(await look(args)).toEqual([false, []]);
    // when it is over, its analysis opens on a board of its own
    expect(await look({ startFullAnalysis: true }, { result: '1-0', pgn: '1. e4 e5 1-0' })).toMatchObject([true, [{ kind: 'load_game', pgn: '1. e4 e5 1-0', newTab: true }, { kind: 'board_view' }]]);
    expect(await look({ flip: true }, { result: '1-0' })).toEqual([true, [{ kind: 'board_view', flip: true }]]);
  });

  it('takes back the move of the user in a game against a bot, and goes back in the game for any other "back"', async () => {
    const back = async (userMessage: string, board: object) => {
      const pgn = '1. e4 c5 2. Nf3 d6 *';
      const fen = parseGames(pgn)[0].game.mainlineEnd().fen;
      const ctx = makeCtx({ board: { fen, pgn, ply: 4, totalPlies: 4, playing: 'white', ...board }, virtualFen: fen, userMessage });
      const r = await tools.get('board_navigate')!.execute({ target: 'back' }, ctx);
      return [r.lastMove ?? r.error, ctx.uiActions[0]];
    };
    for (const text of ['take back my last move', 'take it back', 'can I take that move back?', 'undo', 'πάρε πίσω την κίνησή μου']) {
      expect(await back(text, {}), text).toEqual(['1... c5', { kind: 'remove_last', count: 2 }]);
    }
    // the bot has not answered yet
    expect(await back('undo', { playing: 'black' })).toEqual(['2. Nf3', { kind: 'remove_last', count: 1 }]);
    expect(await back('undo', { pgn: '*', ply: 0, totalPlies: 0 })).toEqual(['The user has not played a move yet.', undefined]);
    expect(await back('undo', { result: '1/2-1/2' })).toEqual(['This game is over.', undefined]);
    for (const text of ['go back one move', 'take me back', 'πήγαινε πίσω']) expect((await back(text, {}))[1], text).toMatchObject({ kind: 'navigate', target: 'back' });
    expect((await back('undo', { playing: undefined }))[1]).toMatchObject({ kind: 'navigate' });
  });

  it('save_active_game NEVER auto-executes and always emits a 1-click ConfirmationCard', async () => {
    const ctx = makeCtx();
    const res = await tools.get('save_active_game')!.execute({}, ctx);
    expect(res.queuedForConfirmation).toBe(true);
    expect(ctx.uiActions).toEqual([]);
    expect(ctx.confirmations.length).toBe(1);
    expect(ctx.confirmations[0].kind).toBe('save_active_game');
    expect(ctx.confirmations[0].status).toBe('pending');

    const ctxNoBoard = makeCtx({ board: undefined });
    const resNo = await tools.get('save_active_game')!.execute({}, ctxNoBoard);
    expect(resNo.ok).toBe(false);
  });

  it('buildFenFromPieces & board_edit_game({ pieces }) build 100% exact FENs and reject invalid setups', async () => {
    const lucena = buildFenFromPieces({
      white: ['Ke5', 'Pe6', 'Ra1'],
      black: ['Ke7', 'Rb6'],
      turn: 'w',
    });
    expect(lucena).toEqual({ ok: true, fen: '8/4k3/1r2P3/4K3/8/8/8/R7 w - - 0 1' });

    // Bare square defaults to Pawn, Greek piece words work too
    const greek = buildFenFromPieces({
      white: ['Βασιλιάς e5', 'e6', 'Πύργος a1'],
      black: ['Ke7', 'Rb6'],
      turn: 'black',
    });
    expect(greek).toEqual({ ok: true, fen: '8/4k3/1r2P3/4K3/8/8/8/R7 b - - 0 1' });

    // Reject duplicate square, pawn on rank 8, missing king
    expect(buildFenFromPieces({ white: ['Ke5', 'Ra1'], black: ['Ke7', 'Ra1'] }).ok).toBe(false);
    expect(buildFenFromPieces({ white: ['Ke5', 'Pe8'], black: ['Ke7'] }).ok).toBe(false);
    expect(buildFenFromPieces({ white: ['Ra1'], black: ['Ke7'] }).ok).toBe(false);

    // board_edit_game prefers `pieces` over potentially miscounted `loadFen`
    const ctx = makeCtx();
    const res = await tools.get('board_edit_game')!.execute(
      {
        pieces: { white: ['Ke5', 'Pe6', 'Ra1'], black: ['Ke7', 'Rb6'], turn: 'w' },
        loadFen: '8/4k3/4P3/8/8/8/8/4K3 w - - 0 1',
      },
      ctx,
    );
    expect(res.ok).toBe(true);
    expect(res.resultingFen).toBe('8/4k3/1r2P3/4K3/8/8/8/R7 w - - 0 1');
    expect(ctx.uiActions[0]).toEqual({ kind: 'load_game', fen: '8/4k3/1r2P3/4K3/8/8/8/R7 w - - 0 1' });
  });

  it('supports strip_comments / strip_variations / strip_all and pdfSearch in board tools', async () => {
    const ctx = makeCtx();
    const rStrip = await tools.get('board_edit_game')!.execute({ treeOp: 'strip_all' }, ctx);
    expect(rStrip.ok).toBe(true);
    expect(ctx.uiActions[0]).toEqual({ kind: 'edit_tree', op: 'strip_all' });

    const rSearch = await tools.get('board_controls')!.execute({ pdfSearch: 'Lucena' }, ctx);
    expect(rSearch.ok).toBe(true);
    expect(rSearch.pdfSearch).toBe('Lucena');
    expect(ctx.uiActions[1]).toEqual({ kind: 'board_view', pdfPanel: true, pdfSearch: 'Lucena' });
  });

  it('tracks rejectedMoveTokens in board_play_moves so plain-text illegal move explanations pass verifySanMentions while ⟨...⟩ still rejects', async () => {
    const rejected = new Set<string>();
    const ctx = makeCtx({ rejectedMoveTokens: rejected });
    const bad = await tools.get('board_play_moves')!.execute({ moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Rxh8'] }, ctx);
    expect(bad.ok).toBe(false);
    expect(rejected.has('Rxh8')).toBe(true);

    const fen = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    // Plain-text explanation of why 4. Rxh8 is illegal passes when Rxh8 is in allowedRejectedTokens
    const okExplain = verifySanMentions('4. Rxh8 is illegal here because the rook on h1 is blocked. Try ⟨Ng5⟩ instead.', [fen], rejected);
    expect(okExplain.ok).toBe(true);

    // Wrapping an illegal move inside clickable ⟨Rxh8⟩ is STILL strictly rejected!
    const badTag = verifySanMentions('Play ⟨Rxh8⟩ now.', [fen], rejected);
    expect(badTag.ok).toBe(false);
  });

  it('board_play_moves plays nothing when a move is illegal or can mean two pieces, and says so', async () => {
    const ctx = makeCtx();
    const bad = await tools.get('board_play_moves')!.execute({ moves: ['e4', 'e5', 'Ke3'] }, ctx);
    expect(bad).toMatchObject({ ok: false, legalUpTo: ['e4', 'e5'] });
    expect(bad.error).toContain('Nothing was played');
    const two = await tools.get('board_play_moves')!.execute({ moves: ['Nf3', 'd5', 'd4', 'e6', 'Nd2'] }, ctx);
    expect(two).toEqual({ ok: false, error: '"Nd2" can be Nbd2 or Nfd2. Nothing was played.' });
    expect(ctx.uiActions).toEqual([]);
  });

  it('detectMessageLanguage recognizes Greeklish as Greek while preserving real English', () => {
    expect(detectMessageLanguage('thelw na pai3w sta tufla xwris katholou skakiera me ena bot guro sto 1300', 'en')).toBe('el');
    expect(detectMessageLanguage('fere mou ena vivlio pdf dipla kai kane terastia ti skakiera', 'en')).toBe('el');
    expect(detectMessageLanguage('switch to dark mode and mute the sounds please', 'el')).toBe('en');
  });

  it('findLocalBookFile ignores stopwords so missing book titles do not match unrelated files on "the"', () => {
    const fakeLib = { entries: [] } as unknown as Library;
    const res = findLocalBookFile(fakeLib, 'Harry Potter and the ZzzNonExistentChessboard999');
    expect(res.match).toBeNull();
  });
});
