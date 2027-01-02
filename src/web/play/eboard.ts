import { useEffect, useRef, useState } from 'react';
import { api, onServerEvent, onServerOpen, WINDOW_ID } from '../api.ts';
import type { EBoardInput, EBoardMoveHint, EBoardState } from '../../core/eboard.ts';

let cache: EBoardState | null = null;
let started = false;
const listeners = new Set<(state: EBoardState) => void>();
export function updateBoard(state: EBoardState): void {
  if (JSON.stringify(cache) === JSON.stringify(state)) return;
  cache = state; for (const listener of listeners) listener(state);
}
export async function boardAction(action: string, body: unknown = {}): Promise<EBoardState> {
  const state = await api.post<EBoardState>(`/api/board/${action}`, body);
  updateBoard(state); return state;
}
/** Check the latest sample again when an asynchronous engine reply arrives. */
export function engineMayPlay(owner: string, fen: string, active: boolean): boolean {
  if (!cache || cache.phase === 'disconnected') return true;
  return cache.phase === 'connected' && active && cache.owner === owner && cache.placement === fen.split(' ')[0];
}
export function useEBoard(): EBoardState | null {
  const [state, setState] = useState(cache);
  useEffect(() => {
    listeners.add(setState);
    if (!started) {
      started = true;
      const refresh = () => { void api.get<EBoardState>('/api/board').then(updateBoard).catch(() => {}); };
      onServerEvent('eboard', updateBoard);
      onServerOpen(refresh); refresh();
    }
    if (cache) setState(cache);
    return () => { listeners.delete(setState); };
  }, []);
  return state;
}

export function usePhysicalBoard(opts: {
  active: boolean; fen: string; canMove: boolean; takebackFen: string;
  takebackFens?: string[];
  contextKey?: string;
  playing?: boolean;
  botMove?: EBoardMoveHint;
  onMove: (uci: string) => void; onTakeback: (steps?: number) => void;
}): string {
  const board = useEBoard();
  const [owner] = useState(() => `${WINDOW_ID}:${crypto.randomUUID()}`);
  const current = useRef(opts); current.current = opts;
  const rev = useRef({ signature: '', value: '', n: 0 });
  const signature = JSON.stringify([opts.fen, opts.canMove, opts.takebackFen, opts.takebackFens, opts.botMove, opts.contextKey, opts.playing]);
  if (signature !== rev.current.signature) {
    rev.current = { signature, value: String(rev.current.n + 1), n: rev.current.n + 1 };
  }
  useEffect(() => {
    const off = onServerEvent('eboardInput', (input: EBoardInput) => {
      const o = current.current;
      if (!o.active || input.owner !== owner || input.baseFen !== o.fen || input.revision !== rev.current.value) return;
      if (input.kind === 'move' && input.uci && o.canMove) o.onMove(input.uci);
      else if (input.kind === 'takeback' && (o.takebackFen || o.takebackFens?.length)) o.onTakeback(input.steps);
    });
    return off;
  }, [owner]);
  useEffect(() => {
    if (!opts.active || board?.phase !== 'connected' || (board.owner && board.owner !== owner)) return;
    let stopped = false;
    const arm = () => {
      const o = current.current;
      if (stopped || !o.active) return;
      void boardAction('arm', { owner, fen: o.fen, canMove: o.canMove, takebackFen: o.takebackFen, takebackFens: o.takebackFens, botMove: o.botMove, playing: o.playing, revision: rev.current.value }).catch(() => {});
    };
    arm();
    const heartbeat = setInterval(arm, 2000);
    return () => { stopped = true; clearInterval(heartbeat); };
  }, [owner, opts.active, signature, board?.phase, board?.owner]);
  useEffect(() => {
    if (!opts.active) void boardAction('release', { owner }).catch(() => {});
    return () => { void boardAction('release', { owner }).catch(() => {}); };
  }, [owner, opts.active]);
  return owner;
}
