/**
 * "New tournament" in two steps: mode (In-app vs OTB) and who plays (Bots, Friends/teams, saved class, or
 * typing/pasting names with optional Elo), then the clock, time available, and format the assistant suggests.
 */
import { useEffect, useState } from 'react';
import { Bot, Check, ChevronLeft, ChevronRight, CircleAlert, ClipboardList, Dices, GripVertical, Minus, Plus, School, Swords, UserPlus, Users, X } from 'lucide-react';
import { advise, type Estimate } from '../../core/tournament/advisor.ts';
import type { TournamentMode } from '../../core/tournament/doc.ts';
import { bracketSize } from '../../core/tournament/knockout.ts';
import { localIsoDate } from '../../core/otb.ts';
import { cleanName, nameKey } from '../../core/tournament/names.ts';
import type { Format, TournamentBot } from '../../core/tournament/types.ts';
import { api, ApiError } from '../api.ts';
import { Segmented } from '../components/ui/Segmented.tsx';
import { NumberInput } from '../components/ui.tsx';
import { L, Lv } from '../i18n.ts';
import { LEELA_BOT, OWLS } from '../../core/play/owls.ts';
import { useLc0 } from '../play/lc0.ts';
import { eloTag } from '../play/PlayGame.tsx';
import { useSocial, socialSend } from '../social/social.ts';
import { MAX_NAME, NameAdd, type ParsedPlayerEntry } from './NameAdd.tsx';
import { goTo, loadList, useTour } from './store.ts';
import { errorText, formatName } from './texts.ts';

interface Entry {
  name: string;
  rating: string;
  bot?: TournamentBot;
}
type Source = 'bots' | 'friends' | 'class';
type Seeding = 'lot' | 'rating' | 'manual';

const MAX_PLAYERS = 500;
const CLOCKS = [
  { minutes: 3, increment: 2 },
  { minutes: 5, increment: 3 },
  { minutes: 10, increment: 5 },
  { minutes: 15, increment: 10 },
];
const OTB_CLOCKS = [
  { minutes: 15, increment: 10 },
  { minutes: 30, increment: 30 },
  { minutes: 60, increment: 30 },
  { minutes: 90, increment: 30 },
];
const FORMATS: Format[] = ['swiss', 'rr', 'ko', 'dko'];

const ratingOk = (r: string) => r.trim() === '' || (/^\d{1,4}$/.test(r.trim()) && Number(r) <= 4000);
const roundsText = (n: number) => (n === 1 ? L('γύρος', 'round') : L('γύροι', 'rounds'));
/** a whole number from an input, kept between lo and hi */
function Pick({ names, players, onToggle, onAll, onNone }: { names: string[]; players: Entry[]; onToggle: (n: string, on: boolean) => void; onAll: () => void; onNone: () => void }) {
  const keys = new Set(players.map((p) => nameKey(p.name)));
  return (
    <>
      <div className="tour-inrow end">
        <button type="button" className="kb-link" onClick={onAll}>
          {L('Όλα', 'All')}
        </button>
        <span className="tour-muted">·</span>
        <button type="button" className="kb-link" onClick={onNone}>
          {L('Κανένα', 'None')}
        </button>
      </div>
      <ul className="tour-pick">
        {names.map((n) => {
          const on = keys.has(nameKey(n));
          return (
            <li key={n} className={on ? '' : 'off'}>
              <label className="kb-check">
                <input type="checkbox" checked={on} onChange={(e) => onToggle(n, e.target.checked)} />
                {n}
              </label>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function FriendsSource({ players, onToggle, setAll }: { players: Entry[]; onToggle: (n: string, on: boolean) => void; setAll: (names: string[], on: boolean) => void }) {
  const status = useSocial((s) => s.status);
  const me = useSocial((s) => s.me);
  const friends = useSocial((s) => s.friends).filter((f) => f.state === 'friend');
  const teams = useSocial((s) => s.teams).filter((t) => t.state === 'member');
  const info = useSocial((s) => s.teamInfo);
  const [team, setTeam] = useState('');
  const chosen = team || teams[0]?.id || '';
  useEffect(() => {
    if (status === 'open' && chosen && !info[chosen]) socialSend({ t: 'team_get', team: chosen });
  }, [status, chosen, info]);

  if (status !== 'open') {
    return <p className="tour-note">{L('Συνδέσου στους Φίλους για να διαλέξεις φίλους εδώ, ή γράψε ονόματα από κάτω.', 'Sign in to Friends to pick friends here, or type names below.')}</p>;
  }

  const myName = me ? cleanName(me.name).slice(0, MAX_NAME) : '';
  const keys = new Set(players.map((p) => nameKey(p.name)));
  const meIn = Boolean(myName && keys.has(nameKey(myName)));
  const friendNames = [...new Set(friends.map((f) => cleanName(f.name).slice(0, MAX_NAME)).filter(Boolean))];
  const teamNames = chosen && info[chosen] ? [...new Set(info[chosen].members.map((m) => cleanName(m.name).slice(0, MAX_NAME)).filter(Boolean))] : null;

  return (
    <>
      {myName && (
        <div className="tour-me-row">
          <span className="tour-muted small">{L('Ο λογαριασμός σου:', 'Your account:')} <b>{myName}</b></span>
          <button type="button" className="kb-btn sm" disabled={meIn} onClick={() => onToggle(myName, true)}>
            <UserPlus size={13} aria-hidden />
            {meIn ? L('Προστέθηκες', 'Added') : L('Πρόσθεσέ με', 'Add me')}
          </button>
        </div>
      )}
      {friendNames.length > 0 ? (
        <Pick names={friendNames} players={players} onToggle={onToggle} onAll={() => setAll(friendNames, true)} onNone={() => setAll(friendNames, false)} />
      ) : (
        <p className="tour-note">{L('Δεν έχεις φίλους στη λίστα ακόμα. Πρόσθεσε παίκτες από κάτω.', 'You have no friends in your list yet. Add players below.')}</p>
      )}
      {teams.length > 0 && (
        <div className="tour-team-sub">
          <span className="tour-muted small b">{L('Ομάδες μελέτης', 'Study teams')}</span>
          <select className="kb-input" value={chosen} aria-label={L('Ομάδα', 'Team')} onChange={(e) => setTeam(e.target.value)}>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {teamNames ? (
            <Pick names={teamNames} players={players} onToggle={onToggle} onAll={() => setAll(teamNames, true)} onNone={() => setAll(teamNames, false)} />
          ) : (
            <p className="tour-note">{L('Φόρτωση…', 'Loading…')}</p>
          )}
        </div>
      )}
    </>
  );
}

function BotsSource({
  players,
  onToggleBot,
  onSetAllBots,
  onAddCustomBot,
}: {
  players: Entry[];
  onToggleBot: (entry: Entry, on: boolean) => void;
  onSetAllBots: (entries: Entry[], on: boolean) => void;
  onAddCustomBot: (name: string, elo: number) => void;
}) {
  const lc0 = useLc0();
  const [customName, setCustomName] = useState('');
  const [customElo, setCustomElo] = useState('1600');

  const presets: Entry[] = [
    ...OWLS.map((b) => ({
      name: L(b.name[0], b.name[1]),
      rating: String(b.elo),
      bot: { botId: b.id, elo: b.elo },
    })),
    ...(lc0?.leela
      ? [{ name: 'Leela', rating: String(LEELA_BOT.elo), bot: { botId: 'leela', elo: LEELA_BOT.elo } }]
      : []),
  ];

  const keys = new Set(players.map((p) => nameKey(p.name)));
  const eloNum = Math.max(600, Math.min(3190, Math.round(Number(customElo) || 1600)));

  const handleAddCustom = () => {
    const base = cleanName(customName) || `Bot ${eloNum}`;
    let candidate = base.slice(0, MAX_NAME);
    let idx = 2;
    while (keys.has(nameKey(candidate))) {
      candidate = `${base.slice(0, MAX_NAME - 4)} #${idx++}`;
    }
    onAddCustomBot(candidate, eloNum);
    setCustomName('');
  };

  return (
    <>
      <div className="tour-inrow end">
        <button type="button" className="kb-link" onClick={() => onSetAllBots(presets, true)}>
          {L('Όλα', 'All')}
        </button>
        <span className="tour-muted">·</span>
        <button type="button" className="kb-link" onClick={() => onSetAllBots(presets, false)}>
          {L('Κανένα', 'None')}
        </button>
      </div>
      <ul className="tour-pick">
        {presets.map((b) => {
          const on = keys.has(nameKey(b.name));
          return (
            <li key={b.bot!.botId} className={on ? '' : 'off'}>
              <label className="kb-check">
                <input type="checkbox" checked={on} onChange={(e) => onToggleBot(b, e.target.checked)} />
                <span>{`${b.name} (${eloTag({ id: b.bot!.botId, elo: b.bot!.elo })})`}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="tour-sep" />
      <div className="tour-bot-custom">
        <span className="tour-muted small b">{L('Προσθήκη bot συγκεκριμένου Elo', 'Add a custom Elo bot')}</span>
        <div className="tour-bot-custom-row">
          <input
            className="kb-input"
            value={customName}
            maxLength={MAX_NAME}
            placeholder={L('Όνομα (π.χ. Bot 1600)', 'Name (e.g. Bot 1600)')}
            onChange={(e) => setCustomName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustom();
              }
            }}
          />
          <input
            className="kb-input tour-bot-elo"
            type="number"
            min={600}
            max={3190}
            step={50}
            value={customElo}
            aria-label="Bot Elo"
            onChange={(e) => setCustomElo(e.target.value)}
          />
          <button type="button" className="kb-btn" onClick={handleAddCustom}>
            <Plus size={14} aria-hidden />
            {L('Προσθήκη bot', 'Add bot')}
          </button>
        </div>
      </div>
    </>
  );
}

function PlayersStep({ s, set }: { s: Form; set: (p: Partial<Form>) => void }) {
  const classes = useTour((x) => x.classes);
  const list = classes && classes !== 'broken' ? classes.classes : [];
  const cls = list.find((c) => c.id === s.classId) ?? list[0];
  const [drag, setDrag] = useState<number | null>(null);
  const has = (n: string) => s.players.some((p) => nameKey(p.name) === nameKey(n));
  const add = (names: string[]) => set({ players: [...s.players, ...names.filter((n) => !has(n)).map((name) => ({ name, rating: '' }))].slice(0, MAX_PLAYERS) });
  const addWithRating = (items: ParsedPlayerEntry[]) => {
    const next = [...s.players, ...items.filter((x) => !has(x.name))].slice(0, MAX_PLAYERS);
    const hasElo = items.some((x) => x.rating !== '');
    set({
      players: next,
      ...(s.mode === 'otb' && hasElo && !s.seedingTouched ? { seeding: 'rating' as Seeding } : {}),
    });
  };
  const toggle = (n: string, on: boolean) => (on ? add([n]) : set({ players: s.players.filter((p) => nameKey(p.name) !== nameKey(n)) }));
  const setAll = (names: string[], on: boolean) => {
    const keys = new Set(names.map(nameKey));
    if (on) add(names);
    else set({ players: s.players.filter((p) => !keys.has(nameKey(p.name))) });
  };
  const toggleBot = (entry: Entry, on: boolean) => {
    if (on) {
      if (has(entry.name)) return;
      set({ players: [...s.players, entry].slice(0, MAX_PLAYERS) });
    } else {
      set({ players: s.players.filter((p) => nameKey(p.name) !== nameKey(entry.name)) });
    }
  };
  const setAllBots = (entries: Entry[], on: boolean) => {
    const keys = new Set(entries.map((e) => nameKey(e.name)));
    if (on) {
      const toAdd = entries.filter((e) => !has(e.name));
      set({ players: [...s.players, ...toAdd].slice(0, MAX_PLAYERS) });
    } else {
      set({ players: s.players.filter((p) => !keys.has(nameKey(p.name))) });
    }
  };
  const addCustomBot = (name: string, elo: number) => {
    if (has(name)) return;
    set({
      players: [...s.players, { name, rating: String(elo), bot: { botId: 'custom', elo } }].slice(0, MAX_PLAYERS),
    });
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= s.players.length || from === to) return;
    const next = [...s.players];
    const [p] = next.splice(from, 1);
    next.splice(to, 0, p);
    set({ players: next });
  };
  const badRating = s.players.some((p) => !ratingOk(p.rating));
  const why = !cleanName(s.name)
    ? L('Γράψε ένα όνομα για το τουρνουά.', 'Write a name for the tournament.')
    : s.players.length < 2
      ? L('Χρειάζονται τουλάχιστον 2 παίκτες.', 'At least 2 players are needed.')
      : badRating
        ? L('Το rating είναι αριθμός από 0 έως 4000.', 'A rating is a number from 0 to 4000.')
        : '';

  const isOtb = s.mode === 'otb';
  const sourceOptions: Array<{ value: Source; label: string; icon: typeof Bot }> = isOtb
    ? [
        ...(list.length > 0 ? [{ value: 'class' as const, label: L('Από τάξη', 'From a class'), icon: School }] : []),
        { value: 'friends' as const, label: L('Φίλοι', 'Friends'), icon: Users },
      ]
    : [
        { value: 'bots' as const, label: L('Bots', 'Bots'), icon: Bot },
        { value: 'friends' as const, label: L('Φίλοι', 'Friends'), icon: Users },
        ...(list.length > 0 ? [{ value: 'class' as const, label: L('Από τάξη', 'From a class'), icon: School }] : []),
      ];
  const activeSource: Source = sourceOptions.some((o) => o.value === s.source) ? s.source : sourceOptions[0].value;

  const switchMode = (mode: TournamentMode) => {
    if (mode === s.mode) return;
    if (mode === 'otb') {
      const humansOnly = s.players.filter((p) => !p.bot);
      set({
        mode: 'otb',
        players: humansOnly,
        source: list.length > 0 ? 'class' : 'friends',
        ...(humansOnly.some((p) => p.rating.trim()) && !s.seedingTouched ? { seeding: 'rating' as Seeding } : {}),
      });
    } else {
      set({
        mode: 'app',
        source: 'bots',
      });
    }
  };

  return (
    <>
      <section className="kb-card tour-namecard">
        <label className="kb-field">
          {L('Όνομα τουρνουά', 'Tournament name')}
          <input className="kb-input" value={s.name} maxLength={80} autoFocus placeholder={L('π.χ. Όμιλος Β2 · Δεκέμβριος', 'e.g. Group B2 · December')} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <div className="kb-field">
          {L('Τύπος', 'Mode')}
          <Segmented<TournamentMode>
            kb
            label={L('Τύπος', 'Mode')}
            value={s.mode}
            onChange={switchMode}
            options={[
              { value: 'app', label: L('Μέσα στην εφαρμογή', 'In-app'), icon: Swords },
              { value: 'otb', label: L('Επιτραπέζιο (OTB)', 'OTB'), icon: ClipboardList },
            ]}
          />
        </div>
        <label className="kb-field">
          {L('Ημερομηνία', 'Date')}
          <input className="kb-input" type="date" value={s.date} required onChange={(e) => set({ date: e.target.value || localIsoDate() })} />
        </label>
      </section>
      <div className="tour-grid2 even">
        <section className="kb-card">
          <div className="kb-card-h">
            <h2>{L('Πρόσθεσε παίκτες', 'Add players')}</h2>
          </div>
          <div className="tour-cardb">
            {sourceOptions.length > 1 && (
              <Segmented<Source>
                kb
                label={L('Από πού', 'From where')}
                value={activeSource}
                onChange={(source) => set({ source })}
                options={sourceOptions}
              />
            )}
            {activeSource === 'class' && cls && (
              <>
                <select className="kb-input" value={cls.id} aria-label={L('Τάξη', 'Class')} onChange={(e) => set({ classId: e.target.value })}>
                  {list.map((c) => (
                    <option key={c.id} value={c.id}>
                      {`${c.name} (${c.kids.length})`}
                    </option>
                  ))}
                </select>
                <Pick names={cls.kids} players={s.players} onToggle={toggle} onAll={() => setAll(cls.kids, true)} onNone={() => setAll(cls.kids, false)} />
              </>
            )}
            {activeSource === 'friends' && <FriendsSource players={s.players} onToggle={toggle} setAll={setAll} />}
            {activeSource === 'bots' && !isOtb && (
              <BotsSource players={s.players} onToggleBot={toggleBot} onSetAllBots={setAllBots} onAddCustomBot={addCustomBot} />
            )}
            <div className="tour-sep" />
            <NameAdd
              existing={s.players.map((p) => p.name)}
              onAdd={add}
              withRating
              onAddWithRating={addWithRating}
              placeholder={isOtb ? L('Όνομα παίκτη (π.χ. Νίκος ή Νίκος 1850)', 'Player name (e.g. Nikos or Nikos 1850)') : L('Ή γράψε όνομα παίκτη (π.χ. Νίκος 1650)', 'Or type a player name (e.g. Nikos 1650)')}
            />
          </div>
        </section>
        <section className="kb-card">
          <div className="kb-card-h">
            <h2>
              {L('Παίκτες του τουρνουά', 'Tournament players')} <span className="tour-muted">({s.players.length})</span>
            </h2>
            {s.players.length > 0 && (
              <button type="button" className="kb-link" onClick={() => set({ players: [] })}>
                {L('Καθαρισμός', 'Clear')}
              </button>
            )}
          </div>
          <div className="tour-cardb tight">
            <div className="tour-seedrow">
              <span>{L('Σειρά κλήρωσης', 'Seeding order')}</span>
              <Segmented<Seeding>
                kb
                label={L('Σειρά κλήρωσης', 'Seeding order')}
                value={s.seeding}
                onChange={(seeding) => set({ seeding, seedingTouched: true })}
                options={[
                  { value: 'lot', label: L('Τυχαία', 'By lot'), icon: Dices },
                  { value: 'rating', label: L('Από rating', 'By rating') },
                  { value: 'manual', label: L('Όπως η λίστα', 'As listed'), icon: GripVertical },
                ]}
              />
            </div>
          </div>
          <ul className="tour-plist">
            {s.players.map((p, i) => (
              <li
                key={nameKey(p.name)}
                className={drag === i ? 'drag' : ''}
                draggable
                onDragStart={(e) => {
                  setDrag(i);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  if (drag === null) return;
                  e.preventDefault();
                  if (drag !== i) {
                    move(drag, i);
                    setDrag(i);
                  }
                }}
                onDragEnd={() => setDrag(null)}
              >
                <button
                  type="button"
                  className="tour-grip"
                  aria-label={Lv('Μετακίνηση: {name} (Alt και βέλη)', 'Move: {name} (Alt and arrows)', { name: p.name })}
                  onKeyDown={(e) => {
                    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                    e.preventDefault();
                    move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
                  }}
                >
                  <GripVertical size={16} aria-hidden />
                </button>
                <span className="tour-sn">{i + 1}</span>
                <span className="tour-pname">
                  {p.bot && <Bot size={14} className="tour-bot-ic" aria-hidden />}
                  {p.name}
                </span>
                <input
                  className={`kb-input${ratingOk(p.rating) ? '' : ' bad'}`}
                  inputMode="numeric"
                  placeholder="Rating"
                  aria-label={Lv('Rating: {name}', 'Rating: {name}', { name: p.name })}
                  value={p.rating}
                  maxLength={4}
                  onChange={(e) => set({ players: s.players.map((x, j) => (j === i ? { ...x, rating: e.target.value } : x)) })}
                />
                <button type="button" className="kb-btn ghost icon" aria-label={Lv('Αφαίρεση: {name}', 'Remove: {name}', { name: p.name })} onClick={() => set({ players: s.players.filter((_, j) => j !== i) })}>
                  <X size={14} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <div className="tour-cfoot">{L('Το rating είναι προαιρετικό. Με «Τυχαία» η σειρά βγαίνει μόλις ξεκινήσει το τουρνουά.', 'The rating is optional. With “By lot” the order is drawn when the tournament starts.')}</div>
        </section>
      </div>
      <div className="tour-foot">
        <button type="button" className="kb-btn" onClick={() => goTo({ page: 'home' })}>
          {L('Ακύρωση', 'Cancel')}
        </button>
        <span className="tour-grow" />
        {why && <span className="tour-muted small">{why}</span>}
        <button type="button" className="kb-btn primary lg" disabled={Boolean(why)} onClick={() => set({ step: 2 })}>
          {L('Επόμενο: μορφή και χρόνος', 'Next: format and time')}
          <ChevronRight aria-hidden />
        </button>
      </div>
    </>
  );
}

function FormatStep({ s, set }: { s: Form; set: (p: Partial<Form>) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const n = s.players.length;
  const count = s.many ? s.sessions : 1;
  const base = { players: n, clock: s.clock, sessions: { minutes: s.session, count }, changeover: s.changeover, armageddon: { white: s.arm.white * 60, black: s.arm.black * 60 } };
  const a = advise({ ...base, gamesPerMatch: s.gpm, swissRounds: s.swissRounds ?? undefined });
  const other = advise({ ...base, gamesPerMatch: s.gpm === 1 ? 2 : 1 });
  const rec = advise({ ...base }).recommended;
  const format = s.format ?? rec?.format ?? 'swiss';
  const swissRounds = s.swissRounds ?? a.swiss.rounds;
  const est: Record<Format, Estimate> = { swiss: a.swiss, rr: s.double ? a.rr2 : a.rr, ko: a.ko, dko: a.dko };
  const e = est[format];
  const where = s.many ? `${count} × ${s.session}′` : `${s.session}′`;
  const fits = (x: Estimate) => (x.fits ? Lv('Χωράει σε {w}', 'Fits in {w}', { w: where }) : Lv('Δεν χωράει σε {w}', 'Does not fit in {w}', { w: where }));
  const clocks = s.mode === 'otb' ? OTB_CLOCKS : CLOCKS;
  const custom = !clocks.some((c) => c.minutes === s.clock.minutes && c.increment === s.clock.increment) || s.customClock;
  const byes = bracketSize(n) - n;

  const start = async () => {
    setBusy(true);
    setError('');
    const settings: Record<string, unknown> = { seeding: s.seeding };
    if (format === 'swiss') Object.assign(settings, { rounds: swissRounds, pabPoints: s.pab, latePoints: s.late });
    if (format === 'rr') settings.double = s.double;
    if (format === 'ko' || format === 'dko') Object.assign(settings, { gamesPerMatch: s.gpm, armageddon: { white: s.arm.white * 60, black: s.arm.black * 60 } });
    const classes = useTour.getState().classes;
    const cls = classes && classes !== 'broken' ? classes.classes.find((c) => c.id === s.classId) ?? classes.classes[0] : undefined;
    const fromClass = cls && s.players.some((p) => cls.kids.some((k) => nameKey(k) === nameKey(p.name)));
    try {
      const out = await api.post<{ ok: true; doc: { id: string } } | { ok: false; code: string; data?: { max?: number } }>('/api/tournaments', {
        name: cleanName(s.name),
        format,
        mode: s.mode,
        date: s.date,
        players: s.players.map((p) => ({
          name: p.name,
          ...(p.rating.trim() ? { rating: Number(p.rating) } : {}),
          ...(p.bot && s.mode !== 'otb' ? { bot: p.bot } : {}),
        })),
        clock: s.clock,
        settings,
        ...(cls && fromClass ? { classId: cls.id } : {}),
      });
      if (!out.ok) {
        setError(out.code === 'SWISS_TOO_MANY_ROUNDS' ? Lv('Το ελβετικό με {n} παίκτες βγάζει έως {max} γύρους.', 'A Swiss with {n} players can have up to {max} rounds.', { n, max: out.data?.max ?? a.maxSwiss }) : errorText(new ApiError(400, out.code)));
        setBusy(false);
        return;
      }
      // the tournament exists now: always go to its page (a second click would make a second one); if pairing round 1
      // fails, the round is paired from that page
      if (format === 'swiss') await api.post(`/api/tournaments/${out.doc.id}`, { rev: 1, op: 'nextRound' }).catch(() => undefined);
      void loadList();
      goTo({ page: 'open', id: out.doc.id });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const desc: Record<Format, string> = {
    swiss: L('Όλοι παίζουν κάθε γύρο. Κανείς δεν αποκλείεται.', 'Everyone plays every round. Nobody is knocked out.'),
    rr: L('Το πιο δίκαιο. Θέλει τον περισσότερο χρόνο.', 'The fairest. Needs the most time.'),
    ko: L('Γρήγορο, αλλά οι μισοί βγαίνουν στον 1ο γύρο.', 'Fast, but half the players are out after round 1.'),
    dko: L('Βγαίνεις με δύο ήττες.', 'You are out after two losses.'),
  };

  return (
    <>
      <section className="kb-card">
        <div className="kb-card-h">
          <h2>{L('Πόσο χρόνο έχεις;', 'How much time do you have?')}</h2>
        </div>
        <div className="tour-fields">
          <div className="kb-field">
            {L('Ρολόι (λεπτά + δευτερόλεπτα ανά κίνηση)', 'Clock (minutes + seconds per move)')}
            <div className="tour-chips">
              {clocks.map((c) => (
                <button
                  key={`${c.minutes}+${c.increment}`}
                  type="button"
                  className="kb-chip"
                  aria-pressed={!custom && c.minutes === s.clock.minutes && c.increment === s.clock.increment}
                  onClick={() => set({ clock: c, customClock: false })}
                >
                  {`${c.minutes}+${c.increment}`}
                </button>
              ))}
              <button type="button" className="kb-chip" aria-pressed={custom} onClick={() => set({ customClock: true })}>
                {L('Άλλο…', 'Other…')}
              </button>
            </div>
            {custom && (
              <div className="tour-num">
                <NumberInput className="kb-input" min={1} max={600} aria-label={L('Λεπτά', 'Minutes')} value={s.clock.minutes} onChange={(n) => set({ clock: { ...s.clock, minutes: n } })} />
                <span>+</span>
                <NumberInput className="kb-input" min={0} max={600} aria-label={L('Δευτερόλεπτα ανά κίνηση', 'Seconds per move')} value={s.clock.increment} onChange={(n) => set({ clock: { ...s.clock, increment: n } })} />
              </div>
            )}
          </div>
          <div className="kb-field">
            {L('Διαθέσιμος χρόνος', 'Time available')}
            <div className="tour-inrow">
              <Segmented<'one' | 'many'>
                kb
                label={L('Διαθέσιμος χρόνος', 'Time available')}
                value={s.many ? 'many' : 'one'}
                onChange={(v) => set({ many: v === 'many' })}
                options={[
                  { value: 'one', label: L('Μία συνάντηση', 'One session') },
                  { value: 'many', label: L('Πολλές', 'Several') },
                ]}
              />
              {s.many && (
                <span className="tour-num">
                  <NumberInput className="kb-input" min={2} max={50} aria-label={L('Συναντήσεις', 'Sessions')} value={s.sessions} onChange={(n) => set({ sessions: n })} />
                  <span>×</span>
                </span>
              )}
              <span className="tour-num">
                <NumberInput className="kb-input" min={10} max={1440} aria-label={L('Λεπτά', 'Minutes')} value={s.session} onChange={(n) => set({ session: n })} />
                <span>{L('λεπτά', 'minutes')}</span>
              </span>
            </div>
          </div>
          <div className="kb-field">
            {L('Αλλαγή γύρου', 'Between rounds')}
            <span className="tour-num">
              <NumberInput className="kb-input" min={0} max={60} aria-label={L('Αλλαγή γύρου', 'Between rounds')} value={s.changeover} onChange={(n) => set({ changeover: n })} />
              <span>{L('λεπτά', 'minutes')}</span>
            </span>
          </div>
        </div>
      </section>

      <div className="tour-fmts" role="radiogroup" aria-label={L('Μορφή', 'Format')}>
        {FORMATS.map((f) => {
          const x = est[f];
          return (
            <button key={f} type="button" role="radio" aria-checked={f === format} className={`tour-fmt${x.fits ? '' : ' no'}`} onClick={() => set({ format: f })}>
              <span className="tour-fh">
                <b>{formatName(f)}</b>
                {rec?.format === f && <span className="kb-pill">{L('Πρόταση', 'Suggested')}</span>}
              </span>
              <span className="tour-big">
                {x.rounds} <small>{roundsText(x.rounds)}</small>
              </span>
              <span className="tour-muted small">{Lv('~{m}′, συνήθως ~{t}′', '~{m}′, usually ~{t}′', { m: x.minutes, t: x.typical })}</span>
              <span className={`kb-pill ${x.fits ? 'ok' : 'warn'}`}>{fits(x)}</span>
              <span className="tour-fdesc">{desc[f]}</span>
            </button>
          );
        })}
      </div>

      <section className="kb-card">
        <div className="kb-card-h">
          <h2>
            {e.fits && !s.many
              ? Lv('{format}: {n} {rounds} μέσα στα {t} λεπτά', '{format}: {n} {rounds} within {t} minutes', { format: formatName(format), n: e.rounds, rounds: roundsText(e.rounds), t: s.session })
              : Lv('{format}: {n} {rounds}, ~{m}′', '{format}: {n} {rounds}, ~{m}′', { format: formatName(format), n: e.rounds, rounds: roundsText(e.rounds), m: e.minutes })}
          </h2>
          {e.fits ? (
            <span className="tour-note">{L('χειρότερη περίπτωση: κάθε παρτίδα ως το τέλος του ρολογιού', 'worst case: every game to the end of the clock')}</span>
          ) : (
            <span className="tour-fitw">
              <CircleAlert size={16} aria-hidden />
              {Lv('Δεν χωράει σε {w}.', 'Does not fit in {w}.', { w: where })}
              {rec && rec.format !== format && ` ${Lv('Πρόταση για αυτόν τον χρόνο: {format}.', 'Suggested for this time: {format}.', { format: formatName(rec.format) })}`}
            </span>
          )}
        </div>
        {e.fits && !s.many && (
          <div className="tour-cardb">
            <div className="tour-tl">
              {Array.from({ length: e.rounds }, (_, i) => (
                <i key={i} style={{ width: `${(e.perRound / s.session) * 100}%` }}>
                  {Lv('Γύρος {n} · {m}′', 'Round {n} · {m}′', { n: i + 1, m: e.perRound })}
                </i>
              ))}
              <i className="free">{`${s.session - e.minutes}′`}</i>
            </div>
            <div className="tour-tlcap">
              <span>0′</span>
              <span>{`${Math.round(s.session / 2)}′`}</span>
              <span>{`${s.session}′`}</span>
            </div>
          </div>
        )}
        {e.fits && s.many && (
          <p className="tour-note pad">{Lv('Σε κάθε συνάντηση χωρούν {k} γύροι.', 'Each session holds {k} rounds.', { k: Math.floor(s.session / e.perRound) })}</p>
        )}
        <div className="tour-setg">
          {format === 'swiss' && (
            <>
              <div className="kb-field">
                {L('Γύροι', 'Rounds')}
                <div className="tour-inrow">
                  <span className="tour-stepn">
                    <button type="button" aria-label={L('Λιγότεροι γύροι', 'Fewer rounds')} disabled={swissRounds <= 1} onClick={() => set({ swissRounds: swissRounds - 1 })}>
                      <Minus size={16} aria-hidden />
                    </button>
                    <b>{swissRounds}</b>
                    <button type="button" aria-label={L('Περισσότεροι γύροι', 'More rounds')} disabled={swissRounds >= a.maxSwiss} onClick={() => set({ swissRounds: swissRounds + 1 })}>
                      <Plus size={16} aria-hidden />
                    </button>
                  </span>
                  <span className="tour-muted small">{Lv('έως {max} για {n} παίκτες', 'up to {max} for {n} players', { max: a.maxSwiss, n })}</span>
                </div>
              </div>
              <div className="kb-field">
                {L('Ρεπό (μονός αριθμός παικτών)', 'Bye (odd number of players)')}
                <Segmented<'1' | '0.5'>
                  kb
                  label={L('Ρεπό', 'Bye')}
                  value={s.pab === 1 ? '1' : '0.5'}
                  onChange={(v) => set({ pab: v === '1' ? 1 : 0.5 })}
                  options={[
                    { value: '1', label: L('1 βαθμός', '1 point') },
                    { value: '0.5', label: L('½ βαθμός', '½ point') },
                  ]}
                />
              </div>
              <div className="kb-field">
                {L('Όποιος έρθει αργότερα παίρνει', 'Who joins later gets')}
                <Segmented<'0' | '0.5'>
                  kb
                  label={L('Όποιος έρθει αργότερα παίρνει', 'Who joins later gets')}
                  value={s.late === 0 ? '0' : '0.5'}
                  onChange={(v) => set({ late: v === '0' ? 0 : 0.5 })}
                  options={[
                    { value: '0', label: '0' },
                    { value: '0.5', label: L('½ για κάθε γύρο', '½ for each round') },
                  ]}
                />
              </div>
              <div className="kb-field">
                {L('Ισοβαθμίες', 'Tie-breaks')}
                <span className="tour-muted">{L('BH-1, BH, SB, αποτέλεσμα μεταξύ τους', 'BH-1, BH, SB, result between them')}</span>
              </div>
            </>
          )}
          {format === 'rr' && (
            <>
              <div className="kb-field wide">
                {L('Κύκλοι', 'Cycles')}
                <Segmented<'1' | '2'>
                  kb
                  label={L('Κύκλοι', 'Cycles')}
                  value={s.double ? '2' : '1'}
                  onChange={(v) => set({ double: v === '2' })}
                  options={[
                    { value: '1', label: Lv('Μονό: {n} {rounds}, ~{m}′', 'Single: {n} {rounds}, ~{m}′', { n: a.rr.rounds, rounds: roundsText(a.rr.rounds), m: a.rr.minutes }) },
                    { value: '2', label: Lv('Διπλό: {n} {rounds}, ~{m}′', 'Double: {n} {rounds}, ~{m}′', { n: a.rr2.rounds, rounds: roundsText(a.rr2.rounds), m: a.rr2.minutes }) },
                  ]}
                />
                <span className="tour-muted small">{L('Στο διπλό κάθε ζευγάρι παίζει δύο φορές, μία με κάθε χρώμα.', 'In the double each pair plays twice, once with each colour.')}</span>
              </div>
              <div className="kb-field">
                {L('Ισοβαθμίες', 'Tie-breaks')}
                <span className="tour-muted">{L('SB, αποτέλεσμα μεταξύ τους, νίκες', 'SB, result between them, wins')}</span>
              </div>
            </>
          )}
          {(format === 'ko' || format === 'dko') && (
            <>
              <div className="kb-field">
                {L('Παρτίδες σε κάθε αγώνα', 'Games in each match')}
                <Segmented<'1' | '2'>
                  kb
                  label={L('Παρτίδες σε κάθε αγώνα', 'Games in each match')}
                  value={String(s.gpm) as '1' | '2'}
                  onChange={(v) => set({ gpm: v === '2' ? 2 : 1 })}
                  options={[
                    { value: '1', label: '1' },
                    { value: '2', label: L('2 (μία με κάθε χρώμα)', '2 (one with each colour)') },
                  ]}
                />
                <span className="tour-muted small">
                  {Lv('Με {g}: ~{p}′ τον γύρο, ~{m}′ συνολικά.', 'With {g}: ~{p}′ a round, ~{m}′ in all.', { g: s.gpm === 1 ? 2 : 1, p: other[format].perRound, m: other[format].minutes })}
                </span>
              </div>
              <div className="kb-field wide">
                {L('Σε ισοπαλία: Αρμαγεδδώνας', 'On a draw: Armageddon')}
                <span className="tour-armt">
                  <i className="tour-sw" aria-hidden />
                  {L('Λευκά', 'White')}
                  <NumberInput className="kb-input" min={1} max={60} aria-label={L('Λεπτά των Λευκών', 'White minutes')} value={s.arm.white} onChange={(n) => set({ arm: { ...s.arm, white: n } })} />
                  {L('λεπτά', 'minutes')}
                  <i className="tour-sw b" aria-hidden />
                  {L('Μαύρα', 'Black')}
                  <NumberInput className="kb-input" min={1} max={60} aria-label={L('Λεπτά των Μαύρων', 'Black minutes')} value={s.arm.black} onChange={(n) => set({ arm: { ...s.arm, black: n } })} />
                  {L('λεπτά', 'minutes')}
                </span>
                <span className="tour-muted small">{L('Η ισοπαλία περνά τα Μαύρα. Τα χρώματα βγαίνουν με κλήρωση.', 'A draw sends Black through. The colours are drawn by lot.')}</span>
              </div>
              <div className="kb-field">
                {L('Ρεπό', 'Byes')}
                <span className="tour-muted">
                  {byes > 0
                    ? Lv('{n} παίκτες: {b} περνούν χωρίς αγώνα τον 1ο γύρο, τα πρώτα νούμερα της κλήρωσης.', '{n} players: {b} go through without a match in round 1, the top numbers of the draw.', { n, b: byes })
                    : L('Κανείς δεν περνά χωρίς αγώνα.', 'Nobody goes through without a match.')}
                </span>
              </div>
            </>
          )}
        </div>
      </section>

      <div className="tour-foot">
        <button type="button" className="kb-btn" onClick={() => set({ step: 1 })}>
          <ChevronLeft aria-hidden />
          {L('Πίσω', 'Back')}
        </button>
        <span className="tour-grow" />
        {error && <span className="tour-ferr">{error}</span>}
        <button type="button" className="kb-btn primary lg" disabled={busy || (format === 'swiss' && swissRounds > a.maxSwiss)} onClick={() => void start()}>
          {format === 'swiss' ? L('Ξεκίνα: ζευγάρια γύρου 1', 'Start: round 1 pairings') : L('Ξεκίνα: φτιάξε τον πίνακα', 'Start: make the table')}
          <ChevronRight aria-hidden />
        </button>
      </div>
    </>
  );
}

interface Form {
  step: 1 | 2;
  name: string;
  mode: TournamentMode;
  date: string;
  source: Source;
  classId: string;
  players: Entry[];
  seeding: Seeding;
  seedingTouched: boolean;
  clock: { minutes: number; increment: number };
  customClock: boolean;
  many: boolean;
  sessions: number;
  session: number;
  changeover: number;
  format: Format | null;
  swissRounds: number | null;
  pab: 1 | 0.5;
  late: 0 | 0.5;
  double: boolean;
  gpm: 1 | 2;
  arm: { white: number; black: number };
}

export function NewTournament() {
  const [s, setS] = useState<Form>(() => ({
    step: 1,
    name: '',
    mode: 'app',
    date: localIsoDate(),
    source: 'bots',
    classId: '',
    players: [],
    seeding: 'lot',
    seedingTouched: false,
    clock: CLOCKS[1],
    customClock: false,
    many: false,
    sessions: 2,
    session: 90,
    changeover: 3,
    format: null,
    swissRounds: null,
    pab: 1,
    late: 0,
    double: false,
    gpm: 1,
    arm: { white: 5, black: 4 },
  }));
  const set = (p: Partial<Form>) =>
    setS((x) => {
      const next = { ...x, ...p };
      // the Swiss rounds follow the assistant until the organizer changes them, and never pass the limit
      if (p.players || p.clock || p.session || p.many !== undefined || p.sessions || p.changeover !== undefined) next.swissRounds = null;
      return next;
    });
  return (
    <div className="kb-page tour-page wide">
      <header className="tour-head tight">
        <h1 className="kb-title">{L('Νέο τουρνουά', 'New tournament')}</h1>
        <ol className="tour-stepper" aria-label={L('Βήματα', 'Steps')}>
          <li className={s.step === 1 ? 'on' : 'done'} aria-current={s.step === 1 ? 'step' : undefined}>
            <span className="n">{s.step === 1 ? '1' : <Check size={14} aria-hidden />}</span>
            {s.step === 1 ? L('Παίκτες', 'Players') : Lv('Παίκτες ({n})', 'Players ({n})', { n: s.players.length })}
          </li>
          <li className="ln" aria-hidden />
          <li className={s.step === 2 ? 'on' : ''} aria-current={s.step === 2 ? 'step' : undefined}>
            <span className="n">2</span>
            {L('Μορφή και χρόνος', 'Format and time')}
          </li>
        </ol>
      </header>
      {s.step === 1 ? <PlayersStep s={s} set={set} /> : <FormatStep s={s} set={set} />}
    </div>
  );
}
