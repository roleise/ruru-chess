import { clocks as clocksBySpeed, isMistake } from './bewertungsregeln.mjs';
import { chess } from './schach.mjs';
import { timeline, phaseForMove } from './momente.mjs';

export function seconds(value) {
  const raw = String(value ?? '').trim();
  if (/^\d{1,6}(?:[.,]\d{1,3})?$/.test(raw)) return Number(raw.replace(',', '.'));
  const match = /^(?:(\d{1,4}):)?(?:(\d{1,2}):)?(\d{1,2}(?:[.,]\d{1,3})?)$/.exec(String(value ?? '').trim());
  if (!match) return null;
  let [, h, m, s] = match;
  if (h !== undefined && m === undefined) { m = h; h = undefined; }
  const last = Number(s.replace(',', '.'));
  if (last >= 60 || Number(m) >= 60 && h !== undefined) return null;
  return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + last;
}

export function timeText(value) {
  if (value == null) return 'unbekannt';
  const ms = Math.round(value * 1000);
  const sec = Math.floor(ms / 1000);
  const fmt = number => String(number).padStart(2, '0');
  return Math.floor(sec / 3600) + ':' + fmt(Math.floor(sec / 60) % 60) + ':' + fmt(sec % 60) +
    (ms % 1000 ? ',' + String(ms % 1000).padStart(3, '0').replace(/0+$/, '') : '');
}

export function timeControl(raw, clocks, standardStart) {
  const text = String(raw ?? '').trim();
  if (!text || text === '-' || text === '?' || text === '*') return null;
  const periods = text.split(':').map(part => {
    const m = /^(?:(\d+)\/)?(\d+)(?:\+(\d+))?$/.exec(part.trim());
    if (!m) return null;
    return { moves: m[1] ? Number(m[1]) : null, base: Number(m[2]), increment: Number(m[3] ?? 0) };
  });
  if (periods.some((p,i) => !p || p.base <= 0 || p.base > 86400 ||
      p.increment > 3600 || p.moves === 0 || (i < periods.length - 1 && !p.moves))) return null;
  if (periods.length === 1 && periods[0].moves) return null;
  const first = periods[0];
  if (first.base <= 120 && periods.length === 1) {
    // A compact base can mean minutes or seconds. Only use a consistent opening clock.
    if (!standardStart) return null;
    const opening = clocks.slice(0, 2).filter(t => t != null && t > 0);
    if (!opening.length) return null;
    const possible = [first.base, first.base * 60].filter(base =>
      opening.every(t => t <= base + 2 * first.increment + 1) && opening.some(t => t >= base * 0.6));
    if (possible.length !== 1) return null;
    first.base = possible[0];
  }
  if (standardStart && clocks.slice(0, 2).some(t => t !== null && t > first.base + 2 * first.increment + 1))
    return null;
  const total = first.base + 60 * first.increment;
  const { speed, threshold } = clocksBySpeed.find(c => total <= c.max);
  return { periods, speed, threshold };
}

function credit(control, number) {
  if (!control) return undefined;
  let boundary = 0;
  for (const [i, period] of control.periods.entries()) {
    if (!period.moves || number <= boundary + period.moves) {
      const next = control.periods[i + 1];
      const bonus = next && number === boundary + period.moves ? next.base : 0;
      return period.increment + bonus;
    }
    boundary += period.moves;
  }
  return undefined;
}

export function clockRows(game, nodes = game.mainline(), repertoire, playerSide) {
  const clocks = nodes.map(node => seconds(node.clock));
  const standardStart = game.startFen === chess.START_FEN;
  const control = timeControl(game.headers.TimeControl, clocks, standardStart);
  const evaluation = nodes.some(n => n.evalText) ? timeline(game).points : [];
  const previous = [null, null];
  const counts = [0, 0];
  return nodes.map((node, i) => {
    const color = node.parent.position().turn;
    const after = clocks[i];
    const before = previous[color];
    previous[color] = after;
    const number = ++counts[color];
    const amount = control && (standardStart || control.periods.length === 1) ? credit(control, number) : undefined;
    const emt = seconds(node.emt);
    const difference = before != null && after != null && amount !== undefined ? before - after + amount : null;
    const spent = emt ?? (difference !== null && difference >= -0.01 ? Math.max(0, difference) : null);
    const point = evaluation[i];
    const known = point?.value != null || point?.mate != null;
    const judged = known && !!(point?.reason || (i > 0 ? evaluation[i-1]?.value != null || evaluation[i-1]?.mate != null :
      game.root.evalText && /^(?:[+-]?\d+(?:[.,]\d+)?|#[-+]?\d+)$/.test(game.root.evalText)));
    const mistake = judged ? isMistake(point) : null;
    return { ply: node.ply, side: color === chess.WHITE ? 'Weiß' : 'Schwarz',
      clock: after, previous: before, spent, source: emt != null ? 'PGN · %emt' : spent != null ? 'Aus Uhrständen berechnet' : '',
      pressure: before != null && control ? before <= control.threshold : null,
      speed: control?.speed, threshold: control?.threshold, ...phaseForMove(game, node, repertoire, playerSide),
      mistake, loss: mistake ? point.chanceLoss : null, control: game.headers.TimeControl || '' };
  });
}
