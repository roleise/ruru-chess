/**
 * "Play" tab: opens on a page of cards (components/Hub.tsx): Friend (a game with a person, via link or Friends), Bots,
 * Tournaments (private, on real boards) and Minigames. Each category mounts the first time it is shown and then stays
 * mounted, so a game in one keeps going while another is open.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { Bot, Gamepad2, Trophy, Users } from 'lucide-react';
import { owl, OWLS } from '../../core/play/owls.ts';
import { flightTime } from '../../core/race.ts';
import { Hub, HubNav, type HubItem } from '../components/Hub.tsx';
import { L, Lv } from '../i18n.ts';
import { useOnShow } from '../idle.ts';
import { BotFace, FistBump } from '../play/faces.tsx';
import type { BlindfoldMode } from '../play/session.ts';
import { finished } from '../race/NightFlight.tsx';
import { useApp } from '../store.ts';
import { tacticsApi, type RunRow } from '../tactics/api.ts';
import { PLAY_CATS, type PlayCat } from '../uiPrefs.ts';
import { gameInProgress } from '../social/social.ts';
import { BotsWindow } from './BotsWindow.tsx';
import { FriendWindow, hasSavedRoom } from './FriendWindow.tsx';
import { MinigamesWindow } from './MinigamesWindow.tsx';
import { useTour, watchTournaments } from '../tournament/store.ts';
import { progressText } from '../tournament/texts.ts';
import { TournamentCrumb, TournamentsWindow } from '../tournament/TournamentsWindow.tsx';

/** Four of the rivals. */
const Rivals = () => (
  <span className="hub-art is-owls" aria-hidden>
    {['chick', 'student', 'attacker', 'master'].map((id) => (
      <i key={id}>
        <BotFace bot={owl(id)} mood="happy" />
      </i>
    ))}
  </span>
);

/** The way to the cup. */
const Bracket = () => (
  <span className="hub-art is-cup" aria-hidden>
    <svg width="156" height="124" viewBox="0 0 156 124">
      <path d="M42 16h9v28h-9M51 30h9M42 80h9v28h-9M51 94h9M96 30h9v64h-9M105 62h9" />
      {[
        [6, 8],
        [6, 36],
        [6, 72],
        [6, 100],
        [60, 22],
        [60, 86],
      ].map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="36" height="16" rx="4" />
      ))}
      <path className="cup" d="M120 48h24v9a12 12 0 0 1-24 0zM120 51h-6c0 8 3 11 8 12M144 51h6c0 8-3 11-8 12M132 69v7M125 79h14v5h-14z" />
    </svg>
  </span>
);

/** The sky of Night Flight. */
const Night = () => (
  <span className="hub-art is-night" aria-hidden>
    <b />
    {['oracle', 'chick'].map((id) => (
      <i key={id}>
        <BotFace bot={owl(id)} mood="happy" />
      </i>
    ))}
  </span>
);

function useCards(active: boolean): HubItem<PlayCat>[] {
  const ui = useApp((s) => (s.settings?.ui ?? {}) as { friend?: { tc?: string } });
  const tournaments = useTour((s) => s.list);
  const [records, setRecords] = useState<Record<string, RunRow>>({});
  useOnShow(active, () => {
    watchTournaments();
    void tacticsApi.records().then(setRecords, () => {});
  });

  const tour = tournaments?.find((t) => !t.broken && t.progress.kind === 'round');
  const flight = ['hard', 'medium', 'easy'].map((v) => finished(records[`race:${v}`])).find(Boolean);
  return [
    {
      id: 'match',
      icon: Users,
      name: L('Φίλος', 'Friend'),
      text: L('Κάλεσε φίλο, ομάδα ή όποιον θες με ένα link, χωρίς λογαριασμό', 'Invite a friend, a team or anyone by link, with no account'),
      progress: ui.friend?.tc && <span>{Lv('Τελευταία φορά {tc}', 'Last time {tc}', { tc: ui.friend.tc.replace('+', ' + ') })}</span>,
      art: (
        <span className="hub-art is-bump" aria-hidden>
          <FistBump />
        </span>
      ),
    },
    {
      id: 'bots',
      icon: Bot,
      name: L('Bots', 'Bots'),
      text: Lv('{n} κουκουβάγιες με δικό τους χαρακτήρα, από αρχάρια ως πολύ δυνατή', '{n} owls with a character of their own, from a beginner to a very strong one', { n: OWLS.length }),
      art: <Rivals />,
    },
    {
      id: 'tournaments',
      icon: Trophy,
      name: L('Τουρνουά', 'Tournaments'),
      text: L('Για φίλους, σύλλογο ή τάξη: ελβετικό, όλοι με όλους ή νοκ άουτ, με ζευγάρια και κατάταξη', 'For friends, a club or a class: Swiss, round-robin or knockout, with pairings and standings'),
      progress: tour && !tour.broken && (
        <>
          <span>{tour.name}</span>
          <span>{progressText(tour.format, tour.progress)}</span>
        </>
      ),
      art: <Bracket />,
    },
    {
      id: 'minigames',
      icon: Gamepad2,
      name: L('Minigames', 'Minigames'),
      text: L('Νυχτερινή πτήση, Σοφή κουκουβάγια και Τυφλό Σκάκι, με φίλους, με την τάξη ή σόλο', 'Night Flight, Wise Owl and Blindfold Chess, with friends, with a class or alone'),
      progress: flight && <span>{Lv('Καλύτερη πτήση {time}', 'Best flight {time}', { time: flightTime(flight.ms!) })}</span>,
      art: <Night />,
    },
  ];
}

export function PlayWindow({ active }: { active: boolean }) {
  const chosen = useApp((s) => s.playCat);
  const visited = useRef(new Set<PlayCat>());
  const wasActive = useRef(false);
  /** place in the row for the breadcrumb of an open minigame */
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  /** how the user plays with friends now: Blindfold Chess, a minigame, opens Friend without the pieces */
  const [blind, setBlind] = useState<BlindfoldMode>('off');
  let cat = chosen;
  // a match in progress always opens Friend, whatever was shown last (before Friend has ever
  // mounted, its remembered room is the only sign of one)
  if (active && !wasActive.current && cat !== 'match' && (gameInProgress() || (!visited.current.has('match') && hasSavedRoom()))) cat = 'match';
  if (cat) visited.current.add(cat);

  useLayoutEffect(() => {
    wasActive.current = active;
    if (cat !== chosen) useApp.setState({ playCat: cat });
  });

  const cards = useCards(active && !cat);
  const open = (c: PlayCat | null) => useApp.setState({ playCat: c });

  return (
    <div className="improve">
      {cat && (
        <HubNav title={L('Παίξε', 'Play')} items={cards} value={cat} onOpen={open}>
          {cat === 'tournaments' && <TournamentCrumb />}
          {cat === 'minigames' && <div className="imp-slot" ref={setSlot} />}
        </HubNav>
      )}
      <div className="improve-body">
        {!cat && <Hub title={L('Παίξε', 'Play')} note={L('Φίλοι, bots, τουρνουά και minigames σε ένα μέρος', 'Friends, bots, tournaments and minigames in one place')} items={cards} onOpen={open} />}
        {PLAY_CATS.filter((c) => visited.current.has(c)).map((c) => (
          <div key={c} className={`improve-page${c === cat ? ' on' : ''}`} role="tabpanel" aria-label={cards.find((x) => x.id === c)?.name}>
            {c === 'match' && <FriendWindow active={active && c === cat} blind={blind} onBlind={setBlind} />}
            {c === 'bots' && <BotsWindow active={active && c === cat} />}
            {c === 'tournaments' && <TournamentsWindow />}
            {c === 'minigames' && (
              <MinigamesWindow
                active={active && c === cat}
                slot={slot}
                onBlindFriend={() => {
                  if (blind === 'off') setBlind('board');
                  open('match');
                }}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
