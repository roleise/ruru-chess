import { displayLine as localizedLine } from './displayAnalysis.mjs';
import { chess } from './schach.mjs';
import { bestReply, scoreText } from './stockfish.mjs';
import { replay, motifs, lineText, pawnPlan, boardEvidence } from './motive.mjs';
import { answerForLines, examples, localQualityCheck, quality } from './antworten.mjs';
import { wording, comparisonText } from './comparisonText.mjs';

const center = ['d4', 'd5', 'e4', 'e5'].map(square => chess.parseSquare(square));

function hintFor(node, first, facts) {
  const pos = node.position();
  if (first.mate) return 'Suche ein Matt in einem Zug. Welche Fluchtfelder sind dem König schon versperrt?';
  if (pos.inCheck()) {
    if (pos.legalMoves().length === 1) return 'Es gibt nur eine legale Antwort auf das Schach. Prüfe Flucht, Abwehr und Schlagen.';
    if (first.victim) return 'Prüfe, ob du das Schach durch einen Schlagzug abwehren kannst.';
    return 'Wie kannst du das Schach abwehren und dabei deine Figuren möglichst aktiv halten?';
  }
  if (facts.some(text => /Springergabel|Doppelangriff/.test(text)))
    return 'Suche einen Doppelangriff. Welche zwei gegnerischen Ziele lassen sich gleichzeitig bedrohen?';
  if (first.check) return 'Prüfe die Schachgebote und die erzwungenen Antworten des Gegners.';
  if (facts.some(text => text.includes('fesselt')))
    return 'Achte auf die Reihenfolge der gegnerischen Figuren auf einer Linie oder Diagonale.';
  if (chess.movePromo(first.move)) return 'Prüfe die Umwandlungsmöglichkeiten und die Antwort des Gegners.';
  if (first.victim) return 'Prüfe mögliche Schlagzüge. Welche Figur kann der Gegner danach zurückschlagen?';
  if (facts.some(text => text.includes('deckt jetzt')))
    return 'Welche angegriffene Figur braucht zusätzliche Deckung? Suche eine aktive Verteidigung.';
  if (facts.some(text => text.includes('Freibauer')))
    return 'Achte auf den Freibauern. Wie lässt sich sein Vormarsch unterstützen oder bremsen?';
  if (first.move & chess.F_CASTLE)
    return 'Wie kannst du deinen König sichern und gleichzeitig eine Schwerfigur ins Spiel bringen?';
  if (facts.some(text => text.includes('greift')))
    return 'Suche einen Angriff, der dem Gegner eine unmittelbare Antwort abverlangt.';
  if (facts.some(text => /Bauernhebel|Zentrumshebel/.test(text)))
    return 'Wo kannst du die gegnerische Bauernkette unter Druck setzen? Prüfe die Folgen eines Abtauschs.';
  const after = chess.Position.fromFen(first.fen);
  if (center.includes(first.to) || center.some(sq => after.pieceAttacks(first.to, sq)))
    return 'Vergleiche, wie deine Kandidaten die Kontrolle über das Zentrum verändern.';
  if (first.type === chess.PAWN)
    return 'Wo kannst du mit einem Bauernvorstoß Raum gewinnen? Prüfe auch die Felder, die du dadurch schwächst.';
  if (first.type === chess.KING)
    return 'Vergleiche die Sicherheit des Königs auf den erreichbaren Feldern.';
  return 'Welche deiner Figuren hat wenig Spielraum? Suche eine aktivere Stellung mit Blick auf die gegnerischen Drohungen.';
}

function hint(node, first, facts, language) {
  if (language === 'de') return hintFor(node, first, facts);
  const { say } = wording(language);
  const pos = node.position();
  if (first.mate) return say('Look for mate in one. Which escape squares are already covered?',
    'Βρες ματ σε μία κίνηση. Ποια τετράγωνα διαφυγής ελέγχονται ήδη;');
  if (pos.inCheck()) {
    if (pos.legalMoves().length === 1) return say('There is only one legal reply to check. Consider moving the king, blocking or capturing.',
      'Υπάρχει μόνο μία νόμιμη απάντηση στο σαχ. Εξέτασε διαφυγή, παρεμβολή ή σύλληψη.');
    return first.victim ? say('Can you capture a piece to get out of check?', 'Μπορείς να αποκρούσεις το σαχ παίρνοντας ένα κομμάτι;') :
      say('How can you get out of check while keeping your pieces active?', 'Πώς αποκρούεις το σαχ διατηρώντας ενεργά τα κομμάτια σου;');
  }
  if (facts.some(text => /Springergabel|Doppelangriff/.test(text)))
    return say('Look for a double attack. Which two targets can you threaten at once?', 'Αναζήτησε διπλή επίθεση. Ποιους δύο στόχους μπορείς να απειλήσεις ταυτόχρονα;');
  if (first.check) return say('Examine the checks and the forced replies.', 'Εξέτασε τα σαχ και τις αναγκαστικές απαντήσεις.');
  if (facts.some(text => text.includes('fesselt')))
    return say('Look at the order of the opposing pieces along a file or diagonal.', 'Πρόσεξε τη σειρά των αντίπαλων κομματιών στην ίδια στήλη ή διαγώνιο.');
  if (chess.movePromo(first.move)) return say('Consider promotions and the opponent’s reply.', 'Εξέτασε τις προαγωγές και την απάντηση του αντιπάλου.');
  if (first.victim) return say('Check the captures. Which piece could recapture?', 'Εξέτασε τις συλλήψεις. Ποιο κομμάτι μπορεί να ανταποδώσει;');
  if (facts.some(text => text.includes('deckt jetzt')))
    return say('Which attacked piece needs another defender?', 'Ποιο απειλούμενο κομμάτι χρειάζεται επιπλέον προστασία;');
  if (facts.some(text => text.includes('Freibauer')))
    return say('Can you support or stop a passed pawn?', 'Μπορείς να υποστηρίξεις ή να σταματήσεις ένα ελεύθερο πιόνι;');
  if (first.move & chess.F_CASTLE)
    return say('How can you protect the king while bringing a rook into play?', 'Πώς προστατεύεις τον βασιλιά και ενεργοποιείς έναν πύργο;');
  if (facts.some(text => text.includes('greift')))
    return say('Find a threat that demands an immediate reply.', 'Βρες μια απειλή που απαιτεί άμεση απάντηση.');
  if (facts.some(text => /Bauernhebel|Zentrumshebel/.test(text)))
    return say('Where can you challenge the opposing pawn chain?', 'Πού μπορείς να πιέσεις την αντίπαλη αλυσίδα πιονιών;');
  const after = chess.Position.fromFen(first.fen);
  if (center.includes(first.to) || center.some(sq => after.pieceAttacks(first.to, sq)))
    return say('Compare how your candidate moves affect control of the centre.', 'Σύγκρινε πώς οι υποψήφιες κινήσεις επηρεάζουν τον έλεγχο του κέντρου.');
  if (first.type === chess.PAWN)
    return say('Where can a pawn advance gain space? Which squares would it weaken?', 'Πού κερδίζεις χώρο με ένα πιόνι; Ποια τετράγωνα θα αποδυναμώσεις;');
  if (first.type === chess.KING)
    return say('Compare the safety of the king on the available squares.', 'Σύγκρινε την ασφάλεια του βασιλιά στα διαθέσιμα τετράγωνα.');
  return say('Which piece lacks room? Look for a more active square while checking the opponent’s threats.',
    'Ποιο κομμάτι έχει λίγο χώρο; Αναζήτησε ενεργητικότερο τετράγωνο και εξέτασε τις απειλές του αντιπάλου.');
}

export async function recommend(game, node, language, signal) {
  const score = await bestReply(game, node, signal);
  signal.throwIfAborted();
  if (score.terminal || !score.pv.length) throw Error('No legal move.');
  const line = replay(node, score.pv);
  const first = line[0];
  const move = { parent: node, move: first.move, position: () => chess.Position.fromFen(first.fen) };
  const facts = motifs(move);
  const plan = pawnPlan([first]);
  if (plan) facts.push(plan);
  if (first.mate) facts.unshift('Dieser Zug setzt sofort matt.');
  else if (first.check) facts.push('Der Zug gibt Schach. Der Gegner muss darauf reagieren.');
  // The checked line and the motif priority are identical in all languages.
  const explanation = facts[0];
  const checked = answerForLines(node, [score], undefined, explanation ? [explanation] : []);
  if (!checked.checks.club.every(Boolean)) throw Error('Board mismatch.');
  const render = language => {
    const lang = language === 'el' ? 'el' : 'en';
    const display = language === 'de' ? undefined : localizedLine(node, score, lang);
    const translated = display && comparisonText(node, [score], [display], undefined, undefined, lang);
    const advice = {
      move: display?.steps[0].label ?? first.label,
      afterFen: first.fen,
      line: display ? display.steps.map(step => step.label).join(' ') : lineText(line),
      evaluation: display?.evaluation ?? scoreText(score), depth: score.depth,
      from: chess.squareName(first.from), to: chess.squareName(first.to),
      answer: translated?.summary ?? { simple: checked.simple.text, club: checked.club.text },
      quality: translated?.quality.summary ?? { simple: checked.simple.quality, club: checked.club.quality }
    };
    const names = {
      de: ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'],
      en: ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'],
      el: ['', 'πιόνι', 'ίππος', 'αξιωματικός', 'πύργος', 'βασίλισσα', 'βασιλιάς'],
    };
    const piece = names[language === 'de' ? 'de' : lang][first.type];
    const focus = language === 'de' ? 'Betrachte diese Figur genauer: ' + piece + ' auf ' + advice.from + '.' :
      wording(lang).say('Look more closely at the ' + piece + ' on ' + advice.from + '.',
        'Εξέτασε το κομμάτι στο ' + advice.from + ' (' + piece + ').');
    return { hint: hint(node, first, facts, language), focus, advice };
  };
  const views = Object.fromEntries(['de', 'en', 'el'].map(lang => [lang, render(lang)]));
  const selected = views[language] ?? views.en;
  return { ...selected, translations: views };

}

export function qualityOverview(language) {
  const original = localQualityCheck();
  if (language === 'de') return original;
  const lang = language === 'el' ? 'el' : 'en';
  const w = wording(lang);
  return examples.map(({ fen, pv }, index) => {
    const start = { fen, position: () => chess.Position.fromFen(fen) };
    const last = replay(start, pv).at(-1);
    const score = { pv, type: last.mate ? 'mate' : 'cp', value: last.mate ? (last.color === chess.WHITE ? 1 : -1) : 0 };
    const display = localizedLine(start, score, lang);
    const first = boardEvidence(start.position(), display.steps[0].move);
    const reply = display.steps[1] && boardEvidence(first.after, display.steps[1].move);
    const mate = first.check ? first : reply;
    const checks = last.mate ? [w.checkText(mate)] : [display.steps[1].label, w.capture(reply), w.recaptures(reply)];
    const title = last.mate ? w.say('Checkmate after ', 'Ματ μετά από ') + display.steps[0].label :
      w.say('Queen loss after ', 'Απώλεια βασίλισσας μετά από ') + display.steps[0].label;
    const facts = checks.map((text, id) => ({ id, text, weight: 1 }));
    const profile = level => {
      const text = [display.steps.at(-1).label, ...checks].join(' ');
      const verified = original[index][level].quality;
      const report = quality(facts, facts, Array(verified.checked).fill(verified.correct === verified.checked), text, level);
      return { text, quality: report };
    };
    return { title, simple: profile('simple'), club: profile('club') };
  });
}
