/**
 * "Improve" tab: opens on a hub of 5 cards (Tactics, Openings, Endgames, Strategy, Coordinates), each with
 * a corner of a real board and the progress of the user. Entering any section replaces the
 * stacked bars with a single compact row: "<- Improve" + subtle quick-switcher + section tools.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  BookOpen,
  Compass,
  Crown,
  GraduationCap,
  Grid3x3,
  Puzzle,
  Swords,
} from 'lucide-react';
import { L, Lv, fmtNum } from '../i18n.ts';
import { useOnShow } from '../idle.ts';
import { useApp, type Tab } from '../store.ts';
import { useAssistantStore } from '../assistant/store.ts';
import { BoardCorner, Hub, HubBar, HubNav, type Corner, type HubItem } from '../components/Hub.tsx';
import { sectionName, sectionNote, type Section } from '../tactics/sections.ts';
import { Coordinates } from '../tactics/Coordinates.tsx';
import { GameLessons } from '../tactics/GameLessons.tsx';
import { EndgameCourse } from '../tactics/EndgameCourse.tsx';
import { OpeningsPage } from '../tactics/OpeningsPage.tsx';
import { endgameLessonsApi, useEndgameSeen } from '../tactics/endgameLessons.ts';
import { gamesApi, useGameProgress } from '../tactics/gameLessons.ts';
import { setUiLater, useTactics } from '../tactics/store.ts';
import { EndgamePlay } from '../play/EndgamePlay.tsx';
import { TacticsWindow } from './TacticsWindow.tsx';

type TacticsTab = Extract<Tab, { kind: 'tactics' }>;
type ImprovePage = 'tactics' | 'openings' | 'endgame' | 'strategy' | 'coordinates';

const PAGES: readonly ImprovePage[] = ['tactics', 'openings', 'endgame', 'strategy', 'coordinates'];
const ICONS: Record<ImprovePage, typeof Puzzle> = {
  tactics: Puzzle,
  openings: BookOpen,
  endgame: Crown,
  strategy: Compass,
  coordinates: Grid3x3,
};

function pageName(p: ImprovePage): string {
  if (p === 'openings') return L('Ανοίγματα', 'Openings');
  if (p === 'coordinates') return L('Συντεταγμένες', 'Coordinates');
  return sectionName(p as Section);
}

function pageNote(p: ImprovePage): string {
  if (p === 'openings') return L('Εκπαίδευση ρεπερτορίου ανοιγμάτων', 'Opening repertoire training');
  if (p === 'coordinates') return L('Εξάσκηση στις συντεταγμένες της σκακιέρας', 'Chessboard coordinate trainer');
  return sectionNote(p as Section);
}

function pageText(p: ImprovePage): string {
  if (p === 'tactics') return L('Puzzles με βαθμολογία Glicko-2, έξυπνη επανάληψη, κύκλοι Woodpecker και γύροι χρόνου', 'Solve Glicko-2 puzzles, spaced review, cycles, and timed runs');
  if (p === 'openings') return L('Χτίσε ρεπερτόριο με Leela + Maia ή εξασκήσου στις δικές σου γραμμές', 'Build your repertoire with Leela + Maia or drill your own lines');
  if (p === 'endgame') return L('Μάθε βασικά ματ και φινάλε ή παίξε κρίσιμες θέσεις ενάντια στη μηχανή', 'Master essential checkmates and endgames, or play them vs engine');
  if (p === 'strategy') return L('Σχολιασμένες παρτίδες με διαδραστικές στιγμές «τι θα έπαιζες;»', 'Annotated master games with interactive “what would you play?” moments');
  return L('Βρες και ονόμασε τετράγωνα γρήγορα στη σκακιέρα', 'Find & name squares fast on the board');
}

const CORNERS: Record<ImprovePage, Corner> = {
  // the knight came from g5 and attacks the king and the queen
  tactics: { rows: ['r.bq...k', 'pp...Npp', '..n.....', '..b.p...'], file: 0, rank: 8, marks: ['g5', 'f7'] },
  openings: { rows: ['p....', '..P..', '...N.', 'PP.PP'], file: 2, rank: 5, marks: ['f3'] },
  // the king goes in front of its pawn
  endgame: { rows: ['..k..', '.....', '..K..', '..P..'], file: 2, rank: 8, marks: ['d5', 'e6'] },
  // a square that no pawn can take back
  strategy: { rows: ['p...p', '..p..', '..Np.', '...P.'], file: 1, rank: 7, marks: ['d5'] },
  coordinates: { rows: ['.....', '.....', '.....', '.....'], file: 2, rank: 6, marks: ['e4'], named: true },
};

export function ImproveWindow({ tab, active }: { tab: TacticsTab; active: boolean }) {
  const savedRaw = useApp((s) => (s.settings?.ui as Record<string, unknown> | undefined)?.improvePage);
  const library = useApp((s) => s.library);
  const coordsBestMap = useApp((s) => (s.settings?.ui as Record<string, unknown> | undefined)?.coordsBest as Record<string, number> | undefined);
  const pendingTraining = useAssistantStore((s) => s.pendingTraining);

  const [page, setPage] = useState<ImprovePage | 'hub'>(() => (tab.deck !== undefined ? 'tactics' : 'hub'));
  const prevSavedRef = useRef<unknown>(savedRaw);

  // React to external jumps (e.g. NightFlight "Get puzzles", Assistant "start_training", Mistake Bank deck)
  useEffect(() => {
    if (savedRaw === prevSavedRef.current) return;
    prevSavedRef.current = savedRaw;
    if (savedRaw === 'hub') setPage('hub');
    else if (PAGES.includes(savedRaw as ImprovePage)) setPage(savedRaw as ImprovePage);
  }, [savedRaw]);

  useEffect(() => {
    if (tab.deck !== undefined) setPage('tactics');
  }, [tab.deck, tab.deckSeq]);

  useEffect(() => {
    if (!pendingTraining) return;
    const { page: next, ...rest } = pendingTraining;
    setPage(next);
    // the Tactics page takes a request with a mode, a theme or a level
    if (next !== 'tactics' || !Object.keys(rest).length) useAssistantStore.getState().setPendingTraining(null);
  }, [pendingTraining]);

  // the progress on the cards
  const { puzzles, ratings, due, streak } = useTactics();
  const endgameSeen = useEndgameSeen();
  const gameProgress = useGameProgress();
  const [endgameTotal, setEndgameTotal] = useState(36);
  const [strategyTotal, setStrategyTotal] = useState(50);

  useOnShow(active, () => {
    const t = useTactics.getState();
    void t.checkPuzzles().catch(() => {});
    if (!t.ratings) void t.refresh().catch(() => {});
    void endgameLessonsApi
      .list()
      .then((r) => setEndgameTotal(r.items.length))
      .catch(() => {});
    void gamesApi
      .list()
      .then((r) => setStrategyTotal(r.items.length))
      .catch(() => {});
  });

  const endgameDone = endgameSeen.seen.length;
  const strategyDone = useMemo(() => Object.values(gameProgress).filter((p) => p?.done).length, [gameProgress]);
  const openingsCount = useMemo(() => library.filter((d) => d.games > 0).length, [library]);
  const coordsBest = useMemo(() => {
    if (!coordsBestMap || typeof coordsBestMap !== 'object') return 0;
    const vals = Object.values(coordsBestMap).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return vals.length ? Math.max(...vals) : 0;
  }, [coordsBestMap]);

  const lessons = (done: number, total: number) => (
    <HubBar done={done} total={total}>
      {Lv('{done}/{total} μαθήματα', '{done}/{total} lessons', { done, total })}
    </HubBar>
  );
  const progress: Record<ImprovePage, ReactNode> = {
    tactics: (
      <>
        {(puzzles ?? 0) > 0 && ratings?.standard && <span>{Lv('Βαθμός {n}', 'Rating {n}', { n: Math.round(ratings.standard.rating) })}</span>}
        {due > 0 && <span className="is-due">{Lv('{n} για επανάληψη', '{n} for review', { n: fmtNum(due) })}</span>}
        {streak > 0 && (
          <span>
            {L('Σερί ημερών', 'Day streak')} {fmtNum(streak)}
          </span>
        )}
      </>
    ),
    openings: openingsCount > 0 && (
      <span>
        {L('Βάσεις', 'Databases')} {fmtNum(openingsCount)}
      </span>
    ),
    endgame: lessons(endgameDone, endgameTotal),
    strategy: lessons(strategyDone, strategyTotal),
    coordinates: coordsBest > 0 && <span>{Lv('Καλύτερο {n}', 'Best {n}', { n: coordsBest })}</span>,
  };

  const openPage = (next: ImprovePage | 'hub') => {
    setPage(next);
    prevSavedRef.current = next;
    setUiLater({ improvePage: next });
  };

  // each page mounts on first open and stays mounted (preserves the active puzzle)
  const visited = useRef(new Set<ImprovePage>());
  if (page !== 'hub') visited.current.add(page);
  // single nav bar when inside a section: "<- Improve" + subtle quick-switcher + section modes/tools
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);

  const items: HubItem<ImprovePage>[] = PAGES.map((p) => ({
    id: p,
    icon: ICONS[p],
    name: pageName(p),
    text: pageText(p),
    note: pageNote(p),
    progress: progress[p],
    art: <BoardCorner {...CORNERS[p]} />,
    guide: `nav-${p}`,
  }));

  return (
    <div className="improve">
      {page !== 'hub' && (
        <HubNav title={L('Βελτίωση', 'Improve')} items={items} value={page} onOpen={(p) => openPage(p ?? 'hub')} guide="improve">
          <div className="imp-slot" ref={setSlot} />
        </HubNav>
      )}

      <div className="improve-body">
        {page === 'hub' && (
          <Hub
            title={L('Βελτίωση', 'Improve')}
            note={L('Τακτικά, ανοίγματα, φινάλε, στρατηγική και συντεταγμένες σε ένα μέρος', 'Tactics, openings, endgames, strategy and board vision in one place')}
            items={items}
            onOpen={openPage}
            guide="improve"
          />
        )}

        {PAGES.filter((s) => visited.current.has(s)).map((s) => (
          <div key={s} className={`improve-page${s === page ? ' on' : ''}`} data-guide={`page-${s}`} role="tabpanel" aria-label={pageName(s)}>
            {s === 'openings' ? (
              <OpeningsPage active={active && s === page} slot={s === page ? slot : null} />
            ) : s === 'strategy' ? (
              <div className="subpages">
                <div className="subpages-body">
                  <GameLessons active={active && s === page} />
                </div>
              </div>
            ) : s === 'endgame' ? (
              <EndgamePage tab={tab} active={active && s === page} slot={s === page ? slot : null} />
            ) : s === 'coordinates' ? (
              <div className="tx txk tk-slotted coords-page">
                <Coordinates active={active && s === page} />
              </div>
            ) : (
              <TacticsWindow tab={tab} active={active && s === page} section="tactics" slot={s === page ? slot : null} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

type EndgameView = 'course' | 'play';

/**
 * Endgames, in two parts: (a) lessons, from basic checkmates to studies, viewed as annotated games
 * (default); (b) play against the computer ("Play the position"), with access to collection
 * drills as well. Its toggle portals cleanly into the single Improve bar so no 2nd bar stacks below.
 */
function EndgamePage({ tab, active, slot }: { tab: TacticsTab; active: boolean; slot: HTMLElement | null }) {
  const saved = useApp((s) => (s.settings?.ui as Record<string, unknown> | undefined)?.endgameView);
  const view: EndgameView = saved === 'play' ? 'play' : 'course';
  // collection drills (the former Endgames page), inside the play section
  const [exercises, setExercises] = useState(false);
  const visited = useRef(new Set<string>());
  visited.current.add(view === 'play' && exercises ? 'exercises' : view);

  const switcher = (
    <div className="imp-modes" data-guide="endgame" role="tablist" aria-label={L('Φινάλε', 'Endgames')}>
      <span className="imp-vr" aria-hidden />
      <button type="button" role="tab" aria-pressed={view === 'course'} aria-selected={view === 'course'} onClick={() => setUiLater({ endgameView: 'course' })}>
        <GraduationCap size={14} aria-hidden />
        {L('Μαθήματα φινάλε', 'Endgame lessons')}
      </button>
      <button type="button" role="tab" aria-pressed={view === 'play'} aria-selected={view === 'play'} onClick={() => (view === 'play' ? setExercises(false) : setUiLater({ endgameView: 'play' }))}>
        <Swords size={14} aria-hidden />
        {L('Παιχνίδι εναντίον του υπολογιστή', 'Play against the computer')}
      </button>
      {view === 'play' && exercises && (
        <button type="button" className="imp-back-inline" onClick={() => setExercises(false)}>
          <ArrowLeft size={14} aria-hidden />
          {L('Πίσω στις θέσεις', 'Back to the positions')}
        </button>
      )}
    </div>
  );

  return (
    <div className="subpages">
      {slot ? createPortal(switcher, slot) : null}
      {visited.current.has('course') && (
        <div className="subpages-body" hidden={view !== 'course'}>
          <EndgameCourse active={active && view === 'course'} />
        </div>
      )}
      {visited.current.has('play') && (
        <div className="subpages-body" hidden={view !== 'play' || exercises}>
          <EndgamePlay active={active && view === 'play' && !exercises} onExercises={() => setExercises(true)} />
        </div>
      )}
      {visited.current.has('exercises') && (
        <div className="subpages-body" hidden={view !== 'play' || !exercises}>
          <TacticsWindow tab={tab} active={active && view === 'play' && exercises} section="endgame" />
        </div>
      )}
    </div>
  );
}
