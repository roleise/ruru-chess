# macOS extensions for Ruru Chess 4.1

## Selected 4.1 interface and database updates

The macOS port incorporates upstream 4.1.0 (`7250b98`) interface zoom, comment
styling, nine settings categories, tab visibility, separate database/game window
preferences, Electron diagnostics and the GPU toggle. Database position indexes
can be rebuilt at a selected depth with a disk-size estimate.

Global Screen Snip collects up to eight screenshots using the Electron overlay
and floating toolbar. Captured PNGs and their DPI go directly to the existing
local diagram/move reader. The upstream OCR image preprocessing, move-table
fallback and all upstream 4.1 OCR/book-parser changes are excluded. The shared
local OCR and book parser remain at accepted commit `3f512e0`.
Consequently this port does not claim the upstream 4.1 book-recognition upgrades.
Screen capture requires macOS Screen Recording permission.

Screen captures now carry an explicit `source: 'screen'` request marker. Only
this path restores printed main-move weight from screenshot pixels and, when
incomplete, retries the existing bundled local reader. Comments remain attached
to the source variations. An uncertain result stays in the review dialog;
cancelled or superseded imports cannot populate a later capture. Normal PDF,
EPUB and PDF-snip imports retain their existing reader path. No upstream OCR or
parser implementation was imported for this correction.

Screen-only recovery also checks the actual ink before a recognized square with
the bundled figurine classifier, and recognizes short excerpts with consecutive
undotted move numbers. Historical rankless captures retain their existing path.
Empty readings, unresolved notation and very small captured text require review;
zooming the source document is preferable to enlarging already blurred pixels.
The capture requests up to 6000 pixels per side, preserving native 5K screens,
and calculates DPI from the delivered pixels including any later PNG reduction.
OCRmyPDF/Tesseract and Poppler pdftotext were evaluated separately on local
screen crops; neither replaced the reader. A screenshot has no PDF text layer.
These checks do not establish reliable recognition for every book: selected
Kotov snippets with rankless notation and some German analysis references still
need source review.

Numbered moves that remain in a comment can be played directly from the notation
when their number, side and exact SAN match the comment position or the user's
current continuation. Clicking plays the move and adds it to the game if needed;
no intervening moves are invented. Training views keep these links disabled.
Screen-snip results with numbered move references still in comments are shown for
review, including when the user chose to remove comments.

A screen-only fallback can recover an uninterrupted numbered score starting at
move one when OCR identifies a four-digit printed example number. It rejects
prose, diagrams, variants, incomplete numbering and illegal continuations. For
equally wide captures at the same DPI, it can also retry their combined pixels.
Recovered scores always stay in the review dialog: legality cannot verify that
the printed piece or capture was recognized correctly. A partial OCR reading is
not treated as a complete score. This fallback does not alter PDF book import.

`node scripts/check-macos-ui.mjs` verifies real temporary-database reindexing,
settings persistence and multi-image transport with simulated captures. It does
not read the user's desktop or require a physical E-Board.

## Existing macOS extensions

This branch starts from official Ruru Chess 4.0.0 (`f745a26`) and adds:

- Native Apple Vision/PDFKit OCR, bundled offline diagram recognition, conservative printed-move constraints, native OCR column reading and side-to-move captions.
- German EPUB notation and conservative German PDF/OCR D/S/T/L normalization (queen/knight/rook/bishop), move-span recovery and improved variation association. Source uncertainty remains visible.
- Read-only HIARCS `.hce` configuration-version-3 import. See [README_HCE.md](README_HCE.md).
- Native Millennium ChessLink USB/Bluetooth LE, LED/setup guidance, takebacks, analysis-position import and diagnostics. See [README_EBOARD.md](README_EBOARD.md).
- CBH read-ahead, asynchronous/streamed CBV extraction and database-index performance changes, without changing the existing database format.
- Bundled native Lc0 0.32.1 with the macOS BLAS backend and isolated managed-engine settings.

The original upstream lesson catalog and lesson data are unchanged. Additional development lessons are excluded from both this branch and its commit ancestry.

Original Greek comments, existing Greek dialog/error text and the bilingual interface are retained. Updated functionality adds Greek clarifications where the old comments describe Windows-only behavior.

## Build

On an Apple Silicon Mac with Node 24.11+, Apple command-line tools, Meson and Ninja:

```sh
npm ci
npm run build:mac -- --arch arm64
```

The local draft package is written to `release/ruru-mac-draft`. It includes Node, native OCR/ChessLink helpers, native Lc0, model files and their licenses. Ad-hoc signing is not Developer ID notarization. Linux and Windows code paths from upstream are retained. The new hardware transport has been implemented for macOS; no DGT driver is supplied.

## Validation and limits

- Typecheck, unit tests, production build and server smoke checks are run for this publication branch.
- The inherited reference EPUB test records 16,350 move nodes, 1,205 variations, 73 visible warnings, 377 diagrams / 362 text-corroborated and no exported-PGN reparse errors.
- A complete 129-page scanned book records 98 move nodes, 7 variations, 54 warnings, 66 diagrams / 5 text-corroborated and no exported-PGN reparse errors. Two inspected bishop/pawn confusions remain. These counts measure coverage on local test books, not general recognition accuracy.
- Simulated E-Board browser tests cover bot moves, LEDs, takebacks, ownership and PDF-study synchronization. Real-device verification remains separate.
- HCE writing/export, additional HCE configuration versions and representative Chess960 castling samples remain unsupported or unverified as described in the HCE notes.

No book source files, personal databases, credentials, generated builds or recognition caches are included in Git.

The German PDF notation regression is covered by synthetic native/OCR and English-counterexample tests. The supplied local PDF page 61 imports 39 move nodes and 4 variations without warnings or PGN reparse errors; D maps to Q and S maps to N internally.

## PDF game boundaries and move-line preservation

Numbered German short/long moves and Unicode capture signs below diagrams are kept as move text rather than consumed as image captions. German game headings, including marked endgame fragments and `Nr.` forms, are separate boundaries; boxed player headers support site/year beside White and a Black name on the next line/page. Repeated German diagram headings now trigger the existing automatic book image pass.

Complete local 419-page PDF validation: 16,011 move nodes, 1,223 variations, 261 warnings, 369 diagrams / 346 text-corroborated; all 109 numbered game boundaries recognized. All 15 previously swallowed move-line locations are preserved. No illegal exported move, SAN/FEN inconsistency or exported-PGN reparse error was found. The 137 exported records include analysis fragments. Eight diagrams remain missing versus the EPUB reference; the remaining warnings are not suppressed.

## Study a book robustness

The page importer preserves the digital reading and always checks independent
image-diagram fragments, even when another game was recognized in the range.
Native scan OCR renders the visible CropBox and searches a second raster scale.
Legal numbered opening rows survive false OCR headings; known figurines,
German piece notation and malformed move ellipses are normalized conservatively.
Weak scan classifications can use near-identical, confidently recognized pawn
glyphs from at least three other boards. This does not mark a diagram as
confirmed by printed moves. Empty results, unplaced text and uncorroborated
diagrams are shown explicitly in the bilingual import result.

Regression checks use the same 14 ranges (54 rendered PDF pages) from seven
local books, including Daniel King scans, plus synthetic positive/negative tests.
These checks validate selected source anchors and legal PGN replay; they are
not a guarantee that every printed variation or every uncorroborated piece is
correct. Original book contents and private lesson data are not test fixtures.

## Book import regression checks

Study a book now keeps explicit game identities when combining readings, so a
short game is not discarded merely because another game starts with the same
moves. Directly printed sibling replies and independent openings introduced in
the prose retain their source branches. Numbered questions and solutions can
cross page boundaries. Inline figurines use the bundled local classifier;
transparent image pixels are composited onto white paper.

Scans with unresolved moves can retry the existing PP-OCR reader, with an English
recognition model when the source language supports that choice. The native
reading remains the default. The release includes the verified model files and
CPU runtime; no book content is sent to a service. The additional CPU runtime
requires macOS 13.4 or newer; the native reader remains the fallback on older
systems. Model downloads and licenses are pinned by SHA-256 in
`scripts/book-ocr-models.json`.

The local, opt-in acceptance command reads licensed books outside the repository,
checks their hashes, calls the real session/page endpoint without opening a
personal database, and tests legal replay plus selected printed source anchors:

```sh
node scripts/prepare-book-ocr.mjs
node scripts/check-study-books.mjs --fixtures /path/to/local/book-fixtures --out /path/to/results
```

The fixture names and 26 page ranges are recorded in
`scripts/study-book-cases.json`; the private PDFs and OCR text are not committed.
Passing these source anchors is not a claim that every variation in every book
has been recognized. Unresolved moves and uncorroborated diagrams remain visible
for review.

Historical score tables are reconstructed from repeated number columns and word
baselines before paragraph analysis. Side-by-side table halves stay in move
order; attached footnote letters and printed check marks remain constraints.
Short pawn captures such as `ed`/`cd` are resolved only against the legal position
in a recognized numbered score context. Mixed full-width prose and two-column
continuations within scan spreads are handled separately from score tables.
Printed game introductions are kept separate from unnamed openings when readings
are merged. `scripts/study-source-scores.json` adds complete source score anchors
for four Capablanca–Alekhine tables, the recovered Harding examples and twelve
Kotov study continuations. These anchors supplement the unchanged older
move-tree fingerprints.

Damaged scan words can be reread locally as separate figurines and move tails.
Only alternatives supported by the image recognizer are considered; printed
checks, origin files and legal continuations constrain their interpretation.
Sparse scan spreads retain their physical reading columns. Explicit author cues
keep the actual game separate from recommendations and refutations, including
continuations across page breaks. Intermediate illustrations do not start new
games. Missing starting positions at range boundaries remain explicit warnings;
unsolved exercise diagrams remain unsolved when their answers are outside the
selected pages. Source review is still required for uncertain scans.
