import { chess } from './schach.mjs';
import { engineEvaluation } from './momente.mjs';
import { german, scoreText } from './stockfish.mjs';
import { replayOrigin, replay, boardEvidence, describeChanges, consequence, materialBalance } from './motive.mjs';

const names = ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'];
const square = chess.squareName;
const label = (pos, move) => pos.fullmove + (pos.turn === chess.WHITE ? '.' : '…') + german(pos.san(move));
const observation = (id, text, weight = 1) => ({ id, text, weight });

function captureDescription(start, line, steps, firstHit, hit) {
  const [first, reply] = line;
  const side = reply.color === chess.WHITE ? 'Weiß' : 'Schwarz';
  const firstSide = first.color === chess.WHITE ? 'Weiß' : 'Schwarz';
  const replyText = 'Mit ' + steps[1].label + ' schlägt ' + side + ' ' + hit.object + '.';
  const text = firstHit ? 'Mit ' + steps[0].label + ' schlägt ' + firstSide + ' ' +
    firstHit.object + '. ' + replyText :
    'Auf ' + steps[0].label + ' folgt ' + steps[1].label + '. ' + side + ' schlägt ' + hit.object + '.';
  const proof = consequence(start, line);
  if (!proof || proof.unresolved || line.at(-1).check || (line.length === 2 && hit.returns.length))
    return text + ' Die Materialfolge bleibt offen.';
  if (line.at(-1).mate || line.some(step => chess.movePromo(step.move))) return text;
  const end = chess.Position.fromFen(line.at(-1).fen);
  const balance = materialBalance(end, first.color) - materialBalance(start.position(), first.color);
  if (balance === 0)
    return text + (line.length === 2 ? ' Der Abtausch ist materiell ausgeglichen.' :
      ' Am Ende der geprüften Folge ist die Materialbilanz unverändert.');
  return text + ' ' + proof.text;
}

function factsFor(start, score) {
  const pos = start.position();
  const line = replay(start, score.pv);
  const steps = line.map(({ move, fen }) => {
    const step = { label: label(pos, move), fen };
    pos.makeMove(move);
    return step;
  });
  const [first, reply] = line;
  const facts = [];
  const name = names[chess.movePromo(first.move) || first.type];
  const field = square(first.to);
  const evidence = boardEvidence(start.position(), first.move);
  const response = reply && boardEvidence(evidence.after, reply.move);
  const check = evidence.check;
  if (first.mate || reply?.mate) {
    const mate = first.mate ? check : response.check;
    const label = first.mate ? steps[0].label : steps[1].label;
    facts.push(observation('mate', label + ' setzt matt. ' + mate.attack, 3));
  } else if (response?.hit) {
    const hit = response.hit;
    const text = captureDescription(start, line, steps, evidence.hit, hit);
    const original = evidence.hit?.detail;
    facts.push(observation('capture', [check?.text, text, original, response.check?.text].filter(Boolean).join(' '), 3));
    facts.push(observation('origin', hit.attacker + ' schlägt zu.', 2));
    const recapture = hit.returns.length ? hit.detail :
      'Auf ' + square(hit.to) + ' ist kein direkter Rückschlag möglich.';
    facts.push(observation('recapture', recapture, 2));
  } else if (check) {
    facts.push(observation('check', [check.text, evidence.hit?.detail].filter(Boolean).join(' '), 3));
  } else {
    const change = describeChanges(evidence);
    const after = evidence.after;
    const terminal = after.status() !== 'ongoing';
    const note = change.facts.find(f => !f.reply && !f.text.includes('Schachabwehren'));
    const actor = name === 'Dame' ? 'Die Dame' : 'Der ' + name;
    facts.push(observation('effect', terminal || note.text.includes(field) ? note.text :
      actor + ' zieht nach ' + field + '. ' + note.text, 3));
  }
  if (reply && !reply.victim && !reply.mate) {
    const detail = response.check ? ' ' + response.check.text : '';
    facts.push(observation('reply', 'Auf ' + steps[0].label + ' folgt ' + steps[1].label + '.' + detail, 2));
  }
  return { steps, facts, label: steps[0].label, evaluation: scoreText(score) };
}

// Verify the actual displayed notation and positions independently of the explanation.
export function checkLine(initial, steps) {
  const pos = chess.Position.fromFen(initial);
  for (const step of steps) {
    const move = pos.legalMoves().find(m => label(pos, m) === step.label);
    if (!move) throw Error('Illegaler Zug, falsche Farbe oder falsche Mattangabe: ' + step.label);
    pos.makeMove(move);
    if (pos.fen() !== step.fen) throw Error('Abweichende Stellung nach ' + step.label);
  }
  return pos;
}

export function quality(required, shown, checked, text, level) {
  const ids = new Set(shown.filter(f => !f.text || text.includes(f.text)).map(f => f.id));
  const missing = required.filter(f => !ids.has(f.id));
  const total = required.reduce((sum, f) => sum + f.weight, 0);
  const earned = total - missing.reduce((sum, f) => sum + f.weight, 0);
  const coverage = Math.min(1, earned / (0.8 * total));
  const correct = checked.filter(Boolean).length;
  const precision = checked.length ? correct / checked.length : 0;
  const limit = level === 'simple' ? 5 : 8;
  const runs = text.match(/(?:(?:\d+[.…]+\s*)?(?:[KDTLSQRBN]?[a-h1-8]?x?[a-h][1-8](?:=[DTLSQRBN])?|O-O(?:-O)?)[+#]?\s*){2,}/gu) ?? [];
  const excess = runs.reduce((n, run) => n + Math.max(0, run.trim().split(/\s+/).length - limit), 0);
  const numbers = level === 'simple' && /[+-]?\d+[,.]\d+\b/.test(text);
  const deduction = Math.min(5, excess + (numbers ? 5 : 0));
  return { total, earned, checked: checked.length, correct,
    missing: missing.map(f => f.text), coverage: Math.round(100 * coverage),
    precision: Math.round(100 * precision), deduction,
    score: Math.max(0, Math.round(50 * (coverage + precision) - deduction)) };
}

function verifyFacts(initial, candidate, score) {
  const pos = chess.Position.fromFen(initial);
  const { steps, facts } = candidate;
  checkLine(initial, steps);
  const first = pos.legalMoves().find(m => label(pos, m) === steps[0].label);
  const evidence = boardEvidence(pos, first);
  const reply = steps[1] && evidence.after.legalMoves().find(m => label(evidence.after, m) === steps[1].label);
  const response = reply && boardEvidence(evidence.after, reply);
  const hit = response?.hit;
  const mate = evidence.status === 'checkmate' ? evidence : response?.status === 'checkmate' ? response : null;
  const check = evidence.check;
  const checks = new Map([
    ['mate', Boolean(mate) && score.type === 'mate' && facts[0].text.includes(mate.check.attack) &&
      Math.sign(score.value) === (mate.after.turn === chess.WHITE ? -1 : 1)],
    ['check', Boolean(check) && facts[0].text.includes(check.text) &&
      (!evidence.hit || facts[0].text.includes(evidence.hit.detail))],
    ['reply', Boolean(reply) && (!response.check || facts.find(f => f.id === 'reply')?.text.includes(response.check.text))],
    ['capture', Boolean(hit) && facts[0].text.includes(hit.object) && facts[0].text.includes(steps[1]?.label) &&
      (!evidence.hit || facts[0].text.includes(evidence.hit.object) && facts[0].text.includes(evidence.hit.detail)) &&
      (!check || facts[0].text.includes(check.text)) && (!response.check || facts[0].text.includes(response.check.text))],
    ['origin', Boolean(hit) && facts.find(f => f.id === 'origin')?.text.includes(hit.attacker)],
    ['recapture', Boolean(hit) && (hit.returns.length ?
      facts.find(f => f.id === 'recapture')?.text === hit.detail :
      facts.find(f => f.id === 'recapture')?.text.includes('kein direkter Rückschlag'))],
    ['effect', describeChanges(evidence).facts.some(f => facts[0].text.endsWith(f.text))]
  ]);
  if (score.type === 'mate' && mate && Math.sign(score.value) !== (mate.after.turn === chess.WHITE ? -1 : 1))
    throw Error('Mattbewertung und Brettstellung widersprechen sich.');
  for (const fact of facts) {
    if (!checks.get(fact.id)) throw Error('Brettbefund nicht bestätigt: ' + fact.text);
  }
  return checks;
}

export function answerForLines(start, scores, comparison, explanations = []) {
  const initial = start.fen;
  const candidates = scores.map(score => factsFor(start, score));
  const checked = candidates.map((c, i) => verifyFacts(initial, c, scores[i]));
  const order = comparison ? [comparison.first, 1 - comparison.first] : [0];
  const required = [];
  for (const i of order) {
    for (const fact of candidates[i].facts) required.push({ ...fact, id: i + ':' + fact.id });
  }
  const main = candidates[order[0]];
  const other = candidates[order[1]];
  if (other) required.push(observation('alternative', 'Alternative ' + main.label, 1));
  function render(level) {
    const simple = level === 'simple';
    const shown = [];
    const words = [];
    const verified = [];
    function add(i, fact) {
      shown.push({ ...fact, id: i + ':' + fact.id });
      words.push(fact.text);
      verified.push(checked[i].get(fact.id));
    }
    if (simple && other) {
      const bad = order[1];
      add(bad, other.facts[0]);
      const origin = other.facts.find(f => f.id === 'origin');
      if (origin) add(bad, origin);
      const recapture = other.facts.find(f => f.id === 'recapture');
      if (recapture) add(bad, recapture);
      const preferred = comparison.equal ? 'Ähnlich stark ist ' : 'Günstiger ist ';
      words.push(preferred + main.label + '.');
      shown.push({ id: 'alternative', text: main.label });
      verified.push(main.label === main.steps[0].label);
    } else {
      if (comparison) {
        words.push(comparison.text);
        shown.push({ id: 'alternative', text: main.label });
      }
      for (const i of order) {
        const candidate = candidates[i];
        if (!candidate.facts.some(f => f.text.includes(candidate.label))) words.push(candidate.label + '.');
        for (const fact of candidate.facts) {
          if (!simple || fact === candidate.facts[0] || fact.id === 'origin' ||
              fact.id === 'recapture') add(i, fact);
        }
        if (!simple && explanations[i] && !candidate.facts.some(f => f.text.includes(explanations[i])) &&
            !candidate.facts.some(f => f.id === 'capture' || f.id === 'mate') &&
            !explanations[i].startsWith('Die Fortsetzung zeigt'))
          words.push(explanations[i]);
      }
    }
    const text = words.join(' ');
    return { text, quality: quality(required, shown, verified, text, level), verified };
  }
  const { verified: simpleChecks, ...simple } = render('simple');
  const { verified: clubChecks, ...club } = render('club');
  return { simple, club, initial, origin: replayOrigin(start), checks: { simple: simpleChecks, club: clubChecks },
    candidates: candidates.map(({ label, evaluation, steps }, i) => ({ label, evaluation, steps, bar: engineEvaluation(scores[i]) })) };
}

// Independent local reference cases. No player data or external judge is needed.
export const examples = [
  { title: 'Damenverlust nach 2.Dh5', fen: 'rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2',
    pv: ['Qh5', 'Nxh5'], expected: [['2…Sxh5', 3], ['f6', 2], ['kein direkter Rückschlag', 2]] },
  { title: 'Matt nach 2.g4', fen: 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2',
    pv: ['g4', 'Qh4#'], expected: [['2…Dh4#', 3], ['matt', 2]] },
  { title: 'Matt nach 2…g5', fen: 'rnbqkbnr/ppppp1pp/5p2/8/4P3/P7/1PPP1PPP/RNBQKBNR b KQkq - 0 2',
    pv: ['g5', 'Qh5#'], expected: [['3.Dh5#', 3], ['matt', 2]] },
  { title: 'Matt in einem Zug', fen: '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',
    pv: ['Qg7#'], expected: [['1.Dg7#', 3], ['matt', 2]] }
];

export function localQualityCheck() {
  const cases = examples.map(({ title, fen, pv, expected }) => {
    const start = { fen, position: () => chess.Position.fromFen(fen) };
    const last = replay(start, pv).at(-1);
    const score = { pv, type: last.mate ? 'mate' : 'cp', value: last.mate ? (last.color === chess.WHITE ? 1 : -1) : 0 };
    const answers = answerForLines(start, [score]);
    const required = expected.map(([text, weight], id) => observation(id, text, weight));
    const profiles = ['simple', 'club'].map(level => {
      const { text } = answers[level];
      const shown = required.filter(f => text.includes(f.text));
      const report = quality(required, shown, answers.checks[level], text, level);
      if (report.earned !== report.total || report.correct !== report.checked || report.deduction)
        throw Error('Qualitätsprüfung fehlgeschlagen: ' + title + ' · ' + level);
      return { text, quality: report };
    });
    return { title, simple: profiles[0], club: profiles[1] };
  });
  return cases;
}
