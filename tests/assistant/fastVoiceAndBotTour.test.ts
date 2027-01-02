import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { parseSpokenMoves } from '../../src/core/assistant/voiceChess.ts';
import { createTournament } from '../../src/core/tournament/state.ts';
import { buildWhisperChessPrompt } from '../../src/server/assistant/whisper.ts';
import { TournamentStore, type TournamentGames } from '../../src/server/tournaments.ts';
import { botSpecFor, createStepBotMatch, patchTournamentPgnHeaders } from '../../src/web/tournament/botMatch.ts';
import { computeThinkDelayMs, getAutoStartedRound, setAutoStartedRound, useLiveBotStore } from '../../src/web/tournament/liveBotStore.ts';
import { parsePlayerLine } from '../../src/web/tournament/NameAdd.tsx';
import { refKey } from '../../src/web/tournament/store.ts';

describe('Board-aware phonetic b/e/p disambiguation and Whisper legal-moves prompting', () => {
  it('resolves b/e/p phonetic STT confusions legally against the board', () => {
    // No p-file exists in chess: p4 resolves to b4 on start position, and to e4 when b4 is blocked!
    expect(parseSpokenMoves('p4', START_FEN)?.sans).toEqual(['b4']);
    expect(parseSpokenMoves('before', START_FEN)?.sans).toEqual(['b4']);
    // After 1. b4 e5 2. a3, White pawn is already on b4 so "p4" / "i4" / "eat4" uniquely resolve to e4!
    const afterB4 = 'rnbqkbnr/pppp1ppp/8/4p3/1P6/P7/2PPPPPP/RNBQKBNR w KQkq - 0 3';
    expect(parseSpokenMoves('p4', afterB4)?.sans).toEqual(['e4']);
    expect(parseSpokenMoves('i4', afterB4)?.sans).toEqual(['e4']);
    expect(parseSpokenMoves('eat4', afterB4)?.sans).toEqual(['e4']);
    // Piece mishearings: Mf3 -> Nf3, Pf4 -> Bf4 (when bishop can reach f4)
    expect(parseSpokenMoves('Mf3', START_FEN)?.sans).toEqual(['Nf3']);
    const afterD4 = 'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2';
    expect(parseSpokenMoves('Pf4', afterD4)?.sans).toEqual(['Bf4']);
  });

  it('embeds actual legal SAN moves of the open position into the Whisper prompt', () => {
    const prompt = buildWhisperChessPrompt('en', START_FEN);
    expect(prompt).toContain('Legal moves:');
    expect(prompt).toContain('e4');
    expect(prompt).toContain('Nf3');
    expect(prompt).toContain('d4');
  });
});

describe('Bot participants in Private Tournaments (mixed and 100% bot tournaments)', () => {
  it('preserves bot metadata through createTournament and TournamentStore.recordPlayedGame', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-bot-tour-'));
    try {
      const savedPgns: Array<{ key: string; dbId: string; pgn: string }> = [];
      const fakeGames: TournamentGames = {
        dbName: (id) => (id === 'db-1' ? 'Tournament: Bot Cup' : null),
        createDb: () => 'db-1',
        renameDb: () => {},
        linked: () => null,
        add: (key, dbId, pgn) => {
          savedPgns.push({ key, dbId, pgn });
          return { dbId, gameId: savedPgns.length };
        },
        setResult: () => true,
        keys: () => savedPgns.map((x) => x.key),
        forget: () => {},
      };

      const store = new TournamentStore({ dir: path.join(tmp, 'tours'), classesFile: path.join(tmp, 'classes.json'), games: fakeGames });
      const created = store.create({
        name: 'Bot Cup',
        format: 'rr',
        clock: { minutes: 5, increment: 3 },
        players: [
          { name: 'Evangelos', rating: 1950 },
          { name: 'Emma', bot: { botId: 'club', elo: 1550 } },
          { name: 'Bot 1800', bot: { botId: 'custom', elo: 1800 } },
          { name: 'Sophie', bot: { botId: 'solid', elo: 2000 } },
        ],
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const ps = created.doc.state.players;
      expect(ps[0].bot).toBeUndefined();
      expect(ps[1].bot).toEqual({ botId: 'club', elo: 1550 });
      expect(ps[1].rating).toBe(1550);
      expect(ps[2].bot).toEqual({ botId: 'custom', elo: 1800 });

      const rec = store.recordPlayedGame(created.doc.id, {
        rev: created.doc.rev,
        ref: { round: 1, board: 1 },
        result: '1-0',
        pgn: patchTournamentPgnHeaders('1. e4 e5 2. Nf3 Nc6 1-0', {
          event: 'Bot Cup',
          date: '2026-12-21',
          round: '1.1',
          white: 'Evangelos',
          black: 'Sophie',
          whiteElo: 1950,
          blackElo: 2000,
          result: '1-0',
        }),
        dbName: 'Tournament: Bot Cup',
      });
      expect(rec.ok).toBe(true);
      if (!rec.ok) return;
      expect(rec.doc.state.rounds[0].games[0].result).toBe('1-0');
      expect(rec.dbId).toBe('db-1');
      expect(savedPgns.length).toBe(1);
      expect(savedPgns[0].pgn).toContain('[Event "Bot Cup"]');
      expect(savedPgns[0].pgn).toContain('1. e4 e5 2. Nf3 Nc6');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports 100% all-bot Swiss tournaments and resolves custom Elo bot specs cleanly', () => {
    const out = createTournament({
      name: 'All Bots Swiss',
      format: 'swiss',
      seed: 42,
      players: [
        { name: 'Mark', rating: 800, bot: { botId: 'beginner', elo: 800 } },
        { name: 'Emma', rating: 1550, bot: { botId: 'club', elo: 1550 } },
        { name: 'Bot 1750', rating: 1750, bot: { botId: 'custom', elo: 1750 } },
        { name: 'Sophie', rating: 2000, bot: { botId: 'solid', elo: 2000 } },
      ],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.players.every((p) => Boolean(p.bot))).toBe(true);

    const low = botSpecFor({ botId: 'custom', elo: 900 }, 'Weak Bot');
    expect(low.strength.skill).toBeDefined();
    expect(low.blunder).toBeCloseTo(0.16, 2);

    const mid = botSpecFor({ botId: 'custom', elo: 1750 }, 'Bot 1750');
    expect(mid.strength.elo).toBe(1750);
    expect(mid.name[0]).toBe('Bot 1750');

    const stepMatch = createStepBotMatch({
      whiteName: 'Mark',
      blackName: 'Bot 1750',
      whiteBot: { botId: 'beginner', elo: 800 },
      blackBot: { botId: 'custom', elo: 1750 },
      event: 'All Bots Swiss',
      roundLabel: '1.1',
      date: '2026-12-21',
    });
    expect(stepMatch.result).toBeNull();
    expect(stepMatch.fens).toEqual([START_FEN]);
    expect(refKey({ round: 2, board: 3 })).toBe('r2-b3');
    expect(refKey({ match: 'W1-2', game: 1 })).toBe('mW1-2-g1');
  });

  it('persists live bot sessions, speed/pause toggles, and auto-started round markers outside React', () => {
    setAutoStartedRound('tour-bg', 'r:1');
    expect(getAutoStartedRound('tour-bg')).toBe('r:1');
    setAutoStartedRound('tour-bg', '');
    expect(getAutoStartedRound('tour-bg')).toBe('');

    useLiveBotStore.setState({
      sessions: {
        'tour-bg': {
          tournamentId: 'tour-bg',
          tournamentName: 'BG Test',
          running: true,
          speed: 'live',
          paused: false,
          error: 'oops',
          views: [],
        },
      },
    });
    useLiveBotStore.getState().setSpeed('tour-bg', 'fast');
    expect(useLiveBotStore.getState().sessions['tour-bg']?.speed).toBe('fast');
    useLiveBotStore.getState().togglePause('tour-bg');
    expect(useLiveBotStore.getState().sessions['tour-bg']?.paused).toBe(true);
    useLiveBotStore.getState().clearError('tour-bg');
    expect(useLiveBotStore.getState().sessions['tour-bg']?.error).toBe('');
    useLiveBotStore.getState().stopSession('tour-bg');
    expect(useLiveBotStore.getState().sessions['tour-bg']).toBeUndefined();

    // Verify complexity-based thinking delays: instant=0, forced 1-move < opening < sharp complex middlegame
    const m = createStepBotMatch({
      whiteName: 'Mark',
      blackName: 'Leo',
      whiteBot: { botId: 'beginner', elo: 800 },
      blackBot: { botId: 'student', elo: 1200 },
      event: 'Speed Test',
      roundLabel: '1.1',
      date: '2026-12-21',
    });
    const fixedRng = () => 0.5;
    expect(computeThinkDelayMs(m, null, 'instant', fixedRng)).toBe(0);
    const openingMs = computeThinkDelayMs(m, null, 'live', fixedRng);

    // Forced single-move position (king trapped with 1 legal square)
    m.pos = Position.fromFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 40');
    m.fens = [m.pos.fen()];
    m.moves = new Array(20).fill('e2e4');
    const forcedMs = computeThinkDelayMs(m, 0, 'live', fixedRng);

    // Complex middlegame with many legal moves and a sharp tactical swing
    m.pos = Position.fromFen('r1bq1rk1/pp2bppp/2n1pn2/2pp4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 10');
    m.fens = [m.pos.fen()];
    m.moves = new Array(18).fill('e2e4');
    m.scoreCp = 220;
    const complexMs = computeThinkDelayMs(m, 20, 'live', fixedRng);
    const fastComplexMs = computeThinkDelayMs(m, 20, 'fast', fixedRng);

    expect(forcedMs).toBeLessThan(openingMs);
    expect(complexMs).toBeGreaterThan(openingMs * 2);
    expect(fastComplexMs).toBeLessThan(complexMs);
  });

  it('parses player lines with optional Elo and supports OTB tournament mode and rating edits', () => {
    expect(parsePlayerLine('Nikos 1850')).toEqual({ name: 'Nikos', rating: '1850' });
    expect(parsePlayerLine('Maria, 1720')).toEqual({ name: 'Maria', rating: '1720' });
    expect(parsePlayerLine('Kostas (1600)')).toEqual({ name: 'Kostas', rating: '1600' });
    expect(parsePlayerLine('Eleni\t1950')).toEqual({ name: 'Eleni', rating: '1950' });
    expect(parsePlayerLine('Giorgos - 1400')).toEqual({ name: 'Giorgos', rating: '1400' });
    expect(parsePlayerLine('Player 2')).toEqual({ name: 'Player 2', rating: '' });
    expect(parsePlayerLine('Nikos')).toEqual({ name: 'Nikos', rating: '' });
    expect(parsePlayerLine('Bad 9999')).toEqual({ name: 'Bad 9999', rating: '' });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-otb-tour-'));
    try {
      const store = new TournamentStore({ dir: path.join(tmp, 'tours'), classesFile: path.join(tmp, 'classes.json') });
      expect(() =>
        store.create({
          name: 'Invalid OTB',
          format: 'swiss',
          mode: 'otb',
          clock: { minutes: 30, increment: 30 },
          players: [
            { name: 'Alice', rating: 1800 },
            { name: 'Mark', bot: { botId: 'beginner', elo: 800 } },
          ],
        }),
      ).toThrow();

      const created = store.create({
        name: 'Club OTB',
        format: 'swiss',
        mode: 'otb',
        clock: { minutes: 60, increment: 30 },
        players: [
          { name: 'Alice', rating: 1850 },
          { name: 'Bob', rating: 1700 },
          { name: 'Carol' },
          { name: 'Dave', rating: 1620 },
        ],
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.doc.meta.mode).toBe('otb');
      expect(store.list()[0]).toMatchObject({ name: 'Club OTB', mode: 'otb' });

      const carol = created.doc.state.players.find((p) => p.name === 'Carol')!;
      const updated = store.change(created.doc.id, { rev: created.doc.rev, op: 'setRating', player: carol.id, rating: 1580 });
      expect(updated.ok).toBe(true);
      if (!updated.ok) return;
      expect(updated.doc.state.players.find((p) => p.id === carol.id)?.rating).toBe(1580);

      const cleared = store.change(created.doc.id, { rev: updated.doc.rev, op: 'setRating', player: carol.id, rating: null });
      expect(cleared.ok).toBe(true);
      if (!cleared.ok) return;
      expect(cleared.doc.state.players.find((p) => p.id === carol.id)?.rating).toBeUndefined();

      const switched = store.change(created.doc.id, { rev: cleared.doc.rev, op: 'setMode', mode: 'app' });
      expect(switched.ok).toBe(true);
      if (!switched.ok) return;
      expect(switched.doc.meta.mode).toBe('app');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
