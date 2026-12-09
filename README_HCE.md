# HIARCS database import

Ruru imports HIARCS Chess Explorer Pro `.hce` databases with configuration version `3`. Use the database library's **Open database** action, or import into an existing Ruru database. The source is opened read-only; imported games and search indexes are stored separately.

Supported data includes player/event/site information, dates, results, ratings, ECO, setup FENs, mainlines, nested variations, Unicode comments, pre-move comments, NAGs, additional PGN tags and deletion flags. Raw and zlib-compressed annotation streams are supported. Unidentified numeric tags are retained as `HceTag<number>` instead of being assigned a guessed meaning.

This independently implemented reader is based on sample files, not an official HIARCS specification. Writing HCE files, importing HIARCS indexes/settings and other configuration versions are not supported. Damaged records and unknown annotation sections are reported as import errors; a recoverable mainline is retained with an error flag. Chess960 setup positions were checked, but games with Chess960 castling still need representative samples.

## Observed version 3 layout

The container is SQLite 3. `configuration` contains key `1` with text value `3`. The main tables are:

- `games`: `game_id`, player IDs `white`/`black`, `event_id`, `site_id`, `result`, `round`, `date`, `eventdate`, `white_elo`, `black_elo`, `eco`, `length`, `fen`, `mainline`, `game`.
- `players(player_id, player)`, `events(event_id, event)`, `sites(site_id, site)`.
- `deleted(game_id)`: games marked for deletion, retained with Ruru's deletion flag.

IDs can have gaps. Results are `0` unfinished/unknown, `1` white win, `2` draw, `3` black win. Dates pack year/month/day as `(year << 9) | (month << 5) | day`, with zero for unknown components.

`mainline` holds big-endian 16-bit move words. Squares use `a1=0` through `h8=63`. The low six bits hold the destination, the next six the origin. Bits 12–14 distinguish ordinary moves (`0`), castling (`1`), queen promotion (`2`), knight promotion (`3`), null moves (`4`, still awaiting a paired real-game sample), en passant (`5`), rook promotion (`6`) and bishop promotion (`7`). Bit 15 marks captures. Move flags are reconstructed using Ruru's rules.

`game` contains optional sections. A leading `Z` wraps a four-byte big-endian uncompressed size and zlib stream. Strings use a four-byte byte length and UTF-16BE text; `0xffffffff` denotes null.

| Section | Contents |
| --- | --- |
| `V` | Parent node ID (16 bits), then 32-bit move words ending with zero; repeated until parent ID `0xffff`. Mainline nodes are numbered first, starting at root `0`, followed by variation nodes in stored order. |
| `C` | Node ID and comment string, repeated until ID `0xffff`. Repeated comments are concatenated. |
| `P` | Same layout as `C`, for pre-move comments. Root comments become the game introduction. |
| `N` | Node ID and one-byte NAG, repeated until ID `0xffff`. |
| `S` | One-byte predefined tag ID and string, ending with ID zero. |
| `T` | Tag-name/value string pairs, ending with a null tag name. |

Node references, string bounds, compressed sizes and move validity are checked. Decompression is limited to 32 MiB per game. Unsupported sections are not silently discarded.

## Validation

Synthetic tests cover compressed/raw streams, Unicode/repeated comments, variations, tags, four promotion types, castling, en passant, malformed input, unsupported versions, sparse IDs, deletion flags and worker import with source-byte preservation. No personal or commercial sample databases are included in the repository or app.

Real-file results are recorded in [README_macOS_changes.md](README_macOS_changes.md).

## Integration with upstream 3.3.0

The imported Ruru records can be used by the new Merge games feature. A synthetic regression imports an annotated HCE database, combines one imported game with a PGN game through the stored-game merge helpers, saves the result, and checks variations, Unicode comments, custom tags and unchanged source files.