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

function pawns(pos, color) {
  return squares.filter(s => pos.board[s] && pieceType(pos.board[s]) === PAWN && pieceColor(pos.board[s]) === color);
}
function passed(pos, sq, color) {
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

// Replays are evaluated from the exact start of the line, including promotions and en passant.
export function replay(start, sans) {
  const pos = start.position();
  const line = [];
  for (const san of sans) {
    const move = pos.parseSan(san);
    if (!pos.legalMoves().includes(move) || pos.san(move) !== san) throw Error('Ungültige Variante: ' + san);
    const from = moveFrom(move), to = moveTo(move);
    const type = pieceType(pos.board[from]);
    const victim = move & F_EP ? PAWN : pieceType(pos.board[to]);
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

// Keep the last complete exchange. A temporary capture before recapture is not a gain.
export function consequence(start, line) {
  const pos = start.position();
  const diff = [0, 0, 0, 0, 0, 0, 0];
  let outcome;
  for (let i = 0; i < line.length; i++) {
    const m = line[i];
    pos.makeMove(m.move);
    const sign = m.color === WHITE ? 1 : -1;
    if (m.victim) diff[m.victim] += sign;
    if (movePromo(m.move)) {
      diff[PAWN] -= sign;
      diff[movePromo(m.move)] += sign;
    }
    if (m.mate) return { text: side(m.color) + ' setzt matt.', length: i + 1, priority: 12 };
    if (movePromo(m.move)) return { text: side(m.color) + ' wandelt den Freibauern auf ' +
      squareName(m.to) + ' in ' + (movePromo(m.move) === QUEEN ? 'eine ' : 'einen ') +
      names[movePromo(m.move)] + ' um.', length: i + 1, priority: 11 };
    if (!m.victim) continue;
    if (line[i + 1]?.victim && line[i + 1].to === m.to) continue;
    if (!line[i + 1] && (pos.inCheck() || pos.legalMoves().some(reply => moveTo(reply) === m.to && reply & F_CAPTURE))) continue;
    const gain = diff.reduce((sum, n, j) => sum + n * value[j], 0);
    if (!gain) { outcome = undefined; continue; }
    const winner = gain > 0 ? WHITE : WHITE ^ 1;
    const direction = winner === WHITE ? 1 : -1;
    const net = diff.map(n => n * direction);
    let text;
    if (net[ROOK] === 1 && net[KNIGHT] + net[BISHOP] === -1 && net[QUEEN] === 0 &&
        net[KNIGHT] <= 0 && net[BISHOP] <= 0 && Math.abs(net[PAWN]) <= 1) {
      text = side(winner) + ' gewinnt die Qualität' + (net[PAWN] === -1 ? ' für einen Bauern' : '') + '.';
    } else if (net.slice(2).every(n => !n) && net[PAWN] > 0) {
      text = side(winner) + ' gewinnt in dieser Folge ' + (net[PAWN] === 1 ? 'einen Bauern' : net[PAWN] + ' Bauern') + '.';
    } else if (net.filter(Boolean).length === 1 && net.indexOf(1) > PAWN) {
      text = side(winner) + ' gewinnt ' + (net[QUEEN] ? 'die Dame' : 'einen ' + names[net.indexOf(1)]) + '.';
    }
    if (text) outcome = { text, length: i + 1, priority: Math.abs(gain) >= 2 ? 10 : 7 };
    else outcome = undefined;
  }
  return outcome;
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
    const recapture = pos.legalMoves().filter(m => moveTo(m) === to && m & F_CAPTURE);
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
    const captures = pos.legalMoves().filter(m => moveTo(m) === to && m & F_CAPTURE);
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

export function motifs(node) {
  const pos = node.position(), old = node.parent.position();
  const candidates = [];
  tactical(old, pos, node.move, candidates);
  strategy(old, pos, node.move, candidates);
  return [...new Set(candidates)].slice(0, 3);
}

