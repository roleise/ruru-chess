# Ruru Chess MCP server

An MCP client starts Ruru as a subprocess and communicates with it over **stdio**. Each launch opens a board with a sample game and a temporary profile. The board is the session that tools operate on, and its databases belong to that profile. Closing standard input shuts down the board and server. The launcher leaves the temporary profile on disk.

## Run from the repository

The tested macOS setup uses Node.js 24.11 or later, npm, and Google Chrome installed in its standard macOS location. Engine analysis also requires a local UCI chess engine. Run these commands from the repository root:

```sh
npm ci
npm ci --prefix mcp
npm run build
```

Set your client's command to the absolute path to Node and its first argument to the absolute path to `mcp/private-stdio.mjs`. Add `--headless` as a second argument to hide the board. For clients that use a JSON configuration, replace the example paths below with your own.

```json
{
  "mcpServers": {
    "ruru": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/repo/mcp/private-stdio.mjs"]
    }
  }
}
```

Send `initialize`, followed by `notifications/initialized`. Use `tools/list` to discover the input schemas and `tools/call` to invoke a tool. Call `list_sessions` to find the board's session ID. If several windows are open, pass the desired `sessionId` explicitly. This example asks for the white pawn's legal moves from e2 in the starting position:

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"valid_moves","arguments":{"square":"e2"}}}
```

Most tools return JSON as text in `result.content`. Check `result.isError` before using the response. Diagrams return image content with MIME type `image/png`.

## Analysis and annotations

Use `get_position` to read the position and find the node's `pathKey`. Switch to `annotation` mode with `set_mode`. Read the existing comment before calling `set_comment`, which replaces it.

Use `list_engines` to find an engine and `list_kibitzers` to check which analysis engines are configured. Start analysis with `start_kibitzer`, read the evaluation with `get_analysis`, and stop with `stop_kibitzer`. Use `save_game` to save the annotated game to the session database.

## Scope and compatibility

The server exposes all 58 tool names from the tested ChessRoller version. Database searches require library mode. File access and database writes are restricted to the isolated profile. A running game, an exercise, or an open dialog can block some operations. The default launcher uses simulated sync providers. Separate online tests imported one public game each from Lichess and Chess.com.

Search supports metadata and individual position, material, and move conditions. Compatibility with ChessRoller remains unverified for nested tactical combinations, the interpretation of some material options, and player aliases. Engine draw and resignation decisions use a conservative heuristic. Full behavioral parity, including error handling, remains unverified.

## Tool reference

A star (★) marks a required input. Session-specific tools also accept `sessionId`. Use `tools/list` for accepted values, types, and nested option schemas.

| Tool | Inputs | Action |
|---|---|---|
| `accept_draw` | – | Accept a pending draw offer. |
| `add_kibitzer` | `engineKey`★ | Add an analysis engine. |
| `copy_games` | `dbId`★, `uris`★ | Copy selected games to the target database. |
| `create_database` | `path`★, `title`★ | Create a database in a new or empty directory inside the profile. |
| `delete_node` | `pathKey`★ | Remove a node from the variation tree. |
| `demote_variation` | `pathKey`★ | Demote a variation. |
| `get_analysis` | – | Read the analysis result for the current position. |
| `get_database_info` | `dbId` | Read database metadata. |
| `get_filter` | – | Read the active filter if it can be exported. |
| `get_games` | `offset`, `limit` | Read a page of games matching the active filter. |
| `get_position` | `allMoves`, `includePgn`, `includeVariations` | Read the position and game information, optionally including variations or PGN. |
| `go_to_end` | – | Go to the end of the current line. |
| `go_to_move` | `pathKey`★ | Select a node by its path. |
| `go_to_start` | – | Return to the starting position. |
| `import_file` | `uri`★, `dbId`, `newDatabase` | Start an asynchronous import. Use `list_sessions` to check progress and the result. |
| `list_databases` | – | List databases in the session profile. |
| `list_engines` | `includeOptions` | List available engines and optionally their UCI options. |
| `list_kibitzers` | – | List analysis engines and their status. |
| `list_opening_books` | – | List available opening books. |
| `list_sessions` | – | List board windows, their modes, and import status. |
| `list_sync_sources` | – | List configured game sources and their import status. |
| `make_move` | `san`, `from`, `to`, `promotion`, `variationMode` | Play a move using SAN or a pair of squares. |
| `new_game` | – | Begin a new game in the window. |
| `next_move` | – | Advance one half-move. |
| `offer_draw` | – | Offer a draw. |
| `open_game` | `uri`★, `reveal` | Open a game from a database URI or a local PGN file. |
| `play_moves` | `moves`★, `mode` | Submit a sequence of moves to the game controller. |
| `previous_move` | – | Go back one half-move. |
| `promote_variation` | `pathKey`★ | Promote a variation. |
| `remove_kibitzer` | `engineKey`★ | Remove an analysis engine. |
| `render_diagram_svg` | `fen`★, `flip` | Return the board diagram as a PNG image. |
| `reset_kibitzer_options` | `engineKey` | Reset an analysis engine's options. |
| `reset_kibitzers` | – | Reset the analysis engine lineup. |
| `resign` | – | Resign on behalf of the human player. |
| `restart_engine` | `side`★, `engineKey` | Restart a playing or analysis engine. |
| `save_game` | `dbId` | Save the edited game. |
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
| `sync_source` | `key`★ | Start synchronization for a configured source. |
| `update_player` | `side`★, `engine`, `params` | Change the configuration of one side. |
| `valid_moves` | `square`★ | List the legal moves for the piece on the specified square. |
| `validate_fen` | `fen`★ | Check FEN syntax. A valid result does not establish a legal game history. |
