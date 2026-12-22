/** Γερμανική απόδοση γνωστών σχολίων Ruru χωρίς μεταβολή των σημάνσεων ⟨SAN⟩. */
const pieces: Record<string, { nom: string; acc: string }> = {
  pawn: { nom: 'der Bauer', acc: 'den Bauern' }, knight: { nom: 'der Springer', acc: 'den Springer' },
  bishop: { nom: 'der Läufer', acc: 'den Läufer' }, rook: { nom: 'der Turm', acc: 'den Turm' },
  queen: { nom: 'die Dame', acc: 'die Dame' }, king: { nom: 'der König', acc: 'den König' },
};
const bands: Record<string, string> = {
  winning: 'gewonnen', 'clearly better': 'klar besser', 'slightly better': 'etwas besser', equal: 'ausgeglichen',
  'slightly worse': 'etwas schlechter', 'clearly worse': 'klar schlechter', lost: 'verloren',
};
const piece = '(pawn|knight|bishop|rook|queen|king)';
const square = '([a-h][1-8])';
const move = '(⟨[^⟨⟩\\s]+⟩)';

const pluralPieces: Record<string, string> = { pawn: 'Bauern', knight: 'Springer', bishop: 'Läufer', rook: 'Türme', queen: 'Damen', king: 'Könige' };
const targets = (a: string, b: string) => a === b ? `beide ${pluralPieces[a]}` : `${pieces[a].acc} und ${pieces[b].acc}`;

/** Αναγνωρίζει μία ολόκληρη φράση· διαφορετικά επιστρέφει null. */
function sentence(s: string, depth = 0): string | null {
  if (depth > 4) return null;
  const fixed: Record<string, string> = {
    'Checkmate!': 'Schachmatt!',
    'Missed win.': 'Verpasster Gewinn.',
    'Builds up an advantage step by step.': 'Baut Schritt für Schritt einen Vorteil auf.',
    'The advantage grows move by move.': 'Der Vorteil wächst Zug für Zug.',
    'Keeps increasing the pressure.': 'Erhöht weiter den Druck.',
    'Tightens the grip further.': 'Verstärkt den Druck auf die Stellung.',
    'Throws away the advantage built up.': 'Verspielt den zuvor erarbeiteten Vorteil.',
    "Punishes the opponent's mistake.": 'Bestraft den Fehler des Gegners.',
    'Steps up the pressure on the exposed king.': 'Erhöht den Druck auf den ungeschützten König.',
    'One more piece joins the attack on the exposed king.': 'Eine weitere Figur beteiligt sich am Angriff auf den ungeschützten König.',
    'Lines up a queen-bishop battery against the king.': 'Bildet eine Batterie aus Dame und Läufer gegen den König.',
    'Lines up a queen-rook battery against the king.': 'Bildet eine Batterie aus Dame und Turm gegen den König.',
  };
  if (fixed[s]) return fixed[s];
  let m: RegExpExecArray | null;
  if ((m = /^Allows mate in (\d+)\.$/.exec(s))) return `Erlaubt Matt in ${m[1]}.`;
  if ((m = /^Allows mate in (\d+): the back rank is weak\.$/.exec(s))) return `Erlaubt Matt in ${m[1]}: Die Grundreihe ist schwach.`;
  if ((m = /^Forces mate in (\d+)\.$/.exec(s))) return `Erzwingt Matt in ${m[1]}.`;
  if ((m = new RegExp(`^There was mate: ${move}!$`).exec(s))) return `Es gab Matt: ${m[1]}!`;
  if ((m = new RegExp(`^Misses mate in (\\d+), starting with ${move}\\.$`).exec(s))) return `Übersieht Matt in ${m[1]}, beginnend mit ${m[2]}.`;
  if ((m = /^Misses mate in (\d+)\.$/.exec(s))) return `Übersieht Matt in ${m[1]}.`;
  if ((m = new RegExp(`^${move} was (better|preferable)\\.$`).exec(s))) return `${m[1]} war ${m[2] === 'better' ? 'besser' : 'vorzuziehen'}.`;
  if ((m = new RegExp(`^${move} was better, taking the centre\\.$`).exec(s))) return `${m[1]} wäre besser gewesen und hätte das Zentrum besetzt.`;
  if ((m = new RegExp(`^Allows ${move}, threatening (unstoppable )?mate with ${move}\\.$`).exec(s))) return `Erlaubt ${m[1]}, das ${m[2] ? 'unaufhaltsames ' : ''}Matt durch ${m[3]} androht.`;
  if ((m = new RegExp(`^Allows ${move}, losing material \\(-([0-9]+)\\)\\.$`).exec(s))) return `Erlaubt ${m[1]} und verliert Material (−${m[2]}).`;
  if ((m = new RegExp(`^Allows a fork: ${move} hits the ${piece} and the ${piece}\\.$`).exec(s))) return `Erlaubt eine Gabel: ${m[1]} greift ${targets(m[2], m[3])} an.`;
  if ((m = new RegExp(`^Sets up a fork: ${move} would hit the ${piece} and the ${piece}\\.$`).exec(s))) return `Bereitet eine Gabel vor: ${m[1]} würde ${targets(m[2], m[3])} angreifen.`;
  if ((m = new RegExp(`^A fork: the ${piece} hits the ${piece} and the ${piece}\\.$`).exec(s))) return `Eine Gabel: ${pieces[m[1]].nom} greift ${targets(m[2], m[3])} an.`;
  if ((m = new RegExp(`^Allows a pin: ${move} pins the ${piece} to the ${piece}\\.$`).exec(s))) return `Erlaubt eine Fesselung: ${m[1]} fesselt ${pieces[m[2]].acc} an ${pieces[m[3]].acc}.`;
  if ((m = new RegExp(`^Pins the ${piece} on ${square} to the ${piece}\\.$`).exec(s))) return `Fesselt ${pieces[m[1]].acc} auf ${m[2]} an ${pieces[m[3]].acc}.`;
  if ((m = new RegExp(`^Allows a skewer: ${move} hits the ${piece} with the ${piece} behind it\\.$`).exec(s))) return `Erlaubt einen Spieß: ${m[1]} greift ${pieces[m[2]].acc} an; dahinter steht ${pieces[m[3]].nom}.`;
  if ((m = new RegExp(`^Allows pawn promotion with ${move}\\.$`).exec(s))) return `Erlaubt die Bauernumwandlung mit ${m[1]}.`;
  if ((m = new RegExp(`^Allows the opponent's pawn to promote after ${move}\\.$`).exec(s))) return `Erlaubt die Umwandlung des gegnerischen Bauern nach ${m[1]}.`;
  if ((m = new RegExp(`^Allows a discovered check with ${move}\\.$`).exec(s))) return `Erlaubt ein Abzugsschach mit ${m[1]}.`;
  if ((m = new RegExp(`^Allows ${move}, trapping the ${piece} on ${square}\\.$`).exec(s))) return `Erlaubt ${m[1]}, das ${pieces[m[2]].acc} auf ${m[3]} einsperrt.`;
  if ((m = new RegExp(`^Leaves the ${piece} on ${square} (undefended|underdefended): ${move} wins it\\.$`).exec(s))) return `Lässt ${pieces[m[1]].acc} auf ${m[2]} ${m[3] === 'undefended' ? 'ungedeckt' : 'unzureichend gedeckt'}: ${m[4]} gewinnt ${pieces[m[1]].acc}.`;
  if ((m = new RegExp(`^Loses the ${piece} on ${square} to ${move}\\.$`).exec(s))) return `Verliert ${pieces[m[1]].acc} auf ${m[2]} durch ${m[3]}.`;
  if ((m = new RegExp(`^There was a better way to capture on ${square}: ${move} was stronger\\.$`).exec(s))) return `Auf ${m[1]} gab es einen besseren Schlagzug: ${m[2]} war stärker.`;
  if ((m = new RegExp(`^You missed a free ${piece} on ${square}: ${move} would have won it\\.$`).exec(s))) return `Du hast ${pieces[m[1]].acc} auf ${m[2]} übersehen: ${m[3]} hätte ${pieces[m[1]].acc} gewonnen.`;
  if ((m = new RegExp(`^Allows the tactical ${move}, after which ${move} wins the ${piece} on ${square}\\.$`).exec(s))) return `Erlaubt den taktischen Zug ${m[1]}, wonach ${m[2]} ${pieces[m[3]].acc} auf ${m[4]} gewinnt.`;
  if ((m = new RegExp(`^After ${move}, the ${piece} on ${square} is driven away and the ${piece} on ${square} falls\\.$`).exec(s))) return `Nach ${m[1]} wird ${pieces[m[2]].nom} auf ${m[3]} vertrieben, und ${pieces[m[4]].nom} auf ${m[5]} geht verloren.`;
  if ((m = new RegExp(`^Ignores the threat set up by ${move}: ${move} forks the ${piece} and the ${piece}\\.$`).exec(s))) return `Ignoriert die Drohung durch ${m[1]}: ${m[2]} greift ${targets(m[3], m[4])} zugleich an.`;
  if (s === 'The only winning move.') return 'Der einzige Gewinnzug.';
  if (s === 'The only move that holds.') return 'Der einzige Zug, der die Stellung hält.';
  if (s === 'Castles: the king is safe and the rook joins the game.') return 'Rochiert: Der König steht sicher, und der Turm kommt ins Spiel.';
  if (s === 'Trades queens while ahead in material: a simpler ending.') return 'Tauscht bei Materialvorteil die Damen und vereinfacht das Endspiel.';
  if (s === 'Simplifies with a trade while ahead in material.') return 'Vereinfacht bei Materialvorteil durch einen Abtausch.';
  if (s === 'The pawn is running through to promote.') return 'Der Bauer läuft zur Umwandlung durch.';
  if ((m = /^Wins material \(\+(\d+)\)\.$/.exec(s))) return `Gewinnt Material (+${m[1]}).`;
  if ((m = new RegExp(`^${move} would have won material \\(\\+(\\d+)\\)\\.$`).exec(s))) return `${m[1]} hätte Material (+${m[2]}) gewonnen.`;
  if ((m = new RegExp(`^Castling with ${move} was better, for king safety\\.$`).exec(s))) return `Die Rochade mit ${m[1]} war wegen der Königssicherheit besser.`;
  if ((m = /^Promotes to a (queen|rook|bishop|knight)!$/.exec(s))) {
    const promotion: Record<string, string> = { queen: 'eine Dame', rook: 'einen Turm', bishop: 'einen Läufer', knight: 'einen Springer' };
    return `Wandelt in ${promotion[m[1]]} um!`;
  }
  if ((m = new RegExp(`^${move} would have promoted the pawn to a (queen|rook|bishop|knight)\\.$`).exec(s))) {
    const promotion: Record<string, string> = { queen: 'eine Dame', rook: 'einen Turm', bishop: 'einen Läufer', knight: 'einen Springer' };
    return `${m[1]} hätte den Bauern in ${promotion[m[2]]} umgewandelt.`;
  }
  if ((m = new RegExp(`^${move} would have given a (double|discovered) check\\.$`).exec(s))) return `${m[1]} hätte ${m[2] === 'double' ? 'Doppelschach' : 'Abzugsschach'} geboten.`;
  if ((m = new RegExp(`^${move} would have been a discovered attack on the ${piece} on ${square}\\.$`).exec(s))) return `${m[1]} hätte einen Abzugsangriff auf ${pieces[m[2]].acc} auf ${m[3]} eröffnet.`;
  if ((m = new RegExp(`^${move} would have been checkmate\\.$`).exec(s))) return `${m[1]} wäre Schachmatt gewesen.`;
  if ((m = new RegExp(`^After ${move}, the pawn on ${square} falls \\(${move}\\)\\.$`).exec(s))) return `Nach ${m[1]} geht der Bauer auf ${m[2]} verloren (${m[3]}).`;
  if ((m = new RegExp(`^Ignores the threat(?: set up by ${move})?: ${move} (is mate|leads to mate)\\.$`).exec(s))) return `Ignoriert die Drohung${m[1] ? ` durch ${m[1]}` : ''}: ${m[2]} ${m[3] === 'is mate' ? 'ist Matt' : 'führt zum Matt'}.`;
  if ((m = new RegExp(`^Ignores the threat(?: set up by ${move})?: ${move} wins the ${piece} on ${square}\\.$`).exec(s))) return `Ignoriert die Drohung${m[1] ? ` durch ${m[1]}` : ''}: ${m[2]} gewinnt ${pieces[m[3]].acc} auf ${m[4]}.`;
  if ((m = new RegExp(`^Ignores the threat: ${move} forks the ${piece} and the ${piece}\\.$`).exec(s))) return `Ignoriert die Drohung: ${m[1]} greift ${targets(m[2], m[3])} zugleich an.`;
  if ((m = /^You give away (a little|a lot of) ground; the position stays (.+)\.$/.exec(s)) && bands[m[2]]) return `Du verlierst ${m[1] === 'a little' ? 'etwas' : 'viel'} Boden; die Stellung bleibt ${bands[m[2]]}.`;
  if ((m = /^From (.+), your position becomes (.+)\.$/.exec(s)) && bands[m[1]] && bands[m[2]]) return `Deine zuvor ${bands[m[1]]}e Stellung ist jetzt ${bands[m[2]]}.`;
  if ((m = new RegExp(`^A skewer: it hits the ${piece} with the ${piece} behind it\\.$`).exec(s))) return `Ein Spieß: Er greift ${pieces[m[1]].acc} an; dahinter steht ${pieces[m[2]].nom}.`;
  if ((m = new RegExp(`^${move} would have skewered the ${piece} and the ${piece} behind it\\.$`).exec(s))) return `${m[1]} hätte ${pieces[m[2]].acc} und ${pieces[m[3]].acc} dahinter aufgespießt.`;
  if ((m = new RegExp(`^${move} was better, opening the (diagonal|line) for the ${piece} on ${square} to defend the ${piece} on ${square}\\.$`).exec(s))) return `${m[1]} wäre besser gewesen und hätte die ${m[2] === 'diagonal' ? 'Diagonale' : 'Linie'} für ${pieces[m[3]].acc} auf ${m[4]} geöffnet, damit die Figur ${pieces[m[5]].acc} auf ${m[6]} verteidigen kann.`;
  if ((m = new RegExp(`^Opens the (diagonal|line) for the ${piece} on ${square} to defend the ${piece} on ${square}\\.$`).exec(s))) return `Öffnet die ${m[1] === 'diagonal' ? 'Diagonale' : 'Linie'} für ${pieces[m[2]].acc} auf ${m[3]}, damit die Figur ${pieces[m[4]].acc} auf ${m[5]} verteidigt.`;
  if ((m = new RegExp(`^${move} was better, striking dynamically in the centre and attacking the ${piece} on ${square}\\.$`).exec(s))) return `${m[1]} wäre besser gewesen: Der Zug hätte dynamisch im Zentrum angegriffen und ${pieces[m[2]].acc} auf ${m[3]} bedroht.`;
  if ((m = new RegExp(`^${move} was better, striking dynamically in the centre to open the position\\.$`).exec(s))) return `${m[1]} wäre besser gewesen, um dynamisch im Zentrum anzugreifen und die Stellung zu öffnen.`;
  if ((m = new RegExp(`^${move} would have sent the pawn through to promote\\.$`).exec(s))) return `${m[1]} hätte den Bauern zur Umwandlung gebracht.`;
  if ((m = new RegExp(`^${move} would have brought the rook to the (7th|2nd) rank\\.$`).exec(s))) return `${m[1]} hätte den Turm auf die ${m[2] === '7th' ? 'siebte' : 'zweite'} Reihe gebracht.`;
  if ((m = new RegExp(`^${move} would have led to a queen trade while ahead in material\\.$`).exec(s))) return `${m[1]} hätte bei Materialvorteil zum Damentausch geführt.`;
  if ((m = new RegExp(`^${move} would have simplified with a trade\\.$`).exec(s))) return `${m[1]} hätte durch einen Abtausch vereinfacht.`;
  if ((m = new RegExp(`^${move} was better, stepping the king off the same (diagonal|line) as the (queen|rook|bishop) on ${square}\\.$`).exec(s))) {
    const gen: Record<string, string> = { queen: 'der Dame', rook: 'des Turms', bishop: 'des Läufers' };
    return `${m[1]} wäre besser gewesen und hätte den König aus der ${m[2] === 'diagonal' ? 'Diagonale' : 'Linie'} ${gen[m[3]]} auf ${m[4]} gebracht.`;
  }
  if ((m = /^Steps the king off the same (diagonal|line) as the (queen|rook|bishop) on ([a-h][1-8])\.$/.exec(s))) {
    const gen: Record<string, string> = { queen: 'der Dame', rook: 'des Turms', bishop: 'des Läufers' };
    return `Bringt den König aus der ${m[1] === 'diagonal' ? 'Diagonale' : 'Linie'} ${gen[m[2]]} auf ${m[3]}.`;
  }
  if ((m = new RegExp(`^A tactical (pawn|knight|bishop|rook|queen) sacrifice leading to ${move} and winning material\\.$`).exec(s))) {
    const gen: Record<string, string> = { pawn: 'Bauernopfer', knight: 'Springeropfer', bishop: 'Läuferopfer', rook: 'Turmopfer', queen: 'Damenopfer' };
    return `Ein taktisches ${gen[m[1]]}, das zu ${m[2]} führt und Material gewinnt.`;
  }
  if ((m = new RegExp(`^${move} was a tactical (pawn|knight|bishop|rook|queen) sacrifice leading to ${move} and winning material\\.$`).exec(s))) {
    const gen: Record<string, string> = { pawn: 'Bauernopfer', knight: 'Springeropfer', bishop: 'Läuferopfer', rook: 'Turmopfer', queen: 'Damenopfer' };
    return `${m[1]} wäre ein taktisches ${gen[m[2]]} gewesen, das zu ${m[3]} geführt und Material gewonnen hätte.`;
  }
  if ((m = new RegExp(`^${move} was better, freeing the walled-in (knight|rook|queen) on ${square}\\.$`).exec(s))) return `${m[1]} wäre besser gewesen und hätte ${pieces[m[2]].acc} auf ${m[3]} aus der beengten Stellung befreit.`;
  if ((m = new RegExp(`^${move} was better, activating the walled-in (knight|rook|queen) on ${square} to challenge the (knight|rook|queen) on ${square}\\.$`).exec(s))) return `${m[1]} wäre besser gewesen und hätte ${pieces[m[2]].acc} auf ${m[3]} aktiviert, um ${pieces[m[4]].acc} auf ${m[5]} herauszufordern.`;
  if ((m = /^A sacrifice \(−(\d+)\) that (wins|holds)\.$/.exec(s))) return `Ein Opfer (−${m[1]}), das ${m[2] === 'wins' ? 'gewinnt' : 'die Stellung hält'}.`;
  if ((m = new RegExp(`^Right idea to move the ${piece}, but ${move} was (more active|better)\\.$`).exec(s))) return `Die Idee, ${pieces[m[1]].acc} zu ziehen, war richtig; ${m[2]} wäre aber ${m[3] === 'more active' ? 'aktiver' : 'besser'} gewesen.`;
  if ((m = new RegExp(`^The ${piece} was the right piece, but ${move} was (more active|better)\\.$`).exec(s))) return `${pieces[m[1]].nom.charAt(0).toUpperCase() + pieces[m[1]].nom.slice(1)} war die richtige Figur; ${m[2]} wäre aber ${m[3] === 'more active' ? 'aktiver' : 'besser'} gewesen.`;
  if ((m = new RegExp(`^A tactical sacrifice of the (pawn|knight|bishop|rook|queen) that pays off in material\\.$`).exec(s))) {
    const gen: Record<string, string> = { pawn: 'des Bauern', knight: 'des Springers', bishop: 'des Läufers', rook: 'des Turms', queen: 'der Dame' };
    return `Ein taktisches Opfer ${gen[m[1]]}, das Material gewinnt.`;
  }
  if ((m = new RegExp(`^${move} was a tactical sacrifice of the (pawn|knight|bishop|rook|queen) that pays off in material\\.$`).exec(s))) {
    const gen: Record<string, string> = { pawn: 'des Bauern', knight: 'des Springers', bishop: 'des Läufers', rook: 'des Turms', queen: 'der Dame' };
    return `${m[1]} wäre ein taktisches Opfer ${gen[m[2]]} gewesen, das Material gewonnen hätte.`;
  }
  if ((m = new RegExp(`^Right idea to move the ${piece}, but ${move} was (more active|better): (.+)$`).exec(s))) {
    const tail = sentence(m[4].charAt(0).toUpperCase() + m[4].slice(1), depth + 1);
    if (tail !== null) return `Die Idee, ${pieces[m[1]].acc} zu ziehen, war richtig; ${m[2]} wäre aber ${m[3] === 'more active' ? 'aktiver' : 'besser'} gewesen. ${tail}`;
  }
  if ((m = new RegExp(`^The ${piece} was the right piece, but ${move} was (more active|better): (.+)$`).exec(s))) {
    const tail = sentence(m[4].charAt(0).toUpperCase() + m[4].slice(1), depth + 1);
    if (tail !== null) return `${pieces[m[1]].nom.charAt(0).toUpperCase() + pieces[m[1]].nom.slice(1)} war die richtige Figur; ${m[2]} wäre aber ${m[3] === 'more active' ? 'aktiver' : 'besser'} gewesen. ${tail}`;
  }
  if ((m = /^Recaptures on ([a-h][1-8])\.$/.exec(s))) return `Schlägt auf ${m[1]} zurück.`;
  if ((m = /^Brings the rook to the (open|half-open) ([a-h])-file\.$/.exec(s))) return `Bringt den Turm auf die ${m[1] === 'open' ? 'offene' : 'halboffene'} ${m[2]}-Linie.`;
  if ((m = /^Takes the centre with the pawn on ([a-h][1-8])\.$/.exec(s))) return `Besetzt das Zentrum mit dem Bauern auf ${m[1]}.`;
  if ((m = new RegExp(`^Traps the ${piece} on ${square}: it has no safe square\\.$`).exec(s))) return `Sperrt ${pieces[m[1]].acc} auf ${m[2]} ein: Die Figur hat kein sicheres Feld.`;
  if ((m = /^Activates the passive bishop from ([a-h][1-8]) and challenges the bishop on ([a-h][1-8])\.$/.exec(s))) return `Aktiviert den passiven Läufer von ${m[1]} und fordert den Läufer auf ${m[2]} heraus.`;
  if ((m = /^Activates the passive knight from ([a-h][1-8]) and challenges the knight on ([a-h][1-8])\.$/.exec(s))) return `Aktiviert den passiven Springer von ${m[1]} und fordert den Springer auf ${m[2]} heraus.`;
  if ((m = /^Activates the passive knight from ([a-h][1-8])\.$/.exec(s))) return `Aktiviert den passiven Springer von ${m[1]}.`;
  if ((m = /^Activates the passive bishop from ([a-h][1-8])\.$/.exec(s))) return `Aktiviert den passiven Läufer von ${m[1]}.`;
  if ((m = new RegExp(`^${move} was better, activating the walled-in bishop on ${square} to challenge the bishop on ${square}\\.$`).exec(s))) return `${m[1]} wäre besser gewesen: Der eingesperrte Läufer auf ${m[2]} wäre aktiviert worden und hätte den Läufer auf ${m[3]} herausgefordert.`;
  if ((m = new RegExp(`^${move} was better, freeing the walled-in bishop on ${square}\\.$`).exec(s))) return `${m[1]} wäre besser gewesen und hätte den eingesperrten Läufer auf ${m[2]} befreit.`;
  if ((m = new RegExp(`^Strikes dynamically in the centre, attacking the ${piece} on ${square}\\.$`).exec(s))) return `Greift dynamisch im Zentrum an und bedroht ${pieces[m[1]].acc} auf ${m[2]}.`;
  if (s === 'Strikes dynamically in the centre, challenging the pawn structure.') return 'Greift dynamisch im Zentrum an und setzt die Bauernstruktur unter Druck.';
  if ((m = new RegExp(`^Opens the diagonal for the bishop on ${square} to defend the pawn on ${square}\\.$`).exec(s))) return `Öffnet die Diagonale für den Läufer auf ${m[1]}, damit er den Bauern auf ${m[2]} verteidigt.`;
  if (s === 'The only move that keeps the advantage.') return 'Der einzige Zug, der den Vorteil behauptet.';
  if ((m = new RegExp(`^${move} was better, stepping the king off the same diagonal as the queen on ${square}\\.$`).exec(s))) return `${m[1]} war besser und brachte den König aus der Diagonale der Dame auf ${m[2]}.`;
  if ((m = /^Steps the king off the same diagonal as the queen on ([a-h][1-8])\.$/.exec(s))) return `Bringt den König aus der Diagonale der Dame auf ${m[1]}.`;
  if ((m = new RegExp(`^A tactical knight sacrifice leading to ${move} and winning material\\.$`).exec(s))) return `Ein taktisches Springeropfer, das zu ${m[1]} führt und Material gewinnt.`;
  if ((m = new RegExp(`^Threatens mate with ${move}\\.$`).exec(s))) return `Droht Matt mit ${m[1]}.`;
  if ((m = new RegExp(`^Threatens the ${piece} on ${square}\\.$`).exec(s))) return `Bedroht ${pieces[m[1]].acc} auf ${m[2]}.`;
  if ((m = new RegExp(`^Takes aim at the ${piece} on ${square}\\.$`).exec(s))) return `Nimmt ${pieces[m[1]].acc} auf ${m[2]} ins Visier.`;
  if ((m = new RegExp(`^Allows a discovered attack: ${move} uncovers an attack on the ${piece} on ${square}\\.$`).exec(s))) return `Erlaubt einen Abzugsangriff: ${m[1]} eröffnet einen Angriff auf ${pieces[m[2]].acc} auf ${m[3]}.`;
  if ((m = new RegExp(`^A discovered attack: the ${piece} on ${square} now hits the ${piece} on ${square}\\.$`).exec(s))) return `Ein Abzugsangriff: ${pieces[m[1]].nom} auf ${m[2]} greift nun ${pieces[m[3]].acc} auf ${m[4]} an.`;
  if ((m = new RegExp(`^A discovered check from the ${piece} on ${square}\\.$`).exec(s))) return `Ein Abzugsschach durch ${pieces[m[1]].acc} auf ${m[2]}.`;
  if ((m = new RegExp(`^Double check: the ${piece} on ${square} and the ${piece} together!$`).exec(s))) return `Doppelschach: ${pieces[m[1]].nom} auf ${m[2]} und ${pieces[m[3]].nom} bieten gemeinsam Schach!`;
  if ((m = new RegExp(`^${move} would have forked the ${piece} and the ${piece}\\.$`).exec(s))) return `${m[1]} hätte ${targets(m[2], m[3])} zugleich angegriffen.`;
  if ((m = new RegExp(`^${move} would have pinned the ${piece} on ${square} to the ${piece}\\.$`).exec(s))) return `${m[1]} hätte ${pieces[m[2]].acc} auf ${m[3]} an ${pieces[m[4]].acc} gefesselt.`;
  if ((m = new RegExp(`^Wins the ${piece} on ${square} for free\\.$`).exec(s))) return `Gewinnt ${pieces[m[1]].acc} auf ${m[2]} ohne Gegenleistung.`;
  if ((m = new RegExp(`^${move} would have trapped the ${piece} on ${square}\\.$`).exec(s))) return `${m[1]} hätte ${pieces[m[2]].acc} auf ${m[3]} eingesperrt.`;
  if ((m = new RegExp(`^${move} was better, capturing the pawn on ${square}\\.$`).exec(s))) return `${m[1]} wäre besser gewesen und hätte den Bauern auf ${m[2]} geschlagen.`;
  if ((m = /^Creates a passed pawn on ([a-h][1-8])\.$/.exec(s))) return `Schafft einen Freibauern auf ${m[1]}.`;
  if ((m = /^Pushes the passed pawn to ([a-h][1-8])\.$/.exec(s))) return `Zieht den Freibauern nach ${m[1]}.`;
  if ((m = /^The passed pawn advances to ([a-h][1-8])\.$/.exec(s))) return `Der Freibauer zieht nach ${m[1]}.`;
  if ((m = new RegExp(`^${move} would have created a passed pawn on ${square}\\.$`).exec(s))) return `${m[1]} hätte einen Freibauern auf ${m[2]} geschaffen.`;
  if ((m = new RegExp(`^${move} would have pushed the passed pawn to ${square}\\.$`).exec(s))) return `${m[1]} hätte den Freibauern nach ${m[2]} gezogen.`;
  if ((m = /^The rook takes the (open|half-open) ([a-h])-file\.$/.exec(s))) return `Der Turm besetzt die ${m[1] === 'open' ? 'offene' : 'halboffene'} ${m[2]}-Linie.`;
  if ((m = new RegExp(`^The best move was ${move}, bringing the rook to the (open|half-open) ([a-h])-file\\.$`).exec(s))) return `Am besten wäre ${m[1]} gewesen; der Zug hätte den Turm auf die ${m[2] === 'open' ? 'offene' : 'halboffene'} ${m[3]}-Linie gebracht.`;
  if ((m = /^The rook reaches the (7th|2nd) rank\.$/.exec(s))) return `Der Turm erreicht die ${m[1] === '7th' ? 'siebte' : 'zweite'} Reihe.`;
  if ((m = new RegExp(`^The ${piece} comes out to ${square}\\.$`).exec(s))) return `${pieces[m[1]].nom.charAt(0).toUpperCase() + pieces[m[1]].nom.slice(1)} entwickelt sich nach ${m[2]}.`;
  if ((m = new RegExp(`^Brings the ${piece} into play \\(${square}\\)\\.$`).exec(s))) return `Bringt ${pieces[m[1]].acc} ins Spiel (${m[2]}).`;
  if ((m = new RegExp(`^Developing the ${piece} with ${move} was better\\.$`).exec(s))) return `Besser war, ${pieces[m[1]].acc} mit ${m[2]} zu entwickeln.`;
  if ((m = /^The pawn on ([a-h][1-8]) claims space in the centre\.$/.exec(s))) return `Der Bauer auf ${m[1]} gewinnt Raum im Zentrum.`;
  if ((m = /^Wins the material back on ([a-h][1-8])\.$/.exec(s))) return `Gewinnt das Material auf ${m[1]} zurück.`;
  if ((m = new RegExp(`^Recapturing with ${move} was better\\.$`).exec(s))) return `Besser war, mit ${m[1]} zurückzuschlagen.`;
  if ((m = /^The opponent is left with doubled pawns on the ([a-h])-file\.$/.exec(s))) return `Der Gegner behält Doppelbauern auf der ${m[1]}-Linie.`;
  if ((m = /^It leaves you with doubled pawns on the ([a-h])-file\.$/.exec(s))) return `Du behältst Doppelbauern auf der ${m[1]}-Linie.`;
  if ((m = new RegExp(`^Develops the ${piece} to ${square}\\.$`).exec(s))) return `Entwickelt ${pieces[m[1]].acc} nach ${m[2]}.`;
  if ((m = /^Opening: ((?:[^.?!]|\b(?:St|Dr)\.)+)\.$/.exec(s))) return `Eröffnung: ${m[1]}.`;
  if ((m = /^Your position goes from (.+) to (.+)\.$/.exec(s)) && bands[m[1]] && bands[m[2]]) return `Deine Stellung ist jetzt ${bands[m[2]]} (zuvor ${bands[m[1]]}).`;
  return null;
}

/** Μόνο όταν αναγνωρίζονται όλες οι φράσεις, ώστε να μη δημιουργείται ανάμεικτο ή αλλοιωμένο σχόλιο. */
export function translateCoachGerman(text: string): string | null {
  if (!text) return '';
  const parts = text.split(/(?<=[.!?])(?<!\bSt\.)(?<!\bDr\.) (?=[A-Z⟨])/);
  const translated: string[] = [];
  for (const part of parts) {
    const missed = part.startsWith('Missed win: ');
    let raw = missed ? part.slice('Missed win: '.length) : part;
    if (missed) raw = raw.charAt(0).toUpperCase() + raw.slice(1);
    const throwsAway = raw.startsWith('Throws away the advantage built up: ');
    if (throwsAway) {
      raw = raw.slice('Throws away the advantage built up: '.length);
      raw = raw.charAt(0).toUpperCase() + raw.slice(1);
    }
    let out = sentence(raw);
    if (out === null) return null;
    if (throwsAway) out = `Verspielt den zuvor erarbeiteten Vorteil: ${out.charAt(0).toLocaleLowerCase('de')}${out.slice(1)}`;
    translated.push(missed ? `Verpasster Gewinn: ${out.charAt(0).toLocaleLowerCase('de')}${out.slice(1)}` : out);
  }
  return translated.join(' ');
}
