import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyMove, checkFlag, declineDraw, declineTakeback, newRoom, offerDraw, offerTakeback, parseRoomCode, randomId, requestRematch, resign, retryDelay, roomCode, roomPgn, spectatorState, timeLeft, type RoomState } from '../src/core/online.ts';

const T0 = 1_000_000;
const room = (tc: RoomState['tc'] = { base: 60, inc: 2 }) => ({ ...newRoom({ id: 'abcdefgh', tc, hostColor: 'w', hostName: 'Ana' }, T0), guestJoined: true, names: { host: 'Ana', guest: 'Bob' } });

function play(s: RoomState, ucis: string[], t = T0): RoomState {
  for (const u of ucis) {
    const by = s.fen.split(' ')[1] as 'w' | 'b';
    const r = applyMove(s, by, u, s.moves.length, t);
    if (!r.ok) throw new Error(`${u}: ${r.error}`);
    s = r.state;
  }
  return s;
}

describe('online room', () => {
  it('spectators get the game without the players’ chat', () => {
    const s: RoomState = { ...play(room(), ['e2e4', 'e7e5'], T0), chat: [{ by: 'host', name: 'Ana', text: 'hi', at: T0 }] };
    const v = spectatorState(s);
    expect(v).not.toHaveProperty('chat');
    expect(v.moves).toEqual(s.moves);
    expect(v.fen).toBe(s.fen);
    expect(v.clock).toEqual(s.clock);
    // the players' state is left untouched
    expect(s.chat).toHaveLength(1);
  });

  it('accepts legal moves in turn and rejects others', () => {
    const s = room();
    expect(applyMove(s, 'b', 'e7e5', 0, T0)).toEqual({ ok: false, error: 'turn' });
    expect(applyMove(s, 'w', 'e2e5', 0, T0)).toEqual({ ok: false, error: 'illegal' });
    expect(applyMove(s, 'w', 'e2e4', 1, T0)).toEqual({ ok: false, error: 'stale' });
    const r = applyMove(s, 'w', 'e2e4', 0, T0);
    expect(r.ok && r.state.sans).toEqual(['e4']);
  });

  it('starts the clock after both first moves and adds the increment', () => {
    let s = play(room(), ['e2e4', 'e7e5'], T0);
    expect(s.clock!.running).toBe(true);
    expect(s.clock!.w).toBe(60_000);
    s = play(s, ['g1f3'], T0 + 5000);
    expect(s.clock!.w).toBe(60_000 - 5000 + 2000);
    expect(timeLeft(s.clock!, 'b', T0 + 6000)).toBe(60_000 - 1000);
  });

  it('flags only when the time is really up', () => {
    const s = play(room({ base: 60, inc: 0 }), ['e2e4', 'e7e5'], T0);
    expect(checkFlag(s, T0 + 59_000)).toBe(s);
    const f = checkFlag(s, T0 + 60_001);
    expect(f.result).toBe('0-1');
    expect(f.reason).toBe('flag');
  });

  it('detects checkmate', () => {
    const s = play(room(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expect(s.result).toBe('0-1');
    expect(s.reason).toBe('checkmate');
  });

  it('detects threefold repetition', () => {
    const s = play(room(null), ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8']);
    expect(s.result).toBe('1/2-1/2');
    expect(s.reason).toBe('repetition');
  });

  it('handles draw offers, resignation, abort and rematch', () => {
    let s = play(room(), ['e2e4', 'e7e5']);
    const o = offerDraw(s, 'w', T0);
    expect(o.ok && o.state.drawOffer).toBe('w');
    s = (o as { ok: true; state: RoomState }).state;
    expect(declineDraw(s, 'b').ok).toBe(true);
    const a = offerDraw(s, 'b', T0);
    expect(a.ok && a.state.result).toBe('1/2-1/2');
    const end = (a as { ok: true; state: RoomState }).state;
    const r1 = requestRematch(end, 'guest', T0);
    expect(r1.ok && r1.state.rematch.guest).toBe(true);
    const r2 = requestRematch((r1 as { ok: true; state: RoomState }).state, 'host', T0);
    expect(r2.ok && r2.state.hostColor).toBe('b');
    expect(r2.ok && r2.state.moves).toEqual([]);
    expect(r2.ok && r2.state.game).toBe(2);

    const early = resign(room(), 'w', T0);
    expect(early.ok && early.state.reason).toBe('abort');
    const late = resign(play(room(), ['e2e4', 'e7e5']), 'b', T0);
    expect(late.ok && late.state.result).toBe('1-0');
  });

  it('writes a PGN with names and clocks', () => {
    const s = play(room(), ['e2e4', 'e7e5', 'g1f3'], T0);
    const pgn = roomPgn(s, 'Game with a friend', new Date(2026, 10, 13));
    expect(pgn).toContain('[White "Ana"]');
    expect(pgn).toContain('[Black "Bob"]');
    expect(pgn).toContain('[TimeControl "60+2"]');
    expect(pgn).toContain('1. e4 {[%clk 0:01:00]} e5');
    expect(pgn).toContain('2. Nf3');
  });

  it('writes the headers a database needs (Event, Site, Date, Round, players, Result, TimeControl)', () => {
    const s = resign(play(room(), ['e2e4', 'e7e5'], T0), 'b', T0 + 5000);
    if (!s.ok) throw new Error(s.error);
    const pgn = roomPgn(s.state, 'Game with a friend', new Date(2026, 11, 16), 'play.ruruchess.com');
    for (const tag of ['[Event "Game with a friend"]', '[Site "play.ruruchess.com"]', '[Date "2026.12.16"]', '[Round "1"]', '[White "Ana"]', '[Black "Bob"]', '[Result "1-0"]', '[TimeControl "60+2"]']) expect(pgn).toContain(tag);
    // untimed game: "-" as the PGN standard asks
    expect(roomPgn(room(null), 'x')).toContain('[TimeControl "-"]');
  });

  it('takeback: 1 ply when opponent has not replied, 2 plies when opponent already replied, preserving clock', () => {
    // Cannot request before making a move
    expect(offerTakeback(room(), 'w', T0)).toEqual({ ok: false, error: 'early' });
    let s = play(room(), ['e2e4'], T0);
    expect(offerTakeback(s, 'b', T0)).toEqual({ ok: false, error: 'early' });

    // 1-ply takeback: White played e4, Black hasn't replied yet, White requests -> Black accepts -> back to start
    const o1 = offerTakeback(s, 'w', T0 + 1000);
    expect(o1.ok && o1.state.takebackOffer).toBe('w');
    const a1 = offerTakeback((o1 as { ok: true; state: RoomState }).state, 'b', T0 + 2000);
    expect(a1.ok).toBe(true);
    if (a1.ok) {
      expect(a1.state.moves).toEqual([]);
      expect(a1.state.sans).toEqual([]);
      expect(a1.state.clk).toEqual([]);
      expect(a1.state.takebackOffer).toBeNull();
      expect(a1.state.clock?.running).toBe(false);
      expect(a1.state.clock?.side).toBe('w');
    }

    // 2-ply takeback: White played Nf3 (ply 3), Black already replied Nc6 (ply 4), White requests -> Black accepts -> rewinds 2 plies back to White's turn after 1.e4 e5
    s = play(room({ base: 60, inc: 0 }), ['e2e4', 'e7e5'], T0);
    s = play(s, ['g1f3'], T0 + 4000); // White spent 4s -> w=56_000, b=60_000, side=b, since=T0+4000
    s = play(s, ['b8c6'], T0 + 9000); // Black spent 5s -> w=56_000, b=55_000, side=w, since=T0+9000
    const o2 = offerTakeback(s, 'w', T0 + 11_000);
    expect(o2.ok && o2.state.takebackOffer).toBe('w');
    const a2 = offerTakeback((o2 as { ok: true; state: RoomState }).state, 'b', T0 + 12_000);
    expect(a2.ok).toBe(true);
    if (a2.ok) {
      expect(a2.state.sans).toEqual(['e4', 'e5']);
      expect(a2.state.moves).toEqual(['e2e4', 'e7e5']);
      expect(a2.state.clk.length).toBe(2);
      expect(a2.state.takebackOffer).toBeNull();
      expect(a2.state.drawOffer).toBeNull();
      // White had 56_000 at T0+9000, 3s elapsed until T0+12_000 -> 53_000 (no free time gifted)
      expect(a2.state.clock?.w).toBe(53_000);
      expect(a2.state.clock?.b).toBe(55_000);
      expect(a2.state.clock?.side).toBe('w');
      expect(a2.state.clock?.running).toBe(true);
    }
  });

  it('takeback: decline/cancel, clear on new move/game end, and preserve chat while resetting analysisId on rematch', () => {
    let s = play(room(), ['e2e4', 'e7e5'], T0);
    expect(declineTakeback(s, 'w')).toEqual({ ok: false, error: 'none' });

    // Cancel own offer
    const o1 = offerTakeback(s, 'b', T0);
    expect(o1.ok).toBe(true);
    const c1 = declineTakeback((o1 as { ok: true; state: RoomState }).state, 'b');
    expect(c1.ok && c1.state.takebackOffer).toBeNull();

    // Opponent declines
    const o2 = offerTakeback(s, 'b', T0);
    const d2 = declineTakeback((o2 as { ok: true; state: RoomState }).state, 'w');
    expect(d2.ok && d2.state.takebackOffer).toBeNull();

    // Cleared on new move
    const o3 = offerTakeback(s, 'b', T0);
    const mv = applyMove((o3 as { ok: true; state: RoomState }).state, 'w', 'g1f3', 2, T0 + 1000);
    expect(mv.ok && mv.state.takebackOffer).toBeNull();

    // Chat persists across rematch while analysisId and takebackOffer reset
    s = {
      ...(mv as { ok: true; state: RoomState }).state,
      chat: [{ by: 'host', name: 'Ana', text: 'gg!', at: T0 + 2000 }],
      analysisId: 'abcd2345',
      takebackOffer: 'w',
    };
    const res = resign(s, 'b', T0 + 3000);
    expect(res.ok && res.state.takebackOffer).toBeNull();
    expect(offerTakeback((res as { ok: true; state: RoomState }).state, 'w', T0 + 3000)).toEqual({ ok: false, error: 'over' });

    const r1 = requestRematch((res as { ok: true; state: RoomState }).state, 'host', T0 + 4000);
    const r2 = requestRematch((r1 as { ok: true; state: RoomState }).state, 'guest', T0 + 4000);
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.state.chat).toEqual([{ by: 'host', name: 'Ana', text: 'gg!', at: T0 + 2000 }]);
      expect(r2.state.analysisId).toBeNull();
      expect(r2.state.takebackOffer).toBeNull();
    }
  });
});

describe('retryDelay', () => {
  afterEach(() => vi.restoreAllMocks());
  it('1, 2, 4 ... δευτερόλεπτα ως το όριο, μετά τυχαίο 50% ως 100%', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect([0, 1, 2, 3, 4, 9].map((n) => retryDelay(n, 10_000))).toEqual([500, 1000, 2000, 4000, 5000, 5000]);
    expect(retryDelay(9, 30_000)).toBe(15_000);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    expect(retryDelay(0, 10_000)).toBe(750);
    expect(retryDelay(9, 30_000)).toBe(22_500);
  });
  it('πάντα μέσα στο εύρος, και όχι όλοι μαζί', () => {
    const all = Array.from({ length: 30 }, () => retryDelay(5, 30_000));
    expect(all.every((d) => d >= 15_000 && d <= 30_000)).toBe(true);
    expect(new Set(all.map((d) => Math.floor(d / 1000))).size).toBeGreaterThan(5);
  });
});

describe('κωδικός ματς (κάτω από το QR)', () => {
  it('το id σε δύο τετράδες, και πίσω όπως κι αν γραφτεί', () => {
    expect(roomCode('abcd2345')).toBe('abcd 2345');
    for (const typed of ['abcd 2345', 'ABCD2345', '  abcd-2345 ', 'Abcd  2345']) expect(parseRoomCode(typed)).toBe('abcd2345');
    for (let i = 0; i < 20; i++) {
      const id = randomId(8);
      expect(parseRoomCode(roomCode(id).toUpperCase())).toBe(id);
    }
  });
  it('ό,τι δεν μπορεί να είναι id: null', () => {
    for (const typed of ['', 'abcd 234', 'abcd 23456', 'abcd 2301', 'abcd/2345', 'αβγδ 2345']) expect(parseRoomCode(typed)).toBeNull();
  });
});
