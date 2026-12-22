# Ruru MCP opening book data

`mcp-opening-book.bin` is a derived Polyglot database under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/).

Sources:

- Lichess broadcasts, April 2025, obtained from the Lichess open database at https://database.lichess.org/#broadcasts (https://database.lichess.org/broadcast/lichess_db_broadcast_2025-04.pgn.zst), licensed CC BY-SA 4.0. Attribution: Lichess and broadcast contributors. Source SHA-256 `6b6fd9e9e79a94e80d0f556fb323ad951922fdff1f42089fc18a348e65d79624`.
- Ruru's `openings.tsv` from Lichess's CC0 chess-opening data (https://github.com/lichess-org/chess-openings).

Changes: legal mainline moves from the first 32 half-moves of completed standard-start games featuring two players rated at least 1800, accumulated into Polyglot move-frequency weights together with the existing ECO lines. 14,923 eligible games of 26,465 parsed source records, zero rejected parser errors in the eligible selection, 296,861 distinct position/move entries. The binary SHA-256 is `ae301fb3bd267b7d3223148ab369af7580aa9f09e737ca6d870c51399b19ac1d`.

Reproduce using the repository's `scripts/build-mcp-opening-book.mjs` and the identified compressed source PGN.
