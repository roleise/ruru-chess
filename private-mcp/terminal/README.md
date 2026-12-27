# Schach-Terminal für RuruChess und ChessRoller

Auf dem Mac im Terminal `./Schach.command` starten oder die Datei im Finder öffnen. Alle Module liegen im selben Ordner. Der Starter verwendet das mit RuruChess gelieferte Node.js. Es sind keine zusätzlichen npm-Pakete nötig.

## Voraussetzungen

- Ruru Chess unter `/Applications/Schach/Ruru Chess.app` mit dem gemeinsamen MCP-Adapter.
- Für ChessRoller das native MCP und den Adapter unter `~/Library/Application Support/oMLX/ChessRoller-MCP/managed-stdio.mjs`.
- Stockfish unter `/opt/homebrew/bin/stockfish`.
- Der lokale Prüfdienst unter `http://127.0.0.1:29175/v1` mit oMLX und `mlx-community--Qwen3.5-4B-OptiQ-4bit`.
- Für die semantische Suche der lokale Index `~/Library/Application Support/oMLX/ToolIndex/chess-tool-index.json` und das Embedding-Modell Qwen3-Embedding-0.6B-8bit in oMLX.
- Für Übersetzungen Homebrew-Python unter `/opt/homebrew/bin/python3` sowie die vorhandene Routine `~/schach-workflow/schach_workflow.py` und das Glossar `~/schach-workflow/schach-glossar.md`.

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

Stockfish rechnet mit einem Thread und 32 MiB Hash. Der erste Durchgang verwendet 400 ms pro Stellung. Größere Bewertungsänderungen und die Endstellung werden mit 1,5 s nachgeprüft. Alle Bewertungen beziehen sich auf Weiß. Sie sind Schätzungen und können sich bei Wiederholung ändern.

Qwen wählt in Gruppen von fünf Halbzügen die jeweils passende Erklärung aus geprüften Brettfakten. Bei einer ungültigen Auswahl wird einmal nachgefragt. Danach gilt die erste geprüfte Erklärung. Die Ausgabe nennt die Zahl der gültigen Modellentscheidungen. Die Kommentare verwenden feste Formulierungen, die Stockfish-Varianten werden auf dem Brett nachgespielt. Das Modell hat keinen Zugriff auf Schreibwerkzeuge.

Das Programm prüft die PGN nach dem Export und legt sie im Unterordner `Entwuerfe` ab. Vorhandene Kommentare werden ergänzt, frühere Bewertungen als Text erhalten. Varianten werden mitgeführt. Die Analyse ist für Standardschach ausgelegt.

Eine Vorschau lässt sich erneut öffnen, etwa mit `./Schach.command RuruChess --vorschau /vollstaendiger/Pfad/zur/Datei.pgn`. Die Datei muss aus dem zugehörigen Entwurfsordner stammen.

Die elf durch den Adapter geschützten Schreibfunktionen benötigen jeweils einen frischen Freigabecode im interaktiven Terminal. Das gilt auch für elf weitere Aktionen am Brett und im Spielbetrieb, darunter Züge, Spielstart und Aufgabe. „Ja“ zur Übernahme eines Modellvorschlags erteilt keine Schreibfreigabe. Jede abweichende Antwort auf die Freigabe bricht ab. Die Prüfung umfasst die konkreten Argumente, das betreffende Brett, die Zieldatenbank und bei einem Dateiimport die Prüfsumme der Datei, soweit für die Aktion anwendbar.

Ein Kopienimport benötigt ein freies Brettfenster und eine eindeutige Zieldatenbank. Bei ChessRoller wird als freigegebener Importordner `/Volumes/SD Card` vorausgesetzt. Temporäre Importdateien werden erst nach ausdrücklicher Freigabe angelegt. Bei unklarem Importstatus das Ziel vor einer Wiederholung prüfen.

