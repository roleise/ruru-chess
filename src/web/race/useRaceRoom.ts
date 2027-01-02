/**
 * Connection to a Night Flight friends race room (/wr/<id>). Reconnects automatically,
 * tracks server clock offset, and exposes server-sent room state.
 * Zero dependencies on the desktop app: shared between Ruru and the /r/<id> guest page.
 */
import { useEffect, useRef, useState } from 'react';
import { retryDelay } from '../../core/online.ts';
import type { RaceAnswer, RaceClientMsg, RaceRoomState, RaceServerMsg } from '../../core/race.ts';

export interface RaceConn {
  status: 'connecting' | 'open' | 'retrying' | 'gone' | 'full';
  pid: string | null;
  role: 'host' | 'guest' | null;
  state: RaceRoomState | null;
  /** host: what everyone answered in this round */
  log: RaceAnswer[];
  /** server clock minus local clock (ms) */
  offset: number;
  send: (m: RaceClientMsg) => void;
}

function raceSocketUrl(server: string, id: string, token: string | null, name?: string): string {
  const base = server.replace(/\/+$/, '').replace(/^http/, 'ws');
  const q = new URLSearchParams();
  if (token) q.set('t', token);
  if (name) q.set('name', name);
  const qs = q.toString();
  return `${base}/wr/${id}${qs ? `?${qs}` : ''}`;
}

export function useRaceRoom(
  server: string,
  id: string,
  token: string | null,
  opts: { name?: string; onToken?: (t: string) => void } = {},
): RaceConn {
  const [status, setStatus] = useState<RaceConn['status']>('connecting');
  const [pid, setPid] = useState<string | null>(null);
  const [role, setRole] = useState<'host' | 'guest' | null>(null);
  const [state, setState] = useState<RaceRoomState | null>(null);
  const [log, setLog] = useState<RaceAnswer[]>([]);
  const [offset, setOffset] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef(token);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    let alive = true;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;

    const connect = () => {
      if (!alive) return;
      const ws = new WebSocket(raceSocketUrl(server, id, tokenRef.current, optsRef.current.name));
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setStatus('open');
        ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"t":"ping"}'), 25_000);
      };
      ws.onmessage = (ev) => {
        let m: RaceServerMsg;
        try {
          m = JSON.parse(String(ev.data)) as RaceServerMsg;
        } catch {
          return;
        }
        if (m.t === 'welcome') {
          setPid(m.pid);
          setRole(m.role);
          if (m.token) {
            tokenRef.current = m.token;
            optsRef.current.onToken?.(m.token);
          }
        } else if (m.t === 'state') {
          setOffset(m.now - Date.now());
          setState((had) => ({ puzzles: had?.puzzles ?? [], spare: had?.spare ?? [], ...m.state }));
        } else if (m.t === 'log') {
          setLog((had) => (m.all ? m.log : [...had, ...m.log]));
        }
      };
      ws.onclose = (ev) => {
        clearInterval(ping);
        if (wsRef.current === ws) wsRef.current = null;
        if (!alive) return;
        if (ev.code === 4404) return setStatus('gone');
        if (ev.code === 4409) return setStatus('full');
        setStatus('retrying');
        timer = setTimeout(connect, retryDelay(retry++, 10_000));
      };
    };
    connect();
    return () => {
      alive = false;
      clearTimeout(timer);
      clearInterval(ping);
      wsRef.current?.close(1000);
      wsRef.current = null;
    };
  }, [server, id]);

  const send = (m: RaceClientMsg) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };

  return { status, pid, role, state, log, offset, send };
}
