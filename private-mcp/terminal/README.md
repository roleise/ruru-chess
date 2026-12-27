# Schach-Terminal für RuruChess und ChessRoller

## Grafische Oberfläche auf macOS

Die native App „Schachassistent“ verwendet dieselben Dialog-, Analyse- und Freigabefunktionen wie das Terminal. Zum Bauen mit den macOS Command Line Tools ab macOS 14 im Ordner des Assistenten `bash gui/build.sh` ausführen. Die App entsteht neben dem Ordner. Der Starter verwendet das vorhandene Node.js aus RuruChess und die lokalen Schachserver.

Oben das Programm wählen. Die Vorschau lädt automatisch den jüngsten Entwurf des gewählten Programms. Der Dialog links beantwortet Anfragen zur aktuell geöffneten Partie. Die Vorschau rechts zeigt die ausgewählte Kopie. „Partie analysieren“ erstellt einen neuen Entwurf. Die Anzeige oben zeigt die Stockfish-Berechnung, die Vertiefung und die Kommentierung. Über „Varianten“ lassen sich Züge mit Nebenlinien filtern. Eine Nebenlinie anklicken und mit „Weiter“ beziehungsweise „Zurück“ auf dem Brett verfolgen.

„Werkzeuge“ bietet die 63 Funktionen, ein Namensfilter und die Eingabeschemas. „Einsetzen“ übernimmt den Namen in das Eingabefeld. Für komplexe Aufrufe die Argumente als JSON ergänzen. Geschützte Aktionen öffnen ein separates Fenster mit den konkreten Daten und einem neuen Freigabecode. Die Schaltfläche „Freigeben“ wird erst nach Eingabe des vollständigen Codes aktiv.

Liegt neben der App der Ordner `Schach-Terminal/Entwuerfe`, nutzen beide Oberflächen dieselben Entwürfe. Sonst legt die App neue Entwürfe unter `~/Documents/Schachassistent/Entwuerfe` ab. Beim Wechsel wird der bisherige Adapter beendet und der neue gestartet. Der Dialogverlauf bleibt während der Sitzung im Arbeitsspeicher.

## Rückfragen und Zugvergleich

Wähle einen Halbzug oder spiele eine Nebenvariante bis zur gewünschten Stellung. „Warum dieser Zug?“ erklärt den gewählten Zug. „Züge vergleichen“ übernimmt zwei Kandidaten in das Dialogfeld, wenn eine Alternative vorliegt. Ergänze bei Bedarf den zweiten Zug und sende die Anfrage. Beide Züge werden in der Stellung unmittelbar vor dem gewählten Zug geprüft. Eine Frage wie „Was passiert, wenn Weiß Dc1 spielt?“ bezieht sich bei passender Zugseite auf die Stellung danach.

Im Terminal zuerst „Letzte Vorschau“ öffnen. „Zeig mir Halbzug 52“ wählt einen einzelnen Halbzug für die nächste Frage. „Vergleiche 26…Txb3 mit 26…Lf8“ verwendet die angegebene Zugnummer. Stockfish prüft jeden Kandidaten einzeln mit 1,5 Sekunden Rechenzeit und spielt die Variante auf dem Brett nach. Die Bewertungen gelten aus weißer Sicht. Qwen3.5 4B wählt passende Erklärungen aus den geprüften Befunden. Die App hält bis zu 16 Vergleiche je Sitzung im Speicher. Rückfragen verändern weder die Partie noch die PGN.

## Terminal

Bei der Installation unter `/Applications/Schach/Schachassistent.app` ist der Starter unter `Contents/Resources/Schach.command` enthalten. Der Link `/opt/homebrew/bin/schachassistent` ermöglicht den Start aus beliebigen Arbeitsverzeichnissen. `schachassistent RuruChess` und `schachassistent ChessRoller` öffnen die jeweiligen Dialoge. Die installierte App und der Terminal-Starter nutzen den gemeinsamen Entwurfsordner `~/Documents/Schachassistent/Entwuerfe`.

Mit `schachassistent --pruefen` lassen sich nach der Anmeldung der lokale Prüfdienst, die Antwort des 4B-Modells, die beiden MCP-Kataloge, die semantische Suche, Stockfish am geöffneten Brett, die manuellen Freigaben und beide Übersetzungsrichtungen prüfen. Der Test zeigt die Startzeit des Macs an, lehnt die Testfreigaben ab und gibt bei Fehlern einen von null verschiedenen Rückgabewert zurück.

Auf dem Mac im Terminal `./Schach.command` starten oder die Datei im Finder öffnen. Alle Module liegen im selben Ordner. Der Starter verwendet das mit RuruChess gelieferte Node.js. Es sind keine zusätzlichen npm-Pakete nötig.

## Voraussetzungen

- Ruru Chess unter `/Applications/Schach/Ruru Chess.app` mit dem gemeinsamen MCP-Adapter.
- Für ChessRoller das native MCP. Der Adapter, der Suchindex und die Übersetzungshilfen liegen in der App unter `Contents/Resources/tools`. Der Bauvorgang übernimmt die lokalen Werkzeuge aus den vorhandenen Benutzerordnern.
- Stockfish unter `/opt/homebrew/bin/stockfish`.
- Der lokale Prüfdienst unter `http://127.0.0.1:29175/v1` mit oMLX und `mlx-community--Qwen3.5-4B-OptiQ-4bit`.
- Für die semantische Suche das Embedding-Modell Qwen3-Embedding-0.6B-8bit in oMLX.
- Für Übersetzungen Homebrew-Python unter `/opt/homebrew/bin/python3`.

Im jeweiligen Schachprogramm den MCP-Server starten und ein Brettfenster öffnen. Beide Programme lassen sich getrennt mit `./Schach.command RuruChess` und `./Schach.command ChessRoller` starten.

## Dialog

- „Analysiere die aktuelle Partie mit Stockfish und kommentiere jeden Halbzug.“
- „Zeig mir die Züge 26 bis 29“ oder „Zeig mir Halbzug 52“.
- „Letzte Vorschau“ öffnet den neuesten Entwurf für das gewählte Programm. „Vorschau“ zeigt die gesamte Hauptlinie. „Ziele“ nennt die erlaubten Datenbanken.
- „Speichere die Kopie in Annotated Games“ oder „Speichere die Kopie in MySpiele“.
- „Hilfe“ zeigt Beispiele. „Ende“ beendet den Dialog.

Die Terminalbefehle erkennen gebräuchliche deutsche Formulierungen. Die Analyse umfasst jeweils die gesamte Hauptlinie. Für eine bestimmte Partie aus einer lokalen Ruru-Datenbank kann man „Analysiere Partie 123 aus Datenbankname“ eingeben. Dafür muss die zugehörige KBDB unter `~/Documents/Ruru` liegen und darf keine offenen WAL-Änderungen enthalten. Der Zugriff erfolgt schreibgeschützt. Für ChessRoller lautet der Befehl „Öffne Partie 123 aus Datenbankname und analysiere sie“. Dabei wird die Partie im Schachprogramm angezeigt.

## Alle 63 Schachfunktionen

„Werkzeuge“ zeigt die 59 nativen Funktionen und vier kombinierten Aufgaben. Ein Stern kennzeichnet die Freigabepflicht. „Schema NAME“ zeigt die Eingabefelder. Für alle Funktionen gibt es einen direkten Aufruf mit „Werkzeug NAME“ und gegebenenfalls einem JSON-Objekt. Bei fehlenden Pflichtfeldern fragt das Terminal nach.

- „Welche Programme kann ich fürs Rechnen einsetzen?“
- „Werkzeugsuche Wie umfangreich ist mein Partienarchiv?“ zeigt Vorschläge ohne Ausführung.
- „Zeig mir die ersten drei Halbzüge“ oder „Analysiere Vollzüge 5 bis 7 mit Stockfish“.
- „Zeige drei Partien von Carlsen aus Megabase 2025“ verwendet die Spielersuche. Bei mehreren Spielern die Nummer des richtigen Eintrags eingeben.
- `Werkzeug get_current_game` oder `Werkzeug get_game_segment {"fromMove":5,"toMove":7,"unit":"halfmove"}`.
- `Werkzeug get_games {"limit":10}` und „Nächste Seite“ für weitere Partien. Eine Suche kann den Bibliotheksmodus, die Datenbankauswahl und den Filter des aktiven Fensters ändern.

Die Werkzeugsuche verwendet die gemeinsame Wortliste und bei Bedarf den lokalen semantischen Index. Bei Mehrdeutigkeit zeigt sie mehrere Kandidaten. Für komplexe Eingaben kann Qwen 4B einen Argumentvorschlag erstellen. Nur das ausgewählte Schema und die Anfrage gehen an das Modell. Im interaktiven Terminal muss der Benutzer den Vorschlag ausdrücklich übernehmen. Bei unklarer Auswahl hilft der direkte Werkzeugaufruf.

## Übersetzung

„Übersetze ins Deutsche: White wins the exchange.“ und „Übersetze ins Englische: Der Springer ist gefesselt.“ verwenden die vorhandene lokale Übersetzungsroutine mit expliziter Modellwahl Qwen3.5 4B. Die Kurzformen „en-de: …“ und „de-en: …“ funktionieren ebenfalls. Bis zu 4.200 Zeichen je Eingabe werden in Abschnitten verarbeitet. Reine Zugnotation wird direkt umgewandelt. Das Glossar, geschützte Fachausdrücke und eine Prüfung der Zugfolge und Klammern sichern die Übersetzung ab. Die Prüfung deckt keine vollständige semantische Bewertung freier Texte ab.

## Analyse und Freigabe

Stockfish rechnet mit einem Thread und 32 MiB Hash. Der erste Durchgang verwendet 400 ms pro Stellung. Bewertungsänderungen ab 0,55 Bauerneinheiten, Wechsel zur Mattbewertung und die Endstellung werden mit 1,5 s nachgeprüft. Alle Bewertungen beziehen sich auf Weiß. Sie sind Schätzungen und können sich bei Wiederholung ändern.

Die Analyse vergleicht den Partiezug mit der Stockfish-Empfehlung und der stärksten gefundenen Antwort. Die Varianten werden auf dem Brett nachgespielt und auf Materialveränderungen, Matt, Umwandlungen und Freibauern geprüft. Die Kommentare erklären unter anderem Fesselungen, Doppelangriffe, Bauernhebel, Vorposten und Opposition. Bei einem Bewertungsverlust ab 0,65 Bauerneinheiten oder einer Änderung zur Mattbewertung wird der Vergleich besonders hervorgehoben. Die PGN enthält an diesen Stellen spielbare Stockfish-Nebenvarianten mit bis zu zehn Halbzügen, soweit sie von der vorhandenen Zugfolge abweichen. „Zeig mir die Züge 26 bis 29“ zeigt in einer geöffneten Vorschau auch die Nebenvarianten.

Wo mehrere geprüfte Erklärungen zur Auswahl stehen, wählt Qwen in Blöcken von höchstens fünf Halbzügen den passenden Schwerpunkt. Eine ungültige Auswahl wird einmal wiederholt. Danach gilt der erste geprüfte Vorschlag. Bei eindeutigem Befund erstellt das Programm den Kommentar direkt. Die Ausgabe nennt die Zahl der gültigen Modellentscheidungen. Das Modell hat keinen Zugriff auf Schreibwerkzeuge.

Das Programm prüft die PGN nach dem Export und legt sie im Unterordner `Entwuerfe` ab. Vorhandene Kommentare werden ergänzt, frühere Bewertungen als Text erhalten. Varianten werden mitgeführt. Die Analyse ist für Standardschach ausgelegt.

Eine Vorschau lässt sich erneut öffnen, etwa mit `./Schach.command RuruChess --vorschau /vollstaendiger/Pfad/zur/Datei.pgn`. Die Datei muss aus dem zugehörigen Entwurfsordner stammen.

Die elf durch den Adapter geschützten Schreibfunktionen benötigen jeweils einen frischen Freigabecode im interaktiven Terminal. Das gilt auch für elf weitere Aktionen am Brett und im Spielbetrieb, darunter Züge, Spielstart und Aufgabe. „Ja“ zur Übernahme eines Modellvorschlags erteilt keine Schreibfreigabe. Jede abweichende Antwort auf die Freigabe bricht ab. Die Prüfung umfasst die konkreten Argumente, das betreffende Brett, die Zieldatenbank und bei einem Dateiimport die Prüfsumme der Datei, soweit für die Aktion anwendbar.

Ein Kopienimport benötigt ein freies Brettfenster und eine eindeutige Zieldatenbank. Bei ChessRoller wird als freigegebener Importordner `/Volumes/SD Card` vorausgesetzt. Temporäre Importdateien werden erst nach ausdrücklicher Freigabe angelegt. Bei unklarem Importstatus das Ziel vor einer Wiederholung prüfen.

