# Millennium ChessLink in Ruru

The common **Connect board** button is available in Play Bots settings, during play, and in the normal analysis-board toolbar. It applies to the standard bot roster, custom engines, Leela and Maia. The shared PlayGame view also exposes it when playing positions or a local friend.

## Connect and play

1. Use a macOS build containing the native ChessLink helper. Turn on the Millennium Exclusive/ChessLink and disconnect other applications using it.
2. Choose **Connect board**, then **USB** and the correct serial port, or **Bluetooth LE**. Allow Bluetooth access in macOS when prompted.
3. Arrange the pieces before starting a timed game. The lobby already guides them back to the initial position. Orientation detection uses initial/current positions, legal successors, takeback history and a four-square score difference, including incomplete setups. Manual reversal and returning to automatic detection are available.
4. Make your moves on the physical board. Complete legal placements, including castling, captures, en passant and the actual promoted piece, use the same move handler as mouse input. After a bot reply, both its origin and destination light immediately. They remain lit while lifting/capturing and turn off only when the complete physical position matches. Move the physical pieces to the displayed position before making another move.
5. Use the dialog to disconnect or cancel a connection attempt. Closing the dialog leaves the connection open.

The connection survives changing the selected bot and returning to the lobby. Only one active game owns input. Hiding or leaving a game releases ownership without closing the hardware connection. Ownership expires after seven seconds without a game heartbeat, for example after a renderer crashes. Other game windows cannot silently take ownership.

During setup, a mismatch lasting 500 ms produces a concrete move/place/remove/replace instruction and lights the current and required squares for a relocation, or one square for placing/removing/replacing a piece. Intermediate placements while lifting a piece are not game moves. Once both boards match, the LEDs clear. Input is accepted only after a matching baseline, and is tagged with game identity, FEN and revision to reject stale events. Physical takebacks recognize any earlier position on the active path, selecting the nearest occurrence of a repeated placement. Bot games cancel pending engine results and preserve old continuations; another move creates or follows a variation. The on-screen Take back button retains its one-player-move distance but also preserves continuations. Analysis-board takebacks navigate without marking an unchanged PGN dirty.

While connected, the bot waits for the expected physical setup before its next engine request, including its first move. Connect before starting a timed game: the game clock continues while connecting or arranging pieces. Games are not silently saved to a database by the hardware service. Engine installations/settings are not modified.

## Implementation

Bot-move LED hints include the preceding FEN and UCI move. The service verifies that the legal move produces the current position before showing the two fields. Once acknowledged by a complete physical match, the hint stays cleared across heartbeats and subsequent piece lifts. Normal setup correction uses one concrete instruction after 500 ms, with both endpoints of a relocation lit.

- `src/server/boards/chesslink.ts`: odd-parity/XOR codec, fragmented-frame parsing, placements, legal successor matching, LED grid and setup guidance, exclusive game session.
- `src/server/boards/service.ts`: one shared connection, protocol handshake, polling, ownership leases and API/WebSocket events.
- `src/server/boards/chesslink-macos.swift`: native serial byte transport at 38,400 baud and CoreBluetooth GATT transport; no Python, Qt, pyserial or bleak runtime dependency.
- `src/web/components/BoardConnect.tsx` and `src/web/play/eboard.ts`: shared dialog, status and game attachment. `PlayGame.tsx` forwards accepted hardware moves to its normal move handler.

The macOS package compiles and bundles the helper and sets the Bluetooth usage description. For development, run `npm run build:chesslink`, then start the server normally. Apple command-line tools are required to compile the helper. Generated helper binaries are ignored by Git.

The USB list shows macOS USB serial/modem ports and prioritizes FTDI 0403:6001 candidates discovered through IOKit; select the actual ChessLink port. Other serial devices are not automatically probed. Connection is accepted only after a valid ChessLink position frame. Bluetooth discovery matches `MILLENNIUM CHESS`, with notify characteristic `49535343-1e4d-4bd9-ba61-23c647249616` and write characteristic `49535343-8841-43f4-a8d4-ecbe34729bb3`. Writes are serialized and split into 20-byte chunks with responses.

Windows-specific application components are retained. This change implements native hardware transport for macOS only; other platforms show an unavailable message. Other Millennium models/protocols, automatic reconnect and firmware updates are outside the supplied CARA integration scope.

## Position import and diagnostics

**Import physical position** requests a fresh complete sensor frame and opens a separate analysis board, leaving the previous game and source database untouched. It retains side to move and move counters by default; White or Black can also be selected explicitly. En-passant is cleared and only castling rights still possible with the original king/rooks are kept. Missing/duplicate kings, invalid dimensions, pawns on the first/last rank, excess pieces and the side not to move being in check are rejected.

Import checks ownership, FEN, controller revision and manual orientation changes while waiting. Disconnect, timeout, context changes and full-game/bulk analysis reject the operation. The dialog disables import while a bot is thinking or a timed game is running. Move detection and LED setup guidance are suppressed during the read. **Synchronize current position** refreshes the expected setup without importing or saving.

**Copy diagnostic report** provides JSON with platform/runtime readiness, USB/FTDI counts, connection state, firmware and orientation. Serial numbers, Bluetooth addresses, usernames, local paths and game positions are excluded; verification is always `none`. **Scan Bluetooth for diagnostics** explicitly scans while disconnected, reports only matching-device counts, and never connects or writes GATT data. It can be cancelled. macOS may request Bluetooth permission.

With the local server running, `node scripts/eboard-diagnostics.mjs` prints a report. Add `--scan-bluetooth` for a scan or `--port=4747` to change the port. Use `--require-usb-device` or `--scan-bluetooth --require-bluetooth-device` for a non-zero exit code if the expected device is absent.

| CARA ChessLink capability | Ruru status |
| --- | --- |
| USB/BLE, firmware/position read, cancellation and shutdown | Native macOS helper and shared service |
| Automatic/manual physical orientation | Initial/current/legal/history matching and score fallback; return-to-auto action |
| Guided setup and LED clearing | Lobby and active boards; relocation origin/destination and per-correction instructions |
| Moves, promotions, captures, castling and en passant | Legal-placement matching through normal board handlers |
| Multi-ply takeback and retained variations | Active-path navigation in bot and analysis boards |
| Arbitrary-position import | Fresh read to a separate board, validation and context/analysis guards |
| Free board and explicit PGN saving | Analysis-board controller; hardware does not save source databases |
| Diagnostics and optional BLE scan | Dialog and CLI; redacted identifiers and no hardware-verification claim |
| Cross-platform hardware matrix | macOS implementation; Windows/Linux hardware transport and acceptance remain open |

## Validation and provenance

`tests/eboard.test.ts` checks observed command/frame bytes, parity, CRC recovery, fragmented input, special moves, orientation/LED mapping, setup guidance, baseline synchronization, duplicate suppression, ownership, stale leases, handshake timeout and cancellation using simulated transports.

After `npm run build`, run `node scripts/test-eboard-ui.mjs` for a headless browser test using an in-memory board and engine. It requires installed Google Chrome (`EBOARD_BROWSER` can select another Playwright browser channel). The test covers bot selectors, the dialog, move input through the real game handler, bot synchronization, physical takeback, tab ownership and disconnect. With upstream 3.3.0 it also renders an actual PDF through the bundled module worker, loads a simulated diagram into the analysis board, and verifies fresh physical baseline synchronization, move entry and takeback in PDF study. Diagram recognition and hardware remain simulated; it does not access personal databases or connect to hardware.

Native compilation and USB enumeration were checked locally. Real-board USB/Bluetooth, promotion, orientation, LED behavior, disconnect during writes and macOS permission prompts still require hardware acceptance testing in Ruru. CARA's previous hardware verification is not a verification of this new transport.

Protocol and integration design were adapted from the supplied [CARA](https://github.com/pguntermann/CARA) source snapshot, Copyright (C) 2025 Philipp Guntermann, GPL-3.0-or-later, and its referenced [python-mchess](https://github.com/domschl/python-mchess) implementation (GPL-3.0). These notices supplement [CREDITS.md](CREDITS.md); see [LICENSE](LICENSE) for GPL terms. The macOS native transport is newly implemented for Ruru.