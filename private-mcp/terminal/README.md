# Schach-Terminal für RuruChess und ChessRoller

Auf dem Mac im Terminal `./Schach.command` starten oder die Datei im Finder öffnen. Die fünf Module liegen im selben Ordner. Der Starter verwendet das mit RuruChess gelieferte Node.js. Es sind keine zusätzlichen npm-Pakete nötig.

## Voraussetzungen

- Ruru Chess unter `/Applications/Schach/Ruru Chess.app` mit dem gemeinsamen MCP-Adapter.
- Für ChessRoller das native MCP und den Adapter unter `~/Library/Application Support/oMLX/ChessRoller-MCP/managed-stdio.mjs`.
- Stockfish unter `/opt/homebrew/bin/stockfish`.
- Der lokale Prüfdienst unter `http://127.0.0.1:29175/v1` mit oMLX und `mlx-community--Qwen3.5-4B-OptiQ-4bit`.

Im jeweiligen Schachprogramm den MCP-Server starten und ein Brettfenster öffnen. Beide Programme lassen sich getrennt mit `./Schach.command RuruChess` und `./Schach.command ChessRoller` starten.

## Dialog

- „Analysiere die aktuelle Partie mit Stockfish und kommentiere jeden Halbzug.“
- „Zeig mir die Züge 26 bis 29“ oder „Zeig mir Halbzug 52“.
- „Letzte Vorschau“ öffnet den neuesten Entwurf für das gewählte Programm. „Vorschau“ zeigt die gesamte Hauptlinie. „Ziele“ nennt die erlaubten Datenbanken.
- „Speichere die Kopie in Annotated Games“ oder „Speichere die Kopie in MySpiele“.
- „Hilfe“ zeigt Beispiele. „Ende“ beendet den Dialog.

Die Terminalbefehle erkennen gebräuchliche deutsche Formulierungen. Die Analyse umfasst jeweils die gesamte Hauptlinie. Für eine bestimmte Partie aus einer lokalen Ruru-Datenbank kann man „Analysiere Partie 123 aus Datenbankname“ eingeben. Dafür muss die zugehörige KBDB unter `~/Documents/Ruru` liegen und darf keine offenen WAL-Änderungen enthalten. Der Zugriff erfolgt schreibgeschützt. Für ChessRoller lautet der Befehl „Öffne Partie 123 aus Datenbankname und analysiere sie“. Dabei wird die Partie im Schachprogramm angezeigt.

## Analyse und Freigabe

Stockfish rechnet mit einem Thread und 32 MiB Hash. Der erste Durchgang verwendet 400 ms pro Stellung. Größere Bewertungsänderungen und die Endstellung werden mit 1,5 s nachgeprüft. Alle Bewertungen beziehen sich auf Weiß. Sie sind Schätzungen und können sich bei Wiederholung ändern.

Qwen wählt in Gruppen von fünf Halbzügen die jeweils passende Erklärung aus geprüften Brettfakten. Bei einer ungültigen Auswahl wird einmal nachgefragt. Danach gilt die erste geprüfte Erklärung. Die Ausgabe nennt die Zahl der gültigen Modellentscheidungen. Die Kommentare verwenden feste Formulierungen, die Stockfish-Varianten werden auf dem Brett nachgespielt. Das Modell hat keinen Zugriff auf Schreibwerkzeuge.

Das Programm prüft die PGN nach dem Export und legt sie im Unterordner `Entwuerfe` ab. Vorhandene Kommentare werden ergänzt, frühere Bewertungen als Text erhalten. Varianten werden mitgeführt. Die Analyse ist für Standardschach ausgelegt.

Eine Vorschau lässt sich erneut öffnen, etwa mit `./Schach.command RuruChess --vorschau /vollstaendiger/Pfad/zur/Datei.pgn`. Die Datei muss aus dem zugehörigen Entwurfsordner stammen.

Ein Import benötigt eine interaktive Terminalsitzung, ein freies Brettfenster, eine eindeutige Zieldatenbank und den neu angezeigten Freigabecode. Vor dem Import werden die Datei, das Ziel und das Brettfenster erneut geprüft. Bei ChessRoller wird als freigegebener Importordner `/Volumes/SD Card` vorausgesetzt. Temporäre Importdateien werden erst nach ausdrücklicher Freigabe angelegt. Bei unklarem Importstatus das Ziel vor einer Wiederholung prüfen.

