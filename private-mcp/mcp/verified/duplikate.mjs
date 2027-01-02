import { chess } from './schach.mjs';

export const normalize = text => (text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
export const identity = text => normalize(text).toLowerCase();
export const position = game => game.startFen.split(' ').slice(0, 4).join(' ');

// Keep the game identity (used for grouping) separate from the annotations
// that distinguish two saved versions of that game.
export function extraHeaders(game) {
  return [
    ['Start-FEN', game.startFen],
    ['Ergebnis', normalize(game.headers.Result) || '*'],
    ['Zeitkontrolle', normalize(game.headers.TimeControl)]
  ];
}

export function extraAnnotations(node) {
  const marks = node.shapes.map(({ color, from, to }) => {
    const square = chess.squareName(from);
    return color + ' ' + square + (from === to ? '' : ' → ' + chess.squareName(to));
  });
  return [
    ['Uhrstand', normalize(node.clock)],
    ['Bedenkzeit', normalize(node.emt)],
    ['Zugzeichen', node.nags.map(n => '$' + n).join(' ')],
    ['Brettmarkierungen', marks.sort().join(', ')]
  ];
}

function sameFields(left, right) {
  return left.every(([, value], i) => value === right[i][1]);
}

function sameLine(draft, other) {
  if (position(draft) !== position(other)) return false;
  const moves = other.mainline();
  const line = draft.mainline();
  return line.length === moves.length && line.every((node, i) => node.move === moves[i].move);
}

export function sameAnalysis(draft, saved) {
  if (!sameLine(draft, saved)) return false;
  const keys = ['White', 'Black', 'Date', 'Event', 'Round'];
  if (keys.some(key => identity(draft.headers[key] || '?') !== identity(saved.headers[key] || '?'))) return false;
  if (!sameFields(extraHeaders(draft), extraHeaders(saved))) return false;
  const pending = [[draft.root, saved.root]];
  while (pending.length) {
    const [left, right] = pending.pop();
    if (left.move !== right.move || left.children.length !== right.children.length ||
        ['comment', 'preComment', 'evalText'].some(key => normalize(left[key]) !== normalize(right[key])) ||
        !sameFields(extraAnnotations(left), extraAnnotations(right))) return false;
    for (const [index, child] of left.children.entries()) pending.push([child, right.children[index]]);
  }
  return true;
}
