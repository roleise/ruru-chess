/**
 * Shared analysis from a game window: creates the room with the game as-is (moves,
 * variations, comments, arrows), provides the link, and keeps the tree synced. Peer edits go
 * into the game itself, so they are saved to the database normally via Save.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { LogOut, Power } from 'lucide-react';
import type { PvLine } from '../api.ts';
import type { GameController } from '../gameModel.ts';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { autoSaveOn } from '../autosave.ts';
import { Dialog } from '../components/ui.tsx';
import { playServer, serverBusy, serverDown } from '../online/server.ts';
import { ShareChat, ShareHead } from './SharePanel.tsx';
import { QuizStage } from './Quiz.tsx';
import { QuizAskDialog } from './QuizAsk.tsx';
import { PickQuizSet, QuizLobby } from './QuizLobby.tsx';
import { keepRun, keptRun, quizApi, quizError, tacticsQuestions } from './quizData.ts';
import { usePickPosition } from './GamePosition.tsx';
import { sharePgn, useShare, type ShareEmote } from './useShare.ts';
import { accountOf, inviteToRoom, setActivity, useSocial } from '../social/social.ts';
import { findInvited, type InviteTarget } from './invited.ts';
import { hosting, useAssistantStore } from '../assistant/store.ts';
import { ShareInvite } from '../social/FriendPick.tsx';
import { SHARE_CHAT } from '../../core/features.ts';
import { nextMove, quizSheetQuestion, type QuizQuestion } from '../../core/quiz.ts';
import { placeIn, type QuizRun, type QuizSet } from '../../core/quizSet.ts';
import { SheetDialog, useKeepSheet } from '../answers/SheetDialog.tsx';
import type { Pid, ShareLiveInfo } from '../../core/share.ts';
import type { OwlEmoteId } from '../../core/emotes.ts';
import { liveRemaining, type LiveState } from '../watch/useLive.ts';
import type { ShareVideoControl } from './ShareMembers.tsx';

export interface ShareRoom {
  server: string;
  id: string;
  /** '' for a guest joining for the first time (from a Friends invite) */
  token: string;
  /** guest display name */
  name?: string;
}
export type ShareStart = 'new' | ShareRoom;

export const SHARE_LAST_KEY = 'kb.share.last';
export const shareLink = (r: ShareRoom) => `${r.server.replace(/\/+$/, '')}/a/${r.id}`;

/** Last shared analysis we created (for "Resume"), if not expired. */
export function lastShare(): (ShareRoom & { title: string; at: number }) | null {
  try {
    const r = JSON.parse(localStorage.getItem(SHARE_LAST_KEY) ?? 'null') as (ShareRoom & { title: string; at: number }) | null;
    // rooms expire one day after the last change
    return r && r.id && r.token && Date.now() - r.at < 20 * 3600 * 1000 ? r : null;
  } catch {
    return null;
  }
}

export function rememberShare(r: ShareRoom & { title: string }): void {
  try {
    localStorage.setItem(SHARE_LAST_KEY, JSON.stringify({ ...r, at: Date.now() }));
  } catch {
    // no persistence: "Resume" simply won't be available
  }
}

export function forgetShare(id: string): void {
  try {
    const r = JSON.parse(localStorage.getItem(SHARE_LAST_KEY) ?? 'null') as { id?: string } | null;
    if (r?.id === id) localStorage.removeItem(SHARE_LAST_KEY);
  } catch {
    // ignore
  }
}

function toShareLive(st: LiveState | null | undefined): ShareLiveInfo | null {
  if (!st) return null;
  const now = Date.now();
  return { status: st.status, w: liveRemaining(st, 'w', now), b: liveRemaining(st, 'b', now), turn: st.clocks?.turn ?? 'w', at: now, plies: st.plies };
}

export function ShareHost({
  ctrl,
  start,
  fen,
  lines,
  title,
  tabId,
  live,
  onLive,
  onEmote,
  onEmoteReady,
  onHideMoves,
  video,
  leaveSignal,
  autoOpenQuiz,
  quizOpenSignal,
  onRoom,
  onStop,
  onEnded,
}: {
  ctrl: GameController;
  start: ShareStart;
  fen: string;
  lines?: PvLine[];
  title: string;
  tabId?: string;
  live?: LiveState | null;
  onLive?: (info: ShareLiveInfo | null) => void;
  onEmote?: (e: ShareEmote | null) => void;
  onEmoteReady?: (send: ((id: OwlEmoteId) => void) | null) => void;
  onHideMoves?: (hidden: boolean) => void;
  video?: ShareVideoControl;
  /** incrementing counter when the user clicks "Leave" from the ShareWindow bar */
  leaveSignal?: number;
  /** opens the Wise Owl quiz dialog automatically once the room connects (from Minigames) */
  autoOpenQuiz?: boolean;
  /** incrementing counter to open the Wise Owl quiz dialog in an already-open room */
  quizOpenSignal?: number;
  onRoom: (r: ShareRoom) => void;
  onStop: () => void;
  onEnded?: () => void;
}) {
  const settings = useApp((s) => s.settings);
  const ui = (settings?.ui ?? {}) as Record<string, unknown>;
  const [error, setError] = useState<string | null>(null);
  const creating = useRef(false);
  const [waitExpired, setWaitExpired] = useState(false);

  // if a live game was opened directly into shared analysis, wait briefly (up to 2.5s) for moves from Lichess
  const waitingLive = start === 'new' && live?.status === 'connecting' && !ctrl.game.root.children.length && !waitExpired;
  useEffect(() => {
    if (!waitingLive) return;
    const t = setTimeout(() => setWaitExpired(true), 2500);
    return () => clearTimeout(t);
  }, [waitingLive]);

  useEffect(() => {
    if (start !== 'new' || creating.current || waitingLive) return;
    creating.current = true;
    const server = playServer(ui);
    const name = accountOf(ui)?.name || (((ui.friend as { name?: string } | undefined)?.name ?? '') as string).trim() || L('Οικοδεσπότης', 'Host');
    fetch(`${server}/api/analysis/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // rules: host decides who can edit the analysis (guests join read-only)
      body: JSON.stringify({ name, pgn: sharePgn(ctrl.game), rules: true }),
    })
      .then(async (r) => {
        if (r.status === 429) return setError(serverBusy());
        if (!r.ok) throw new Error(r.status === 413 ? 'large' : `HTTP ${r.status}`);
        const j = (await r.json()) as { id: string; token: string };
        const room = { server, id: j.id, token: j.token };
        rememberShare({ ...room, title });
        onRoom(room);
      })
      .catch((e: unknown) => setError(e instanceof Error && e.message === 'large' ? L('Η παρτίδα είναι πολύ μεγάλη για κοινή ανάλυση.', 'The game is too large to share.') : serverDown(server)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, waitingLive]);

  const initLeaveSignal = useRef(leaveSignal ?? 0);
  useEffect(() => {
    if (start !== 'new' || !leaveSignal || leaveSignal === initLeaveSignal.current) return;
    initLeaveSignal.current = leaveSignal;
    onStop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, leaveSignal]);

  if (start === 'new') {
    return (
      <div className="sa-panel">
        <div className="sa-head">
          {error ? (
            <div className="sa-row">
              <span className="sa-status is-error">{error}</span>
              <span className="sa-spacer" />
              <button type="button" className="sa-btn" onClick={onStop}>
                {L('Κλείσιμο', 'Close')}
              </button>
            </div>
          ) : (
            <div className="sa-status">{L('Ετοιμάζεται η κοινή ανάλυση…', 'Preparing the shared analysis…')}</div>
          )}
        </div>
      </div>
    );
  }
  return (
    <ShareLive
      ctrl={ctrl}
      room={start}
      fen={fen}
      lines={lines}
      title={title}
      tabId={tabId}
      live={live}
      onLive={onLive}
      onEmote={onEmote}
      onEmoteReady={onEmoteReady}
      onHideMoves={onHideMoves}
      video={video}
      leaveSignal={leaveSignal}
      autoOpenQuiz={autoOpenQuiz}
      quizOpenSignal={quizOpenSignal}
      onStop={onStop}
      onEnded={onEnded}
    />
  );
}

function ShareLive({
  ctrl,
  room,
  fen,
  lines,
  title,
  tabId,
  live,
  onLive,
  onEmote,
  onEmoteReady,
  onHideMoves,
  video,
  leaveSignal,
  autoOpenQuiz,
  quizOpenSignal,
  onStop,
  onEnded,
}: {
  ctrl: GameController;
  room: ShareRoom;
  fen: string;
  lines?: PvLine[];
  title: string;
  tabId?: string;
  live?: LiveState | null;
  onLive?: (info: ShareLiveInfo | null) => void;
  onEmote?: (e: ShareEmote | null) => void;
  onEmoteReady?: (send: ((id: OwlEmoteId) => void) | null) => void;
  onHideMoves?: (hidden: boolean) => void;
  video?: ShareVideoControl;
  leaveSignal?: number;
  autoOpenQuiz?: boolean;
  quizOpenSignal?: number;
  onStop: () => void;
  onEnded?: () => void;
}) {
  const conn = useShare(ctrl, room.server, room.id, room.token || null, { name: room.name });
  const [chatOpen, setChatOpen] = useState(true);
  const [leaveDialog, setLeaveDialog] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  /** the questions that follow one another, and where the room is in them */
  const [run, setRun] = useState<QuizRun | null>(() => keptRun(room.id));
  const inRun = placeIn(run, conn.quiz?.phase === 'over' ? undefined : conn.quiz?.n);
  /** a prepared quiz that waits for everyone to come in */
  const [waiting, setWaiting] = useState<QuizSet | null>(null);
  const pickPosition = usePickPosition();
  const toast = useApp((s) => s.toast);
  const autoOn = autoSaveOn(useApp((s) => s.settings?.ui as Record<string, unknown> | undefined));

  // someone joined (e.g. a friend who accepted the invite): show notice
  // (not over a quiz or its waiting screen, where everyone is seen, and not one for each student of a class)
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const online = conn.presence.online;
    if (!conn.pid || !online.includes(conn.pid)) return;
    if (seen.current && !waiting && !conn.namesHidden && (!conn.quiz || conn.quiz.phase === 'over') && online.length <= 8) {
      for (const p of online) if (!seen.current.has(p)) toast(L(`Ο/Η ${conn.presence.names[p] ?? p} μπήκε στην κοινή ανάλυση.`, `${conn.presence.names[p] ?? p} joined the shared analysis.`), 'ok');
    }
    seen.current = new Set([...(seen.current ?? []), ...online]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.presence, conn.pid]);

  // host change: notify participants
  const prevHost = useRef<Pid | null>(null);
  useEffect(() => {
    if (!conn.pid || conn.status !== 'open') return;
    if (prevHost.current && prevHost.current !== conn.host) {
      if (conn.host === conn.pid) toast(L('Έγινες host της κοινής ανάλυσης.', 'You are now the host of the shared analysis.'), 'ok');
      else {
        const who = conn.presence.names[conn.host] ?? conn.host;
        toast(L(`Ο/Η ${who} είναι πλέον host της κοινής ανάλυσης.`, `${who} is now the host of the shared analysis.`), 'info');
      }
    }
    prevHost.current = conn.host;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.host, conn.pid, conn.status]);

  // host ended the session for everyone: return to the Shared Analysis start screen
  const endedHandled = useRef(false);
  useEffect(() => {
    if (conn.status !== 'ended' || endedHandled.current) return;
    endedHandled.current = true;
    forgetShare(room.id);
    toast(L('Ο οικοδεσπότης τερμάτισε την κοινή ανάλυση.', 'The host ended the shared analysis.'), 'info');
    (onEnded ?? onStop)();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.status]);

  // Friends: "in shared analysis" (with the room, so they can join)
  useEffect(() => {
    const source = `share:${room.id}`;
    // title (e.g. "Banikas - Vysochin") is sent with invites; not the generic "Shared Analysis"
    const generic = title === 'Κοινή ανάλυση' || title === 'Shared analysis';
    setActivity(source, { s: 'analysis', room: room.id, server: room.server, ...(title && !generic ? { info: { title } } : {}), ...(tabId ? { tab: tabId } : {}) });
    return () => setActivity(source, null);
  }, [room.id, room.server, title, tabId]);

  // broadcast our engine output to others, unless the host hides it. The lines change many times a second: the first of a
  // position go at once, then one message every 1.5 seconds (none for 600 ms: the engine stopped)
  const engineHidden = useApp((s) => (s.settings?.ui as Record<string, unknown> | undefined)?.shareHideEngine === true);
  const sent = useRef('');
  const sentAt = useRef(0);
  const open = conn.status === 'open';
  const quizLocked = conn.quiz?.phase === 'open' || conn.quiz?.phase === 'closed';
  useEffect(() => {
    if (!open || conn.role !== 'host') return;
    if (quizLocked) {
      sent.current = '';
      return;
    }
    const wait = engineHidden ? 0 : lines?.length ? Math.max(50, sentAt.current + 1500 - Date.now()) : 600;
    const t = setTimeout(() => {
      const info = lines?.length && !engineHidden ? { fen, depth: lines[0].depth, lines: lines.slice(0, 3).map((l) => ({ cp: l.cp, mate: l.mate, san: l.san.slice(0, 10) })) } : null;
      const key = JSON.stringify(info);
      if (key === sent.current) return;
      sent.current = key;
      sentAt.current = Date.now();
      conn.send({ t: 'engine', info });
    }, wait);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, fen, open, conn.role, quizLocked, engineHidden]);

  // whoever hid the names of a class once finds them hidden in every new room of theirs, before anyone comes in
  const hideNames = useApp((s) => (s.settings?.ui as Record<string, unknown> | undefined)?.shareHideNames === true);
  const newRoom = open && conn.isHost && conn.pid === 'h' && conn.v >= 5 && conn.rules !== null && conn.rules.hideNames === undefined;
  useEffect(() => {
    if (newRoom && hideNames) conn.send({ t: 'hideNames', on: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newRoom, hideNames]);

  // Watch Live state: host sends it to the room, guests receive it for live clocks
  const sentLive = useRef('');
  useEffect(() => {
    if (!open || conn.role !== 'host') return;
    const info = toShareLive(live);
    const key = JSON.stringify(info);
    if (key === sentLive.current) return;
    sentLive.current = key;
    conn.send({ t: 'live', info });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, open, conn.role]);

  useEffect(() => {
    onLive?.(conn.role === 'host' ? null : conn.live);
    return () => onLive?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.live, conn.role]);

  useEffect(() => {
    onEmote?.(conn.lastEmote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.lastEmote]);
  useEffect(() => () => onEmote?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const hideMoves = Boolean(conn.rules?.hideMoves && !conn.isHost);
  useEffect(() => {
    onHideMoves?.(hideMoves);
    return () => onHideMoves?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideMoves]);

  const sendEmoteRef = useRef(conn.send);
  sendEmoteRef.current = conn.send;
  useEffect(() => {
    if (!onEmoteReady) return;
    if (open) onEmoteReady((id) => sendEmoteRef.current({ t: 'emote', id }));
    else onEmoteReady(null);
    return () => onEmoteReady(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const stop = () => {
    if (conn.role === 'host' && conn.status === 'open') {
      setLeaveDialog(true);
      return;
    }
    if (!onEnded && !window.confirm(L('Να βγεις από την κοινή ανάλυση; Η παρτίδα με όλες τις αλλαγές μένει σε αυτό το παράθυρο.', 'Leave the shared analysis? The game with all changes stays in this window.'))) return;
    onStop();
  };

  // "Leave analysis" from the ShareWindow top bar
  const lastLeaveSignal = useRef(leaveSignal ?? 0);
  useEffect(() => {
    if (!leaveSignal || leaveSignal === lastLeaveSignal.current) return;
    lastLeaveSignal.current = leaveSignal;
    stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaveSignal]);

  // Auto-invite requested friends/teams and auto-launch Wise Owl quiz puzzles from Ruru Assistant / MCP
  const pendingShareInvite = useAssistantStore((s) => s.pendingShareInvite);
  const setPendingShareInvite = useAssistantStore((s) => s.setPendingShareInvite);
  const pendingWiseOwl = useAssistantStore((s) => s.pendingWiseOwl);
  const setPendingWiseOwl = useAssistantStore((s) => s.setPendingWiseOwl);
  /** (many shared analyses may be open; the tab "Shared analysis" has a new name for each of its own) */
  const forHere = (tab?: string) => (tab ? tab === tabId : Boolean(tabId?.startsWith('share-')));
  useEffect(() => {
    if (conn.status !== 'open' || !conn.isHost || !tabId) return;
    hosting.add(tabId);
    return () => void hosting.delete(tabId);
  }, [conn.status, conn.isHost, tabId]);

  /** who the Assistant wants here: they come only after the user's yes (a text in a game may have asked for it) */
  const [toInvite, setToInvite] = useState<InviteTarget[]>([]);
  useEffect(() => {
    if (conn.status !== 'open' || !conn.isHost || !pendingShareInvite || !forHere(pendingShareInvite.tab)) return;
    const { names } = pendingShareInvite;
    setPendingShareInvite(null);
    const { friends, teams } = useSocial.getState();
    const { found, unknown } = findInvited(names, friends, teams);
    setToInvite(found);
    if (unknown.length) toast(L(`Αντίγραψε το link για να καλέσεις: ${unknown.join(', ')}`, `Copy the room link to invite: ${unknown.join(', ')}`), 'info');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.status, conn.isHost, pendingShareInvite, room.id, title]);

  /** One question, or many: then each one waits for its turn. */
  const ask = (list: QuizQuestion[]) => {
    const n = conn.quiz && conn.quiz.phase !== 'over' ? conn.quiz.n : 0;
    const next = list.length > 1 ? { from: n + 1, list } : null;
    setRun(next);
    keepRun(room.id, next);
    conn.send({ t: 'ask', q: list[0] });
  };

  const didAutoQuiz = useRef(false);
  useEffect(() => {
    if (conn.status !== 'open' || !conn.isHost || conn.v < 4 || !pendingWiseOwl || !forHere(pendingWiseOwl.tab)) return;
    const req = pendingWiseOwl;
    setPendingWiseOwl(null);
    didAutoQuiz.current = true; // (the question is ready: no window to write one)
    if (req.customQuestion) {
      ask([req.customQuestion]);
      setAskOpen(false);
      return;
    }
    void tacticsQuestions(req.level, req.count, req.seconds)
      .then((questions) => {
        if (!questions.length) {
          toast(L('Δεν βρέθηκαν puzzles. Κατέβασε πρώτα μια συλλογή τακτικών.', 'No puzzles were found. Download a tactics collection first.'), 'error');
          setAskOpen(true);
          return;
        }
        ask(questions);
        setAskOpen(false);
      })
      .catch(() => {
        setAskOpen(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.status, conn.isHost, conn.v, pendingWiseOwl]);

  // Auto-open Wise Owl quiz dialog when launched from Play -> Minigames
  useEffect(() => {
    if (!autoOpenQuiz || didAutoQuiz.current || conn.status !== 'open' || !conn.isHost || conn.v < 4 || pendingWiseOwl) return;
    didAutoQuiz.current = true;
    setAskOpen(true);
  }, [autoOpenQuiz, conn.status, conn.isHost, conn.v, pendingWiseOwl]);

  // "Start" on a quiz that was prepared (Play -> Minigames -> Wise Owl)
  const quizSet = useApp((s) => s.quizSet);
  const openSet = (id: string) => void quizApi.get(id).then(setWaiting, quizError);
  useEffect(() => {
    if (!quizSet || conn.status !== 'open' || !conn.pid || !forHere()) return;
    useApp.setState({ quizSet: null });
    if (!conn.isHost) toast(L('Το quiz το ξεκινά ο οικοδεσπότης της ανάλυσης.', 'Only the host of the analysis can start the quiz.'), 'info');
    else if (conn.v < 4) toast(L('Ο server της κοινής ανάλυσης δεν έχει ακόμη τη Σοφή κουκουβάγια.', 'The shared analysis server does not have Wise Owl yet.'), 'info');
    else openSet(quizSet);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quizSet, conn.status, conn.pid, conn.isHost, conn.v]);

  // in a set the answer comes up by itself when everyone answered or the time is up: the host only asks for the next question
  // (a little later: an answer that was on its way still counts)
  const { n: asked, phase, until = 0, seconds } = conn.quiz ?? {};
  const inSet = Boolean(inRun) && conn.isHost && open;
  useEffect(() => {
    if (!inSet || !(phase === 'closed' || (phase === 'open' && seconds))) return;
    const t = setTimeout(() => conn.send({ t: 'quiz', to: 'shown' }), 900 + (phase === 'open' ? Math.max(0, until - Date.now()) : 0));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inSet, asked, phase, until, seconds]);

  const lastQuizSignal = useRef(quizOpenSignal ?? 0);
  useEffect(() => {
    if (!quizOpenSignal || quizOpenSignal === lastQuizSignal.current) return;
    lastQuizSignal.current = quizOpenSignal;
    if (conn.isHost && conn.v >= 4) setAskOpen(true);
  }, [quizOpenSignal, conn.isHost, conn.v]);

  const leaveAsHost = () => {
    setLeaveDialog(false);
    conn.send({ t: 'leave' });
    (onEnded ?? onStop)();
  };

  const endForEveryone = () => {
    setLeaveDialog(false);
    conn.send({ t: 'end' });
    forgetShare(room.id);
    (onEnded ?? onStop)();
  };

  const othersOnline = conn.presence.online.filter((p) => p !== conn.pid).length;

  // what everyone answers is kept on this computer (Play > Minigames shows it)
  const [sheetOpen, setSheetOpen] = useState('');
  const { quiz, isHost, presence } = conn;
  const sheet = useMemo(() => {
    const q = isHost && quiz ? quizSheetQuestion(quiz) : null;
    if (!quiz || !q) return null;
    const names = Object.fromEntries(Object.keys({ ...q.answers, ...q.notes }).map((p) => [p, presence.names[p] ?? p]));
    return { id: `quiz-${room.id}-${quiz.since}`, at: quiz.since, names, questions: { [quiz.n - 1]: q } };
  }, [quiz, isHost, presence.names, room.id]);
  useKeepSheet(sheet);

  const askNext = () => (inRun?.next ? conn.send({ t: 'ask', q: inRun.next }) : setAskOpen(true));

  return (
    <div className="sa-panel">
      <ShareHead
        conn={conn}
        link={shareLink(room)}
        video={video}
        onStop={stop}
        engineHidden={engineHidden}
        onHideEngine={(on) => void useApp.getState().saveUi({ shareHideEngine: on }).catch(() => {})}
        onHideNames={(on) => void useApp.getState().saveUi({ shareHideNames: on }).catch(() => {})}
        onAskQuiz={() => setAskOpen(true)}
      />
      <QuizStage conn={conn} link={shareLink(room)} total={inRun?.total} onNext={askNext} more={Boolean(inRun?.next)} onAnswers={sheet ? () => setSheetOpen(sheet.id) : undefined} />
      {waiting && (
        <QuizLobby
          set={waiting}
          conn={conn}
          room={room.id}
          link={shareLink(room)}
          onStart={() => {
            ask(waiting.questions);
            setWaiting(null);
          }}
          onClose={() => setWaiting(null)}
        />
      )}
      {sheetOpen && <SheetDialog id={sheetOpen} onClose={() => setSheetOpen('')} />}
      {askOpen && (
        <QuizAskDialog
          fen={fen}
          next={nextMove(ctrl.node)}
          lines={lines}
          loadPuzzles={(level) => tacticsQuestions(level, 5)}
          pickPosition={pickPosition}
          more={
            <PickQuizSet
              onPick={(id) => {
                setAskOpen(false);
                openSet(id);
              }}
            />
          }
          onSend={ask}
          onClose={() => setAskOpen(false)}
        />
      )}
      <ShareInvite server={room.server} room={room.id} info={title && title !== 'Κοινή ανάλυση' && title !== 'Shared analysis' ? { title } : undefined} />
      {SHARE_CHAT && <button type="button" className="sa-toggle faint small" onClick={() => setChatOpen((o) => !o)}>
        {chatOpen ? '▾' : '▸'} {L('Συνομιλία', 'Chat')}{conn.chat.length ? ` (${conn.chat.length})` : ''}
      </button>}
      {SHARE_CHAT && chatOpen && <ShareChat conn={conn} />}
      {toInvite.length > 0 && (
        <Dialog
          title={L('Πρόσκληση', 'Invitation')}
          onClose={() => setToInvite([])}
          width={400}
          footer={
            <>
              <button type="button" onClick={() => setToInvite([])}>
                {L('Όχι τώρα', 'Not now')}
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  const left = toInvite.filter((t) => !inviteToRoom(t.to, 'analysis', room.id, { title })).map((t) => t.name);
                  if (left.length) toast(L(`Αντίγραψε το link για να καλέσεις: ${left.join(', ')}`, `Copy the room link to invite: ${left.join(', ')}`), 'info');
                  setToInvite([]);
                }}
              >
                {L('Στείλε την πρόσκληση', 'Send the invitation')}
              </button>
            </>
          }
        >
          <p>{L('Ο Ruru Assistant θέλει να καλέσει σε αυτή την κοινή ανάλυση:', 'Ruru Assistant wants to invite to this shared analysis:')}</p>
          <ul className="sa-invited">
            {toInvite.map((t) => (
              <li key={t.name}>
                <b>{t.name}</b>
              </li>
            ))}
          </ul>
          <p className="small faint">{L('Όποιος μπει βλέπει όλη την παρτίδα, με τα σχόλια και τις βαριάντες της.', 'Whoever joins sees the whole game, with its comments and variations.')}</p>
        </Dialog>
      )}
      {leaveDialog && (
        <Dialog
          title={L('Αποχώρηση από την κοινή ανάλυση', 'Leave shared analysis')}
          onClose={() => setLeaveDialog(false)}
          width={440}
          footer={
            <button type="button" onClick={() => setLeaveDialog(false)}>
              {L('Άκυρο', 'Cancel')}
            </button>
          }
        >
          <div className="sa-leave-dlg">
            <p className="sa-leave-intro">
              {L('Είσαι host σε αυτή τη συνεδρία. Διάλεξε τι θέλεις να γίνει:', 'You are the host of this session. Choose what you want to do:')}
            </p>
            <button type="button" className="sa-leave-opt" onClick={leaveAsHost}>
              <span className="sa-leave-ic">
                <LogOut size={18} aria-hidden />
              </span>
              <span className="sa-leave-txt">
                <b>{L('Αποχώρηση (Leave session)', 'Leave session')}</b>
                <span className="faint small">
                  {othersOnline > 0
                    ? L('Φεύγεις εσύ και ο ρόλος του host μεταφέρεται αυτόματα στον παλαιότερο συμμετέχοντα.', 'You leave and the host role automatically transfers to the oldest remaining participant.')
                    : L('Φεύγεις από το δωμάτιο· η ανάλυση μένει ανοιχτή αν μπουν άλλοι.', 'You leave the room; the analysis stays open if others join.')}
                </span>
              </span>
            </button>
            <button type="button" className="sa-leave-opt danger" onClick={endForEveryone}>
              <span className="sa-leave-ic">
                <Power size={18} aria-hidden />
              </span>
              <span className="sa-leave-txt">
                <b>{L('Τερματισμός για όλους', 'End session for everyone')}</b>
                <span className="faint small">
                  {L('Κλείνει το δωμάτιο για όλους τους συμμετέχοντες και τους επιστρέφει στην αρχική οθόνη.', 'Closes the room for all participants and returns them to the start screen.')}
                </span>
              </span>
            </button>
            {ctrl.dirty && (
              <p className="faint small" style={{ margin: 0 }}>
                {autoOn
                  ? L('Σημείωση: η ανάλυση αποθηκεύεται αυτόματα στη βάση σου όταν βγεις. Αν η παρτίδα ήρθε από βάση, μπαίνει αντίγραφο· το πρωτότυπο αλλάζει μόνο με Ctrl+S.', 'Note: the analysis is saved to your database automatically when you leave. If the game came from a database, a copy is saved; the original changes only with Ctrl+S.')
                  : L('Σημείωση: η παρτίδα έχει μη αποθηκευμένες αλλαγές (Ctrl+S για αποθήκευση σε βάση).', 'Note: the game has unsaved changes (Ctrl+S to save to a database).')}
              </p>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
