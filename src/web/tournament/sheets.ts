/**
 * The printed sheets of a tournament (mockup 12) as HTML, on white paper also in the dark theme: the print page shows
 * them and the browser's print window (as print.ts) prints them, where a PDF comes out too. Swiss and round-robin: the
 * pairings of a round with an empty box for each result, the standings (round-robin: the crosstable) and every round.
 * Knockouts: the matches of the round being played and the results so far; the bracket itself needs landscape paper
 * and is not printed. Every sheet carries the day of its round.
 */
import { matchOutcome } from '../../core/tournament/knockout.ts';
import { progress } from '../../core/tournament/progress.ts';
import { completedRounds, standings, standingsRound } from '../../core/tournament/standings.ts';
import { gamePoints, isPlayed, type Game, type TournamentState } from '../../core/tournament/types.ts';
import { L, Lv } from '../i18n.ts';
import type { OpenDoc } from './store.ts';
import {
  clockText,
  dayText,
  dec,
  drawn,
  formatName,
  half,
  known,
  koRoundName,
  matchGamesText,
  matchName,
  minutesText,
  resultLabel,
  roundAway,
  rrTieBreaks,
  score,
  swissTieBreaks,
  type TieBreakCol,
} from './texts.ts';

export const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\x22/g, '&quot;');

/** The look of a sheet, the same in the preview and in the print window. */
export const SHEET_CSS = `
.tp-sheet{background:#fff;color:#111;font-family:Segoe UI,system-ui,sans-serif;font-size:12px;line-height:1.4;text-align:left}
.tp-sheet h1{margin:0 0 3px;font-size:17px;color:#111}
.tp-sheet .sub{margin:0 0 16px;color:#555;font-size:11.5px}
.tp-sheet h2{margin:16px 0 6px;font-size:13px;color:#111}
.tp-sheet table{width:100%;border-collapse:collapse}
.tp-sheet th{padding:4px 6px;border-bottom:1.5px solid #222;color:#555;font-size:10px;font-weight:600;letter-spacing:.04em;text-align:left;text-transform:uppercase}
.tp-sheet td{padding:7px 6px;border-bottom:1px solid #ccc;vertical-align:middle}
.tp-sheet .r{text-align:right}
.tp-sheet .c{text-align:center}
.tp-sheet .m{color:#666}
.tp-sheet .b{font-weight:700}
.tp-sheet .rm{color:#666;text-align:right}
.tp-sheet .rb{font-weight:700;text-align:right}
.tp-sheet .box{display:inline-block;width:72px;height:20px;border:1px solid #444;border-radius:3px;vertical-align:middle}
.tp-sheet .lines{margin:12px 0 0;padding:0;list-style:none}
.tp-sheet .lines li{margin:2px 0}
.tp-sheet .legend{margin:10px 0 0;color:#444;font-size:10.5px}
.tp-sheet .x td,.tp-sheet .x th{padding:5px 4px}
.tp-sheet .x .cell{width:24px;border-left:1px solid #ccc;text-align:center}
.tp-sheet .x .diag{width:24px;border-left:1px solid #ccc;background:#d9d9d9}
.tp-sheet .x .cellb{width:24px;border-left:1px solid #ccc;font-weight:700;text-align:center}
.tp-sheet [data-dense] td{padding-top:4px;padding-bottom:4px}
.tp-sheet footer{display:flex;justify-content:space-between;margin-top:24px;padding-top:6px;border-top:1px solid #ccc;color:#777;font-size:10px}
`;

/** One choice above the sheets: its label, whether it starts ticked, and its sheets. */
export interface Part {
  key: 'pairs' | 'table' | 'all';
  label: string;
  def: boolean;
}

const nameOf = (s: TournamentState, id: number) => s.players.find((p) => p.id === id)?.name ?? '';
const head = (s: TournamentState, sub: string[]) => `<h1>${esc(s.name)}</h1><p class=sub>${esc(sub.filter(Boolean).join(' · '))}</p>`;
const box = '<span class=box></span>';
/** A table; one with more rows than this gets tighter lines, so the standings of 30 players fit on one page. */
const DENSE = 24;
const table = (rows: number, cls = '') => `<table${cls ? ` class=${cls}` : ''}${rows > DENSE ? ' data-dense' : ''}>`;

function legend(tb: TieBreakCol<string>[], extra = ''): string {
  const parts = tb.map(([, label, , words]) => `<b>${esc(label)}</b> ${esc(words)}`).join(', ');
  return `<p class=legend><b>${esc(L('Ισοβαθμίες', 'Tie-breaks'))}</b> ${esc(L('με αυτή τη σειρά:', 'in this order:'))} ${parts}.${extra}</p>`;
}

/** Swiss and round-robin: the pairings of round `r`, with the points before it and a box for each missing result. */
function pairSheet(doc: OpenDoc, r: number): string {
  const s = doc.state;
  const rr = s.format === 'rr';
  const round = s.rounds[r - 1];
  // round-robin: rounds ahead may already hold forfeits, so the points stop at the standings round
  const before = new Map(standings(s, rr ? Math.min(r - 1, standingsRound(s)) : r - 1).map((x) => [x.player, x.points]));
  const gone = s.ended !== undefined && r > s.ended;
  const cell = (g: Game) => (gone || (s.ended !== undefined && g.result === null) ? esc(L('δεν παίχτηκε', 'not played')) : g.result === null ? box : esc(resultLabel(g.result)));
  const rows = round.games
    .map(
      (g, i) =>
        `<tr><td class=m>${i + 1}</td><td class=b>${esc(nameOf(s, g.white))}</td><td class=rm>${half(before.get(g.white) ?? 0)}</td>` +
        `<td class=c>${cell(g)}</td><td class=m>${half(before.get(g.black) ?? 0)}</td><td class=b>${esc(nameOf(s, g.black))}</td></tr>`,
    )
    .join('');
  const away = roundAway(s, r)
    .map((a) => `<li><b>${esc(nameOf(s, a.id))}</b>: ${esc(a.tag)}</li>`)
    .join('');
  return (
    head(s, [Lv('Ζευγάρια γύρου {n}', 'Pairings of round {n}', { n: r }), dayText(doc.meta.dates[r]), formatName(s.format), clockText(doc.meta.clock)]) +
    `${table(round.games.length)}<thead><tr><th>${esc(L('Σκ.', 'Bd.'))}</th><th>${esc(L('Λευκά', 'White'))}</th><th class=r>${esc(L('Β.', 'Pts'))}</th>` +
    `<th class=c>${esc(L('Αποτέλεσμα', 'Result'))}</th><th>${esc(L('Β.', 'Pts'))}</th><th>${esc(L('Μαύρα', 'Black'))}</th></tr></thead><tbody>${rows}</tbody></table>` +
    (away ? `<ul class=lines>${away}</ul>` : '')
  );
}

/** Swiss: the standings after the last complete round, with the tie-breaks in the order they apply. */
function standingsSheet(doc: OpenDoc): string {
  const s = doc.state;
  const k = completedRounds(s);
  const TB = swissTieBreaks();
  const rows = standings(s, k)
    .map((x) => {
      const p = s.players.find((q) => q.id === x.player);
      const out = p?.withdrawn !== undefined ? ` <span class=m>${esc(L('αποχώρησε', 'withdrew'))}</span>` : '';
      const tb = TB.map(([key]) => `<td class=r>${key === 'de' ? (x.de === null ? '' : dec(x.de)) : dec(x.tb[key])}</td>`).join('');
      return `<tr><td>${x.rank}</td><td><b>${esc(p?.name ?? '')}</b>${out}</td><td class=rb>${half(x.points)}</td>${tb}</tr>`;
    })
    .join('');
  return (
    head(s, [Lv('Κατάταξη μετά τον γύρο {n}', 'Standings after round {n}', { n: k }), dayText(doc.meta.dates[k]), formatName(s.format), clockText(doc.meta.clock)]) +
    `${table(s.players.length)}<thead><tr><th>${esc(L('Θέση', 'Place'))}</th><th>${esc(L('Παίκτης', 'Player'))}</th><th class=r>${esc(L('Βαθμοί', 'Points'))}</th>` +
    TB.map(([, label]) => `<th class=r>${esc(label)}</th>`).join('') +
    `</tr></thead><tbody>${rows}</tbody></table>` +
    legend(TB)
  );
}

/** Round-robin: the crosstable after the standings round; the places still to play stay empty, to fill in by hand. */
function crossSheet(doc: OpenDoc): string {
  const s = doc.state;
  const k = standingsRound(s);
  const TB = rrTieBreaks();
  const rows = new Map(standings(s, k).map((x) => [x.player, x]));
  const players = [...s.players].sort((a, b) => a.seedNo - b.seedNo);
  const games = new Map<string, { g: Game; r: number }[]>();
  s.rounds.forEach((round, i) =>
    round.games.forEach((g) => {
      for (const key of [`${g.white}-${g.black}`, `${g.black}-${g.white}`]) games.set(key, [...(games.get(key) ?? []), { g, r: i + 1 }]);
    }),
  );
  const cell = (p: number, q: number) =>
    (games.get(`${p}-${q}`) ?? [])
      .map(({ g, r }) => {
        if (r > k || g.result === null) return '';
        const pts = gamePoints(g.result, g.white === p);
        return isPlayed(g.result) ? half(pts) : pts ? '+' : '-';
      })
      .filter(Boolean)
      .join(' ');
  const body = players
    .map((p) => {
      const x = rows.get(p.id);
      const tb = TB.map(([key]) => `<td class=r>${!x || !k ? '' : key === 'de' ? (x.de === null ? '' : dec(x.de)) : dec(x.tb[key])}</td>`).join('');
      const cells = players.map((q) => (q.id === p.id ? '<td class=diag></td>' : `<td class=cell>${cell(p.id, q.id)}</td>`)).join('');
      return `<tr><td class=m>${p.seedNo}</td><td><b>${esc(p.name)}</b></td>${cells}<td class=cellb>${k ? half(x?.points ?? 0) : ''}</td>${tb}<td class=r>${k && x ? x.rank : ''}</td></tr>`;
    })
    .join('');
  return (
    head(s, [k ? Lv('Πίνακας μετά τον γύρο {n}', 'Crosstable after round {n}', { n: k }) : L('Πίνακας', 'Crosstable'), dayText(doc.meta.dates[k]), formatName(s.format), clockText(doc.meta.clock)]) +
    `${table(players.length, 'x')}<thead><tr><th>${esc(L('Αρ.', 'No.'))}</th><th>${esc(L('Παίκτης', 'Player'))}</th>` +
    players.map((q) => `<th class=cell>${q.seedNo}</th>`).join('') +
    `<th class=cell>${esc(L('Βαθμοί', 'Points'))}</th>` +
    TB.map(([, label]) => `<th class=r>${esc(label)}</th>`).join('') +
    `<th class=r>${esc(L('Θέση', 'Place'))}</th></tr></thead><tbody>${body}</tbody></table>` +
    legend(TB, ` <b>+ -</b> ${esc(L('χωρίς παρτίδα', 'not played'))}.`)
  );
}

/** The name of a knockout round (time slot of a double knockout). */
const slotName = (s: TournamentState, r: number) => (s.format === 'ko' ? koRoundName(r, s.settings.rounds) : Lv('Γύρος {n}', 'Round {n}', { n: r }));

/** Knockouts: the matches of the round being played, one line for each game, with a box for each missing result. */
function matchesSheet(doc: OpenDoc, now: number): string {
  const s = doc.state;
  const ms = s.matches.filter((m) => m.round === now && drawn(m) && known(m));
  const many = s.settings.gamesPerMatch === 2 || ms.some((m) => m.games.some((g) => g.armageddon));
  const rows = ms
    .map((m) =>
      m.games
        .map((g, i) => {
          const what = g.armageddon ? L('Αρμαγεδδώνας', 'Armageddon') : Lv('Παρτίδα {n}', 'Game {n}', { n: i + 1 });
          const first = i === 0 ? `<td rowspan=${m.games.length} class=b>${esc(matchName(s, m))}</td>` : '';
          return (
            `<tr>${first}${many ? `<td class=m>${esc(what)}</td>` : ''}<td class=b>${esc(nameOf(s, g.white))}</td>` +
            `<td class=c>${g.result === null ? box : esc(resultLabel(g.result))}</td><td class=b>${esc(nameOf(s, g.black))}</td></tr>`
          );
        })
        .join(''),
    )
    .join('');
  const arm = s.settings.armageddon;
  const note =
    `${L('Ισοπαλία: παίζεται Αρμαγεδδώνας', 'Tied: an Armageddon game decides')} ` +
    `(${L('Λευκά', 'White')} ${minutesText(arm.white)}, ${L('Μαύρα', 'Black')} ${minutesText(arm.black)}). ` +
    L('Η ισοπαλία περνά τα Μαύρα. Τα χρώματα βγαίνουν με κλήρωση.', 'A draw sends Black through. The colours are drawn by lot.');
  // the players with a bye in the round go on without a match: on the sheet on the wall they find their names too
  const free = s.matches
    .filter((m) => m.round === now && !drawn(m))
    .flatMap((m) => [m.a, m.b])
    .filter((x): x is number => typeof x === 'number');
  return (
    head(s, [Lv('Αγώνες: {round}', 'Matches: {round}', { round: slotName(s, now) }), dayText(doc.meta.dates[now]), formatName(s.format), clockText(doc.meta.clock)]) +
    `${table(ms.reduce((n, m) => n + m.games.length, 0))}<thead><tr><th></th>${many ? '<th></th>' : ''}<th>${esc(L('Λευκά', 'White'))}</th>` +
    `<th class=c>${esc(L('Αποτέλεσμα', 'Result'))}</th><th>${esc(L('Μαύρα', 'Black'))}</th></tr></thead><tbody>${rows}</tbody></table>` +
    (free.length ? `<ul class=lines><li>${esc(Lv('Χωρίς αγώνα: {names}', 'No match: {names}', { names: free.map((id) => nameOf(s, id)).join(', ') }))}</li></ul>` : '') +
    `<p class=legend>${esc(note)}</p>`
  );
}

/** Knockouts: the decided matches of every round, the winner in bold, and the first place once it is over. */
function resultsSheet(doc: OpenDoc): string {
  const s = doc.state;
  const slots = [...new Set(s.matches.map((m) => m.round))].sort((a, b) => a - b);
  const sections = slots
    .map((r) => {
      const done = s.matches.filter((m) => m.round === r && drawn(m) && known(m) && matchOutcome(m).winner !== null);
      const rows = done
        .map((m) => {
          const o = matchOutcome(m);
          const sc = score(m);
          const one = s.settings.gamesPerMatch === 1 ? m.games.find((g) => !g.armageddon) : undefined;
          const res = one?.result ? resultLabel(one.result) : sc ? `${sc.a}${sc.a === '+' || sc.a === '-' ? '/' : '-'}${sc.b}` : '';
          const who = (id: number) => (o.winner === id ? `<b>${esc(nameOf(s, id))}</b>` : esc(nameOf(s, id)));
          // a single game shows its colours, more games the two players (both known: the match is decided)
          const a = one ? one.white : (m.a as number);
          const b = one ? one.black : (m.b as number);
          return `<tr><td class=m>${esc(matchName(s, m))}</td><td>${who(a)} - ${who(b)}</td><td class=c>${esc(res)}${o.armageddon ? ` · ${esc(L('Αρμαγεδδώνας', 'Armageddon'))}` : ''}</td></tr>`;
        })
        .join('');
      return rows ? `<h2>${esc(slotName(s, r))}</h2>${table(done.length)}<tbody>${rows}</tbody></table>` : '';
    })
    .join('');
  const p = progress(s);
  const first = p.kind === 'done' ? `<p class=legend><b>${esc(L('Πρώτη θέση', 'First place'))}:</b> ${esc(p.first.map((id) => nameOf(s, id)).join(', '))}</p>` : '';
  return head(s, [L('Αποτελέσματα', 'Results'), formatName(s.format), matchGamesText(s.settings.gamesPerMatch)]) + sections + first;
}

/** What can be printed now. */
export function partsOf(doc: OpenDoc): Part[] {
  const s = doc.state;
  if (s.format === 'ko' || s.format === 'dko') {
    const p = progress(s);
    const now = p.kind === 'round' ? p.round : 0;
    return [
      ...(now && s.matches.some((m) => m.round === now && drawn(m) && known(m)) ? [{ key: 'pairs' as const, label: Lv('Αγώνες: {round}', 'Matches: {round}', { round: slotName(s, now) }), def: true }] : []),
      ...(s.matches.some((m) => drawn(m) && known(m) && matchOutcome(m).winner !== null) ? [{ key: 'table' as const, label: L('Αποτελέσματα', 'Results'), def: true }] : []),
    ];
  }
  const P = pairRound(s);
  const rr = s.format === 'rr';
  const k = rr ? standingsRound(s) : completedRounds(s);
  return [
    ...(P ? [{ key: 'pairs' as const, label: Lv('Ζευγάρια γύρου {n}', 'Pairings of round {n}', { n: P }), def: true }] : []),
    // a round-robin prints its crosstable from the start: an empty one to fill in by hand
    ...(rr || k
      ? [{ key: 'table' as const, label: !k ? L('Πίνακας', 'Crosstable') : rr ? Lv('Πίνακας μετά τον γύρο {n}', 'Crosstable after round {n}', { n: k }) : Lv('Κατάταξη μετά τον γύρο {n}', 'Standings after round {n}', { n: k }), def: true }]
      : []),
    ...(s.rounds.length > 1 ? [{ key: 'all' as const, label: L('Όλοι οι γύροι', 'Every round'), def: false }] : []),
  ];
}

/** Swiss: the last round paired (played, once it ended early). Round-robin: the round being played (the last one once over). */
function pairRound(s: TournamentState): number {
  if (s.format === 'swiss') return s.ended ?? s.rounds.length;
  const p = progress(s);
  return p.kind === 'round' ? p.round : s.ended ?? s.rounds.length;
}

/** The sheets for the ticked choices, each with its footer. */
export function sheetsOf(doc: OpenDoc, on: Record<string, boolean>): string[] {
  const s = doc.state;
  const out: string[] = [];
  if (s.format === 'ko' || s.format === 'dko') {
    const p = progress(s);
    if (on.pairs && p.kind === 'round') out.push(matchesSheet(doc, p.round));
    if (on.table) out.push(resultsSheet(doc));
  } else {
    const P = pairRound(s);
    const rounds = on.all ? s.rounds.map((_, i) => i + 1) : on.pairs && P ? [P] : [];
    for (const r of rounds) out.push(pairSheet(doc, r));
    if (on.table) out.push(s.format === 'rr' ? crossSheet(doc) : standingsSheet(doc));
  }
  return out.map((h, i) => `${h}<footer><span>Ruru Chess</span><span>${esc(Lv('Σελίδα {n}', 'Page {n}', { n: i + 1 }))}</span></footer>`);
}
