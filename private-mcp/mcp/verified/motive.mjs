import { chess } from './schach.mjs';
import { german } from './stockfish.mjs';

const { pieceType, pieceColor, squareName, moveFrom, moveTo, F_CASTLE, F_CAPTURE, F_EP,
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, WHITE, movePromo } = chess;
const names = ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'];
const value = [0, 1, 3, 3, 5, 9, 100];
const squares = Array.from({ length: 64 }, (_, i) => chess.to88(i));
const center = ['d4', 'd5', 'e4', 'e5'].map(s => chess.parseSquare(s));
const file = sq => squareName(sq)[0];
const rank = sq => sq >> 4;
const side = color => color === WHITE ? 'Weiß' : 'Schwarz';
const subject = type => (type === QUEEN ? 'Die ' : 'Der ') + names[type];
const object = type => type === QUEEN ? 'die Dame' : 'den ' + (type === PAWN ? 'Bauern' : names[type]);
const controls = (pos, sq) => squares.filter(s => pos.pieceAttacks(sq, s));
const describe = (pos, sq) => subject(pieceType(pos.board[sq])) + ' auf ' + squareName(sq);
const targetOf = (pos, move) => moveTo(move) + (move & F_EP ? (pos.turn === WHITE ? -16 : 16) : 0);

function captureOf(pos, move) {
  if (!(move & F_CAPTURE)) return null;
  const from = moveFrom(move), to = moveTo(move), target = targetOf(pos, move);
  const victim = pieceType(pos.board[target]);
  return { from, to, target, victim, attacker: describe(pos, from),
    object: object(victim) + ' auf ' + squareName(target),
    enPassant: Boolean(move & F_EP) };
}

function capturesOn(pos, target, legal = pos.legalMoves()) {
  return legal.filter(move => move & F_CAPTURE && targetOf(pos, move) === target);
}

function defenders(pos, target) {
  const color = pieceColor(pos.board[target]);
  return squares.filter(sq => pos.board[sq] && pieceColor(pos.board[sq]) === color &&
    pos.pieceAttacks(sq, target));
}

// A defender controls the square even if a pin prevents a legal recapture.
// Keep the actual capture square distinct from the landing square for en passant.
export function boardEvidence(before, move) {
  if (!before.legalMoves().includes(move)) throw Error('Dieser Zug ist in der Ausgangsstellung nicht legal.');
  const after = before.clone();
  after.makeMove(move);
  const moved = movedPieces(move);
  const status = after.status();
  const ended = ['stalemate', 'checkmate', 'insufficient'].includes(status);
  const legal = after.legalMoves();
  const hit = captureOf(before, move);
  if (hit) {
    hit.defenders = defenders(before, hit.target);
    hit.returns = capturesOn(after, hit.to, legal);
    const square = squareName(hit.to);
    hit.detail = hit.returns.length ? 'Legale Rückschläge auf ' + square + ': ' +
      hit.returns.map(m => german(after.san(m))).join(', ') + '.' :
      side(after.turn) + ' hat keinen legalen Rückschlag auf ' + square + '.';
  }
  const attackers = after.checkers();
  let check;
  if (attackers.length) {
    const king = after.kingSq[after.turn];
    const kind = status === 'checkmate' ? 'Matt' : attackers.length > 1 ? 'Doppelschach' :
      moved.has(attackers[0]) ? 'Schach' : 'Abzugsschach';
    const names = attackers.map((sq, i) => i ? describe(after, sq).replace(/^D/, 'd') : describe(after, sq));
    const attack = names.join(' und ') + (attackers.length > 1 ? ' greifen ' : ' greift ') +
      'den König auf ' + squareName(king) + ' an.';
    const detail = legal.length ? 'Legale Schachabwehren: ' + legal.map(m => german(after.san(m))).join(', ') + '.' :
      'Es gibt keine legale Schachabwehr.';
    check = { attackers, king, kind, attack, text: kind + '. ' + attack, replies: legal, detail };
  }
  const cover = target => {
    const previous = moved.get(target) ?? target;
    const old = defenders(before, previous), current = defenders(after, target);
    const gained = !old.length && current.length > 0;
    const lost = old.length > 0 && !current.length;
    const text = gained ? describe(after, target) + ' ist jetzt gedeckt.' :
      lost ? describe(after, target) + ' verliert die letzte Deckung.' : '';
    return { previous, before: old, after: current, gained, lost, text };
  };
  return { before, after, move, moved, hit, check, status, ended, legal, cover };
}

export function pawns(pos, color) {
  return squares.filter(s => pos.board[s] && pieceType(pos.board[s]) === PAWN && pieceColor(pos.board[s]) === color);
}
export function passed(pos, sq, color) {
  const ahead = s => color === WHITE ? s > sq : s < sq;
  return !pawns(pos, color ^ 1).some(s => ahead(s) && Math.abs((s & 7) - (sq & 7)) <= 1);
}
export function pawnPlan(line) {
  for (const move of line.slice(0, 6)) {
    if (move.type !== PAWN || movePromo(move.move)) continue;
    const position = chess.Position.fromFen(move.fen);
    if (position.board.some(p => pieceType(p) >= KNIGHT && pieceType(p) < KING)) continue;
    const fronts = pawns(position, move.color).filter(sq => passed(position, sq, move.color));
    const other = fronts.find(sq => sq !== move.to && Math.abs((sq & 7) - (move.to & 7)) === 1);
    if (fronts.includes(move.to) && other !== undefined) {
      return 'Nach ' + move.label + ' hat ' + side(move.color) + ' verbundene Freibauern auf ' +
        squareName(move.to) + ' und ' + squareName(other) + '. Der König muss ihre Vorstöße im Blick behalten.';
    }
    if (fronts.includes(move.to) && move.victim && rank(move.to) >= 2 && rank(move.to) <= 5) {
      return 'Nach ' + move.label + ' ist der Bauer auf ' + squareName(move.to) +
        ' ein Freibauer. Ihn kann kein gegnerischer Bauer mehr auf seinem Weg zur Umwandlung aufhalten.';
    }
  }
  return '';
}
function material(pos, color) {
  const pieces = [0, 0, 0, 0, 0, 0, 0];
  for (const sq of squares) if (pos.board[sq] && pieceColor(pos.board[sq]) === color) pieces[pieceType(pos.board[sq])]++;
  return pieces;
}

export function materialBalance(pos, color) {
  const count = side => material(pos, side).reduce((sum, n, type) => sum + n * value[type], 0);
  return count(color) - count(color ^ 1);
}

// Legal captures on the same square, including pinned pieces and king safety.
// Either side may decline the exchange. This is a material check, not an engine score.
export function exchangeGain(pos, target) {
  let best = 0;
  for (const move of pos.legalMoves()) {
    if (!(move & F_CAPTURE) || moveTo(move) !== target) continue;
    const victim = move & F_EP ? PAWN : pieceType(pos.board[target]);
    const gain = value[victim] + (movePromo(move) ? value[movePromo(move)] - 1 : 0);
    pos.makeMove(move);
    const reply = exchangeGain(pos, target);
    pos.unmakeMove();
    best = Math.max(best, gain - reply);
  }
  return best;
}

// Replays are evaluated from the exact start of the line, including promotions and en passant.
export function replayOrigin(node) {
  const path = [];
  while (node.parent) {
    path.unshift(node.parent.position().moveToUci(node.move));
    node = node.parent;
  }
  return { startFen: node.fen, path };
}

export function replay(start, sans) {
  const pos = start.position();
  const line = [];
  for (const san of sans) {
    const move = pos.parseSan(san);
    if (!pos.legalMoves().includes(move) || pos.san(move) !== san) throw Error('Ungültige Variante: ' + san);
    const from = moveFrom(move), to = moveTo(move);
    const type = pieceType(pos.board[from]);
    const victim = captureOf(pos, move)?.victim ?? 0;
    const color = pos.turn;
    const label = (color === WHITE ? pos.fullmove + '.' : !line.length ? pos.fullmove + '…' : '') + german(san);
    pos.makeMove(move);
    line.push({ color, type, victim, move, san, label, from, to, check: pos.inCheck(),
      mate: pos.inCheck() && !pos.hasLegalMove(), fen: pos.fen() });
  }
  return line;
}

export function lineText(line, limit = 6) {
  return line.slice(0, limit).map(m => m.label).join(' ');
}

// Evaluate the entire recorded line, including delayed recaptures. An exchange
// still available at the cutoff is a possibility, not a played move.
export function consequence(start, line) {
  const pos = start.position();
  const diff = [0, 0, 0, 0, 0, 0, 0];
  const taken = [[], []];
  let lastCapture = -1;
  let promotion;
  for (let i = 0; i < line.length; i++) {
    const m = line[i];
    pos.makeMove(m.move);
    const sign = m.color === WHITE ? 1 : -1;
    if (m.victim) {
      diff[m.victim] += sign;
      taken[m.color].push(m.victim);
      lastCapture = i;
    }
    if (movePromo(m.move)) {
      diff[PAWN] -= sign;
      diff[movePromo(m.move)] += sign;
      promotion = { text: side(m.color) + ' wandelt den Bauern auf ' + squareName(m.to) +
        ' in ' + (movePromo(m.move) === QUEEN ? 'eine ' : 'einen ') + names[movePromo(m.move)] + ' um.',
        length: i + 1, priority: 11 };
    }
    if (m.mate) return { text: side(m.color) + ' setzt matt.', length: i + 1, priority: 12 };
  }
  if (promotion || lastCapture < 0) return promotion;
  const last = line[lastCapture];
  const gain = diff.reduce((sum, n, j) => sum + n * value[j], 0);
  const length = lastCapture + 1;
  const traded = taken[WHITE].length && taken[WHITE ^ 1].length;
  const exchangedQueens = taken[WHITE].includes(QUEEN) && taken[WHITE ^ 1].includes(QUEEN);
  const reply = pos.turn !== last.color && pos.board[last.to] && pieceColor(pos.board[last.to]) === last.color
    ? capturesOn(pos, last.to)[0] : undefined;
  if (reply && exchangeGain(pos, last.to) > 0) {
    const text = 'Mit ' + german(pos.san(reply)) + ' kann ' + side(pos.turn) +
      ' noch zurückschlagen. Der Abtausch ist damit noch nicht abgeschlossen.';
    return { text, length: line.length, priority: 8, unresolved: true };
  }
  if (pos.inCheck() && lastCapture === line.length - 1) return undefined;
  if (!gain) {
    if (!traded) return undefined;
    return { text: (exchangedQueens ? 'Die Damen werden getauscht.' : 'Die Schlagzüge gleichen sich aus.') +
      ' Die Materialbilanz bleibt unverändert.', length, priority: 8, exchange: true };
  }
  const winner = gain > 0 ? WHITE : WHITE ^ 1;
  const net = diff.map(n => n * (gain > 0 ? 1 : -1));
  const amount = Math.abs(gain);
  const prefix = exchangedQueens ? 'Nach dem Damentausch ' : traded ? 'Nach den Rückschlägen ' : '';
  const subject = prefix ? 'gewinnt ' + side(winner) : side(winner) + ' gewinnt';
  let text;
  if (net[ROOK] === 1 && net[KNIGHT] + net[BISHOP] === -1 && net[QUEEN] === 0 &&
      net[KNIGHT] <= 0 && net[BISHOP] <= 0 && Math.abs(net[PAWN]) <= 1) {
    text = side(winner) + ' gewinnt die Qualität' + (net[PAWN] === -1 ? ' für einen Bauern' :
      net[PAWN] === 1 ? ' und einen Bauern' : '') + '.';
  } else if (net.slice(2).every(n => !n) && net[PAWN] > 0) {
    text = prefix + subject + ' ' + (net[PAWN] === 1 ? 'einen Bauern.' : net[PAWN] + ' Bauern.');
  } else if (net.filter(Boolean).length === 1 && net.indexOf(1) > PAWN &&
      !taken[winner ^ 1].includes(net.indexOf(1))) {
    const piece = net[QUEEN] ? 'die Dame' : 'einen ' + names[net.indexOf(1)];
    text = prefix + subject + ' ' + piece + '.';
  } else {
    text = 'Die Materialbilanz verbessert sich für ' + side(winner) + ' um ' + amount +
      (amount === 1 ? ' Bauerneinheit.' : ' Bauerneinheiten.');
  }
  return { text, length, priority: amount >= 2 ? 10 : 7, exchange: !!traded };
}

function tactical(old, pos, move, candidates) {
  const from = moveFrom(move), to = moveTo(move), type = pieceType(pos.board[to]);
  const us = pos.turn ^ 1;
  const targets = controls(pos, to).filter(s => pos.board[s] && pieceColor(pos.board[s]) === pos.turn);
  const valuable = targets.filter(s => value[pieceType(pos.board[s])] > value[type] || !pos.isAttacked(s, pos.turn));
  const namesOf = list => list.slice(0, 2).map(s => object(pieceType(pos.board[s])) + ' auf ' + squareName(s)).join(' und ');
  if (valuable.length >= 2 && valuable.some(s => pieceType(pos.board[s]) > PAWN)) {
    const label = type === KNIGHT ? 'Die Springergabel' : 'Der Doppelangriff';
    candidates.push(label + ' trifft ' + namesOf(valuable) + '. ' +
      (pos.inCheck() ? 'Das Schach lässt der Gegenseite keine Zeit für eine beliebige Verteidigung.' :
        'Die Gegenseite muss beide Angriffe mit einem Zug beantworten.'));
  }
  for (const s of targets) {
    if (![BISHOP, ROOK, QUEEN].includes(type) || pieceType(pos.board[s]) === KING) continue;
    const behind = pos.clone();
    behind.board[s] = 0;
    const pinned = controls(behind, to).find(t => behind.board[t] && pieceColor(behind.board[t]) === pos.turn &&
      [QUEEN, KING, ROOK].includes(pieceType(behind.board[t])) &&
      value[pieceType(behind.board[t])] > value[pieceType(pos.board[s])] && !pos.pieceAttacks(to, t));
    if (pinned !== undefined) {
      const royal = pieceType(pos.board[pinned]) === KING;
      candidates.push(subject(type) + ' fesselt ' + namesOf([s]) + ' an ' + namesOf([pinned]) +
        (royal ? '. Die Figur darf die Angriffslinie nicht verlassen.' : '. Ein Ausweichen würde die dahinterstehende Figur dem Angriff aussetzen.'));
    }
  }
  if (pos.inCheck() && pos.legalMoves().length === 1)
    candidates.push('Das Schach erzwingt ' + german(pos.san(pos.legalMoves()[0])) + '. Nur dieser Zug ist legal.');
  if (old.inCheck() && !pos.inCheck() && move & F_CAPTURE &&
      !material(pos, us)[ROOK] && !material(pos, pos.turn)[ROOK] && !material(pos, us)[QUEEN] && !material(pos, pos.turn)[QUEEN])
    candidates.push('Nach dem letzten Turmtausch zählen die Königsstellung, die Bauernmehrheiten und die verfügbaren Tempi im Bauernendspiel.');
  if (move & F_CAPTURE && !(move & F_EP)) {
    const take = pieceType(old.board[to]);
    const recapture = capturesOn(pos, to);
    if (recapture.length && value[take] === value[type]) {
      const rec = recapture[0];
      const replying = pieceType(pos.board[moveFrom(rec)]);
      if (replying === PAWN && type !== PAWN)
        candidates.push('Nach ' + german(pos.san(rec)) + ' ändert sich die Bauernstruktur. Damit wird die ' +
          file(moveFrom(rec)) + '-Linie für die Schwerfiguren frei von diesem Bauern.');
      else if (replying === QUEEN && take === PAWN)
        candidates.push('Nach ' + german(pos.san(rec)) + ' steht die Dame früh im Zentrum. Die Gegenseite kann versuchen, sie mit einem Entwicklungszug anzugreifen.');
      else if (take === QUEEN) candidates.push('Der Damentausch nimmt dem Gegner die Möglichkeit, mit der Dame weitere Drohungen gegen den König zu schaffen.');
    }
  }
  if (type !== PAWN && !(move & F_CAPTURE) && pos.isAttacked(to, pos.turn) && !pos.isAttacked(to, us)) {
    const captures = capturesOn(pos, to);
    if (captures.length)
      candidates.push(subject(type) + ' steht ungedeckt. ' + side(pos.turn) + ' kann mit ' +
        german(pos.san(captures[0])) + ' zugreifen. Die konkrete Fortsetzung entscheidet über die Kompensation.');
  }
  for (const s of squares) {
    if (s === to || !pos.board[s] || pieceColor(pos.board[s]) !== us || ![BISHOP, ROOK, QUEEN].includes(pieceType(pos.board[s]))) continue;
    const opened = controls(pos, s).find(t => pos.board[t] && pieceColor(pos.board[t]) === pos.turn &&
      pieceType(pos.board[t]) >= ROOK && !old.pieceAttacks(s, t) && old.pieceAttacks(s, from));
    if (opened !== undefined && pieceType(pos.board[opened]) !== KING)
      candidates.push('Der Zug räumt die Linie für ' + object(pieceType(pos.board[s])) + ' auf ' + squareName(s) +
        '. Dadurch entsteht ein Abzugsangriff auf ' + namesOf([opened]) + '.');
  }
  if (valuable.length === 1 && pieceType(pos.board[valuable[0]]) >= KNIGHT && !pos.inCheck()) {
    const target = valuable[0];
    const victim = pieceType(pos.board[target]);
    const reason = victim === QUEEN && (type === KNIGHT || type === BISHOP) && rank(from) === (us === WHITE ? 0 : 7) ?
      'So gewinnt ' + side(us) + ' bei der Entwicklung ein Tempo, wenn die Dame erneut ziehen muss.' :
      victim === QUEEN ? 'Die Dame muss sich dem Angriff entziehen oder der Angreifer muss geschlagen werden.' :
      pos.isAttacked(target, pos.turn) ? 'Die Deckung allein genügt nicht, da die angreifende Figur weniger wert ist.' :
      'Die Figur ist ungedeckt und muss bei der Antwort berücksichtigt werden.';
    candidates.push(subject(type) + ' greift ' + namesOf([target]) + ' an. ' + reason);
  }
  const saved = controls(pos, to).filter(sq => pos.board[sq] && sq !== to &&
    pieceColor(pos.board[sq]) === us && pieceType(pos.board[sq]) >= KNIGHT &&
    pieceType(pos.board[sq]) !== KING && !old.isAttacked(sq, us) && pos.isAttacked(sq, pos.turn));
  if (saved.length) candidates.unshift(subject(type) + ' deckt jetzt ' + namesOf(saved) +
    '. Damit kann ' + side(us) + ' die angegriffene Figur stehen lassen und andere Pläne verfolgen.');
}

function strategy(old, pos, move, candidates) {
  const from = moveFrom(move), to = moveTo(move), type = pieceType(pos.board[to]), us = pos.turn ^ 1;
  const home = us === WHITE ? 0 : 7;
  const their = pawns(pos, pos.turn), ours = pawns(pos, us);
  const centerTargets = center.filter(s => pos.pieceAttacks(to, s));
  const centerName = centerTargets.map(squareName).join(' und ');
  const openFile = !ours.some(s => file(s) === file(to));
  if (move & F_CASTLE) {
    const rook = chess.parseSquare((file(to) === 'g' ? 'f' : 'd') + squareName(to)[1]);
    const shield = ours.filter(s => Math.abs((s & 7) - (to & 7)) <= 1 && Math.abs(rank(s) - rank(to)) === 1);
    candidates.push('Die Rochade bringt den König ' + (shield.length === 3 ? 'hinter einen vollständigen Bauernschirm' : 'aus dem Zentrum') +
      ' und aktiviert den Turm auf der ' + file(rook) + '-Linie. Damit kann sich ' + side(us) + ' dem Spiel im Zentrum zuwenden.');
  }
  if (type === PAWN) {
    const neighbor = ours.find(s => s !== to && Math.abs((s & 7) - (to & 7)) === 1 &&
      Math.abs(rank(s) - rank(to)) <= 1);
    if (neighbor !== undefined && !pos.board.some(p => pieceType(p) >= KNIGHT && pieceType(p) < KING) &&
        (us === WHITE ? rank(to) >= 3 : rank(to) <= 4)) {
      const connected = pos.pieceAttacks(to, neighbor) || pos.pieceAttacks(neighbor, to);
      candidates.push('Die Bauern auf ' + squareName(to) + ' und ' + squareName(neighbor) +
        (connected ? ' bilden eine Kette. Der hintere Bauer stützt den vorderen und erschwert dessen Blockade.' :
          ' stehen nebeneinander. Ein Vorstoß des einen Bauern kann durch den anderen gedeckt werden.'));
    }
    if (passed(pos, to, us)) {
      const steps = us === WHITE ? 7 - rank(to) : rank(to);
      const block = to + (us === WHITE ? 16 : -16);
      const helper = ours.find(s => s !== to && pos.pieceAttacks(s, to));
      let idea = 'Der ' + (helper !== undefined ? 'gedeckte ' : '') + 'Freibauer auf ' + squareName(to) +
        ' steht ' + (steps === 1 ? 'einen Zug' : steps + ' Züge') + ' vor der Umwandlung.';
      if (pos.board[block]) idea += ' Auf ' + squareName(block) + ' ist sein Vormarsch vorerst blockiert.';
      else if (steps === 1) idea += ' Die Gegenseite muss die Umwandlung auf ' + squareName(block) + ' beachten.';
      else idea += ' Für die Verteidigung wird das Blockadefeld ' + squareName(block) + ' wichtig.';
      candidates.push(idea);
    }
    const contacts = their.filter(s => pos.pieceAttacks(to, s));
    if (contacts.length) {
      const target = contacts[0];
      const lever = center.includes(to) || center.includes(target);
      candidates.push('Mit dem ' + (lever ? 'Zentrumshebel' : 'Bauernhebel') + ' auf ' + squareName(to) +
        ' stellt ' + side(us) + ' den Bauern ' + squareName(target) + ' vor die Wahl, zu schlagen oder die Spannung aufrechtzuerhalten.');
    }
    const advanced = ours.find(s => s !== to && pos.pieceAttacks(to, s) && center.includes(s));
    if (advanced !== undefined)
    candidates.push('Der Bauer auf ' + squareName(to) + ' stabilisiert das Zentrum. Der Bauer auf ' +
        squareName(advanced) + ' ist nun durch einen Bauern gedeckt und braucht dafür keine Figur.');
    const start = rank(from) === (us === WHITE ? 1 : 6);
    if (start && Math.abs(rank(to) - rank(from)) === 1 && ['b', 'g'].includes(file(from)) && !(move & F_CAPTURE)) {
      const bishop = from + (us === WHITE ? -16 : 16) + (file(from) === 'g' ? -1 : 1);
      if (pieceType(pos.board[bishop]) === BISHOP && pieceColor(pos.board[bishop]) === us && !pos.board[from])
        candidates.push('Das Fianchetto ist vorbereitet. Über ' + squareName(from) +
          ' kann der Läufer auf die lange Diagonale gelangen und aus der Distanz auf das Zentrum wirken.');
    }
    if (centerTargets.length && !center.includes(to)) {
      const breaks = centerTargets.filter(s => !pos.board[s] && pos.board[s + (us === WHITE ? -16 : 16)] === pos.board[to]);
      if (breaks.length) candidates.push('Der Aufbau bereitet ' + squareName(breaks[0]) +
        ' vor. Ein Bauernvorstoß ins Zentrum wäre auf diesem Feld bereits durch den ' + file(to) + '-Bauern gestützt.');
    }
    if (center.includes(to) && centerTargets.length) candidates.push('Die Besetzung des Zentrums sichert ' + centerName +
      '. Dadurch kann ' + side(us) + ' die eigenen Figuren hinter dem Bauern aufbauen.');
    if (center.includes(to) && !centerTargets.length && !(move & F_CAPTURE)) {
      const controlled = controls(pos, to).filter(s => !pos.board[s]);
      if (controlled.length) candidates.push('Der vorgeschobene Bauer nimmt Raum auf ' +
        controlled.map(squareName).join(' und ') + '. Um ihn anzugreifen, kann die Gegenseite einen Bauernhebel ansetzen.');
    }
    if (start && rank(to) === (us === WHITE ? 3 : 4) && ['a','b','c','f','g','h'].includes(file(to))) {
      const flank = (to & 7) < 4 ? 'Damenflügel' : 'Königsflügel';
      candidates.push(side(us) + ' gewinnt Raum am ' + flank + '. Der Vorstoß erschwert dem Gegner die Besetzung von ' +
        controls(pos, to).map(squareName).join(' und ') + '.');
    }
  }
  if ([KNIGHT, BISHOP].includes(type)) {
    const backed = ours.some(s => pos.pieceAttacks(s, to));
    const challenge = their.some(s => Math.abs((s & 7) - (to & 7)) === 1 && (us === WHITE ? s > to : s < to));
    if (backed && !challenge && (us === WHITE ? rank(to) >= 3 : rank(to) <= 4))
      candidates.push('Auf ' + squareName(to) + ' hat ' + (type === KNIGHT ? 'der Springer' : 'der Läufer') +
        ' einen Vorposten. Ein eigener Bauer stützt ihn, und kein gegnerischer Bauer kann ihn von dort vertreiben.');
    if (rank(from) === home && centerTargets.length)
      candidates.push('Mit der Entwicklung nach ' + squareName(to) + ' nimmt ' + side(us) +
        ' Einfluss auf ' + centerName + '. ' + (type === KNIGHT && file(from) === 'g' &&
        rank(pos.kingSq[us]) === home && file(pos.kingSq[us]) === 'e' ? 'Der Springer räumt zugleich den Weg für die kurze Rochade.' :
        'Damit ist eine weitere Figur am Kampf um das Zentrum beteiligt.'));
    if (type === BISHOP && centerTargets.length && Math.abs(rank(to) - home) === 1 && ['b', 'g'].includes(file(to)))
      candidates.unshift('Der fianchettierte Läufer wirkt auf ' + centerName +
        '. So kann ' + side(us) + ' das Zentrum von der Flanke aus beeinflussen.');
  }
  if (type === ROOK || type === QUEEN) {
    const aligned = controls(pos, to).find(s => pos.board[s] && pieceColor(pos.board[s]) === us &&
      pieceType(pos.board[s]) === ROOK && file(s) === file(to));
    if (aligned !== undefined && openFile)
      candidates.push('Die Schwerfiguren bündeln ihren Druck auf der ' + file(to) +
        '-Linie. Die hintere Figur stützt die vordere und erleichtert ihr das Eindringen.');
    if (type === ROOK && !openFile && !(move & F_CAPTURE)) {
      const pawn = ours.find(s => file(s) === file(to) && pos.pieceAttacks(to, s) && center.includes(s));
      if (pawn !== undefined)
        candidates.push('Der Turm stützt den Zentrumsbauern ' + squareName(pawn) +
          ' von hinten. Damit bleibt er auch nach einem weiteren Vorstoß auf dieser Linie wirksam.');
    }
    if (type === ROOK && openFile) {
      const opposing = their.find(s => file(s) === file(to));
      candidates.push('Die ' + (opposing !== undefined ? 'halboffene' : 'offene') + ' ' + file(to) +
        '-Linie gibt dem Turm Spiel.' + (opposing !== undefined ? ' Der Bauer auf ' + squareName(opposing) +
        ' bietet ein mögliches Angriffsziel.' : ' Über sie kann er in die gegnerische Stellung eindringen.'));
    }
    if (type === ROOK && rank(to) === (us === WHITE ? 6 : 1))
      candidates.push('Der Turm erreicht die vorletzte Reihe. Von dort aus kann er die gegnerische Bauernkette von der Seite angreifen.');
  }
  if (type === KING && !(move & F_CASTLE) && !material(pos, us)[QUEEN] && !material(pos, pos.turn)[QUEEN]) {
    const distance = sq => Math.max(Math.abs(rank(sq) - rank(pos.kingSq[pos.turn])), Math.abs((sq & 7) - (pos.kingSq[pos.turn] & 7)));
    const block = their.find(s => s + (us === WHITE ? 16 : -16) === to && passed(pos, s, pos.turn));
    const threatened = their.find(s => passed(pos, s, pos.turn) &&
      Math.abs((s & 7) - (to & 7)) <= 2 && Math.abs(rank(to) - rank(s)) <= 2);
    if (block !== undefined) candidates.push('Der König blockiert den Freibauern auf ' + squareName(block) +
      '. Der Bauer kann erst weiterziehen, wenn der König verdrängt wird.');
    else if (threatened !== undefined && Math.abs((threatened & 7) - (from & 7)) > Math.abs((threatened & 7) - (to & 7)))
      candidates.push('Der König nähert sich dem Freibauern auf ' + squareName(threatened) +
        '. So kann er dessen Vormarsch aus eigener Kraft aufhalten, sofern er rechtzeitig das Umwandlungsfeld erreicht.');
    else if (distance(to) === 2 && (rank(to) === rank(pos.kingSq[pos.turn]) || file(to) === file(pos.kingSq[pos.turn])))
      candidates.push('Die Könige stehen in direkter Opposition. Die Gegenseite ist am Zug und muss abwägen, ob ein Bauernzug die Stellung halten kann.');
    else if (center.includes(to)) candidates.push('Im Endspiel wird der König zur aktiven Figur. Von ' +
      squareName(to) + ' aus erreicht er beide Flügel und kann die Bauern im Zentrum unterstützen.');
  }
}

// Only use features of the position after the attempt and of the verified
// reply. The suggested move and the opponent's SAN stay out of both questions.
function kingZone(square, king) {
  return Math.max(Math.abs((square & 7) - (king & 7)),
    Math.abs(rank(square) - rank(king))) <= 1;
}

function returnToDefense(line, before) {
  const [played, reply, counter, retreat] = line;
  if (counter?.victim !== PAWN || retreat?.from !== reply.to ||
      retreat.type !== reply.type || retreat.victim || reply.type === PAWN ||
      !before.isAttacked(counter.to, played.color)) return;
  const board = chess.Position.fromFen(retreat.fen);
  const king = board.kingSq[reply.color];
  const shield = pawns(board, reply.color).find(s => kingZone(s, king) && board.pieceAttacks(s, retreat.to));
  if (shield === undefined || !board.board[played.to] || !board.pieceAttacks(retreat.to, played.to) ||
      pieceColor(board.board[played.to]) !== played.color) return;
  const wing = (king & 7) >= 5 ? 'Königsflügel' : (king & 7) <= 2 ? 'Damenflügel' : 'König';
  return {
    hint: 'Wie kann ' + side(reply.color) + ' den ' + wing + ' sichern, obwohl der Bauer ' +
      squareName(counter.to) + ' angegriffen ist?',
    more: 'Welche Figur kann sich entwickeln und später ein vom Bauern ' + squareName(shield) +
      ' gedecktes Feld vor dem König besetzen?'
  };
}

function rookLineHint(played, reply, before, board) {
  const enemy = reply.color;
  const rook = squares.find(s => pieceType(board.board[s]) === ROOK && pieceColor(board.board[s]) === enemy &&
    file(s) === file(reply.from) && before.pieceAttacks(s, reply.from));
  if (rook === undefined) return;
  const target = controls(board, rook).find(s => board.board[s] && pieceColor(board.board[s]) === played.color &&
    !before.pieceAttacks(rook, s));
  if (target === undefined) return;
  const defended = pawns(board, enemy).find(s => board.pieceAttacks(reply.to, s) &&
    before.isAttacked(s, played.color) && !before.pieceAttacks(reply.from, s));
  const lane = file(rook) + '-Linie';
  return {
    hint: 'Wie kann ' + side(enemy) + ' den Turm auf der ' + lane + ' gegen deine Figuren einsetzen?',
    more: 'Welche Figur versperrt dem Turm auf ' + squareName(rook) + ' den Blick auf ' + squareName(target) +
      '?' + (defended === undefined ? '' : ' Prüfe auch die Deckung von ' + squareName(defended) + '.')
  };
}

function pawnAdvanceHint(line) {
  const [played, reply, counter, advance] = line;
  if (reply.type !== PAWN || advance?.from !== reply.to || advance.type !== PAWN || advance.victim) return;
  const later = chess.Position.fromFen(advance.fen);
  const target = pawns(later, played.color).find(s => later.pieceAttacks(advance.to, s));
  const wing = (reply.to & 7) >= 5 ? 'Königsflügel' : (reply.to & 7) <= 2 ? 'Damenflügel' : 'Zentrum';
  const timing = counter.move & F_CASTLE ? ', bevor du rochierst' : '';
  return {
    hint: 'Wie kann ' + side(reply.color) + ' am ' + wing + ' Raum gewinnen' + timing + '?',
    more: target === undefined ? 'Welcher Bauer kann auf der ' + file(reply.to) + '-Linie weiter vorrücken?' :
      'Welcher Bauer kann nach einem weiteren Vorstoß den Bauern auf ' + squareName(target) + ' angreifen?'
  };
}

function quietReplyHints(line) {
  const [played, reply, , next] = line;
  const before = chess.Position.fromFen(played.fen);
  const board = chess.Position.fromFen(reply.fen);
  const enemy = reply.color;
  const king = board.kingSq[played.color];
  const targets = controls(board, reply.to).filter(s => board.board[s] && pieceColor(board.board[s]) === played.color);
  const shield = targets.filter(s => kingZone(s, king));
  const question = returnToDefense(line, before) ?? rookLineHint(played, reply, before, board) ??
    pawnAdvanceHint(line);
  if (question) return question;

  const queen = squares.find(s => s !== reply.to && pieceType(board.board[s]) === QUEEN &&
    pieceColor(board.board[s]) === enemy && shield.some(target => before.pieceAttacks(s, target)));
  const supported = shield.find(s => queen !== undefined && board.pieceAttacks(queen, s) &&
    !before.pieceAttacks(reply.from, s));
  if (supported !== undefined) {
    return {
      hint: 'Wie kann ' + side(enemy) + ' den Angriff der Dame auf deinen König verstärken?',
      more: 'Welche Figur kann die Dame auf ' + squareName(queen) + ' beim Angriff auf ' + squareName(supported) + ' unterstützen?'
    };
  }
  if (shield.length >= 2) {
    return {
      hint: 'Wie kann ' + side(enemy) + ' zwei Ziele vor deinem König gleichzeitig angreifen?',
      more: 'Prüfe die Deckung auf ' + squareName(shield[0]) + ' und ' + squareName(shield[1]) + '.'
    };
  }
  if (reply.type === ROOK && played.move & F_CASTLE && next?.type === PAWN && file(next.to) === file(reply.to)) {
    const otherRook = before.legalMoves().find(m => pieceType(before.board[moveFrom(m)]) === ROOK &&
      file(moveTo(m)) === file(king) && !(m & F_CAPTURE));
    if (otherRook !== undefined) {
      return {
        hint: 'Welche Linien werden nach deiner Rochade für die gegnerischen Türme wichtig?',
        more: 'Prüfe die ' + file(king) + '-Linie am König und den Bauernvorstoß auf der ' + file(reply.to) + '-Linie.'
      };
    }
  }
  if (played.type === KNIGHT && board.isAttacked(played.to, enemy) && targets.length &&
      before.legalMoves().some(m => (m & F_CAPTURE) && moveTo(m) === played.to)) {
    return {
      hint: 'Wie aktiv ist dein Springer auf ' + squareName(played.to) + '? Wo kann der Gegner zugleich Druck aufbauen?',
      more: 'Prüfe den Druck auf ' + squareName(targets[0]) + ' und die Reichweite deines Springers im Zentrum.'
    };
  }
  if (targets.length >= 2) {
    return {
      hint: 'Kann der Gegner mit einem Zug zwei deiner Figuren zugleich angreifen?',
      more: 'Prüfe die Ziele auf ' + squareName(targets[0]) + ' und ' + squareName(targets[1]) + '.'
    };
  }
  if (targets.length) {
    return {
      hint: 'Welche deiner Figuren kann ' + side(enemy) + ' mit einem ruhigen Zug angreifen?',
      more: 'Prüfe die Deckung auf ' + squareName(targets[0]) + '. Welche Figur kann dort Druck machen?'
    };
  }
  const covered = controls(board, reply.to).find(s => board.board[s] && pieceColor(board.board[s]) === enemy &&
    !before.pieceAttacks(reply.from, s) && before.isAttacked(s, played.color));
  if (covered !== undefined) {
    return {
      hint: 'Welche angegriffene Figur kann ' + side(enemy) + ' zusätzlich decken?',
      more: 'Prüfe die Deckung auf ' + squareName(covered) + ' und die Reichweite der gegnerischen Figuren.'
    };
  }
  if (reply.type === ROOK || reply.type === QUEEN) {
    const lane = file(reply.to) + '-Linie';
    return {
      hint: 'Welche Linie kann ' + side(enemy) + ' für eine Schwerfigur nutzen?',
      more: 'Prüfe die ' + lane + ' und die Felder, auf denen der Gegner dort Druck machen kann.'
    };
  }
  const fields = center.filter(s => board.pieceAttacks(reply.to, s));
  if (fields.length) {
    return {
      hint: 'Wie kann ' + side(enemy) + ' den Einfluss im Zentrum vergrößern?',
      more: 'Prüfe, welche Figur das Feld ' + squareName(fields[0]) + ' kontrollieren kann.'
    };
  }
  return {
    hint: 'Welche Figur kann ' + side(enemy) + ' nach deinem Zug besser stellen?',
    more: 'Prüfe die Möglichkeiten der Figur auf ' + squareName(reply.from) + '. Welche Felder kann sie kontrollieren?'
  };
}

export function learningHints(start, line, missedMate = false) {
  const [played, reply, counter] = line;
  if (reply && !missedMate && !reply.check && !reply.victim && !played.check)
    return quietReplyHints(line);
  const hint = directHint(start, line, missedMate);
  if (reply?.victim && !reply.check && !missedMate && counter?.victim && counter.to === reply.to) {
    return { hint, more: 'Prüfe nach dem Schlag auf ' + squareName(reply.to) + ', welche Rückschläge möglich sind.' };
  }
  return { hint };
}

export function learningHint(start, line, missedMate = false) {
  return learningHints(start, line, missedMate).hint;
}

function directHint(start, line, missedMate = false) {
  const [played, reply] = line;
  const before = start.position();
  const { after, legal, status, moved, cover } = boardEvidence(before, played.move);
  const mover = before.turn;

  if (status === 'stalemate') return 'Hat der gegnerische König ein Fluchtfeld? Prüfe, ob noch ein legaler Zug bleibt.';
  if (status === 'insufficient') return 'Reicht das Material nach dem Tausch noch aus, um mattzusetzen?';
  if (status === 'fifty') return 'Wie viele Halbzüge sind seit dem letzten Bauernzug oder Schlag vergangen?';
  if (reply?.mate) return 'Welche Schachgebote hat der Gegner? Prüfe die Fluchtfelder deines Königs.';
  if (missedMate) return 'Welche Schachgebote hast du in der Ausgangsstellung? Prüfe die Fluchtfelder des Königs.';

  const captures = legal.filter(move => move & F_CAPTURE);
  const uncovered = target => cover(target).lost;
  const attacked = captures.find(move => reply?.move === move);
  if (attacked !== undefined) {
    const target = targetOf(after, attacked);
    if (attacked & F_EP) return 'Kann der Gegner deinen Bauern im nächsten Zug en passant schlagen?';
    if (uncovered(target)) return 'Welches Feld wird nach deinem Zug ungedeckt? Prüfe die Figur auf ' + squareName(target) + '.';
    if (moved.has(target)) return 'Kann der Gegner die gerade gezogene Figur auf ' + squareName(target) + ' schlagen?';
    return 'Welche deiner Figuren kann der Gegner jetzt schlagen? Prüfe auch die Rückschläge.';
  }

  if (reply?.check) {
    const pos = chess.Position.fromFen(reply.fen);
    const king = pos.kingSq[mover];
    return 'Welche Schachgebote drohen deinem König auf ' + squareName(king) + '? Prüfe die möglichen Abwehren.';
  }
  if (played.check) return 'Wie kann der Gegner dein Schach abwehren? Prüfe auch das Schlagen der angreifenden Figur.';
  const lostCover = squares.find(sq => after.board[sq] && pieceColor(after.board[sq]) === mover &&
    pieceType(after.board[sq]) !== KING && uncovered(sq) && after.isAttacked(sq, after.turn));
  if (lostCover !== undefined) return 'Welches Feld wird nach deinem Zug ungedeckt? Prüfe die Figur auf ' + squareName(lostCover) + '.';
  if (captures.some(m => moved.has(targetOf(after, m)))) return 'Kann der Gegner die gerade gezogene Figur schlagen? Was folgt nach dem Rückschlag?';
  if (played.victim) return 'Was bleibt nach dem Abtausch übrig? Rechne auch mögliche spätere Rückschläge durch.';
  if (chess.movePromo(played.move)) return 'Welche Figur hilft nach der Umwandlung am besten? Prüfe die gegnerische Antwort.';
  if (before.inCheck()) return 'Welche Schachabwehr hält deine Figuren am besten gedeckt?';
  if (legal.some(m => {
    const next = after.clone();
    next.makeMove(m);
    return next.inCheck();
  }))
    return 'Welche Schachgebote hat der Gegner nach deinem Zug?';
  if (captures.length) return 'Welche Schlagzüge hat der Gegner? Prüfe, ob du das Material zurückgewinnen kannst.';
  return 'Vergleiche die Stellungen vor und nach deinem Zug. Welche Felder gibt deine Figur auf?';
}

export function motifs(node) {
  const pos = node.position(), old = node.parent.position();
  const candidates = [];
  tactical(old, pos, node.move, candidates);
  strategy(old, pos, node.move, candidates);
  return [...new Set(candidates)].slice(0, 3);
}


function movedPieces(move) {
  const from = moveFrom(move), to = moveTo(move);
  const moved = new Map([[to, from]]);
  if (move & F_CASTLE) {
    const rook = (to & 0x70) | ((to & 7) === 6 ? 5 : 3);
    moved.set(rook, chess.castleRookSquare(move));
  }
  return moved;
}

// Compare the same pieces across both positions, including the rook in castling.
// Geometric attacks explain control. Only legal replies establish a possible capture.
export function moveChanges(start, move) {
  return describeChanges(boardEvidence(start.position(), move));
}

export function describeChanges(evidence, onCapture, render) {
  const { before, after, move, moved, hit, check, status, ended, legal, cover } = evidence;
  const from = moveFrom(move), to = moveTo(move), mover = before.turn;
  const fields = list => [...new Set(list.map(squareName))];
  const oldSquare = sq => moved.get(sq) ?? sq;
  const pieces = squares.filter(sq => after.board[sq]);
  const piece = (pos, sq) => names[pieceType(pos.board[sq])] + ' auf ' + squareName(sq);
  const label = before.fullmove + (mover === WHITE ? '.' : '…') + german(before.san(move));
  const result = { label, before: before.fen(), after: after.fen(), facts: [], replies: [] };
  const facts = [];
  function add(priority, text, old, current, reply, kind, data) {
    const description = render ? render(kind, data, evidence) : text;
    facts.push({ priority, text: description, before: fields(old), after: fields(current), reply });
  }
  const movement = [...moved].map(([dest, origin]) =>
    piece(before, origin) + ' nach ' + squareName(dest)).join(' und ');
  let text = describe(before, from) + ' zieht nach ' + squareName(to) + '.';
  if (move & F_CASTLE) text = side(mover) + ' rochiert. ' + movement + '.';
  if (hit) text += ' ' + describe(before, hit.target) + ' wird ' +
    (hit.enPassant ? 'en passant ' : '') + 'geschlagen. ' + hit.detail;
  if (movePromo(move)) text += ' Der Bauer wird ' + (movePromo(move) === QUEEN ? 'zur ' : 'zum ') +
    names[movePromo(move)] + '.';
  add(move & F_CAPTURE || movePromo(move) || move & F_CASTLE ? 95 : 0, text,
    [...moved.values(), ...(hit ? [hit.target] : [])], [...moved.keys()], undefined, 'move');

  const king = after.kingSq[after.turn];
  if (check) {
    const ending = status === 'checkmate' ? ' ' + side(mover) + ' gewinnt.' : '';
    add(120, check.text + ending, [...check.attackers.map(oldSquare), king], [...check.attackers, king], undefined, 'check');
  }
  if (status === 'stalemate') add(120, 'Patt. ' + side(after.turn) + ' hat keinen legalen Zug und steht nicht im Schach.', [king], [king], undefined, 'stalemate');
  if (status === 'insufficient') add(120, 'Remis durch unzureichendes Material.', [], [], undefined, 'insufficient');
  if (status === 'fifty') add(115, 'Die 50-Züge-Regel kommt für einen Remisanspruch infrage.', [], [], undefined, 'fifty');

  const targets = new Set();
  for (const reply of ended && !check ? [] : legal) {
    const origin = moveFrom(reply), dest = moveTo(reply);
    const san = after.san(reply);
    const mate = san.endsWith('#');
    if (!check && !mate && !(reply & F_CAPTURE)) continue;
    const response = boardEvidence(after, reply);
    const capture = response.hit;
    const step = { label: after.fullmove + (after.turn === WHITE ? '.' : '…') + german(san),
      fen: response.after.fen(), fields: fields([origin, dest, ...(capture?.enPassant ? [capture.target] : [])]),
      captured: capture ? squareName(capture.target) : undefined, attacker: names[pieceType(after.board[origin])] };
    if (mate) {
      add(130, side(after.turn) + ' kann mit ' + step.label + ' sofort mattsetzen. ' + response.check.attack,
        [oldSquare(origin), oldSquare(to)], [origin, to], step, 'mateReply', response);
    }
    if (check) result.replies.push(step);
    if (!capture) continue;
    const { target } = capture;
    const newAttack = !before.pieceAttacks(oldSquare(origin), oldSquare(target));
    if (!moved.has(target) && !newAttack && !cover(target).lost && !check) continue;
    targets.add(target);
    const direct = moved.has(target) ? 100 : 75;
    step.recaptures = 'Nach ' + step.label + ': ' + capture.detail;
    onCapture?.(response, step);
    add(direct + value[pieceType(after.board[target])],
      capture.attacker + ' kann ' + capture.object + ' mit ' + step.label + (capture.enPassant ? ' en passant' : '') + ' schlagen.',
      [oldSquare(origin), oldSquare(target)], [origin, target], step, 'captureReply', response);
  }

  for (const target of pieces) {
    const type = pieceType(after.board[target]);
    if (type === KING || ended) continue;
    const own = pieceColor(after.board[target]) === mover;
    const previous = oldSquare(target);
    const attackers = pieces.filter(sq => pieceColor(after.board[sq]) !== pieceColor(after.board[target]) &&
      after.pieceAttacks(sq, target));
    for (const origin of attackers) {
      if (own && targets.has(target)) continue;
      if (before.pieceAttacks(oldSquare(origin), previous) && !moved.has(target) && !(movePromo(move) && origin === to)) continue;
      const text = describe(after, origin) + ' greift ' + object(type) + ' auf ' + squareName(target) + ' an.';
      const blocked = own ? ' Dieser Angriff erlaubt jetzt keinen legalen Schlag.' : '';
      add((own ? 53 : 60) + value[type], text + blocked, [oldSquare(origin), previous], [origin, target],
        undefined, 'attack', { origin, target, own });
    }
    if (!own) continue;
    const defense = cover(target);
    if (!defense.text) continue;
    add((attackers.length ? 78 : moved.has(target) ? 8 : 32) + value[type], defense.text,
      [previous, ...defense.before], [target, ...defense.after], undefined, 'defense', { target, defense });
  }
  if (status === 'ongoing' && !check) {
    const gained = controls(after, to).filter(sq => !before.board[sq] && !after.board[sq] && !before.isAttacked(sq, mover));
    const lost = controls(before, from).filter(sq => !before.board[sq] && !after.board[sq] && !after.isAttacked(sq, mover));
    if (gained.length) add(20, side(mover) + ' kontrolliert jetzt zusätzlich ' +
      fields(gained).join(', ') + '.', [from, ...gained], [to, ...gained], undefined, 'gained', fields(gained));
    if (lost.length) add(15, side(mover) + ' gibt die Kontrolle über ' +
      fields(lost).join(', ') + ' auf.', [from, ...lost], [to, ...lost], undefined, 'lost', fields(lost));
  }
  if (check && result.replies.length) {
    const list = result.replies.map(r => r.label).join(', ');
    add(110, result.replies.length === 1 ? 'Nur ' + list + ' wehrt das Schach ab.' :
      'Legale Schachabwehren: ' + list + '.', [king], [king], undefined, 'defenses');
  }
  result.facts = facts.sort((a, b) => b.priority - a.priority).map(({ priority, ...fact }) => fact);
  return result;
}
