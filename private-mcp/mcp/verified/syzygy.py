"""Read a single standard-chess position from the local Syzygy files."""
import json
from pathlib import Path
import sys

import chess
import chess.syzygy

DIRECTORY = Path(sys.argv[2])


def result(board, directory):
    if not board.is_valid():
        raise ValueError("Die Stellung ist ungültig.")
    count = chess.popcount(board.occupied)
    if count > 6:
        raise ValueError(f"Die Stellung enthält {count} Steine. Die lokalen Tabellen reichen bis sechs Steine einschließlich der Könige.")
    if board.castling_rights:
        raise ValueError("Syzygy unterstützt keine Stellungen mit Rochaderechten.")
    if board.is_checkmate():
        return "Verlust", "Matt. Die Seite am Zug hat keinen legalen Zug."
    if board.is_stalemate():
        return "Remis", "Patt."
    if board.is_insufficient_material():
        return "Remis", "Das Material reicht für ein Matt nicht aus."
    if board.halfmove_clock >= 100:
        return "Remis", "Die 50-Züge-Regel erlaubt bereits eine Remisreklamation."

    with chess.syzygy.open_tablebase(str(directory), max_fds=8) as tables:
        extra = directory / "Syzygy6DTZ"
        if count == 6 and extra.is_dir():
            tables.add_directory(str(extra), load_wdl=False)
        wdl = tables.probe_wdl(board)
        if wdl == 0:
            return "Remis", "Bei bestem Spiel hält die Seite am Zug das Remis."
        if abs(wdl) == 1:
            unrestricted = "Gewinn" if wdl > 0 else "Verlust"
            return "Remis", f"Ohne die 50-Züge-Regel wäre die Stellung ein {unrestricted}. Mit der Regel ist sie remis."

        outcome = "Gewinn" if wdl > 0 else "Verlust"
        dtz = tables.get_dtz(board)
        if dtz is None:
            if board.halfmove_clock:
                raise ValueError("Die DTZ-Tabelle fehlt. Der aktuelle Zähler der 50-Züge-Regel lässt sich nicht prüfen.")
            return outcome, "Die WDL-Tabelle liefert das Ergebnis. Die DTZ-Tabelle fehlt."
        distance = abs(dtz)
        if distance + board.halfmove_clock > 100:
            return "Remis", f"Die 50-Züge-Regel greift vor dem nächsten Bauernzug, Schlagzug oder Matt. Ohne den bisherigen Zähler wäre es ein {outcome}."
        plies = "einem Halbzug" if distance == 1 else f"etwa {distance} Halbzügen"
        return outcome, f"DTZ {dtz:+d} · Bei optimalem Spiel folgt der nächste Bauernzug, Schlagzug oder das Matt in {plies}."


if __name__ == "__main__":
    try:
        board = chess.Board(sys.argv[1])
        evaluation, detail = result(board, DIRECTORY)
        print(json.dumps({"evaluation": evaluation, "detail": detail}))
    except chess.syzygy.MissingTableError:
        print(json.dumps({"error": "Die benötigte WDL-Tabelle fehlt im ausgewählten Ordner."}))
    except (FileNotFoundError, PermissionError, NotADirectoryError):
        print(json.dumps({"error": "Die Syzygy-Tabellen sind nicht erreichbar. Prüfe den ausgewählten Ordner."}))
    except ValueError as error:
        print(json.dumps({"error": str(error)}))
    except (OSError, KeyError, IndexError, AssertionError):
        print(json.dumps({"error": "Die Syzygy-Tabelle konnte nicht gelesen werden."}))
