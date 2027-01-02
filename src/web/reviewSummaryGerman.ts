/** Γερμανική μετάφραση μόνο γνωστών πλήρων συνόψεων Ruru. */
import type { Text } from '../core/review.ts';
import { language } from './i18n.ts';
import { reviewReason } from './reviewReason.ts';

const countPattern = '(?:\\d+ (?:blunders?|mistakes?|inaccurac(?:y|ies)))(?:, \\d+ (?:blunders?|mistakes?|inaccurac(?:y|ies)))*';
function germanCounts(value: string): string {
  return value.split(', ').map((part) => {
    const match = /^(\d+) (blunders?|mistakes?|inaccurac(?:y|ies))$/.exec(part)!;
    const singular = match[1] === '1';
    const name = match[2].startsWith('blunder') ? (singular ? 'grober Fehler' : 'grobe Fehler') : match[2].startsWith('mistake') ? 'Fehler' : (singular ? 'Ungenauigkeit' : 'Ungenauigkeiten');
    return `${match[1]} ${name}`;
  }).join(', ');
}

export function reviewSummary(text: Pick<Text, "el" | "en">, names: { white: string; black: string }): string {
  if (language() === 'el') return text.el;
  if (language() !== 'de') return text.en;
  let rest = text.en;
  const out: string[] = [];
  const consume = (pattern: RegExp): RegExpExecArray | null => {
    const match = pattern.exec(rest);
    if (!match) return null;
    rest = rest.slice(match[0].length).trimStart();
    return match;
  };
  const side = (english: 'White' | 'Black') => english === 'White' ? 'Weiß' : 'Schwarz';
  const label = (english: 'White' | 'Black') => {
    const name = (english === 'White' ? names.white : names.black).trim();
    const suffix = name && name !== '?' ? ` (${name})` : '';
    return { en: `${english}${suffix}`, de: `${side(english)}${suffix}` };
  };
  let m = consume(/^Both sides played at a similar level \(White (\d+)%, Black (\d+)%\)\./);
  if (m) out.push(`Beide Seiten spielten ähnlich genau (Weiß ${m[1]} %, Schwarz ${m[2]} %).`);
  else {
    for (const english of ['White', 'Black'] as const) {
      const player = label(english);
      if (!rest.startsWith(`${player.en} played `)) continue;
      const tail = rest.slice(player.en.length);
      const compare = /^ played more accurately: (\d+)% against (\d+)%\./.exec(tail);
      const single = /^ played with (\d+)% accuracy \(ACPL (\d+)\)\./.exec(tail);
      if (compare) { out.push(`${player.de} spielte genauer: ${compare[1]} % gegenüber ${compare[2]} %.`); rest = tail.slice(compare[0].length).trimStart(); }
      else if (single) { out.push(`${player.de} spielte mit ${single[1]} % Genauigkeit (ACPL ${single[2]}).`); rest = tail.slice(single[0].length).trimStart(); }
      break;
    }
  }
  // Οι ανατροπές χρησιμοποιούν τη μορφή που παράγει το gameStory· άγνωστες μορφές μένουν πρωτότυπες.
  const turnaround = /^A big turnaround: (White|Black) had a winning position \((?:up to ([+−]\d+\.\d+) )?on move (\d+)\), but(?: the advantage slipped away \(level again on move (\d+)\) and)?(?: with (\d+\.(?:\.\.)? [^\s.,;]+))? the game turned in (White|Black)'s favour(, and (?:White|Black) went on to win|, although the game ended in a draw|, though (?:White|Black) won in the end)?\./;
  const built = /^(White|Black) built a clear advantage \((?:up to ([+−]\d+\.\d+) )?on move (\d+)\) but didn't make it count: (?:after (\d+\.(?:\.\.)? [^\s.,;]+) the position was level again|from (\d+\.(?:\.\.)? [^\s.,;]+) on, the position levelled out again \(on move (\d+)\))(; the game ended in a draw|; in the end (?:White|Black) won)?\./;
  if ((m = consume(turnaround))) {
    const high = m[2] ? `bis ${m[2].replace('.', ',')} im ${m[3]}. Zug` : `im ${m[3]}. Zug`;
    const gradual = m[4] ? ` Der Vorteil ging allmählich verloren (im ${m[4]}. Zug wieder ausgeglichen).` : '';
    const move = m[5] ? ` Durch ${m[5]}` : ' Danach';
    let tail = '';
    if (m[7] === ', although the game ended in a draw') tail = ', obwohl die Partie remis endete';
    else if (m[7]) {
      const winner = /(White|Black)/.exec(m[7])?.[1] as 'White' | 'Black';
      tail = m[7].startsWith(', and ') ? `, und ${side(winner)} gewann schließlich` : `, obwohl ${side(winner)} schließlich gewann`;
    }
    out.push(`Große Wende: ${side(m[1] as 'White' | 'Black')} hatte eine Gewinnstellung (${high}).${gradual}${move} schlug die Partie zugunsten von ${side(m[6] as 'White' | 'Black')} um${tail}.`);
  } else if ((m = consume(built))) {
    const high = m[2] ? `bis ${m[2].replace('.', ',')} im ${m[3]}. Zug` : `im ${m[3]}. Zug`;
    const level = m[4] ? `nach ${m[4]} war die Stellung wieder ausgeglichen` : `ab ${m[5]} glich sich die Stellung wieder aus (im ${m[6]}. Zug)`;
    let tail = '';
    if (m[7] === '; the game ended in a draw') tail = '; die Partie endete remis';
    else if (m[7]) tail = `; schließlich gewann ${side(/(White|Black)/.exec(m[7])?.[1] as 'White' | 'Black')}`;
    out.push(`${side(m[1] as 'White' | 'Black')} baute einen klaren Vorteil auf (${high}), nutzte ihn aber nicht: ${level}${tail}.`);
  } else if ((m = consume(/^Level until the endgame, where (White|Black) played more accurately \((\d+)% vs (\d+)%\) and (\d+\.(?:\.\.)? [^\s.,;]+) decided the game\./))) {
    out.push(`Bis zum Endspiel war die Partie ausgeglichen; dort spielte ${side(m[1] as 'White' | 'Black')} genauer (${m[2]} % gegenüber ${m[3]} %), und ${m[4]} entschied die Partie.`);
  } else if ((m = consume(/^Level until the endgame, where (\d+\.(?:\.\.)? [^\s.,;]+) decided the game in (White|Black)'s favour\./))) {
    out.push(`Bis zum Endspiel war die Partie ausgeglichen; dort entschied ${m[1]} zugunsten von ${side(m[2] as 'White' | 'Black')}.`);
  } else if ((m = consume(/^(White|Black) won by building up gradually: with no sudden mistake by the opponent and level material, the advantage was clear by move (\d+) and was converted cleanly\./))) {
    out.push(`${side(m[1] as 'White' | 'Black')} gewann durch schrittweisen Aufbau: Ohne plötzlichen Fehler des Gegners und bei gleichem Material war der Vorteil spätestens im ${m[2]}. Zug klar und wurde sauber verwertet.`);
  } else if ((m = consume(/^Level until move (\d+); the mistake (\d+\.(?:\.\.)? [^\s.,;]+) decided it, and (White|Black) took the chance\./))) {
    out.push(`Bis Zug ${m[1]} war die Partie ausgeglichen; der Fehler ${m[2]} entschied, und ${side(m[3] as 'White' | 'Black')} nutzte die Chance.`);
  } else   if (consume(/^A balanced game from start to finish: neither side ever got a clear advantage\./)) out.push('Eine ausgeglichene Partie von Anfang bis Ende: Keine Seite erreichte einen klaren Vorteil.');
  else if (consume(/^No serious mistakes — a clean game\./)) out.push('Keine schweren Fehler – eine saubere Partie.');
  else if ((m = consume(/^Level until move (\d+); a tactical blow decided it: (\d+\.(?:\.\.)? [^,]+) allowed mate, and (White|Black) took the chance\./))) {
    out.push(`Bis Zug ${m[1]} war die Partie ausgeglichen; ein taktischer Schlag entschied: ${m[2]} erlaubte Matt, und ${side(m[3] as 'White' | 'Black')} nutzte die Chance.`);
  } else if ((m = consume(/^Level until move (\d+); a tactical blow decided it: (\d+\.(?:\.\.)? [^,]+) (allowed (?:a fork|a pin|a skewer|a discovered attack|a trapped piece)|lost (?:a pawn|the knight|the bishop|the rook|the queen|two pawns|the exchange|material \(−\d+\))|let material go), and (White|Black) took the chance\./))) {
    const descriptions: Record<string, string> = {
      'allowed a fork': 'ermöglichte eine Gabel', 'allowed a pin': 'ermöglichte eine Fesselung',
      'allowed a skewer': 'ermöglichte einen Spieß', 'allowed a discovered attack': 'ermöglichte einen Abzugsangriff',
      'allowed a trapped piece': 'ließ eine Figur einsperren', 'lost a pawn': 'verlor einen Bauern',
      'lost the knight': 'verlor den Springer', 'lost the bishop': 'verlor den Läufer', 'lost the rook': 'verlor den Turm',
      'lost the queen': 'verlor die Dame', 'lost two pawns': 'verlor zwei Bauern', 'lost the exchange': 'verlor die Qualität',
      'let material go': 'verlor Material',
    };
    const material = /^lost material \(−(\d+)\)$/.exec(m[3]);
    const description = material ? `verlor Material (−${material[1]})` : descriptions[m[3]];
    out.push(`Bis Zug ${m[1]} war die Partie ausgeglichen; ein taktischer Schlag entschied: ${m[2]} ${description}, und ${side(m[4] as 'White' | 'Black')} nutzte die Chance.`);
  } else {
    m = consume(/^(?:A big turnaround; the|The) game turned on (\d+\.(?:\.\.)? [^ —.]+)(?: — ([^.]+))?\./);
    if (m) {
      let reason = '';
      if (m[2]) {
        const original = m[2].charAt(0).toUpperCase() + m[2].slice(1);
        const translated = reviewReason({ el: '', en: original });
        if (translated === original) return text.en;
        reason = ` – ${translated.charAt(0).toLocaleLowerCase('de')}${translated.slice(1)}`;
      }
      const turnPrefix = m[0].startsWith('A big turnaround;') ? 'Große Wende: Die' : 'Die';
      out.push(`${turnPrefix} Partie entschied sich bei ${m[1]}${reason}.`);
    }
  }
  if (consume(/^More swings followed\./)) out.push('Danach folgten weitere Wendungen.');
  else {
    m = consume(/^(More swings followed; the costliest mistake|The costliest mistake): (\d+\.(?:\.\.)? [^\s —.]+)(?: — ([^.]+))?\./);
    if (m) {
      let reason = '';
      if (m[3]) {
        const original = m[3].charAt(0).toUpperCase() + m[3].slice(1);
        const translated = reviewReason({ el: '', en: original });
        if (translated === original) return text.en;
        reason = ` – ${translated.charAt(0).toLocaleLowerCase('de')}${translated.slice(1)}`;
      }
      out.push(`${m[1].startsWith('More') ? 'Danach folgten weitere Wendungen; der' : 'Der'} schwerwiegendste Fehler: ${m[2]}${reason}.`);
    }
  }
  const highlightPattern = new RegExp(`^(?:The highlight: the sacrifice (\\d+\\.(?:\\.\\.)? [^\\s.,;]+)!!|(\\d+) only moves? found \\(□\\))(?:; in total (${countPattern}))?\\.`);
  if ((m = consume(highlightPattern))) {
    const highlight = m[1] ? `Der Höhepunkt: das Opfer ${m[1]}!!` : `${m[2]} ${m[2] === '1' ? 'einzig richtiger Zug' : 'einzig richtige Züge'} gefunden`;
    out.push(`${highlight}${m[3] ? `; insgesamt ${germanCounts(m[3])}.` : m[1] ? '' : '.'}`);
  } else if ((m = consume(new RegExp(`^In total (${countPattern})\\.`)))) out.push(`Insgesamt ${germanCounts(m[1])}.`);
  return !rest && out.length ? out.join(' ') : text.en;
}
