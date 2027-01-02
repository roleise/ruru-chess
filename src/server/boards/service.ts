import fs from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import type { EBoardMoveHint, EBoardState } from '../../core/eboard.ts';
import { Position, squareName } from '../../core/chess.ts';
import { importedBoardFen } from '../../core/physicalBoard.ts';
import { BoardSession, detectOrientation, placementMismatches, placementOf, setupGuidance } from './boardstate.ts';
import { boardDriver, rotatePlacement, type BoardDriver, type BoardKind } from './driver.ts';
import type { Router } from '../http.ts';
import { HttpError } from '../library.ts';

export interface BoardTransport {
  start(message: (m: any) => void, exit: (error: string) => void): void;
  send(message: Record<string, unknown>): void;
  close(): void;
}
const helper = fileURLToPath(new URL('./chesslink-macos', import.meta.url));
class NativeTransport implements BoardTransport {
  private child: ChildProcessWithoutNullStreams | null = null;
  start(message: (m: any) => void, exit: (error: string) => void): void {
    const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    let stderr = '';
    child.stderr.on('data', (b: Buffer) => { stderr = (stderr + b.toString()).slice(-2000); });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => { try { if (line.length < 8192) message(JSON.parse(line)); } catch { /* Ignore non-protocol diagnostics. */ } });
    child.on('error', (e) => exit(e.message));
    child.on('exit', () => { lines.close(); exit(stderr || 'Board transport stopped'); });
    child.stdin.on('error', () => {});
  }
  send(message: Record<string, unknown>): void {
    if (this.child?.stdin.writable) this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  close(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    if (child.stdin.writable) child.stdin.end(JSON.stringify({ op: 'quit' }) + '\n');
    const timer = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 2500);
    timer.unref(); child.once('exit', () => clearTimeout(timer));
  }
}

export class EBoardService {
  readonly session = new BoardSession();
  private transport: BoardTransport | null = null;
  private driver:BoardDriver = boardDriver('chesslink');
  private poll: ReturnType<typeof setInterval> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private guidanceKey = '';
  private handshake: ReturnType<typeof setTimeout> | null = null;
  private lastLed = '';
  private manual = false;
  private raw = '';
  private lastPublished = '';
  private lastArm = 0;
  private botMoveKey = '';
  private botMoveFields: string[] | null = null;
  private confirmMoves = false;
  private candidate: { placement: string; timer: ReturnType<typeof setTimeout>; requested: boolean } | null = null;
  private reading: { resolve: (placement: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private canImport: () => boolean;
  private scanWait: { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private scanResult: { performed: boolean; matchingDevices: number; boardType?:BoardKind } = { performed: false, matchingDevices: 0 };
  private scanBoard:BoardKind='chesslink';
  private ftdiCandidates = 0;
  private orientationRevision = 0;
  private portRead: { resolve: (state: EBoardState) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; promise: Promise<EBoardState> } | null = null;
  state: EBoardState;
  constructor(privateEmit: (type: string, data: unknown) => void, factory?: () => BoardTransport, canImport: () => boolean = () => true) {
    this.emit = privateEmit;
    this.factory = factory ?? (() => new NativeTransport());
    this.canImport = canImport;
    this.state = { available: Boolean(factory) || (process.platform === 'darwin' && fs.existsSync(helper)), boardType:'chesslink', phase: 'disconnected', transport: null,
      name: '', ports: [], error: '', placement: '', rotated: false, owner: '', guidance: '' };
  }
  private emit: (type: string, data: unknown) => void;
  private factory: () => BoardTransport;
  private publish(): void {
    this.state.owner = this.session.owner;
    const json = JSON.stringify(this.state);
    if (json !== this.lastPublished) { this.lastPublished = json; this.emit('eboard', { ...this.state }); }
  }
  private ensureTransport(): BoardTransport {
    if (!this.state.available) throw new HttpError(503, 'Native ChessLink support is unavailable in this build. Use the macOS build with the board helper.');
    if (!this.transport) {
      const t = this.factory(); this.transport = t;
      t.start((m) => { if (this.transport === t) this.message(m); }, (error) => {
        if (this.transport !== t) return;
        this.transport = null; this.disconnected(error);
      });
    }
    return this.transport;
  }
  ports(): Promise<EBoardState> {
    if (this.portRead) return this.portRead.promise;
    const transport = this.ensureTransport();
    let resolve!: (state: EBoardState) => void, reject!: (error: Error) => void;
    const promise = new Promise<EBoardState>((done, fail) => { resolve = done; reject = fail; });
    this.portRead = { promise, resolve, reject, timer: setTimeout(() => { this.portRead = null; reject(new Error('USB enumeration timed out')); }, 3000) };
    transport.send({ op: 'ports' });
    return promise;
  }
  connect(kind: unknown, port: unknown, board:unknown='chesslink'): EBoardState {
    if (this.scanWait) throw new HttpError(409, 'Wait for the diagnostic Bluetooth scan or cancel it');
    if (kind !== 'usb' && kind !== 'bluetooth') throw new HttpError(400, 'Choose USB or Bluetooth');
    if(board!=='chesslink'&&board!=='chessnut-air')throw new HttpError(400,'Choose a supported board');
    if(board==='chessnut-air'&&kind!=='bluetooth')throw new HttpError(400,'Chessnut Air currently requires Bluetooth LE');
    if (this.state.phase !== 'disconnected') throw new HttpError(409, 'Disconnect the current board first');
    if (kind === 'usb' && (typeof port !== 'string' || !this.state.ports.includes(port))) throw new HttpError(400, 'Select an available USB port');
    const transport = this.ensureTransport();
    this.driver=boardDriver(board as BoardKind); this.manual = false; this.raw = ''; this.lastLed = '';
    this.state = { ...this.state, boardType:board as BoardKind, phase: 'connecting', transport: kind, name: '', placement: '', error: '', guidance: '', rotated: false, orientationKnown: false, orientationMode: 'automatic', firmware: '' };
    this.publish();
    this.handshake = setTimeout(() => this.disconnect(`No valid ${board==='chesslink'?'ChessLink':'Chessnut Air'} position received. Check the board, connection and Bluetooth permission.`), kind === 'usb' ? 6000 : 35000);
    transport.send({ op: 'connect', transport: kind, port, board });
    return this.state;
  }
  disconnect(error = ''): EBoardState {
    if (this.state.phase === 'connected') this.write('X');
    const t = this.transport; this.transport = null; t?.close();
    this.disconnected(error);
    return this.state;
  }
  private disconnected(error: string): void {
    this.cancelCandidate();
    this.confirmMoves = false;
    if (this.portRead) { clearTimeout(this.portRead.timer); this.portRead.reject(new Error('USB enumeration cancelled')); this.portRead = null; }
    if (this.scanWait) { clearTimeout(this.scanWait.timer); this.scanWait.reject(new Error('Bluetooth scan cancelled')); this.scanWait = null; }
    if (this.reading) { clearTimeout(this.reading.timer); this.reading.reject(new Error('Board disconnected while reading position')); this.reading = null; }
    this.cancelGuidance();
    if (this.handshake) clearTimeout(this.handshake);
    if (this.poll) clearInterval(this.poll);
    this.timer = null; this.handshake = null; this.poll = null;
    this.session.release(this.session.owner);
    this.botMoveKey = ''; this.botMoveFields = null;
    this.state = { ...this.state, phase: 'disconnected', transport: null, name: '', placement: '', guidance: '', error };
    this.publish();
  }
  arm(body: { owner: string; fen: string; revision: string; canMove: boolean; takebackFen?: string; takebackFens?: string[]; botMove?: EBoardMoveHint; playing?: boolean }): EBoardState {
    if (this.state.phase !== 'connected') throw new HttpError(409, 'Connect a board first');
    if (!/^[\w:-]{1,160}$/.test(body.owner ?? '') || typeof body.revision !== 'string' || body.revision.length > 200) throw new HttpError(400, 'Invalid game identity');
    // A previous heartbeat can arrive after the next position was armed.
    if (body.owner === this.session.owner && /^\d+$/.test(body.revision) && /^\d+$/.test(this.session.revision) &&
        Number(body.revision) < Number(this.session.revision)) return this.state;
    const confirmMoves = body.playing === true && this.driver.kind === 'chesslink' && this.state.transport === 'bluetooth';
    if (this.session.owner !== body.owner || this.session.fen !== body.fen || this.session.revision !== body.revision ||
        this.session.canMove !== body.canMove || this.confirmMoves !== confirmMoves) this.cancelCandidate();
    let fields: string[] | null = null;
    try {
      if (body.botMove) {
        const pos = Position.fromFen(body.botMove.fen);
        const move = pos.parseUci(body.botMove.uci);
        if (!move) throw new Error('Invalid bot move for LED guidance');
        fields = [squareName(move & 127), squareName((move >>> 7) & 127)];
        pos.makeMove(move);
        if (pos.fen() !== body.fen) throw new Error('Bot move does not match the current game position');
      }
      const permitted = this.canImport();
      this.session.arm(body.owner, body.fen, body.revision, body.canMove === true && permitted,
        permitted ? body.takebackFen ?? '' : '', permitted ? body.takebackFens ?? [] : [], permitted ? body.botMove?.fen : '');
    }
    catch (e) { throw new HttpError(409, (e as Error).message); }
    this.confirmMoves = confirmMoves;
    const key = body.botMove ? JSON.stringify([body.owner, body.botMove]) : '';
    if (key !== this.botMoveKey) { this.botMoveKey = key; this.botMoveFields = fields; }
    this.lastArm = Date.now();
    // The confirmation and the user's reply may already be buffered before
    // the UI sends the new arm request. Only a verified bot transition may
    // consume a non-matching cached placement.
    if (!this.reading && this.state.placement === placementOf(body.fen)) this.session.position(this.state.placement);
    else if (!this.reading && body.botMove && !this.session.synchronized && this.state.placement && this.canImport())
      this.acceptInput(false);
    this.publish();
    if (!this.reading) { this.write('S'); this.guide(); }
    return this.state;
  }
  release(owner: string): EBoardState {
    if (owner !== this.session.owner) return this.state;
    this.cancelCandidate();
    this.confirmMoves = false;
    if (this.reading) { clearTimeout(this.reading.timer); this.reading.reject(new Error('Board context released while reading position')); this.reading = null; }
    this.cancelGuidance();
    this.session.release(owner); this.clearLeds(); this.state.guidance = ''; this.publish();
    this.botMoveKey = ''; this.botMoveFields = null;
    return this.state;
  }
  reverse(automatic = false): EBoardState {
    this.cancelCandidate();
    this.orientationRevision++;
    this.clearLeds();
    this.manual = !automatic;
    this.state.orientationMode = automatic ? 'automatic' : 'manual';
    if (!automatic) { this.state.rotated = !this.state.rotated; this.state.orientationKnown = true; }
    this.session.invalidate(); this.lastLed = '';
    if (this.raw) this.position(this.raw, false);
    this.publish(); return this.state;
  }
  synchronize(owner: string): EBoardState {
    if (this.session.owner !== owner || !this.session.fen) throw new HttpError(409, 'Select the active board before synchronizing');
    this.cancelCandidate();
    this.botMoveFields = null;
    this.session.invalidate(); this.write('S'); this.guide(); return this.state;
  }
  async importPosition(body: { owner: string; fen: string; side?: 'current' | 'white' | 'black' }): Promise<{ fen: string }> {
    if (this.state.phase !== 'connected') throw new HttpError(409, 'Connect a board first');
    if (!this.canImport()) throw new HttpError(409, 'Position import is blocked during game or bulk analysis');
    if (this.reading) throw new HttpError(409, 'Another position read is already running');
    if (body.owner !== this.session.owner || body.fen !== this.session.fen) throw new HttpError(409, 'The active board context changed');
    if (body.side && !['current', 'white', 'black'].includes(body.side)) throw new HttpError(400, 'Invalid side to move');
    const { owner, fen, revision } = this.session;
    const orientationRevision = this.orientationRevision;
    this.cancelCandidate();
    this.cancelGuidance(); this.clearLeds();
    const placement = await new Promise<string>((resolve, reject) => {
      this.reading = { resolve, reject, timer: setTimeout(() => { this.reading = null; reject(new Error('Timed out reading the physical board')); }, 4000) };
      this.write('S');
    });
    if (!this.canImport() || owner !== this.session.owner || fen !== this.session.fen || revision !== this.session.revision || orientationRevision !== this.orientationRevision) throw new HttpError(409, 'The game context changed while reading the physical board');
    try { return { fen: importedBoardFen(body.fen, placement, body.side) }; }
    catch (e) { throw new HttpError(422, (e as Error).message); }
  }
  diagnostics(): Record<string, unknown> {
    return { schema: 1, generatedAt: new Date().toISOString(), verification: 'none',
      system: { platform: process.platform, architecture: process.arch, node: process.version },
      nativeHelper: this.state.available, usbPorts: this.state.ports.length, ftdiCandidates: this.ftdiCandidates, phase: this.state.phase,
      bluetoothScan: { ...this.scanResult },
      boardType:this.state.boardType, transport: this.state.transport, firmware: this.state.firmware ?? '',
      orientation: { rotated: this.state.rotated, mode: this.manual ? 'manual' : 'automatic', known: this.state.orientationKnown ?? false },
      privacy: 'No device addresses, serial numbers, user paths or game positions included. No connection or write performed by this report.' };
  }
  async scanBluetooth(board:unknown='chesslink'): Promise<Record<string, unknown>> {
    if(board!=='chesslink'&&board!=='chessnut-air')throw new HttpError(400,'Choose a supported board');
    if (this.state.phase !== 'disconnected' || this.scanWait) throw new HttpError(409, 'Disconnect the board before scanning');
    const transport = this.ensureTransport();
    this.scanBoard=board;
    await new Promise<void>((resolve, reject) => {
      this.scanWait = { resolve, reject, timer: setTimeout(() => {
        this.scanWait = null; this.disconnect(); reject(new Error('Bluetooth diagnostic scan timed out'));
      }, 15000) };
      transport.send({ op: 'scan',board });
    });
    return this.diagnostics();
  }
  private writeBytes(bytes:Uint8Array|null):void { if(bytes)this.transport?.send({op:'write',hex:Buffer.from(bytes).toString('hex')}); }
  private cancelGuidance():void { if(this.timer)clearTimeout(this.timer);this.timer=null;this.guidanceKey=''; }
  private write(command: 'S'|'X'): void { this.writeBytes(command==='S'?this.driver.request():this.driver.clear()); }
  private clearLeds(): void { if (this.lastLed) this.write('X'); this.lastLed = ''; }
  private message(m: any): void {
    if (m.type === 'scan' && this.scanWait) {
      const pending = this.scanWait; this.scanWait = null; clearTimeout(pending.timer);
      if (m.error) pending.reject(new Error(String(m.error)));
      else { this.scanResult = { performed: true, matchingDevices: Number(m.count) || 0,...(this.scanBoard==='chessnut-air'?{boardType:this.scanBoard}:{}) }; pending.resolve(); }
    }
    else if (m.type === 'ports' && Array.isArray(m.ports)) {
      this.ftdiCandidates = Number(m.ftdiCandidates) || 0; this.state.ports = m.ports.filter((p: unknown) => typeof p === 'string'); this.publish();
      if (this.portRead) { const pending = this.portRead; this.portRead = null; clearTimeout(pending.timer); pending.resolve(this.state); }
    }
    else if (m.type === 'error') { this.state.error = String(m.message); this.publish(); }
    else if (m.type === 'disconnected' && this.state.phase !== 'disconnected') this.disconnect(this.state.error);
    else if (m.type === 'connected') {
      this.state.name = String(m.name); for(const command of this.driver.connected())this.writeBytes(command);
      if (!this.poll) this.poll = setInterval(() => {
        if (this.session.owner && Date.now() - this.lastArm > 7000) this.release(this.session.owner);
        this.write('S');
      }, 1000);
    } else if (m.type === 'data' && typeof m.hex === 'string' && /^[0-9a-f]*$/i.test(m.hex)) {
      try {
      for (const event of this.driver.feed(Buffer.from(m.hex, 'hex'))) {
        if (event.type === 'firmware') { this.state.firmware = event.version; this.publish(); }
        if (event.type === 'placement') {
          try {
            if (this.handshake) clearTimeout(this.handshake); this.handshake = null;
            this.state.phase = 'connected'; this.state.error = '';
            this.position(event.placement, true);
          } catch (e) { this.state.error = (e as Error).message; this.publish(); }
        }
      }
      } catch(e) { this.state.error=(e as Error).message;this.publish(); }
    }
  }
  private position(frame: string, input: boolean): void {
    this.raw = frame;
    const normal = frame, reversed = rotatePlacement(frame);
    if (!this.manual) {
      const detected = detectOrientation(normal, reversed, this.session.fen || undefined, this.session.knownPlacements());
      if (detected !== null) { this.state.rotated = detected; this.state.orientationKnown = true; }
      this.state.orientationMode = 'automatic';
    }
    this.state.placement = this.state.rotated ? reversed : normal;
    if (input && this.reading) {
      const pending = this.reading; this.reading = null;
      clearTimeout(pending.timer); pending.resolve(this.state.placement);
      this.publish(); return;
    }
    if (input && this.canImport()) this.acceptInput(true);
    else this.cancelCandidate();
    this.publish(); this.guide();
  }
  private cancelCandidate(): void {
    if (this.candidate) clearTimeout(this.candidate.timer);
    this.candidate = null;
  }
  private acceptInput(fresh: boolean): void {
    if (this.confirmMoves) {
      const placement = this.state.placement;
      if (this.candidate?.placement !== placement) this.cancelCandidate();
      if (!this.candidate) {
        const proposed = this.session.position(placement, false);
        if (!proposed) return;
        // A sliding pawn can briefly register on the intervening square.
        // A heartbeat or a repeated packet from the same burst is not confirmation.
        const timer = setTimeout(() => {
          if (!this.candidate) return;
          this.candidate.requested = true;
          this.write('S');
        }, proposed.kind === 'takeback' ? 1000 : 350);
        this.candidate = { placement, timer, requested: false };
        return;
      }
      if (!fresh || !this.candidate.requested) return;
      this.cancelCandidate();
    }
    const result = this.session.position(this.state.placement);
    if (!result) return;
    this.botMoveFields = null;
    this.clearLeds(); this.state.guidance = 'Move received';
    this.emit('eboardInput', { ...result, owner: this.session.owner, baseFen: this.session.fen, revision: this.session.revision });
  }
  private guide(): void {
    if (this.reading || !this.session.fen || !this.state.placement) { this.cancelGuidance();return; }
    if (this.state.placement === placementOf(this.session.fen)) {
      this.cancelGuidance();
      this.botMoveFields = null;
      this.clearLeds(); this.state.guidance = 'Physical board matches the game'; this.publish(); return;
    }
    if (this.botMoveFields) {
      this.cancelGuidance();
      this.state.guidance = `Bot move: ${this.botMoveFields[0]} → ${this.botMoveFields[1]}`;
      const command = this.driver.leds(this.botMoveFields, this.state.rotated),key=Buffer.from(command).toString('hex');
      if (key !== this.lastLed) { this.lastLed = key; this.writeBytes(command); }
      this.publish(); return;
    }
    const key=JSON.stringify([this.session.fen,this.state.placement,this.state.rotated]);
    if(this.timer&&this.guidanceKey===key)return;
    this.cancelGuidance();this.guidanceKey=key;
    this.timer = setTimeout(() => {
      this.timer=null;this.guidanceKey='';
      if (!this.session.fen || !this.state.placement) return;
      const g = setupGuidance(this.session.fen, this.state.placement);
      const count = placementMismatches(this.session.fen, this.state.placement).length;
      this.state.guidance = `${g.message} (${count} ${count === 1 ? 'field differs' : 'fields differ'})`;
      const command = this.driver.leds(g.squares, this.state.rotated),key=Buffer.from(command).toString('hex');
      if (key !== this.lastLed) { this.lastLed = key; this.writeBytes(command); }
      this.publish();
    }, 500);
  }
}

export function registerEBoard(r: Router, factory?: () => BoardTransport, canImport?: () => boolean): EBoardService {
  const board = new EBoardService((type, data) => r.broadcast(type, data), factory, canImport);
  r.get('/api/board', () => board.state);
  r.post('/api/board/ports', () => board.ports());
  r.post('/api/board/connect', (req) => board.connect(req.body?.transport, req.body?.port, req.body?.boardType));
  r.post('/api/board/disconnect', () => board.disconnect());
  r.post('/api/board/arm', (req) => board.arm(req.body ?? {}));
  r.post('/api/board/release', (req) => board.release(String(req.body?.owner ?? '')));
  r.post('/api/board/reverse', () => board.reverse());
  r.post('/api/board/automatic', () => board.reverse(true));
  r.post('/api/board/synchronize', (req) => board.synchronize(String(req.body?.owner ?? '')));
  r.post('/api/board/import', (req) => board.importPosition(req.body ?? {}));
  r.get('/api/board/diagnostics', () => board.diagnostics());
  r.post('/api/board/diagnostics/scan', (req) => board.scanBluetooth(req.body?.boardType));
  return board;
}
