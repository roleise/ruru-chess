/**
 * The move of a bot, in a game against a person and in a tournament: first its own openings, then the moves of people
 * (with the pack), then the engine at a fixed number of positions, always the move the engine weakened.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { limitNodes } from '../../src/core/play/bots.ts';
import { botMove, type Ask, type BotMoveInput } from '../../src/core/play/botMove.ts';
import { LEELA_BOT, customBot, maiaBot, owl } from '../../src/core/play/owls.ts';
import { NO_HINTS, requestBotMove } from '../../src/web/play/session.ts';
import { createStepBotMatch, stepBotVsBotMatch } from '../../src/web/tournament/botMatch.ts';

// (its status comes over the app's live connection)
vi.mock('../../src/web/play/maia2.ts', () => ({ hasMaia2: async () => false }));

type Body = { fen: string; engineId?: string; movetime?: number; nodes?: number; elo?: number; skill?: number; url: string };
const weakMove = (fen: string) => {
  const p = Position.fromFen(fen);
  return p.moveToUci(p.legalMoves().at(-1)!);
};
/** An engine whose lines are the best moves, while its own (weakened) move is the last legal one. */
const engineAnswer = (fen: string) => {
  const p = Position.fromFen(fen);
  const sign = p.turn === 0 ? 1 : -1;
  const lines = p.legalMoves().slice(0, 4).map((m, i) => ({ cp: sign * (30 - i), mate: null, uci: [p.moveToUci(m)], san: [p.moveToUci(m)] }));
  return { bestmove: weakMove(fen), line: lines[0], lines };
};
const requests: Body[] = [];
function fakeEngine() {
  requests.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const b = JSON.parse(init.body);
    requests.push({ ...b, url });
    return { ok: true, status: 200, text: async () => JSON.stringify(engineAnswer(b.fen)) };
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const AFTER_E4_E5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
// no repertoire has it, and the network plays from here on
const MIDDLE = 'r2q1rk1/pppb1ppp/2np1n2/4p3/4P3/2NP1N1P/PPP1BPP1/R2Q1RK1 w - - 0 11';
const at = (fen: string, more: Partial<BotMoveInput> = {}): BotMoveInput => ({ fen, startFen: fen, moves: [], fens: [fen], ...more });

describe('η σειρά: ανοίγματα, άνθρωποι, μηχανή', () => {
  it('από το δικό του ρεπερτόριο χωρίς να ρωτήσει κανέναν, και μετά η αδυνατισμένη κίνηση της μηχανής με σταθερές θέσεις', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const ask: Ask = async (url, body) => {
      asked.push({ url, ...body });
      return engineAnswer(body.fen as string) as never;
    };
    const first = await botMove(owl('club'), at(START_FEN), ask);
    expect(first).toMatchObject({ uci: 'd2d4', source: 'book' });
    expect(asked).toEqual([]);
    const later = await botMove(owl('club'), at(MIDDLE), ask, () => 0);
    expect(later).toMatchObject({ uci: weakMove(MIDDLE), source: 'engine' });
    expect(asked).toEqual([{ url: '/api/engine/move', engineId: undefined, fen: MIDDLE, multipv: 4, nodes: limitNodes({ elo: 1550 }), elo: 1550 }]);
    // an engine that is not Stockfish gets time instead: the number of positions is Stockfish's
    asked.length = 0;
    await botMove({ ...customBot({ elo: 1500 }), movetime: 800 }, at(MIDDLE), ask);
    expect(asked[0]).toMatchObject({ movetime: 800, elo: 1500 });
    expect(asked[0].nodes).toBeUndefined();
  });

  it('με το πακέτο παίζει κινήσεις ανθρώπων· χωρίς απάντηση συνεχίζει η μηχανή, χωρίς τυχαία λάθη στο άνοιγμα', async () => {
    let moves = [{ uci: 'a2a3', san: 'a3', p: 0.9 }];
    let fail = false;
    const urls: string[] = [];
    const ask: Ask = async (url, body) => {
      urls.push(url);
      if (url === '/api/maia2/moves') {
        if (fail) throw new Error('no');
        return { moves, winProb: 0.5 } as never;
      }
      return engineAnswer(body.fen as string) as never;
    };
    const lulu = owl('beginner');
    expect(await botMove(lulu, at(MIDDLE, { human: true }), ask)).toMatchObject({ uci: 'a2a3', source: 'human', score: 0 });
    expect(urls).toEqual(['/api/maia2/moves']);
    // without the pack, or for an owl above its level: not asked
    urls.length = 0;
    await botMove(lulu, at(MIDDLE), ask, () => 0.99);
    await botMove(owl('master'), at(MIDDLE, { human: true }), ask);
    expect(urls).toEqual(['/api/engine/move', '/api/engine/move']);
    // the first moves of a game: the network says nothing and nobody slips
    moves = [];
    expect((await botMove(lulu, at(MIDDLE, { human: true }), ask, () => 0)).source).toBe('engine');
    // the network failed: as without the pack
    fail = true;
    expect((await botMove(lulu, at(MIDDLE, { human: true }), ask, () => 0)).source).toBe('blunder');
  });

  it('οι δυνατότερες ξανασκέφτονται όταν η ανθρώπινη κίνηση χάνει πολύ, και καμία δεν γυρίζει γύρω γύρω όταν είναι καλύτερα', async () => {
    const people = [
      { uci: 'a2a3', san: 'a3', p: 0.9 },
      { uci: 'a2a4', san: 'a4', p: 0.1 },
    ];
    const scores: Record<string, number> = { a2a3: 300, a2a4: -10 };
    const after = (uci: string) => {
      const p = Position.fromFen(MIDDLE);
      p.makeMove(p.parseUci(uci));
      return p.fen();
    };
    const ask: Ask = async (url, body) => {
      if (url === '/api/maia2/moves') return { moves: people, winProb: 0.7 } as never;
      const uci = Object.keys(scores).find((u) => after(u) === body.fen);
      // the look after the move is from the opponent's side, but evaluations are always White's
      return { bestmove: 'd1d2', lines: [{ cp: uci ? 20 - scores[uci] : 20, mate: null, uci: ['d1d2'], san: ['Qd2'] }] } as never;
    };
    expect((await botMove(owl('solid'), at(MIDDLE, { human: true }), ask, () => 0)).uci).toBe('a2a4');
    // a beginner makes the mistake that people make
    expect((await botMove(owl('kid'), at(MIDDLE, { human: true }), ask, () => 0)).uci).toBe('a2a3');
    // twice there already, and better: something else
    const twice = [MIDDLE, after('a2a3'), after('a2a3')];
    expect((await botMove(owl('kid'), at(MIDDLE, { human: true, fens: twice }), ask, () => 0)).uci).toBe('a2a4');
  });

  it('η Maia-1 ρωτά το δικό της δίκτυο, η Leela παίρνει θέσεις και τις ρυθμίσεις παιχνιδιού', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const ask: Ask = async (url, body) => {
      asked.push({ url, ...body });
      return { ...engineAnswer(MIDDLE), moves: [{ uci: 'a2a3', san: 'a3', p: 1 }] } as never;
    };
    expect(await botMove(maiaBot(1500), at(MIDDLE), ask)).toMatchObject({ uci: 'a2a3', source: 'human' });
    await botMove(LEELA_BOT, at(MIDDLE, { engineId: 'lc0' }), ask);
    expect(asked[0]).toMatchObject({ url: '/api/engine/human', elo: 1500 });
    expect(asked[1]).toMatchObject({ url: '/api/engine/move', engineId: 'lc0', nodes: 300, play: true });
  });
});

it('παρτίδα με άνθρωπο: το bot με Elo παίζει την κίνηση που αδυνάτισε η μηχανή', async () => {
  fakeEngine();
  vi.useFakeTimers();
  for (const bot of [customBot({ elo: 1500 }), owl('club')]) {
    const s = { color: 'black' as const, bot, engineId: '', clock: null, hints: NO_HINTS };
    const move = requestBotMove(s, { fen: AFTER_E4_E5, startFen: START_FEN, moves: ['e2e4', 'e7e5'], fens: [START_FEN, AFTER_E4_E5] });
    await vi.runAllTimersAsync();
    expect((await move).uci, bot.id).toBe(weakMove(AFTER_E4_E5));
  }
});

it('τουρνουά: το ίδιο, η Leela με τις δικές της θέσεις, και ο καθένας με τα δικά του ανοίγματα', async () => {
  fakeEngine();
  // always the same game: an owl sometimes prefers another line that is about as good
  vi.spyOn(Math, 'random').mockReturnValue(0.99);
  const m = createStepBotMatch({ whiteName: 'Hugo', blackName: 'Leela', whiteBot: { botId: 'club', elo: 1550 }, blackBot: { botId: 'leela', elo: LEELA_BOT.elo }, event: 'T', roundLabel: '1', date: '2026-12-24' });
  while (requests.length < 3 && m.moves.length < 40) await stepBotVsBotMatch(m, 'sf', 'lc0');
  // Hugo's London
  expect(m.moves[0]).toBe('d2d4');
  const hugo = requests.find((r) => r.engineId === 'sf')!;
  const leela = requests.find((r) => r.engineId === 'lc0')!;
  expect(hugo).toMatchObject({ elo: 1550, nodes: limitNodes({ elo: 1550 }) });
  expect(m.moves[m.fens.indexOf(hugo.fen)]).toBe(weakMove(hugo.fen));
  expect(leela.elo ?? leela.skill).toBeUndefined();
  expect(leela.nodes).toBe(300);
});
