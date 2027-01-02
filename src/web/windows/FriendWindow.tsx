/**
 * "Match" in the "Play" tab: create a link, send it to your friend, and play. Your friend opens the link
 * in their browser (no Ruru needed). Moves go through the lightweight relay/ server (Cloudflare).
 */
import { useEffect, useRef, useState } from 'react';
import { Activity, Check, Copy, Dices, Eye, Link2, LogOut, Radio, RotateCcw, Save, Send, SlidersHorizontal, Users, X, type LucideIcon } from 'lucide-react';
import { START_FEN } from '../../core/chess.ts';
import { Board } from '../components/Board.tsx';
import { Dialog } from '../components/ui.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { L } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';
import { setUiLater } from '../tactics/store.ts';
import { useBoardSettings } from '../tactics/common.tsx';
import { OnlineGame } from '../online/OnlineGame.tsx';
import { useOnlineVoice } from '../online/onlineVoice.tsx';
import { useOnlineRoom } from '../online/useRoom.ts';
import '../tactics/tactics.css';
import '../play/play.css';
import '../online/online.css';
import '../online/friend.css';
import { accountOf, activityOf, setActivity, useSocial } from '../social/social.ts';
import { useAssistantStore } from '../assistant/store.ts';
import { BlindfoldChoice, blindfoldLabel } from '../play/Blindfold.tsx';
import { InvitePanel, type InviteVia } from '../play/InvitePanel.tsx';
import type { BlindfoldMode } from '../play/session.ts';
import { randomId, roomCode, roomPgn } from '../../core/online.ts';
import { qrSvg } from '../../core/qr.ts';
import { gameSaveKey, hostOf, type AutoSaved } from '../../core/autosave.ts';
import { autoSaveOn, saveFor, savedFor } from '../autosave.ts';

import { DEFAULT_PLAY_SERVER, playServer, serverBusy, serverDown } from '../online/server.ts';
import { lastShare, rememberShare } from '../share/ShareHost.tsx';

export const TIME_CONTROLS = ['1+0', '2+1', '3+0', '3+2', '5+0', '5+3', '10+0', '10+5', '15+10', '30+0'];
const ROOM_KEY = 'kb.friend.room';

interface Remembered {
  name?: string;
  color?: 'white' | 'black' | 'random';
  tc?: string;
  /** last way of inviting (InvitePanel) */
  via?: InviteVia;
}

interface Room {
  server: string;
  id: string;
  /** '' for a guest who has not joined yet */
  token: string;
  /** joined via Friends invite (or to spectate a friend's game) */
  guest?: boolean;
  name?: string;
  /** spectating a friend's game only */
  watch?: boolean;
  /** created to invite this friend (name), or this team (open challenge) */
  invited?: string;
  team?: boolean;
}

function loadRoom(): Room | null {
  try {
    const r = JSON.parse(localStorage.getItem(ROOM_KEY) ?? 'null') as Room | null;
    return r && r.server && r.id && (r.token || r.guest) ? r : null;
  } catch {
    return null;
  }
}

/** A match room is remembered: waiting for the opponent, in progress, or over but not left yet. */
export function hasSavedRoom(): boolean {
  return loadRoom() !== null;
}

function saveRoom(r: Room | null): void {
  try {
    if (r) localStorage.setItem(ROOM_KEY, JSON.stringify(r));
    else localStorage.removeItem(ROOM_KEY);
  } catch {
    // not persisted: the game continues as long as the tab stays open
  }
}

export const linkOf = (r: Room) => `${r.server.replace(/\/+$/, '')}/g/${r.id}`;

/** Blindfold chess with a friend: what this user chose, for the next game and for the one that is played. */
interface Blind {
  blind: BlindfoldMode;
  onBlind: (mode: BlindfoldMode) => void;
}

export function FriendWindow({ active, blind, onBlind }: { active: boolean } & Blind) {
  const [room, setRoom] = useState<Room | null>(loadRoom);
  const open = (r: Room | null) => {
    saveRoom(r);
    setRoom(r);
  };
  // Friends invite: join as opponent (or spectator if the seat is already taken)
  const join = useSocial((s) => s.joinGame);
  useEffect(() => {
    if (!join) return;
    useSocial.setState({ joinGame: null });
    // already joined (e.g. second click on "Join"): keep the same seat
    if (room?.id === join.id) return;
    const cur = activityOf('friend');
    if (room && cur && !cur.open && !window.confirm(L('Η τωρινή παρτίδα σου δεν τελείωσε. Να την αφήσεις για τη νέα;', 'Your current game is not over. Leave it for the new one?'))) return;
    // (what was chosen for another game is not for this one)
    onBlind('off');
    open({ server: join.server, id: join.id, token: randomId(24), guest: true, name: join.name, ...(join.watch ? { watch: true } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [join]);
  // invite a friend from the "Friends" sidebar: new game as host
  const host = useSocial((s) => s.hostGame);
  useEffect(() => {
    if (!host) return;
    useSocial.setState({ hostGame: null });
    open({ server: host.server, id: host.id, token: host.token, invited: host.invited, ...(host.team ? { team: true } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);
  return room ? (
    <div className="tx bots friend">
      <FriendGame key={room.id} room={room} active={active} blind={blind} onBlind={onBlind} onLobby={() => open(null)} />
    </div>
  ) : (
    <div className="kb-wrap">
      <Lobby blind={blind} onBlind={onBlind} onCreate={open} />
    </div>
  );
}

/** "5+3" → 5:00 and +3 */
function ClockPreview({ tc }: { tc: string }) {
  if (!tc) return null;
  const [m, inc] = tc.split('+').map(Number);
  return (
    <span className="friend-clk tnum">
      {m}:00{inc > 0 && <small>+{inc}</small>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// new invite

function Lobby({ blind, onBlind, onCreate }: { onCreate: (r: Room) => void } & Blind) {
  const settings = useApp((s) => s.settings);
  const bs = useBoardSettings();
  const ui = (settings?.ui ?? {}) as Record<string, unknown>;
  const mem = (ui.friend ?? {}) as Remembered;
  // signed into Friends: use their Friends handle so the friend sees who it is
  const [name, setName] = useState(accountOf(ui)?.name ?? mem.name ?? '');
  const [color, setColor] = useState<'white' | 'black' | 'random'>(mem.color ?? 'random');
  const [tc, setTc] = useState(mem.tc ?? '5+3');
  const [server, setServer] = useState(playServer(ui));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createWith = async (useColor: 'white' | 'black' | 'random', useTc: string) => {
    const srv = server.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+/.test(srv)) {
      setError(L('Η διεύθυνση του server δεν είναι σωστή.', 'The server address is not valid.'));
      return;
    }
    setBusy(true);
    setError(null);
    setUiLater({ friend: { name: name.trim(), color: useColor, tc: useTc, via: 'link' } satisfies Remembered, ...(srv !== DEFAULT_PLAY_SERVER ? { playServer: srv } : { playServer: '' }) });
    try {
      const res = await fetch(`${srv}/api/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || L('Παίκτης', 'Player'),
          color: useColor,
          tc: useTc ? { base: Number(useTc.split('+')[0]) * 60, inc: Number(useTc.split('+')[1]) } : null,
        }),
      });
      if (res.status === 429) return setError(serverBusy());
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const r = (await res.json()) as { id: string; token: string };
      onCreate({ server: srv, id: r.id, token: r.token });
    } catch {
      setError(serverDown(srv));
    } finally {
      setBusy(false);
    }
  };
  const create = () => createWith(color, tc);

  const pendingFriendMatch = useAssistantStore((s) => s.pendingFriendMatch);
  const setPendingFriendMatch = useAssistantStore((s) => s.setPendingFriendMatch);
  useEffect(() => {
    if (!pendingFriendMatch || busy) return;
    const req = pendingFriendMatch;
    setPendingFriendMatch(null);
    setColor(req.color);
    setTc(req.tc);
    void createWith(req.color, req.tc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingFriendMatch]);

  // preview: board flips with color, clock displays time control
  const me = name.trim() || L('Παίκτης', 'Player');
  const mine = color === 'white' ? L('λευκά', 'White') : color === 'black' ? L('μαύρα', 'Black') : L('τυχαίο χρώμα', 'random colour');
  const theirs = color === 'white' ? L('μαύρα', 'Black') : color === 'black' ? L('λευκά', 'White') : L('τυχαίο χρώμα', 'random colour');
  const steps: [LucideIcon, string][] = [
    [SlidersHorizontal, L('Διάλεξε χρώμα και ρολόι.', 'Choose a colour and a clock.')],
    [Link2, L('Πάτα «Φτιάξε link» και αντίγραψέ το.', 'Press “Create link” and copy it.')],
    [Send, L('Στείλ’ το στον φίλο σου (Viber, Messenger, email…). Μόλις το ανοίξει, ξεκινάτε.', 'Send it to your friend (WhatsApp, Messenger, email…). As soon as they open it, you start.')],
    [RotateCcw, L('Στο τέλος: ρεβάνς ή ανάλυση της παρτίδας στο Ruru.', 'At the end: a rematch, or analyse the game in Ruru.')],
  ];

  return (
    <div className="kb-page">
      <header className="kb-head with-ic">
        <span className="kb-head-ic" aria-hidden>
          <Users size={28} />
        </span>
        <div>
          <h1 className="kb-title" data-guide="friend">
            {L('Παίξε με φίλο', 'Play a friend')}
          </h1>
          <p className="kb-sub">
            {L(
              'Κάλεσε έναν φίλο, μια ομάδα ή όποιον θέλεις με link. Με το link παίζει από τον browser, στον υπολογιστή ή στο κινητό, χωρίς Ruru και χωρίς λογαριασμό.',
              'Invite a friend, a team or anyone you like by link. With the link they play in the browser, on a computer or a phone, with no Ruru and no account.',
            )}
          </p>
        </div>
      </header>

      <div className="friend-grid">
        <section className="kb-card friend-prev" aria-label={L('Προεπισκόπηση', 'Preview')}>
          <div className="friend-pbar">
            <span className="friend-pav ghost" aria-hidden>
              ?
            </span>
            <div className="friend-pwho">
              <b>{L('Φίλος σου', 'Your friend')}</b>
              <span>{theirs}</span>
            </div>
            <ClockPreview tc={tc} />
          </div>
          <div className="friend-pboard">
            <Board fen={START_FEN} orientation={color === 'black' ? 'black' : 'white'} movable="none" blindfold={blind !== 'off'} theme={bs.theme} pieceSet={bs.pieceSet} coordinates={bs.coordinates} animationMs={0} />
          </div>
          <div className="friend-pbar">
            <span className="friend-pav" aria-hidden>
              {me.slice(0, 1).toUpperCase()}
            </span>
            <div className="friend-pwho">
              <b>
                {me} <span className="friend-you">({L('εσύ', 'you')})</span>
              </b>
              <span>{mine}</span>
            </div>
            <ClockPreview tc={tc} />
          </div>
        </section>

        <div className="friend-side">
          <section className="kb-card" aria-label={L('Ρυθμίσεις της παρτίδας', 'Game settings')}>
            <div className="kb-card-head">
              <span className="kb-card-av" aria-hidden>
                <Users size={22} />
              </span>
              <div>
                <b>{L('Νέα πρόσκληση', 'New invitation')}</b>
                <span>{L('Ρυθμίσεις της παρτίδας', 'Game settings')}</span>
              </div>
            </div>
            <div className="kb-card-body">
              <label className="kb-field">
                {L('Το όνομά σου (το βλέπει ο φίλος σου)', 'Your name (your friend sees it)')}
                <input className="kb-input" value={name} maxLength={24} placeholder={L('Παίκτης', 'Player')} onChange={(e) => setName(e.target.value)} />
              </label>
              <div className="friend-two">
                <div className="kb-field">
                  {L('Παίζω με', 'I play')}
                  <Segmented
                    kb
                    label={L('Παίζω με', 'I play')}
                    value={color}
                    onChange={setColor}
                    options={[
                      { value: 'white', label: L('Λευκά', 'White') },
                      { value: 'black', label: L('Μαύρα', 'Black') },
                      { value: 'random', label: L('Τυχαία', 'Random'), icon: Dices },
                    ]}
                  />
                </div>
                <label className="kb-field">
                  {L('Ρολόι', 'Clock')}
                  <select className="kb-input" value={tc} onChange={(e) => setTc(e.target.value)}>
                    <option value="">{L('Χωρίς ρολόι', 'No clock')}</option>
                    {TIME_CONTROLS.map((t) => {
                      const m = Number(t.split('+')[0]);
                      return (
                        <option key={t} value={t}>
                          {t.replace('+', ' + ')} {m < 3 ? '(bullet)' : m < 10 ? '(blitz)' : '(rapid)'}
                        </option>
                      );
                    })}
                  </select>
                </label>
              </div>
              <div className="kb-field">
                {blindfoldLabel()}
                <BlindfoldChoice kb value={blind} onChange={onBlind} />
              </div>
              <details className="kb-more">
                <summary>{L('Για προχωρημένους', 'Advanced')}</summary>
                <label className="kb-field">
                  {L('Server των παρτίδων', 'Game server')}
                  <input className="kb-input" value={server} spellCheck={false} onChange={(e) => setServer(e.target.value)} />
                </label>
              </details>
              {error && <div className="kb-callout danger">{error}</div>}
            </div>
          </section>
          <InvitePanel color={color} tc={tc} creating={busy} onLink={() => void create()} onSend={(via) => setUiLater({ friend: { name: name.trim(), color, tc, via } satisfies Remembered })} />
        </div>
      </div>

      <ol className="kb-steps four">
        {steps.map(([Icon, text]) => (
          <li key={text} className="kb-step">
            <span className="kb-step-ic">
              <Icon size={18} aria-hidden />
            </span>
            <div>
              <span>{text}</span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------
// the game

function FriendGame({ room, active, blind, onBlind, onLobby }: { room: Room; active: boolean; onLobby: () => void } & Blind) {
  const openTab = useApp((s) => s.openTab);
  const toast = useApp((s) => s.toast);
  const library = useApp((s) => s.library);
  const refreshLibrary = useApp((s) => s.refreshLibrary);
  const settings = useApp((s) => s.settings);
  const ui = (settings?.ui ?? {}) as Record<string, unknown>;
  const bs = useBoardSettings();
  const conn = useOnlineRoom(room.server, room.id, room.token || null, {
    name: room.name,
    // guest keeps their token to rejoin the same seat
    onToken: (t) => room.guest && saveRoom({ ...room, token: t }),
  });
  const s = conn.state;

  // Friends: "in game" (or "waiting for opponent") while the game is active
  // (not for spectators)
  const live = s && !s.result && (conn.role === 'host' || conn.role === 'guest');
  useEffect(() => {
    // Friends invite also removes the clock and guest color
    const tc = !s?.tc ? '' : s.tc.base % 60 === 0 ? `${s.tc.base / 60}+${s.tc.inc}` : undefined;
    const info = s ? { ...(tc !== undefined ? { tc } : {}), color: s.hostColor === 'w' ? ('black' as const) : ('white' as const) } : undefined;
    setActivity('friend', live ? { s: 'game', room: room.id, open: !s.guestJoined, server: room.server, info } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, s?.guestJoined, room.id, room.server]);
  useEffect(() => () => setActivity('friend', null), []);

  // friend joined: show notice and bring the game tab to front (clock may be running)
  const joined = s ? s.guestJoined : null;
  const seen = useRef<boolean | null>(null);
  useEffect(() => {
    if (joined === null) return;
    if (seen.current === false && joined && conn.role === 'host') {
      toast(L(`Ο/Η ${s?.names.guest || 'φίλος σου'} μπήκε στην παρτίδα.`, `${s?.names.guest || 'Your friend'} joined the game.`), 'ok');
      if (!active) useApp.getState().openPlay('match');
    }
    seen.current = joined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined]);
  const link = linkOf(room);
  const [copied, setCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [savePgn, setSavePgn] = useState<string | null>(null);
  const [saveDbId, setSaveDbId] = useState('');
  const [savingDb, setSavingDb] = useState(false);
  const writableDbs = library.filter((d) => d.kind !== 'clipboard');

  useEffect(() => {
    if (!savePgn || saveDbId || !writableDbs.length) return;
    setSaveDbId(writableDbs.find((d) => d.kind === 'mygames')?.id ?? writableDbs[0].id);
  }, [savePgn, saveDbId, writableDbs]);

  const openSaveDialog = (pgn: string) => {
    // the database chosen for automatic saving, otherwise My Games
    const def = writableDbs.find((d) => d.id === ui.autoSaveDb)?.id ?? writableDbs.find((d) => d.kind === 'mygames')?.id ?? writableDbs[0]?.id ?? '';
    setSaveDbId(def);
    setSavePgn(pgn);
    if (!writableDbs.length) void refreshLibrary().catch(() => {});
  };

  // Save: same key as the automatic saving, so pressing it again never adds a second copy
  const saveGameToDb = async () => {
    if (!savePgn || !saveDbId || savingDb || !gameKey) return;
    setSavingDb(true);
    const r = await saveFor(gameKey, savePgn, { dbId: saveDbId });
    setSavingDb(false);
    if (!r) return;
    setSaved(r);
    setSavePgn(null);
  };

  // automatic saving (Settings, on by default): the finished game once, to "My Games" or the chosen database
  // (core/autosave.ts). Spectators and aborted games are not saved.
  const event = L('Παρτίδα με φίλο', 'Game with a friend');
  const site = hostOf(room.server);
  const gameKey = s ? gameSaveKey(room.server, room.id, s.game) : '';
  const [saved, setSaved] = useState<AutoSaved | null>(null);
  const savedKey = useRef('');
  const finished = Boolean(s?.result && s.reason !== 'abort' && s.moves.length > 0 && (conn.role === 'host' || conn.role === 'guest'));
  useEffect(() => setSaved(null), [gameKey]);
  useEffect(() => {
    if (!finished || !s || savedKey.current === gameKey) return;
    savedKey.current = gameKey;
    const pgn = roomPgn(s, event, new Date(), site);
    void (async () => {
      // already saved (e.g. the window was reopened): show it, never write a second copy
      const prev = await savedFor(gameKey).catch(() => null);
      if (prev) return setSaved(prev);
      if (!autoSaveOn(ui)) return;
      const r = await saveFor(gameKey, pgn, { auto: true });
      if (r) setSaved(r);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished, gameKey]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  // room expired on server: reset to new invite
  useEffect(() => {
    if (conn.status === 'gone') {
      toast(room.guest ? L('Αυτή η παρτίδα δεν υπάρχει πια (η πρόσκληση έληξε).', 'This game no longer exists (the invitation has expired).') : L('Η παρτίδα έληξε· φτιάξε νέο link.', 'The game has expired; create a new link.'), 'info');
      onLobby();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.status]);

  // invited, but the opponent seat was already taken
  useEffect(() => {
    if (conn.role === 'spectator' && room.guest && !room.watch) toast(L('Η θέση του αντιπάλου έχει ήδη πιαστεί· βλέπεις την παρτίδα ως θεατής.', 'The opponent’s seat is already taken; you are watching as a spectator.'), 'info');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.role]);

  const copy = () => {
    void navigator.clipboard?.writeText(link).then(
      () => setCopied(true),
      () => toast(link, 'info'),
    );
  };

  // spectator simply leaves; player resigns (or aborts, before move 2) an active game
  const player = conn.role === 'host' || conn.role === 'guest';
  const inGame = Boolean(player && s && !s.result && s.guestJoined);
  const leave = () => {
    if (inGame && s && s.moves.length >= 2) {
      if (!window.confirm(L('Η παρτίδα δεν τελείωσε. Να την εγκαταλείψεις και να φύγεις;', 'The game is not over. Resign and leave?'))) return;
      conn.send({ t: 'resign' });
    } else if (inGame) conn.send({ t: 'abort' });
    onLobby();
  };

  const waiting = s && !s.guestJoined;
  const watching = conn.role === 'spectator' || room.watch;
  const exitLabel = waiting && !room.guest ? L('Ακύρωση πρόσκλησης', 'Cancel invitation') : inGame && s && s.moves.length >= 2 ? L('Εγκατάλειψη και έξοδος', 'Resign and leave') : L('Έξοδος', 'Leave');
  const head = (
    <>
      <div className="friend-exit-bar">
        <h2 className="friend-exit-title">
          {watching ? <Eye size={18} aria-hidden /> : <Users size={18} aria-hidden />}
          {watching ? L('Παρακολούθηση', 'Watching') : L('Παρτίδα με φίλο', 'Game with a friend')}
        </h2>
        <button type="button" className="kb-btn sm" onClick={leave} title={L('Έξοδος από την παρτίδα (πίσω στη νέα πρόσκληση)', 'Leave the game (back to a new invitation)')}>
          {waiting && !room.guest ? <X aria-hidden /> : <LogOut aria-hidden />}
          {exitLabel}
        </button>
      </div>
      {waiting && room.invited && (
        <div className="friend-invited" role="status">
          <Send size={16} aria-hidden />
          {room.team
            ? L(`Ανοιχτή πρόκληση στην ομάδα ${room.invited}. Παίζει όποιος δεχτεί πρώτος, οι άλλοι βλέπουν.`, `Open challenge to the team ${room.invited}. Whoever accepts first plays, the others watch.`)
            : L(`Στάλθηκε πρόσκληση στον/στην ${room.invited}. Μόλις πατήσει ✓, ξεκινάτε.`, `Invitation sent to ${room.invited}. As soon as they press ✓, you start.`)}
        </div>
      )}
      <div className={`friend-link${waiting && !room.invited ? ' is-waiting' : ''}`}>
        <span className="friend-link-lbl">
          {waiting
            ? room.invited
              ? L('Ή στείλε το link σε όποιον θέλεις', 'Or send the link to anyone')
              : L('Στείλε αυτό το link στον φίλο σου', 'Send this link to your friend')
            : L('Link της παρτίδας (και για θεατές)', 'Game link (spectators too)')}
        </span>
        <div className="friend-link-row">
          <input className="kb-input tnum" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Link" />
          <button type="button" className={`kb-btn${waiting && !room.invited ? ' primary' : ''}`} onClick={copy}>
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied ? L('Αντιγράφηκε', 'Copied') : L('Αντιγραφή', 'Copy')}
          </button>
        </div>
        {waiting && !room.guest && !room.invited && (
          <div className="friend-qr">
            {/* always dark on white (also in the dark theme), so any phone can scan it */}
            <img src={`data:image/svg+xml,${encodeURIComponent(qrSvg(link))}`} width={148} height={148} alt={L('QR με το link της παρτίδας', 'QR code with the game link')} />
            <div className="friend-qr-txt">
              <span className="friend-link-lbl">{L('Σκάναρε με το κινητό', 'Scan with a phone')}</span>
              <span className="friend-link-note">{L('ή άνοιξε τη διεύθυνση και γράψε τον κωδικό:', 'or open this address and type the code:')}</span>
              <b className="friend-qr-host">{hostOf(room.server)}</b>
              <span className="friend-code tnum" aria-label={`${L('Κωδικός', 'Code')}: ${roomCode(room.id)}`}>
                {roomCode(room.id)}
              </span>
            </div>
          </div>
        )}
        {waiting && room.server.startsWith('http://localhost') && (
          <span className="friend-link-note">{L('Τοπική δοκιμή: το link ανοίγει μόνο σε αυτόν τον υπολογιστή.', 'Local test: the link only opens on this computer.')}</span>
        )}
      </div>
    </>
  );

  const myName =
    (conn.role === 'host' ? s?.names.host : conn.role === 'guest' ? s?.names.guest : '') ||
    room.name ||
    accountOf(ui)?.name ||
    L('Παίκτης', 'Player');

  const openSharedAnalysis = async (pgn: string, existingId?: string) => {
    const w = /\[White "([^"]*)"\]/.exec(pgn)?.[1] ?? '';
    const b = /\[Black "([^"]*)"\]/.exec(pgn)?.[1] ?? '';
    const title = w && b ? `${w} - ${b}` : L('Κοινή ανάλυση', 'Shared analysis');
    const aid = existingId || s?.analysisId || undefined;
    if (aid) {
      const saved = lastShare();
      const token = saved && saved.id === aid ? saved.token : '';
      openTab({ id: newTabId('game'), kind: 'game', title, pgn, share: { server: room.server, id: aid, token, ...(token ? {} : { name: myName }) } });
      return;
    }
    if (sharing) return;
    setSharing(true);
    try {
      const srv = room.server.replace(/\/+$/, '');
      const res = await fetch(`${srv}/api/analysis/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: myName, pgn, rules: true }),
      });
      if (res.status === 429) {
        toast(serverBusy(), 'error');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const r = (await res.json()) as { id: string; token: string };
      conn.send({ t: 'share', analysisId: r.id });
      rememberShare({ server: srv, id: r.id, token: r.token, title });
      openTab({ id: newTabId('game'), kind: 'game', title, pgn, share: { server: srv, id: r.id, token: r.token } });
    } catch {
      toast(serverDown(room.server), 'error');
    } finally {
      setSharing(false);
    }
  };

  return (
    <>
      <OnlineGame
        conn={conn}
        active={active}
        event={event}
        site={site}
        look={{ ...bs, figurines: (ui.notation ?? 'figurine') === 'figurine' }}
        blind={blind}
        onBlind={onBlind}
        useVoice={useOnlineVoice}
        head={head}
        onJoinAnalysis={(aid, pgn) => void openSharedAnalysis(pgn, aid)}
        endActions={(pgn) => (
          <>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={sharing}
              onClick={() => void openSharedAnalysis(pgn, s?.analysisId ?? undefined)}
            >
              <Radio className="ic ic-sm" aria-hidden />
              {sharing ? L('Άνοιγμα…', 'Opening…') : L('Κοινή ανάλυση', 'Shared analysis')}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                const w = /\[White "([^"]*)"\]/.exec(pgn)?.[1] ?? '';
                const b = /\[Black "([^"]*)"\]/.exec(pgn)?.[1] ?? '';
                openTab({ id: newTabId('game'), kind: 'game', title: `${w} - ${b}`, pgn });
              }}
            >
              <Activity className="ic ic-sm" aria-hidden />
              {L('Ανάλυση της παρτίδας', 'Analyse the game')}
            </button>
            {saved ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                title={library.find((d) => d.id === saved.dbId)?.name}
                onClick={() => {
                  const w = /\[White "([^"]*)"\]/.exec(pgn)?.[1] ?? '';
                  const b = /\[Black "([^"]*)"\]/.exec(pgn)?.[1] ?? '';
                  openTab({ id: newTabId('game'), kind: 'game', title: `${w} - ${b}`, source: { dbId: saved.dbId, gameId: saved.gameId } });
                }}
              >
                <Check className="ic ic-sm" aria-hidden />
                {L('Αποθηκεύτηκε · Άνοιγμα', 'Saved · Open')}
              </button>
            ) : (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openSaveDialog(pgn)}>
                <Save className="ic ic-sm" aria-hidden />
                {L('Αποθήκευση σε βάση', 'Save to database')}
              </button>
            )}
          </>
        )}
      />
      {savePgn && (
        <Dialog
          title={L('Αποθήκευση σε βάση', 'Save to database')}
          onClose={() => !savingDb && setSavePgn(null)}
          width={420}
          footer={
            <>
              <button type="button" disabled={savingDb} onClick={() => setSavePgn(null)}>
                {L('Άκυρο', 'Cancel')}
              </button>
              <button type="button" className="primary" disabled={!saveDbId || savingDb} onClick={() => void saveGameToDb()}>
                {savingDb ? L('Αποθήκευση…', 'Saving…') : L('Αποθήκευση', 'Save')}
              </button>
            </>
          }
        >
          {writableDbs.length > 0 ? (
            <label className="kb-field">
              {L('Βάση δεδομένων', 'Database')}
              <select className="kb-input" value={saveDbId} disabled={savingDb} onChange={(e) => setSaveDbId(e.target.value)}>
                {writableDbs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.games})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted small">
              {L('Δεν υπάρχει διαθέσιμη βάση. Φτιάξε πρώτα μια βάση στη Βιβλιοθήκη.', 'No database available. Create a database in the Library first.')}
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
