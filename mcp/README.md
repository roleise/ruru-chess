# Ruru Chess MCP server

Ruru Chess supports 63 native MCP tools and four composite tools for board navigation, game analysis, annotations, databases, engines and synchronization. The managed server runs with the desktop application on localhost and uses the actual open game tab in the native desktop application. It observes the last focused board even when a client is in the foreground.

## Installation from source

Use Node.js 24.11 or later and npm. From the repository root:

```sh
npm ci
npm ci --prefix private-mcp --omit=dev --ignore-scripts
npm ci --prefix private-mcp/mcp --ignore-scripts
npm run build
npm --prefix private-mcp run build
```

The `private-mcp` directory contains the shared MCP implementation and the standalone isolated test tooling. The managed desktop endpoint is served by the owner application and operates on its registered board sessions.

## Connect to a running Ruru Chess app

Open Settings → MCP-Server, choose a free port, and start the server. The status shows the local HTTP endpoint and a bearer-token copy button. Use the current endpoint and token for an HTTP MCP client. The token is generated for the current server session; the managed stdio adapter obtains the currently valid token automatically, including after a server restart. Keep the token local.

For clients using stdio, set the command to the absolute path to Node and use the absolute path to `mcp/managed-stdio.mjs` as the first argument. For example:

```json
{"mcpServers":{"ruru":{"command":"/absolute/path/to/node","args":["/absolute/path/to/repo/mcp/managed-stdio.mjs"]}}}
```

The adapter resolves the running Ruru desktop control endpoint on localhost port 4750. Optional `--compact` reduces model-facing responses and `--group=analysis`, `--group=database`, `--group=game`, or `--group=sync` exposes only the corresponding tool group (29, 15, 32, or 9 tools). Omit the group for the full catalog. All groups use the same running server and actual desktop game tab. Optional `--unified` exposes eight compact gateway tools that provide access to all 67 functions through `find_chess_tool`, `call_chess_tool`, and `call_chess_write`. Clients should require manual approval for `call_chess_write`.

For an independent test session, use `mcp/private-stdio.mjs` instead, optionally with `--headless`. The standalone test launcher requires Google Chrome at the usual macOS path, creates a temporary profile with a sample game and removes it when finished. The managed native desktop mode does not require Chrome.

## Usage

Send `initialize`, then `notifications/initialized`. Discover the current schemas with `tools/list` and call tools with `tools/call`. Start with `list_sessions` and use the returned session ID. Use `get_position` to read the current FEN, side to move, check, mate and stalemate status. An example tool call is:

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"valid_moves","arguments":{"square":"e2"}}}
```

Check `result.isError` before using a response. Most results contain JSON in `result.content`; additional Ruru fields may be available in `_meta`. Use the explicit position status and current FEN for descriptions; the full game's moves may extend beyond the selected node. The FEN fullmove number, halfmove cursor, stored result, and total mainline are distinct. If no game window is registered, `list_sessions` returns an empty list.

For analysis, call `list_engines`, `list_kibitzers`, `start_kibitzer`, `get_analysis`, and `stop_kibitzer`. For annotations, switch to annotation mode and read the selected node with `get_position` before setting `set_comment` or `set_nags`. For database workflows, use library mode and `list_databases`, `switch_database`, `search_games`, and `open_game`. The actual database and game URI are returned by `list_sessions` and `get_position`. Reference and imported sources remain protected from MCP writes. To retain edits, use an editable database or explicitly save a copy into My Games. The owner prevents duplicate unchanged My Games copies.

Saved synchronization sources can be configured in Settings → Databases & Online Services. Supported providers include Lichess, Chess.com, broadcasts, TWIC and ICCF/XFCC. Use `list_sync_sources` followed by `sync_source` with the configured source key. Poll status until the source returns to idle. The owner performs imports and keeps account credentials in its local profile. ICCF requires an account; its transport was verified with synthetic data.

The server supports PGN, Ruru databases, CBH, CBV, HCE, Scid, ZIP and 7z imports through the registered desktop library or the isolated test profile, additional search filters, engine and opening-book settings, and Syzygy tablebases. Full behavioral parity with ChessRoller for every possible input is not established.

### Engine catalogue, WDL, ECO and diagrams

`list_engines` without `includeOptions` returns configured engine identities and parameters immediately; it does not start engine processes. With `includeOptions: true`, UCI identity probes use bounded startup time and concurrency. The entire inventory is returned with an explicit engine count in the compact adapter; `optionsAvailable: false` marks entries whose detailed metadata was not available within the bounded probe. Cached identities are associated with the configured executable and arguments. The compact response also reports the number and names of engines whose option metadata is unavailable. Detailed rows shared across engine profiles are deduplicated losslessly: `options.rowRefs` are zero-based indices into `engineOptionRows.rows` in the additional summary content, interpreted using its columns.

`get_analysis` includes `wdlWhite` (win, draw, loss in permille from White's perspective) when the selected UCI engine supplies valid WDL information. The analysis session enables the engine's WDL option when supported unless an explicit engine option overrides it. Missing WDL is omitted.

`get_position` derives a missing ECO code from the full stored standard-game mainline and sets `gameInfo.ecoDerived` without editing the saved game. New PGN records with missing ECO receive a classification; explicitly supplied tags remain as recorded.

`render_diagram_svg` historically returns PNG. The desktop and isolated test board share an opaque truecolor RGB 1600 × 1600 PNG renderer using the selected Ruru board theme and piece assets, with optional 180-degree orientation. It exports only the board, without window chrome. A textured theme naturally compresses less efficiently than a flat-colour theme. The PNG is encoded as lossless 8-bit RGB without a redundant alpha channel.

## Tool reference

A star (★) marks a required top-level input. Session-specific tools accept `sessionId` where listed by `tools/list`. The complete schema is available in [tool-input-contract.json](../private-mcp/mcp/tool-input-contract.json).

| Tool | Inputs | Action |
|---|---|---|
| `accept_draw` | – | Accept a pending draw offer. |
| `add_kibitzer` | `engineKey`★ | Add an analysis engine. |
| `copy_games` | `dbId`★, `uris`★ | Copy selected games to the target database. |
| `create_database` | `path`★, `title`★ | Create a database in a new or empty directory inside the session profile. Returns `dbId`. |
| `delete_node` | `pathKey`★ | Remove a node from the variation tree. |
| `demote_variation` | `pathKey`★ | Demote a variation. |
| `get_analysis` | – | Read the analysis result for the current position. |
| `get_database_info` | `dbId` | Read database metadata. |
| `get_filter` | – | Read the active filter if it can be exported. |
| `get_games` | `offset`, `limit` | Read a page of games matching the active filter. |
| `get_game_segment` | `fromMove`★, `toMove`★, `analysis` | Read up to eight full moves from the stored mainline, with exact paths and optional Stockfish analysis. |
| `get_position` | `allMoves`, `includePgn`, `includeVariations` | Read the current board, explicit side to move and game status, and optionally PGN or variations. |
| `go_to_end` | – | Go to the end of the current line. |
| `go_to_move` | `pathKey`★ | Select a node by its path. |
| `go_to_start` | – | Return to the starting position. |
| `import_file` | `uri`★, `dbId`, `newDatabase` | Import a supported chess database or archive from the isolated profile. Set exactly one of `dbId` or `newDatabase`. Poll `list_sessions`. |
| `list_databases` | – | List registered read-only source databases and writable session databases. |
| `list_engines` | `includeOptions` | List available engines and optionally their UCI options. |
| `list_kibitzers` | – | List analysis engines and their status. |
| `list_opening_books` | – | List available opening books. |
| `list_sessions` | – | List board windows, their modes, and import status. |
| `list_sync_sources` | – | List configured game sources and their import status. |
| `make_move` | `san`, `from`, `to`, `promotion`, `variationMode` | Play a move using SAN or a pair of squares. |
| `new_game` | – | Begin a new game in the window. |
| `next_move` | – | Advance one half-move. |
| `offer_draw` | – | Offer a draw. |
| `open_game` | `uri`★, `reveal` | Open a database game URI. Open the selected game in the real desktop board. If the current board has unsaved edits, a new visible board is opened and the old one is retained (the response contains preservedUnsaved and the new sessionId). Protected sources may be saved as copies. |
| `play_moves` | `moves`★, `mode` | Submit a sequence of moves to the game controller. |
| `previous_move` | – | Go back one half-move. |
| `promote_variation` | `pathKey`★ | Promote a variation. |
| `remove_kibitzer` | `engineKey`★ | Remove an analysis engine. |
| `render_diagram_svg` | `fen`★, `flip` | Return a PNG diagram. The compact adapter can return a short-lived local preview URL. |
| `reset_kibitzer_options` | `engineKey` | Reset an analysis engine's options. |
| `reset_kibitzers` | – | Reset the analysis engine lineup. |
| `resign` | – | Resign on behalf of the human player. |
| `restart_engine` | `side`★, `engineKey` | Restart a playing or analysis engine. |
| `save_game` | `dbId` | Save the edited game with conflict checking or explicitly create a persistent copy in My Games. |
| `save_kibitzer_options_as_default` | `engineKey` | Save analysis engine options as defaults. |
| `search_games` | `player`, `color`, `opponent`, `event`, `site`, `dateFrom`, `dateTo`, `eco`, `result`, `minElo`, `maxElo`, `playerMinElo`, `playerMaxElo`, `opponentMinElo`, `opponentMaxElo`, `fen`, `moves`, `sort`, `sortDirection`, `filterSet`, `savedFilter`, `limit` | Search for games and replace the session filter. |
| `search_players` | `prefix`★, `limit`, `side` | Find matching player names in the current database. |
| `search_tournaments` | `query`★, `limit` | Find matching events. |
| `set_comment` | `pathKey`★, `comment`★ | Replace the comment at the specified game node. |
| `set_fen` | `fen`★ | Load a board position from FEN. |
| `set_kibitzer_enabled` | `engineKey`★, `enabled`★ | Enable or disable an analysis engine. |
| `set_kibitzer_options` | `side`, `engineKey`, `params`★ | Set UCI options for an analysis engine. |
| `set_kibitzer_role` | `engineKey`★, `role`★ | Choose the primary analysis engine. |
| `set_mode` | `mode`★ | Select library, annotation, or play mode. |
| `set_nags` | `pathKey`★, `nags`★ | Set the numeric annotation glyphs at a node. |
| `set_search_moves` | `moves`★ | Restrict the engine search to specified moves. |
| `setup_game` | `white`★, `black`★, `timeSeconds`, `incrementSeconds`, `whiteTimeSeconds`, `whiteIncrementSeconds`, `blackTimeSeconds`, `blackIncrementSeconds`, `moveTimeSeconds`, `variant`, `startPosition`, `startMoves`, `randomColor` | Configure players, engines, and time controls. |
| `start_game` | – | Start or resume the configured game. |
| `start_kibitzer` | – | Start analyzing the current position. |
| `stop_game` | – | Pause the current game. |
| `stop_kibitzer` | – | Stop the active analysis. |
| `switch_database` | `dbId`★ | Switch the database used by the MCP session. |
| `sync_source` | `key`★ | Start or join synchronization for a configured source. Poll `list_sync_sources`. |
| `update_player` | `side`★, `engine`, `params` | Change the configuration of one side. |
| `valid_moves` | `square`★ | List the legal moves for the piece on the specified square. |
| `validate_fen` | `fen`★ | Check FEN syntax. A valid result does not establish a legal game history. |

### Task-oriented chat tools

The unified managed gateway keeps all 63 native functions accessible through discovery and invocation. Its eight-tool direct catalogue includes four workflows: `get_current_game`, `get_game_by_id`, `get_database_summary`, and `search_database_games`. The first combines session and board facts and optionally returns legal moves from a square; the second opens the verified internal database game URI and returns metadata without saving; the third resolves a database title and reads its statistics; the fourth selects the library/database and uses native search with bounded named results, resolving informal player names against the database. Ambiguous database titles are rejected. The German/English synonym table in `private-mcp/mcp/chess-vocabulary.mjs` covers all native and combined tools, with over 500 informal phrases. `find_chess_tool` ranks exact tool names first and uses targeted action/object distinctions, phrase and word matches, and optional semantic ranking. No durable write is routed through these workflows. Existing native tools and manual approval routes remain available.

### Optional local semantic discovery and move units

The shared managed gateway can query a local OpenAI-compatible embedding endpoint (tested with Qwen3-Embedding-0.6B-8bit in oMLX). Build a portable cache from the vocabulary using `node private-mcp/mcp/build-chess-semantic-index.mjs <index.json>`. Configure `RURU_CHESS_EMBEDDING_INDEX` in the gateway environment to point to that file. `RURU_CHESS_EMBEDDING_URL` defaults to `http://127.0.0.1:8000/v1/embeddings` and `RURU_CHESS_EMBEDDING_MODEL` defaults to `mlx-community--Qwen3-Embedding-0.6B-8bit`. Only loopback HTTP is accepted. Query text is embedded locally and is not saved in the index. The index checksum, model identifier and vocabulary fingerprint are checked, and exact tool names/decisive phrases bypass embeddings. A missing, stale or temporarily unavailable index falls back to lexical discovery. `find_chess_tool` returns ranked candidates with their actual schemas, `matchMethod`, optional cosine similarity and an ambiguity indication. Discovery uses explicit action/object cues to distinguish nearby or opposing intents such as engine start/stop, import/open, and read/write. Ambiguous results set `needsClarification`; clients should resolve the intended action before invocation. Unknown function identifiers return valid logical-name suggestions when available, and must be corrected explicitly. `get_current_game`/`get_game_by_id` also return `factsDe`, and `search_database_games` returns `tableDe` with server-formatted facts for grounded answers. No discovery result executes a tool; existing manual write approval remains required. Rebuild the index when the vocabulary or embedding model changes. Generated vectors are not part of the repository.

`get_game_segment` accepts `unit=fullmove` (default PGN/FEN move number, both sides) or `unit=halfmove` (one-based individual move since the start of the stored line). The native SAN sequence and path keys are authoritative even if a parsed PGN variation shares its terminal mainline move and extends the parser's first-child line. The selected segment never extends beyond the native mainline. `get_current_game` returns separate halfmove count, complete white/black move pairs and displayed fullmove number, and optionally accepts an explicit `navigate` object with number, unit and fullmove side. A navigation request uses verified native paths from the PGN tree, and does not change the stored game. `search_database_games` accepts an exact date in addition to a year.


### Optional local chat response validation

Run `node private-mcp/mcp/chess-chat.mjs` with Node 26 and set the chess chat provider's OpenAI Chat Completions base URL to `http://127.0.0.1:29175/v1`. The process binds only to loopback and forwards to local oMLX at `http://127.0.0.1:8000`. Set `RURU_CHESS_CHAT_PORT` to change the listening port. No request history is stored by this process. To return to direct oMLX access, restore the provider's original URL. The process must be running while the provider uses this endpoint.

The optional endpoint recognizes the two managed MCP catalogues and uses the latest user message and the matching tool-call identifiers to handle explicit German move ranges and bounded game searches. It restricts the model's tool choices for these reads, renders the returned move rows directly, and ends the turn with a numbered list when a name is ambiguous. A selection in the next message can use the number or the exact name if the client includes the preceding tool history. A count is a global result limit unless the user explicitly requests a count per color. Other requests use the regular Chat Completions flow. No additional MCP tools or automatic write approvals are introduced. The native search narrows exact player queries with the existing player indexes and applies the complete filter to the selected rows.
