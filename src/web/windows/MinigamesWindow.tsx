/**
 * "Minigames" in the "Play" tab: Ruru's 3 signature owl games:
 * (a) Night Flight (multi-player Owl Tactics Race with friends or solo)
 * (b) Wise Owl (live 4-option / find-the-move chess quiz with a board for each player)
 * (c) Blindfold Chess (an owl or a friend, without pieces or without a board, with speech & voice input)
 * Below them, the answer sheets of the quizzes and races the user hosted.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, ChevronRight, EyeOff, Feather, Link2, Moon, Radio, RotateCcw, Trophy, Users } from 'lucide-react';
import type { SheetListItem } from '../../core/answers.ts';
import { SheetDialog, sheetGame, sheetWhen } from '../answers/SheetDialog.tsx';
import { api } from '../api.ts';
import { useCommandScope, type Command } from '../commands.ts';
import { Crumb } from '../components/ui/Crumb.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { BoardCorner } from '../components/Hub.tsx';
import { L, Lv } from '../i18n.ts';
import { playServer } from '../online/server.ts';
import { BotAvatar } from '../play/PlayGame.tsx';
import { BotFace } from '../play/faces.tsx';
import { owl } from '../../core/play/owls.ts';
import { flightTime, type RaceLevel } from '../../core/race.ts';
import { LEVELS, NightFlight, finished, nightFlight } from '../race/NightFlight.tsx';
import { Sky } from '../race/Sky.tsx';
import { wiseOwl } from '../share/Quiz.tsx';
import { QuizSets } from '../share/QuizSets.tsx';
import { accountOf } from '../social/social.ts';
import { hosting, useAssistantStore } from '../assistant/store.ts';
import { reportError, useApp } from '../store.ts';
import { tacticsApi, type RunRow } from '../tactics/api.ts';
import type { CommandsRef } from '../tactics/common.tsx';
import { SolverView, idsFeed } from '../tactics/Solver.tsx';
import { useTactics } from '../tactics/store.ts';
import { BotsWindow } from './BotsWindow.tsx';
import '../tactics/tactics.css';
import '../play/play.css';

type GameId = 'race' | 'quiz' | 'blindfold';
const blindfoldChess = () => L('Τυφλό Σκάκι', 'Blindfold Chess');
const gameName = (g: GameId) => (g === 'race' ? nightFlight() : g === 'quiz' ? wiseOwl() : blindfoldChess());

/** Extracts an 8-char shared analysis room id from a link (".../a/abcdefgh") or raw code ("abcd efgh"). */
function parseQuizLink(input: string): string | null {
  const s = input.trim();
  const urlMatch = /\/a\/([a-z2-9]{8})(?:[/?#]|$)/i.exec(s);
  if (urlMatch) return urlMatch[1].toLowerCase();
  const clean = s.toLowerCase().replace(/[\s-]+/g, '');
  return /^[a-z2-9]{8}$/.test(clean) ? clean : null;
}

/** `slot`: place in the row of categories for the way back out of a game (null while another category is shown). */
export function MinigamesWindow({ active, slot, onBlindFriend }: { active: boolean; slot: HTMLElement | null; onBlindFriend: () => void }) {
  const [game, setGame] = useState<GameId | null>(null);
  const [retry, setRetry] = useState<string[] | null>(null);
  const pendingNightFlight = useAssistantStore((s) => s.pendingNightFlight);
  useEffect(() => {
    if (pendingNightFlight) {
      setRetry(null);
      setGame('race');
    }
  }, [pendingNightFlight]);
  const commandsRef = useRef<() => Command[]>(() => []);
  useCommandScope('minigames', active, () => commandsRef.current());
  const home = () => {
    setGame(null);
    setRetry(null);
  };
  return (
    <div className="tx txk tk-slotted">
      {game && slot && createPortal(<Crumb home={L('Minigames', 'Minigames')} here={gameName(game)} onHome={home} />, slot)}
      {!game ? (
        <Lobby onOpen={setGame} />
      ) : retry ? (
        <Retry ids={retry} active={active} commandsRef={commandsRef} onBack={() => setRetry(null)} />
      ) : game === 'race' ? (
        <NightFlight active={active} commandsRef={commandsRef} onRetry={setRetry} />
      ) : game === 'quiz' ? (
        <WiseOwlEntry />
      ) : (
        <BotsWindow active={active} blindfoldPreset onFriend={onBlindFriend} />
      )}
    </div>
  );
}

/** The owls of the picture on the card of the race. */
const ON_THE_WAY = [
  { id: 'a', owl: 'chick', at: 0.12 },
  { id: 'b', owl: 'attacker', at: 0.62 },
  { id: 'c', owl: 'full', at: 0.88 },
  { id: 'd', owl: 'student', at: 0.34 },
  { id: 'e', owl: 'endgame', at: 0.74 },
].map((f) => ({ ...f, name: '', mood: 'happy' as const }));

/**
 * Picture of Wise Owl: an owl, the question on a board and the four answers. A real question: Black has just taken the
 * queen (1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1), and 6. Bxf7+ Ke7 7. Nd5 is mate. (No answer about d1:
 * this corner of the board does not show it.)
 */
function WiseOwlArt() {
  return (
    <span className="game-art is-quiz" aria-hidden>
      <span className="game-art-owl">
        <BotFace bot={owl('oracle')} mood="happy" />
      </span>
      <span className="quiz-art-opts">
        <span className="quiz-art-tile">
          <b>A</b>
          <i>Nxf7</i>
        </span>
        <span className="quiz-art-tile is-right">
          <b>B</b>
          <i>Bxf7+</i>
          <Check size={11} strokeWidth={3} />
        </span>
        <span className="quiz-art-tile">
          <b>C</b>
          <i>d4</i>
        </span>
        <span className="quiz-art-tile">
          <b>D</b>
          <i>O-O</i>
        </span>
      </span>
      <span className="quiz-art-board">
        <BoardCorner rows={['.qkbn', 'p..p.', '.p..p', '..N..', 'B.P..']} file={2} rank={8} marks={['c4', 'f7']} arrow />
      </span>
    </span>
  );
}

/** Decorative right-side scene for Blindfold Chess: ghost board squares, voice waves, and blindfold owl. */
function BlindfoldArt() {
  return (
    <span className="game-art is-blindfold" aria-hidden>
      <span className="game-art-owl is-blind">
        <BotFace bot={owl('master')} mood="calm" />
      </span>
      <svg className="blind-art-waves" viewBox="0 0 86 56">
        <rect x="4" y="22" width="5" height="12" rx="2.5" fill="rgba(196,181,253,0.45)" />
        <rect x="14" y="14" width="5" height="28" rx="2.5" fill="rgba(196,181,253,0.7)" />
        <rect x="24" y="6" width="5" height="44" rx="2.5" fill="#ffd447" />
        <rect x="34" y="16" width="5" height="24" rx="2.5" fill="rgba(196,181,253,0.85)" />
        <rect x="44" y="10" width="5" height="36" rx="2.5" fill="#e9d5ff" />
        <rect x="54" y="18" width="5" height="20" rx="2.5" fill="rgba(196,181,253,0.75)" />
        <rect x="64" y="12" width="5" height="32" rx="2.5" fill="#ffd447" />
        <rect x="74" y="21" width="5" height="14" rx="2.5" fill="rgba(196,181,253,0.5)" />
      </svg>
      <svg className="blind-art-board" viewBox="0 0 80 80">
        {Array.from({ length: 16 }, (_, i) => {
          const r = Math.floor(i / 4);
          const c = i % 4;
          const dark = (r + c) % 2 === 1;
          return (
            <rect
              key={i}
              x={c * 20 + 1}
              y={r * 20 + 1}
              width="18"
              height="18"
              rx="2"
              fill={dark ? 'rgba(216,180,254,0.16)' : 'rgba(255,255,255,0.05)'}
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="0.7"
            />
          );
        })}
        <rect x="41" y="21" width="18" height="18" rx="2" fill="rgba(255,212,71,0.22)" stroke="#ffd447" strokeWidth="1" />
        <text x="50" y="33" textAnchor="middle" fill="#ffd447" fontSize="8.5" fontWeight="700" fontFamily="system-ui, sans-serif">
          e4
        </text>
        <text x="30" y="53" textAnchor="middle" fill="rgba(233,213,255,0.72)" fontSize="8" fontWeight="600" fontFamily="system-ui, sans-serif">
          f3
        </text>
      </svg>
    </span>
  );
}

function Lobby({ onOpen }: { onOpen: (id: GameId) => void }) {
  const [records, setRecords] = useState<Record<string, RunRow>>({});
  useEffect(() => {
    const s = useTactics.getState();
    void s.checkPuzzles().catch(() => {});
    if (!s.ratings) void s.refresh().catch(() => {});
    tacticsApi.records().then(setRecords).catch(reportError);
  }, []);

  return (
    <div className="games">
      <h1 className="kb-title" data-guide="minigames">
        {L('Minigames', 'Minigames')}
      </h1>
      <div className="games-list">
        <button type="button" className="game-hero is-race" onClick={() => onOpen('race')}>
          <span aria-hidden>
            <Sky flyers={ON_THE_WAY} flying />
          </span>
          <span className="game-hero-txt">
            <span className="game-name">{nightFlight()}</span>
            <span className="game-about">
              {L(
                'Αγώνας τακτικών με φίλους (2 έως 12 παίκτες) ή σόλο: λύσε τις ίδιες ασκήσεις και φτάσε πρώτος στο φεγγάρι',
                'Live tactics race with friends (2 to 12 players) or solo: solve the same puzzles and reach the moon first',
              )}
            </span>
            <span className="game-hero-tags">
              <span className="owl-score">
                <Users className="ic ic-sm" aria-hidden />
                {L('Με φίλους & Σόλο', 'With friends & Solo')}
              </span>
              {(Object.keys(LEVELS) as RaceLevel[]).map((v) => {
                const best = finished(records[`race:${v}`]);
                return (
                  best && (
                    <span key={v} className="owl-score tnum">
                      <Trophy className="ic ic-sm" aria-hidden />
                      {LEVELS[v]()} {flightTime(best.ms!)}
                    </span>
                  )
                );
              })}
            </span>
          </span>
        </button>

        <button type="button" className="game-hero is-quiz" onClick={() => onOpen('quiz')}>
          <WiseOwlArt />
          <span className="game-hero-txt">
            <span className="game-name">{wiseOwl()}</span>
            <span className="game-about">
              {L(
                'Ζωντανό σκακιστικό quiz για φίλους ή για τάξη: 4 επιλογές ή μια κίνηση που πρέπει να βρουν',
                'Live chess quiz for friends or a class: 4 options, or a move to find',
              )}
            </span>
            <span className="game-hero-tags">
              <span className="owl-score">
                <Feather className="ic ic-sm" aria-hidden />
                {L('Βλέπεις τι απάντησε και τι σκέφτηκε ο καθένας', 'You see what each one answered and thought')}
              </span>
            </span>
          </span>
        </button>

        <button type="button" className="game-hero is-blindfold" onClick={() => onOpen('blindfold')}>
          <BlindfoldArt />
          <span className="game-hero-txt">
            <span className="game-name">{blindfoldChess()}</span>
            <span className="game-about">
              {L(
                'Παίξε με μια κουκουβάγια ή με φίλο χωρίς κομμάτια ή χωρίς σκακιέρα: γράψε τις κινήσεις ή πες τες',
                'Play an owl or a friend without pieces or without a board: type your moves or say them',
              )}
            </span>
            <span className="game-hero-tags">
              <span className="owl-score">
                <EyeOff className="ic ic-sm" aria-hidden />
                {L('Άδεια σκακιέρα · Χωρίς σκακιέρα', 'No pieces · No board')}
              </span>
            </span>
          </span>
        </button>
      </div>
      <Sheets />
    </div>
  );
}

/** What everyone answered in the quizzes and races the user hosted. */
function Sheets() {
  const [list, setList] = useState<SheetListItem[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => void api.get<{ sheets: SheetListItem[] }>('/api/answers').then((r) => setList(r.sheets), reportError);
  useEffect(load, []);
  if (!list.length) return null;
  return (
    <section className="ans-list">
      <h2>{L('Φύλλα απαντήσεων', 'Answer sheets')}</h2>
      <p>{L('Τι απάντησε ο καθένας στα παιχνίδια που φιλοξένησες. Μένουν μόνο σε αυτόν τον υπολογιστή.', 'What each one answered in the games you hosted. They stay only on this computer.')}</p>
      <ul>
        {list.map((s) => (
          <li key={s.id}>
            <button type="button" onClick={() => setOpen(s.id)}>
              {s.kind === 'quiz' ? <Feather className="ic" aria-hidden /> : <Moon className="ic" aria-hidden />}
              <b>{sheetGame(s.kind)}</b>
              <span>{sheetWhen(s.at)}</span>
              <span className="tnum">
                {Lv('{n} παίκτες', '{n} players', { n: s.players })} · {Lv('{n} ερωτήσεις', '{n} questions', { n: s.questions })}
              </span>
              <ChevronRight className="ic" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {open && createPortal(<SheetDialog id={open} onClose={() => setOpen(null)} onDeleted={load} />, document.body)}
    </section>
  );
}

/** Direct launcher for Wise Owl live chess quiz: starts a new quiz room, opens in active Shared Analysis, or joins by link/code. */
function WiseOwlEntry() {
  const ui = useApp((s) => (s.settings?.ui ?? {}) as Record<string, unknown>);
  const shareOpen = useApp((s) => s.shareSessionOpen);
  const launchShareQuiz = useApp((s) => s.launchShareQuiz);
  const [joinInput, setJoinInput] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const playerName = () =>
    accountOf(ui)?.name || (((ui.friend as { name?: string } | undefined)?.name ?? '') as string).trim() || L('Φίλος', 'Friend');

  const join = () => {
    setErr(null);
    const id = parseQuizLink(joinInput);
    if (!id) {
      setErr(L('Λάθος link ή κωδικός δωματίου (8 γράμματα και ψηφία).', 'Invalid room link or code (8 letters and digits).'));
      return;
    }
    launchShareQuiz({ mode: 'join', server: playServer(ui), id, name: playerName() });
  };

  return (
    <div className="games">
      <div className="panel quiz-launch">
        <div className="quiz-launch-head">
          <BotAvatar bot={owl('oracle')} large mood="happy" />
          <div>
            <h1 className="kb-title">{wiseOwl()}</h1>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              {L(
                'Φτιάξε γρήγορα ερώτηση με 4 επιλογές ή εύρεση κίνησης από οποιαδήποτε θέση ή από τα Τακτικά. Οι φίλοι μπαίνουν με link χωρίς λογαριασμό και απαντούν σε δική τους σκακιέρα χωρίς μηχανή. Βλέπεις τι απάντησε ο καθένας, με τη βαριάντα του.',
                'Create a 4-option or find-the-move question from any position or from Tactics. Friends join with a link and no account, and answer on a board of their own with no engine. You see what each one answered, with their line.',
              )}
            </p>
          </div>
        </div>

        <div className="quiz-launch-actions">
          {shareOpen ? (
            <>
              <button type="button" className="btn btn-primary btn-lg" onClick={() => launchShareQuiz({ mode: 'host' })}>
                <Feather className="ic" aria-hidden />
                {L('Άνοιξε Quiz στην ενεργή Κοινή Ανάλυση', 'Open Quiz in active Shared Analysis')}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => launchShareQuiz({ mode: 'new' })}>
                <Radio className="ic ic-sm" aria-hidden />
                {L('Νέο δωμάτιο Quiz', 'New Quiz room')}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-primary btn-lg" onClick={() => launchShareQuiz({ mode: 'new' })}>
              <Feather className="ic" aria-hidden />
              {L('Ξεκίνα δωμάτιο Quiz', 'Start Quiz room')}
            </button>
          )}
        </div>

        <div className="quiz-launch-join">
          <span className="faint small">{L('Ή μπες σε υπάρχον δωμάτιο Quiz:', 'Or join an existing Quiz room:')}</span>
          <div className="race-join-row">
            <input
              className="input"
              value={joinInput}
              placeholder={L('Link ή κωδικός δωματίου (π.χ. abcd efgh)', 'Room link or code (e.g. abcd efgh)')}
              onChange={(e) => {
                setJoinInput(e.target.value);
                setErr(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') join();
              }}
            />
            <button type="button" className="btn btn-secondary" disabled={!joinInput.trim()} onClick={join}>
              <Link2 className="ic ic-sm" aria-hidden />
              {L('Μπες', 'Join')}
            </button>
          </div>
          {err && <p className="tx-type-err">{err}</p>}
        </div>

        <p className="faint small" style={{ margin: 0 }}>
          {L(
            'Η Σοφή κουκουβάγια παραμένει επίσης διαθέσιμη μέσα σε κάθε Κοινή ανάλυση για καθηγητές και μαθήματα.',
            'Wise Owl also stays available inside every Shared Analysis room for teachers and lessons.',
          )}
        </p>
      </div>
      {/* in the room of the lesson, if one is open with this user as its host */}
      <QuizSets onStart={(set) => launchShareQuiz({ mode: shareOpen && [...hosting].some((tab) => tab.startsWith('share-')) ? 'host' : 'new', set })} />
    </div>
  );
}

/** What was missed in a game, once more and without a clock. */
function Retry({ ids, active, commandsRef, onBack }: { ids: string[]; active: boolean; commandsRef: CommandsRef; onBack: () => void }) {
  const feed = useMemo(() => idsFeed(`again-${ids.join()}`, ids), [ids]);
  return (
    <SolverView
      feed={feed}
      mode="replay"
      active={active}
      commandsRef={commandsRef}
      empty={
        <EmptyState
          icon={RotateCcw}
          title={L('Τα ξαναέλυσες όλα', 'You went through them all')}
          action={
            <button type="button" className="btn btn-primary" onClick={onBack}>
              {L('Πίσω στο παιχνίδι', 'Back to the game')}
            </button>
          }
        />
      }
      side={() => (
        <div className="panel tx-stats">
          <p className="faint tx-note">{L('Δεν αλλάζει ο βαθμός σου.', 'Your rating does not change.')}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
            <ArrowLeft className="ic" aria-hidden />
            {L('Πίσω στο παιχνίδι', 'Back to the game')}
          </button>
        </div>
      )}
    />
  );
}
