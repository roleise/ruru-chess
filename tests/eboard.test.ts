import { afterEach, describe, expect, it, vi } from 'vitest';
import { Position, START_FEN } from '../src/core/chess.ts';
import { BoardSession, FrameReader, checksum, decodePlacement, detectOrientation, encodeCommand, ledCommand, legalPlacements, setupGuidance } from '../src/server/boards/chesslink.ts';
import { EBoardService, type BoardTransport } from '../src/server/boards/service.ts';
import { importedBoardFen } from '../src/core/physicalBoard.ts';

const startFrame = 'srnbqkbnrpppppppp................................PPPPPPPPRNBQKBNR73';
function frame(fen: string): string {
  const raw = fen.split(' ')[0].replace(/[1-8]/g, (s) => '.'.repeat(Number(s))).replaceAll('/', '');
  return 's' + raw + checksum('s' + raw);
}
function after(fen: string, uci: string): string {
  const pos = Position.fromFen(fen); pos.makeMove(pos.parseUci(uci)); return pos.fen();
}
const e4 = after(START_FEN, 'e2e4');
const e5 = after(e4, 'e7e5');
class FakeTransport implements BoardTransport {
  sent: Record<string, unknown>[] = [];
  receive: (m: any) => void = () => {};
  exited: (error: string) => void = () => {};
  closed = false;
  start(message: (m: any) => void, exit: (error: string) => void): void { this.receive = message; this.exited = exit; }
  send(m: Record<string, unknown>): void { this.sent.push(m); }
  close(): void { this.closed = true; }
  position(fen: string): void { this.receive({ type: 'data', hex: Buffer.from(frame(fen)).toString('hex') }); }
}
afterEach(() => vi.useRealTimers());

describe('ChessLink codec and synchronized game input', () => {
  it('matches the observed hardware frame and command parity; recovers fragmented/corrupt input', () => {
    expect(encodeCommand('V')).toEqual(Buffer.from([0xd6, 0xb5, 0xb6]));
    expect(frame(START_FEN)).toBe(startFrame);
    expect(decodePlacement(startFrame)).toBe(START_FEN.split(' ')[0]);
    expect(() => decodePlacement(startFrame.slice(0, -2) + '00')).toThrow();
    const reader = new FrameReader();
    expect(reader.feed(Buffer.from('junk' + startFrame.slice(0, 20)))).toEqual([]);
    expect(reader.feed(Buffer.from(startFrame.slice(20)))).toEqual([startFrame]);
    expect(reader.feed(Buffer.from(startFrame.slice(0, -2) + '00' + startFrame))).toEqual([startFrame]);
    expect(reader.feed(Buffer.from([...startFrame].map((s) => s.charCodeAt(0) | 128)))).toEqual([startFrame]);
  });
  it('recognizes castling, captures, en passant and underpromotion by final placement', () => {
    for (const [fen, uci] of [
      [START_FEN, 'e2e4'],
      ['4k3/8/8/8/8/8/8/4K2R w K - 0 1', 'e1g1'],
      ['7k/8/8/3pP3/8/8/8/7K w - d6 0 1', 'e5d6'],
      ['7k/P7/8/8/8/8/8/7K w - - 0 1', 'a7a8n'],
    ]) expect(legalPlacements(fen).get(after(fen, uci).split(' ')[0])).toBe(uci);
  });
  it('maps LEDs file-major in both orientations and gives one actionable correction', () => {
    const lit = (command: string) => (command.slice(3).match(/../g) ?? []).flatMap((n, i) => n === '0F' ? [i] : []);
    expect(lit(ledCommand(['a1'], false))).toEqual([7, 8, 16, 17]);
    expect(lit(ledCommand(['a1'], true))).toEqual([63, 64, 72, 73]);
    expect(lit(ledCommand(['c3', 'b1'], true))).toEqual([47, 48, 54, 55, 56, 57, 63, 64]);
    expect(setupGuidance(START_FEN, e4)).toEqual({ message: 'Move white pawn from e4 to e2', squares: ['e4', 'e2'] });
  });
  it('requires a matching baseline, consumes each move once, and prevents competing games', () => {
    const s = new BoardSession();
    s.arm('one', START_FEN, '1', true);
    expect(s.position(e4.split(' ')[0])).toBeNull();
    s.position(START_FEN.split(' ')[0]);
    expect(s.position(e4.split(' ')[0])).toEqual({ kind: 'move', uci: 'e2e4' });
    expect(s.position(e4.split(' ')[0])).toBeNull();
    expect(() => s.arm('two', START_FEN, '1', true)).toThrow('another game');
    s.arm('one', e4, '2', false);
    s.position(e4.split(' ')[0]);
    expect(s.position(e5.split(' ')[0])).toBeNull(); // Physical bot response is not human input.
    s.arm('one', e5, '3', true, START_FEN);
    s.position(e5.split(' ')[0]);
    expect(s.position(START_FEN.split(' ')[0])).toEqual({ kind: 'takeback' });
    s.release('two'); expect(s.owner).toBe('one');
    s.release('one'); expect(s.owner).toBe('');
  });
});

describe('Shared e-board service', () => {
  it.each([false, true])('confirms only the final pawn square in a Bluetooth bot game (rotated=%s)', (rotated) => {
    vi.useFakeTimers();
    const t = new FakeTransport(), events: unknown[] = [];
    const board = new EBoardService((type, data) => { if (type === 'eboardInput') events.push(data); }, () => t);
    const base = after(after(START_FEN, 'd2d4'), 'd7d5');
    const c3 = after(base, 'c2c3'), c4 = after(base, 'c2c4');
    const physical = (fen: string) => {
      const raw = frame(fen).slice(1, 65);
      const scan = rotated ? raw.split('').reverse().join('') : raw;
      t.receive({ type: 'data', hex: Buffer.from('s' + scan + checksum('s' + scan)).toString('hex') });
    };
    board.connect('bluetooth', '');
    t.receive({ type: 'connected', name: 'MILLENNIUM CHESS' });
    physical(base);
    const arm = { owner: 'game', fen: base, revision: '1', playing: true, canMove: true };
    board.arm(arm);
    physical(c3); physical(c3);
    vi.advanceTimersByTime(200);
    physical(c4);
    vi.advanceTimersByTime(400);
    board.arm(arm);
    expect(events).toEqual([]);
    physical(c4);
    physical(base); board.arm(arm); physical(c4);
    vi.advanceTimersByTime(500);
    physical(c4);
    expect(events).toEqual([{ kind: 'move', uci: 'c2c4', owner: 'game', revision: '1', baseFen: base }]);
    board.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('cancels a provisional input when the position, the active game or the connection changes', () => {
    vi.useFakeTimers();
    const t = new FakeTransport(), events: unknown[] = [];
    const board = new EBoardService((type, data) => { if (type === 'eboardInput') events.push(data); }, () => t);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'MILLENNIUM CHESS' });
    const arm = { owner: 'game', fen: START_FEN, revision: '1', playing: true, canMove: true };
    t.position(START_FEN); board.arm(arm);
    t.position(e4); t.position(START_FEN);
    vi.advanceTimersByTime(400); t.position(e4);
    board.release('game'); board.arm({ ...arm, owner: 'next' });
    vi.advanceTimersByTime(400); t.position(e4);
    expect(events).toEqual([]);
    t.position(START_FEN); t.position(e4);
    board.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('waits for a confirmed black reply after a white bot move and ignores an old bot frame', () => {
    vi.useFakeTimers();
    const t = new FakeTransport(), events: unknown[] = [];
    const board = new EBoardService((type, data) => { if (type === 'eboardInput') events.push(data); }, () => t);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'MILLENNIUM CHESS' });
    t.position(START_FEN);
    const game = { owner: 'game', playing: true };
    board.arm({ ...game, fen: START_FEN, revision: '1', canMove: false });
    board.arm({ ...game, fen: e4, revision: '2', canMove: true, takebackFens: [START_FEN], botMove: { fen: START_FEN, uci: 'e2e4' } });
    t.position(e4); t.position(START_FEN);
    vi.advanceTimersByTime(1100);
    t.position(START_FEN); t.position(e4);
    t.position(e5);
    vi.advanceTimersByTime(400);
    expect(events).toEqual([]);
    t.position(e5);
    expect(events).toEqual([{ kind: 'move', uci: 'e7e5', owner: 'game', revision: '2', baseFen: e4 }]);
    board.disconnect();
  });
  it.each([false, true])('accepts a single reply across a missing bot frame (reply before arm: %s)', (early) => {
    const t = new FakeTransport(), events: unknown[] = [];
    const board = new EBoardService((type, data) => { if (type === 'eboardInput') events.push(data); }, () => t);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'ChessLink' }); t.position(e4);
    const prior = { owner: 'game', fen: e4, revision: '1', canMove: false };
    const arm = { owner: 'game', fen: e5, revision: '2', canMove: true, botMove: { fen: e4, uci: 'e7e5' } };
    board.arm(prior);
    const nf3 = after(e5, 'g1f3');
    if (early) t.position(nf3);
    board.arm(arm);
    board.arm(prior); // Delayed heartbeat.
    t.position(nf3); t.position(nf3);
    expect(events).toEqual([{ kind: 'move', uci: 'g1f3', owner: 'game', revision: '2', baseFen: e5 }]);
    board.disconnect();
  });
  it('requires a verified bot base and a complete legal reply, without inferring a takeback', () => {
    const t = new FakeTransport(), events: unknown[] = [];
    const board = new EBoardService((type, data) => { if (type === 'eboardInput') events.push(data); }, () => t);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'ChessLink' }); t.position(e4);
    const arm = { owner: 'game', fen: e5, revision: '2', canMove: true, takebackFens: [e4, START_FEN], botMove: { fen: e4, uci: 'e7e5' } };
    const nf3 = after(e5, 'g1f3');
    board.arm(arm); t.position(nf3);
    expect(events).toEqual([]); // No previous confirmed position.
    board.release('game'); t.position(e4);
    board.arm({ owner: 'game', fen: e4, revision: '1', canMove: false });
    board.arm(arm);
    t.position(e4); t.position(START_FEN); t.position(after(e4, 'c7c5'));
    t.position(after(nf3, 'b8c6'));
    expect(events).toEqual([]);
    t.position(nf3);
    expect(events).toHaveLength(1);
    board.disconnect();
  });
  it('accepts a black response after the first white bot move without the intermediate frame', () => {
    const t = new FakeTransport(), events: unknown[] = [];
    const board = new EBoardService((type, data) => { if (type === 'eboardInput') events.push(data); }, () => t);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'ChessLink' }); t.position(START_FEN);
    board.arm({ owner: 'game', fen: START_FEN, revision: '1', canMove: false });
    board.arm({ owner: 'game', fen: e4, revision: '2', canMove: true, botMove: { fen: START_FEN, uci: 'e2e4' } });
    t.position(e5);
    expect(events).toEqual([{ kind: 'move', uci: 'e7e5', owner: 'game', revision: '2', baseFen: e4 }]);
    board.disconnect();
  });
  it('detects near-start reversed orientation and guides a misplaced piece home before play', () => {
    vi.useFakeTimers();
    const t = new FakeTransport(), board = new EBoardService(() => {}, () => t);
    const misplaced = after(START_FEN, 'b1c3');
    const raw = frame(misplaced).slice(1, 65).split('').reverse().join('');
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'Test' });
    t.receive({ type: 'data', hex: Buffer.from('s' + raw + checksum('s' + raw)).toString('hex') });
    expect(board.state.rotated).toBe(true); expect(board.state.orientationKnown).toBe(true);
    board.arm({ owner: 'lobby', fen: START_FEN, revision: '1', canMove: false });
    vi.advanceTimersByTime(500);
    expect(board.state.guidance).toContain('c3 to b1');
    expect(t.sent.at(-1)?.hex).toBe(encodeCommand(ledCommand(['c3', 'b1'], true)).toString('hex'));
    board.reverse(); expect(board.state.orientationMode).toBe('manual');
    board.reverse(true); expect(board.state.rotated).toBe(true); expect(board.state.orientationMode).toBe('automatic');
    expect(detectOrientation('8/8/8/8/8/8/8/8', '8/8/8/8/8/8/8/8')).toBeNull();
    board.disconnect();
  });
  it('reads a fresh valid placement, preserves turn/counters, cleans rights and never emits an input move', async () => {
    vi.useFakeTimers();
    const t = new FakeTransport(), events: string[] = [];
    const board = new EBoardService((type) => events.push(type), () => t);
    const source = 'r3k2r/8/8/8/4P3/8/8/R3K2R b KQkq e3 17 42';
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'Test' }); t.position(source);
    board.arm({ owner: 'analysis', fen: source, revision: '1', canMove: true });
    const reading = board.importPosition({ owner: 'analysis', fen: source });
    t.position('4k3/8/8/8/8/8/8/4K3 b - - 0 1');
    expect(await reading).toEqual({ fen: '4k3/8/8/8/8/8/8/4K3 b - - 17 42' });
    expect(board.session.fen).toBe(source); // Import does not mutate the current game.
    expect(events).not.toContain('eboardInput');
    const stale = board.importPosition({ owner: 'analysis', fen: source });
    board.arm({ owner: 'analysis', fen: source, revision: '2', canMove: true });
    t.position(source); await expect(stale).rejects.toThrow('context changed');
    const aborted = board.importPosition({ owner: 'analysis', fen: source });
    board.disconnect(); await expect(aborted).rejects.toThrow('disconnected');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('blocks imports/moves during full analysis and reports invalid, competing and timed-out reads', async () => {
    vi.useFakeTimers();
    let allowed = true;
    const t = new FakeTransport(), events: string[] = [];
    const board = new EBoardService((type) => events.push(type), () => t, () => allowed);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'Test' }); t.position(START_FEN);
    board.arm({ owner: 'game', fen: START_FEN, revision: '1', canMove: true });
    allowed = false;
    await expect(board.importPosition({ owner: 'game', fen: START_FEN })).rejects.toThrow('blocked');
    t.position(e4); expect(events).not.toContain('eboardInput'); allowed = true;
    const invalid = board.importPosition({ owner: 'game', fen: START_FEN });
    await expect(board.importPosition({ owner: 'game', fen: START_FEN })).rejects.toThrow('already running');
    t.position('8/8/8/8/8/8/8/8 w - - 0 1'); await expect(invalid).rejects.toThrow('exactly one king');
    const timeout = expect(board.importPosition({ owner: 'game', fen: START_FEN })).rejects.toThrow('Timed out');
    vi.advanceTimersByTime(4000); await timeout;
    board.disconnect();
  });
  it('supports multi-ply takebacks and keeps nearest repeated-position distance', () => {
    const s = new BoardSession(), nf3 = after(e5, 'g1f3');
    s.arm('game', nf3, '1', true, '', [e5, e4, START_FEN, START_FEN]);
    s.position(nf3.split(' ')[0]);
    expect(s.position(START_FEN.split(' ')[0])).toEqual({ kind: 'takeback', steps: 3 });
  });
  it('validates imported setups and retains only possible castling rights', () => {
    expect(importedBoardFen(START_FEN, '4k3/8/8/8/8/8/8/R3K2R').split(' ')[2]).toBe('KQ');
    expect(importedBoardFen(START_FEN, '4k3/8/8/8/8/8/8/4K3', 'black').split(' ')[1]).toBe('b');
    expect(() => importedBoardFen(START_FEN, '4k3/8/8/8/8/8/4R3/4K3')).toThrow('not to move');
    expect(() => importedBoardFen(START_FEN, '4k3/8/8/8/8/8/8/P3K3')).toThrow('pawn');
    expect(() => importedBoardFen(START_FEN, '4k3/8/8/8/8/8/8/4KK2')).toThrow('exactly one');
  });
  it('collects redacted diagnostics and scans without connecting', async () => {
    vi.useFakeTimers();
    const t = new FakeTransport(), board = new EBoardService(() => {}, () => t);
    const scan = board.scanBluetooth(); t.receive({ type: 'scan', count: 2 });
    expect((await scan).bluetoothScan).toEqual({ performed: true, matchingDevices: 2 });
    expect(t.sent.map((m) => m.op)).toEqual(['scan']);
    t.receive({ type: 'ports', ports: ['/dev/cu.usbserial-PRIVATE'], ftdiCandidates: 1 });
    expect(JSON.stringify(board.diagnostics())).not.toContain('PRIVATE');
    const cancelled = board.scanBluetooth(); board.disconnect(); await expect(cancelled).rejects.toThrow('cancelled');
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([false, true])('keeps both bot-move fields lit through lifting/capture until complete (rotated=%s)', (rotated) => {
    vi.useFakeTimers();
    const t = new FakeTransport(), board = new EBoardService(() => {}, () => t);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'Test' }); t.position(e4);
    board.arm({ owner: 'game', fen: e4, revision: '1', canMove: false });
    if (rotated) board.reverse();
    const arm = { owner: 'game', fen: e5, revision: '2', canMove: true, botMove: { fen: e4, uci: 'e7e5' } };
    board.arm(arm);
    const ledHex = encodeCommand(ledCommand(['e7', 'e5'], rotated)).toString('hex');
    const ledWrites = () => t.sent.filter((m) => m.op === 'write' && m.hex === ledHex).length;
    expect(ledWrites()).toBe(1); // Immediately, without waiting for setup guidance.
    const physical = (fen: string) => {
      const raw = frame(fen).slice(1, 65);
      const scan = rotated ? raw.split('').reverse().join('') : raw;
      t.receive({ type: 'data', hex: Buffer.from('s' + scan + checksum('s' + scan)).toString('hex') });
    };
    physical(e4.replace('pppppppp', 'pppp1ppp'));
    vi.advanceTimersByTime(600);
    expect(board.state.guidance).toBe('Bot move: e7 → e5');
    expect(t.sent.filter((m) => m.op === 'write').at(-1)?.hex).toBe(ledHex);
    board.arm(arm); expect(ledWrites()).toBe(1); // Heartbeat does not flicker or replace LEDs.
    physical(e5);
    expect(t.sent.at(-1)?.hex).toBe(encodeCommand('X').toString('hex'));
    board.arm(arm); physical(e4.replace('pppppppp', 'pppp1ppp'));
    vi.advanceTimersByTime(600);
    expect(ledWrites()).toBe(1); // Acknowledged bot moves never reappear on a later lift.
    expect(() => board.arm({ ...arm, botMove: { fen: e4, uci: 'e7e6' } })).toThrow('does not match');
    board.disconnect();
  });
  it('shows both endpoints for a capturing bot move', () => {
    vi.useFakeTimers();
    const t = new FakeTransport(), board = new EBoardService(() => {}, () => t);
    const before = '7k/8/8/8/3p4/4P3/8/7K b - - 0 1', target = after(before, 'd4e3');
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'Test' }); t.position(before);
    board.arm({ owner: 'game', fen: target, revision: '1', canMove: true, botMove: { fen: before, uci: 'd4e3' } });
    expect(t.sent.at(-1)?.hex).toBe(encodeCommand(ledCommand(['d4', 'e3'], false)).toString('hex'));
    board.disconnect();
  });
  it('handshakes, attaches one game, tags input with its context and closes cleanly', () => {
    vi.useFakeTimers();
    const t = new FakeTransport(), events: Array<{ type: string; data: any }> = [];
    const board = new EBoardService((type, data) => events.push({ type, data }), () => t);
    board.ports(); t.receive({ type: 'ports', ports: ['/dev/cu.usbserial-test'] });
    board.connect('usb', '/dev/cu.usbserial-test');
    expect(board.state.phase).toBe('connecting');
    t.receive({ type: 'connected', name: 'Test board' }); t.position(START_FEN);
    expect(board.state.phase).toBe('connected');
    board.arm({ owner: 'game:1', fen: START_FEN, revision: '1', canMove: true });
    t.position(e4); t.position(e4);
    expect(events.filter((e) => e.type === 'eboardInput').map((e) => e.data)).toEqual([
      { kind: 'move', uci: 'e2e4', owner: 'game:1', baseFen: START_FEN, revision: '1' },
    ]);
    expect(() => board.arm({ owner: 'game:2', fen: START_FEN, revision: '1', canMove: true })).toThrow('another game');
    board.release('other'); expect(board.state.owner).toBe('game:1');
    board.disconnect(); expect(t.closed).toBe(true); expect(board.state.owner).toBe('');
    t.position(START_FEN); expect(board.state.phase).toBe('disconnected');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('detects reversed boards, delays guidance and clears stale game ownership', () => {
    vi.useFakeTimers();
    const t = new FakeTransport(); const board = new EBoardService(() => {}, () => t);
    board.connect('bluetooth', ''); t.receive({ type: 'connected', name: 'Bluetooth test' }); t.position(START_FEN);
    board.arm({ owner: 'game', fen: START_FEN, revision: '1', canMove: true });
    const raw = frame(START_FEN).slice(1, 65).split('').reverse().join('');
    t.receive({ type: 'data', hex: Buffer.from('s' + raw + checksum('s' + raw)).toString('hex') });
    expect(board.state.rotated).toBe(true);
    t.position(e4); // This is intentionally the wrong orientation now.
    vi.advanceTimersByTime(500);
    expect(board.state.guidance).toBeTruthy();
    vi.advanceTimersByTime(7500);
    expect(board.state.owner).toBe('');
    board.disconnect(); expect(vi.getTimerCount()).toBe(0);
  });
  it('supports cancelling discovery and rejects a device without a valid handshake', () => {
    vi.useFakeTimers();
    const t = new FakeTransport(); const board = new EBoardService(() => {}, () => t);
    expect(() => board.connect('usb', '/dev/unknown')).toThrow('available USB');
    board.connect('bluetooth', ''); board.disconnect();
    expect(board.state.phase).toBe('disconnected'); expect(t.closed).toBe(true);
    board.connect('bluetooth', ''); vi.advanceTimersByTime(35000);
    expect(board.state.error).toContain('No valid ChessLink'); expect(board.state.phase).toBe('disconnected');
    expect(vi.getTimerCount()).toBe(0);
  });
});
