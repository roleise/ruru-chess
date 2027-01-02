// Engine budgets in milliseconds, evaluation thresholds in centipawns,
// win chance thresholds in percentage points.
export const budgets = { initial: 400, standard: 1500, deep: 10000, sacrifice: 3500 };
export const limits = {
  recheck: 55, comment: 65, close: 15, slight: 30, clear: 70, large: 150,
  best: 2, mistake: 5, error: 10, blunder: 15, advantage: 70, lost: 55, recovery: 15
};
export const clocks = [
  { speed: 'Bullet', max: 180, threshold: 15 },
  { speed: 'Blitz', max: 600, threshold: 30 },
  { speed: 'Schnellschach', max: 3599, threshold: 60 },
  { speed: 'Klassisch', max: Infinity, threshold: 120 }
];

export function isMistake(point) {
  return Boolean(point?.chanceLoss >= limits.mistake || point?.missedMate || point?.allowedMate);
}

export const secondsText = ms => (ms / 1000).toString().replace('.', ',') + ' s';
const pawns = cp => (cp / 100).toFixed(2).replace('.', ',');
const short = secondsText(budgets.standard);
const deep = secondsText(budgets.deep);
const errors = 'Fehler ab ' + limits.mistake + ' Prozentpunkten Verlust an Gewinnchance oder bei verpasstem bzw. zugelassenem Matt.';
const stored = 'Gespeicherte Bewertungen · keine neue Suche für die Quote.';
const candidates = 'Stockfish · ' + short + ' je Kandidat · Bewertungen aus weißer Sicht.';

// Keep the analysis budget separate from a later search for a board proof.
export function savedBudget(record) {
  const duration = ms => ms === 0 ? 'Endstellung' : ms == null ? 'unbekannt' : secondsText(ms);
  if (!record || (record.beforeMs == null && record.afterMs == null)) return 'PGN · Suchzeit unbekannt';
  return 'Stockfish · vor dem Zug ' + duration(record.beforeMs) + ' · danach ' + duration(record.afterMs);
}

export const ruleText = {
  standard: short, deep, proofMs: budgets.standard,
  analysis: 'Stockfish · ' + secondsText(budgets.initial) + ' je Stellung. Bei einer Änderung ab ' +
    pawns(limits.recheck) + ' Bauerneinheiten oder Wechsel zur bzw. von der Mattwertung prüft Stockfish beide Stellungen erneut. Die letzte Stellung wird ebenfalls vertieft. Vertiefung ' + short + ' je Stellung.',
  comment: 'Kritischer Partiekommentar ab ' + pawns(limits.comment) +
    ' Bauerneinheiten Verlust oder Wechsel der Mattwertung. Erzwungene Züge zählen nicht. Endstellungen werden gesondert behandelt.',
  alternatives: 'Nahe Alternativen unter ' + pawns(limits.close) + ' Bauerneinheiten Abstand · ' + short +
    ' je Zug. Taktische Vertiefung bei ausgewählten Zügen · ' + deep + ' je Suche.',
  moments: 'Bis zu drei größte Verluste, auch unterhalb der Fehlerschwelle. Erzwungene Züge entfallen.',
  chance: 'Geschätzte Gewinnchance nach der Lichess-Kurve. Matt für die eigene Seite ergibt 100 %, Matt gegen sie 0 %.',
  profile: errors + ' Erzwungene Züge entfallen. ' + stored,
  chances: 'Belegtes Matt oder Materialgewinn in der geprüften Folge. Auch Verluste unter ' + limits.mistake +
    ' Prozentpunkten zählen. Die Auswertung nutzt gespeicherte Varianten.',
  proof: 'Stockfish · ' + short + ' je fehlender Stellung. Die Prüfung ergänzt die Varianten.',
  allLosses: 'Alle Bewertungsverluste, auch unter ' + limits.mistake + ' Prozentpunkten. Erzwungene Züge entfallen.',
  overview: errors + ' Erzwungene Züge entfallen. Gespeicherte Bewertungen · fehlende Alternative bei Auswahl ' + short + '.',
  turning: 'Klarer Vorteil ab ' + limits.advantage + ' % Gewinnchance. Verlust bei eigenem Fehler unter ' +
    limits.lost + ' %. Erholung ab ' + limits.advantage + ' % und mindestens ' + limits.recovery + ' Prozentpunkten Anstieg seit dem Tief.',
  time: errors + ' Erzwungene Züge zählen bei vollständiger Bewertung nur im Nenner. ' + stored,
  clocks: 'Uhr vor dem Zug · ' + clocks.map(c => c.speed + ' ≤ ' + c.threshold + ' s').join(' · '),
  training: 'Erfolg bei weniger als ' + limits.mistake + ' Prozentpunkten Verlust gegenüber der Empfehlung, sofern sich die Mattlage nicht verschlechtert. Stockfish · ' + short + ' je Suche.',
  judgement: 'Verlust an Gewinnchance gegenüber dem besten Zug in Prozentpunkten. Bis ' + limits.best +
    ' bester Zug, darüber bis unter ' + limits.mistake + ' gut. Ab ' + limits.mistake + ' Ungenauigkeit, ab ' +
    limits.error + ' Fehler, ab ' + limits.blunder + ' Patzer. Verpasstes oder zugelassenes Matt zählt als Patzer.',
  comparison: 'Bei weniger als ' + pawns(limits.close) + ' Bauerneinheiten Abstand liegen die Züge nahe beieinander. Bei Matt zählen Ergebnis und Mattdistanz.',
  candidates,
  plan: 'Betrag der Bewertung in Bauerneinheiten. Unter ' + pawns(limits.slight) + ' ausgeglichen, ab ' +
    pawns(limits.slight) + ' leichter, ab ' + pawns(limits.clear) + ' klarer, ab ' + pawns(limits.large) +
    ' großer Vorteil. Matt hat Vorrang.',
  live: 'Stockfish · ' + short + ' für die Stellung · gemeinsame Suchtiefe',
  sacrifice: 'Stockfish · ' + secondsText(budgets.sacrifice) + ' je Suche · beste Abwehr und gegebenenfalls Annahme',
  reply: 'Stockfish · ' + short + ' je Stellung · Bewertung aus weißer Sicht',
  trace: 'Stockfish · ' + short + ' je Prüfstelle und je Vergleichszug · Vertiefung ' + deep + '.'
};
