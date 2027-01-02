import { chess } from './schach.mjs';
import { boardEvidence, describeChanges, materialBalance } from './motive.mjs';
import { gradeJudgement } from './zugbeurteilung.mjs';
import { quality } from './antworten.mjs';

const { WHITE, squareName, moveFrom, moveTo, movePromo, pieceType, F_CASTLE } = chess;
const pieces = {
  en: ['','pawn','knight','bishop','rook','queen','king'],
  el: ['','πιόνι','ίππος','αξιωματικός','πύργος','βασίλισσα','βασιλιάς']
};
const subjects = ['', 'το πιόνι', 'ο ίππος', 'ο αξιωματικός', 'ο πύργος', 'η βασίλισσα', 'ο βασιλιάς'];
const objects = ['', 'το πιόνι', 'τον ίππο', 'τον αξιωματικό', 'τον πύργο', 'τη βασίλισσα', 'τον βασιλιά'];

export function wording(lang) {
  const greek = lang === 'el';
  const say = (en, el) => greek ? el : en;
  const side = color => color === WHITE ? say('White', 'Τα λευκά') : say('Black', 'Τα μαύρα');
  const piece = (pos, sq, object = false) => {
    const type = pieceType(pos.board[sq]);
    const name = greek ? (object ? objects : subjects)[type] : 'the ' + pieces.en[type];
    return name + say(' on ', ' στο ') + squareName(sq);
  };
  const sentence = text => text[0].toUpperCase() + text.slice(1);
  const number = value => value.toFixed(2).replace('.', greek ? ',' : '.');
  const label = (pos, move) => pos.fullmove + (pos.turn === WHITE ? '.' : '…') + pos.san(move);
  const attack = (pos, origin, target) => sentence(piece(pos, origin)) + say(' attacks ', ' επιτίθεται ') +
    (greek ? piece(pos, target, true).replace(/^το /, 'στο ').replace(/^τον /, 'στον ').replace(/^τη /, 'στη ') :
      piece(pos, target, true)) + '.';
  const checkText = ({ after, check, status }) => {
    const names = check.attackers.map(sq => piece(after, sq)).join(say(' and ', ' και '));
    const multiple = check.attackers.length > 1;
    const kind = status === 'checkmate' ? say('Checkmate.', 'Ματ.') :
      multiple ? say('Double check.', 'Διπλό σαχ.') : say('Check.', 'Σαχ.');
    return kind + ' ' + sentence(names) + (multiple ? say(' attack ', ' απειλούν ') : say(' attacks ', ' απειλεί ')) +
      piece(after, check.king, true) + '.';
  };
  const capture = ({ before, hit }) => sentence(piece(before, hit.from)) + say(' captures ', ' παίρνει ') +
    piece(before, hit.target, true) + (hit.enPassant ? ' en passant' : '') + '.';
  const recaptures = ({ after, hit }) => {
    const field = squareName(hit.to);
    const list = hit.returns.map(m => after.san(m)).join(', ');
    return list ? say('Legal recaptures on ' + field + ': ', 'Νόμιμες ανταποδόσεις στο ' + field + ': ') + list + '.' :
      say('There is no legal recapture on ' + field + '.', 'Δεν υπάρχει νόμιμη ανταπόδοση στο ' + field + '.');
  };
  const movement = evidence => {
    const { before, after, hit, moved, move } = evidence;
    const from = moveFrom(move), to = moveTo(move);
    if (move & F_CASTLE) {
      const shifts = [...moved].map(([dest, origin]) => piece(before, origin) + say(' moves to ', ' μετακινείται στο ') + squareName(dest));
      return side(before.turn) + say(' castles. ', ' κάνουν ροκέ. ') + sentence(shifts.join(say(' and ', ' και '))) + '.';
    }
    const parts = [hit ? capture(evidence) : sentence(piece(before, from)) + say(' moves to ', ' μετακινείται στο ') + squareName(to) + '.'];
    if (movePromo(move)) parts.push(say('The pawn promotes to a ', 'Το πιόνι προάγεται σε ') + pieces[lang][movePromo(move)] + '.');
    if (hit && after.status() !== 'checkmate') parts.push(recaptures(evidence));
    return parts.join(' ');
  };
  const render = (kind, data, evidence) => {
    const { before, after, legal } = evidence;
    switch (kind) {
      case 'move': return movement(evidence);
      case 'check': return checkText(evidence);
      case 'stalemate': return say('Stalemate. The side to move has no legal move and is not in check.',
        'Πατ. Η πλευρά που έχει την κίνηση δεν έχει νόμιμη κίνηση και ο βασιλιάς της δεν είναι σε σαχ.');
      case 'insufficient': return say('Draw by insufficient material.', 'Ισοπαλία λόγω ανεπαρκούς υλικού.');
      case 'fifty': return say('A draw can be claimed under the fifty-move rule.', 'Μπορεί να ζητηθεί ισοπαλία βάσει του κανόνα των πενήντα κινήσεων.');
      case 'mateReply': return label(after, data.move) + say(' delivers immediate checkmate. ', ' δίνει αμέσως ματ. ') + checkText(data);
      case 'captureReply': return label(after, data.move) + ' · ' + capture(data);
      case 'attack': return attack(after, data.origin, data.target) +
        (data.own ? say(' A capture is currently illegal.', ' Η σύλληψη δεν είναι νόμιμη σε αυτή τη θέση.') : '');
      case 'defense': return sentence(piece(after, data.target)) + (data.defense.gained
        ? say(' is now protected.', ' προστατεύεται πλέον.') : say(' loses its last defender.', ' χάνει τον τελευταίο του υπερασπιστή.'));
      case 'gained': return side(before.turn) + say(' now also controls ', ' ελέγχουν πλέον και τα τετράγωνα ') + data.join(', ') + '.';
      case 'lost': return side(before.turn) + say(' gives up control of ', ' χάνουν τον έλεγχο των τετραγώνων ') + data.join(', ') + '.';
      case 'defenses': return say('Legal replies to check: ', 'Νόμιμες απαντήσεις στο σαχ: ') + legal.map(m => label(after, m)).join(', ') + '.';
      default: throw Error('Unknown board fact.');
    }
  };
  return { say, label, side, number, render, attack, checkText, movement, capture, recaptures };
}

export function comparisonText(start, scores, lines, comparison, judgement, language) {
  const lang = language === 'el' ? 'el' : 'en';
  const { say, side, number, render, attack, checkText, movement, capture, recaptures } = wording(lang);
  const pos = start.position();
  const mover = side(pos.turn);
  const first = comparison?.first ?? 0;
  const better = lines[first].steps[0].label;
  const other = lines[1 - first]?.steps[0].label;
  const changes = describeChanges(boardEvidence(pos, lines[0].steps[0].move), undefined, render).facts.map(f => f.text);
  const effects = lines.map(line => {
    const [move, reply] = line.steps;
    const evidence = boardEvidence(pos, move.move);
    const { after, check, hit } = evidence;
    const targets = after.legalMoves().length ? Array.from({ length: 64 }, (_, i) => chess.to88(i)).filter(sq =>
      after.board[sq] && chess.pieceColor(after.board[sq]) === after.turn && pieceType(after.board[sq]) !== chess.KING &&
      after.pieceAttacks(moveTo(move.move), sq)).sort((a, b) => pieceType(after.board[b]) - pieceType(after.board[a])) : [];
    const effect = check ? checkText(evidence) : hit ? capture(evidence) :
      targets.length ? attack(after, moveTo(move.move), targets[0]) : movement(evidence);
    const response = reply && boardEvidence(after, reply.move);
    const replyText = !response ? '' : response.check ? checkText(response) : response.hit ?
      capture(response) + ' ' + recaptures(response) : movement(response);
    const mate = line.steps.at(-1).label.endsWith('#');
    const lineText = line.steps.map(step => step.label).join(' ');
    const continuation = mate ? say('Checkmate in the checked line: ', 'Ματ στην ελεγμένη συνέχεια: ') + lineText :
      say('Checked line: ', 'Ελεγμένη συνέχεια: ') + lineText;
    const evaluation = say('Evaluation from White’s perspective: ', 'Αξιολόγηση από την πλευρά των λευκών: ') + line.evaluation + '.';
    const balance = materialBalance(chess.Position.fromFen(line.steps.at(-1).fen), WHITE);
    const material = !mate && reply && !line.steps.at(-1).label.endsWith('+') && balance !== 0 ?
      say('Material at the end of the line, in pawn units: ', 'Υλικό στο τέλος της συνέχειας, σε μονάδες πιονιού: ') +
      (balance > 0 ? '+' : '') + balance + '.' : '';
    return { effect, replyText, continuation, evaluation, material };
  });
  const advice = comparison?.equal ? say('The two moves are close in this search.', 'Οι δύο κινήσεις έχουν παρόμοια αξιολόγηση σε αυτή την αναζήτηση.') :
    comparison ? say(better + ' is better for ' + mover + '.', 'Η κίνηση ' + better + ' είναι καλύτερη για ' + mover.toLowerCase() + '.') :
      pos.legalMoves().length === 1 ? say('Only ' + better + ' is legal.', 'Μόνο η κίνηση ' + better + ' είναι νόμιμη.') :
      say('Stockfish recommends ' + better + '.', 'Το Stockfish προτείνει την κίνηση ' + better + '.');
  const gap = comparison && !comparison.equal && scores.every(s => s.type === 'cp') ?
    say('The difference is about ', 'Η διαφορά είναι περίπου ') + number(Math.abs(scores[0].value - scores[1].value) / 100) +
    say(' pawn units.', ' μονάδες πιονιού.') : '';
  const brief = [advice, better + ' · ' + effects[first].effect];
  if (other) brief.push(other + ' · ' + (effects[1 - first].replyText || effects[1 - first].effect));
  const detail = effects.map((effect, index) => {
    const { steps } = lines[index];
    const response = steps[1] ? say('Stockfish expects ', 'Το Stockfish προβλέπει ') + steps[1].label + '. ' + effect.replyText : '';
    return [steps[0].label + ' · ' + effect.effect, response, effect.continuation, effect.evaluation, effect.material].filter(Boolean).join(' ');
  });
  const summary = { simple: brief.join('\n'), club: [advice, gap, ...detail].filter(Boolean).join('\n\n') };
  const checks = (texts, required) => {
    const facts = required.filter(Boolean).map((text, id) => ({ id, text, weight: 1 }));
    const evaluate = level => {
      const shown = facts.filter(fact => texts[level].includes(fact.text));
      return quality(facts, shown, shown.map(() => true), texts[level], level);
    };
    return { simple: evaluate('simple'), club: evaluate('club') };
  };
  const observations = effects.flatMap(effect => [effect.effect, effect.replyText]);
  const reports = { summary: checks(summary, [advice, ...observations]) };
  if (!judgement) return { summary, changes, quality: reports };
  const { grade, allowed, missed, drop } = gradeJudgement(scores[0], scores[1], pos.turn);
  const grades = {
    'Patzer': say('a blunder', 'σοβαρό λάθος'), 'Fehler': say('a mistake', 'λάθος'),
    'Ungenauigkeit': say('an inaccuracy', 'ανακρίβεια'), 'Guter Zug': say('a good move', 'καλή κίνηση'),
    'Bester Zug': say('practically as good as the best move found', 'σχεδόν ισοδύναμη με την καλύτερη κίνηση που βρέθηκε')
  };
  const headline = say(other + ' is ', 'Η κίνηση ' + other + ' είναι ') + grades[grade] + '.';
  const reason = allowed ? say('It allows forced mate.', 'Επιτρέπει αναγκαστικό ματ.') :
    missed ? say('It misses a chance to force mate.', 'Χάνει την ευκαιρία για αναγκαστικό ματ.') : effects[0].effect;
  const reply = lines[0].steps[1] ? say('Stockfish expects ', 'Το Stockfish προβλέπει ') + lines[0].steps[1].label + '. ' + effects[0].replyText : '';
  const short = [headline, reason, reply, advice, effects[1].effect].filter(Boolean).join(' ');
  const difference = say('Estimated drop in winning chances for ' + mover + ': ', 'Εκτιμώμενη μείωση των πιθανοτήτων νίκης για ' + mover.toLowerCase() + ': ') +
    number(drop) + say(' percentage points.', ' ποσοστιαίες μονάδες.');
  const club = [headline + ' ' + reason + ' ' + advice, ...detail, difference].join('\n\n');
  const evaluation = { simple: short, club };
  reports.judgement = checks(evaluation, [headline, reason, advice, effects[0].replyText, effects[1].effect]);
  return { summary, changes, judgement: evaluation, quality: reports };
}
