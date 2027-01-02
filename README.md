<div align="center">

<img src="public/icon.png" alt="Ruru Chess" width="84" height="84">

# Ruru Chess

Free, open-source chess database, live shared analysis, book study, screen scanner, and offline game review for Windows, macOS, and Linux.

[![Latest Release](https://img.shields.io/github/v/release/RuruChess/ruru-chess?color=175cd3&label=Release)](https://github.com/RuruChess/ruru-chess/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-1e293b)](https://ruruchess.com/#download)
[![License](https://img.shields.io/badge/License-GPL--3.0%20%2F%20AGPL--3.0-1e7e4a)](LICENSE)
[![Website](https://img.shields.io/badge/Website-ruruchess.com-c97e0f)](https://ruruchess.com/)

[Download (Windows / macOS / Linux)](https://github.com/RuruChess/ruru-chess/releases/latest) · [Website (English)](https://ruruchess.com/) · [Ιστοσελίδα (Ελληνικά)](https://ruruchess.com/el/) · [Shared Live Analysis](https://ruruchess.com/live-chess-analysis/)

[Video Tour, Part 1](https://youtu.be/YMHT8N0o0So) · [Live Analysis & Teams, Part 2](https://youtu.be/x8G3wYcd5SQ) · [Books, PDF & EPUB, Part 3](https://youtu.be/92ygwaQ056g) · [Opponent Prep & OTB, Part 4](https://youtu.be/kjeWCzy4kdY) · [Sync, Coach & Lichess Studies, Part 5](https://youtu.be/e2Clo06JKi4)

</div>

---

<p align="center">
  <img src="site/src/img/analysis-en.webp" alt="Ruru Chess multi-line Stockfish analysis with board arrows, evaluation bar, and figurine notation" width="960">
</p>

Ruru Chess is a desktop chess workspace for Windows, macOS, and Linux built around a local SQLite database. It opens .pgn, .cbh, .cbv, .si4, .si5, and .hce files read-only (PGN and Scid also inside .7z and .zip archives; you bring your own files, not affiliated with ChessBase GmbH or HIARCS) and includes live shared analysis rooms with Wise Owl quizzes, private tournaments, 20 owl bots, 16 of which play like people of their level (Maia-2), and Blindfold Voice Chess, Night Flight tactics races with friends, PDF and DRM-free EPUB book study, a screen scanner, offline game review with Stockfish/Lc0/Maia, a Repertoire Builder and Deviation Check, an optional multi-step AI assistant with local MCP, an OTB tournament finder, and visual training tools. No ads, subscriptions, or telemetry.

## macOS port and Ruru Assistant

This fork builds on upstream Ruru Chess 5.0.0. Its source includes the extended local book parser and OCR, the integrated assistant, Toby predictions, German Whisper commands and resumable board-evidence checks.

[Deutsches Handbuch](docs/RuruChess-5-macOs-DE.pdf) · [English guide](docs/RuruChess-5-macOs-EN.pdf)

Use Node.js 24.11 or later. Install the root dependencies and both sets of local tool dependencies before building or testing.

```sh
npm ci
npm ci --prefix private-mcp --omit=dev --ignore-scripts
npm ci --prefix private-mcp/mcp --ignore-scripts
npm run typecheck
npm test
npm run build
```

For the verified assistant analyses, install Stockfish or set `RURU_STOCKFISH` to its executable. On macOS the default is `/opt/homebrew/bin/stockfish`. For optional Syzygy checks, use a Python installation with python-chess and choose the tablebase directory in Settings. Set `RURU_PYTHON` to select the interpreter.

The integrated Ruru Assistant and the desktop MCP server are optional. Enable them in Settings. For integration with the desktop tools, select LM Studio and use a compatible local endpoint at `http://127.0.0.1:29175`. The desktop control endpoint defaults to port 4750. Use the MCP port shown in Settings. Protected calls still require approval.

## What's New in upstream v5.0.0

- **20 Owl Bots, Maia-2 Human Play & Blindfold Voice Chess:** 20 owl opponents with measured ratings: up to 2450 they play the moves, and make the mistakes, of people of their level (Maia-2, runs offline), and the 4 strongest play with Stockfish. Full Blindfold Chess mode (Empty board or No board), against an owl or a friend, with typed moves or offline spoken moves, 15s voice calibration, push-to-talk, an English voice of its own that says the opponent’s moves, and 1-click in-place speech model and Scan Pack installation from the board mic.
- **Play Hub, Private Tournaments & Social Minigames:** 4 Play tabs (Friend, Bots, Tournaments, Minigames) featuring local Swiss/round-robin/knockout tournaments with live bot matches, **Night Flight** tactics races with 2 to 8+ friends or solo against owls that keep pace with you (3 to 50 puzzles, live solved counts in the sky), and **Wise Owl** live 4-choice / find-the-move quizzes with a board for each player (available from Minigames and Shared Analysis). Teachers can prepare a quiz before the lesson: their own questions, or all the exercises of a PGN file or a database at once. The host sees what each one answered, with their line and what they thought, live and afterwards in an answer sheet (database, PGN or table for Excel).
- **Improve Visual Hub, Repertoire Builder & Deviation Check:** Redesigned Improve Hub with 5 cards and progress badges, Repertoire Builder with three depths, local DB priority, parallel Stockfish, and refutation notes, Opening Repertoire Deviation Check against your own games, UCI/Maia-2 engine selector in "Play against engine...", and Woodpecker PGN import with mistakes-only cycles.
- **Databases, Books, Languages & Community Fixes:** HIARCS `.hce` reader (by R. L.), Book View beside the board, position setup from an image, Library Database Groups, resizable game list columns, Prev/Next game in separate windows, Brazilian Portuguese (`@DarcioAlberico`), faster opening tree (`@kadron141`), Library card fix (`@vashisht-k`), Chess.com UUID link fix (`#125`, `@Mycroft-47`), Lichess PGN Unicode cleanup, and the Guide in 11 languages, plus fixes for pasting with Ctrl+V, shortcuts on non-Latin keyboards, and old PGN encodings.
- **Multi-step AI Assistant & Local MCP (optional, hidden until you turn it on in Settings):** Up to 8 chained steps from a single prompt (Book Study, Shared Analysis with invites and auto Wise Owl quiz, Night Flight, 20 owl bots, repertoires) with live progress and deletion confirmations, coaching on your own games (blunder finder, phase-by-phase check, deep move comparison, repertoire deviations, opponent scouting, and exercises from your mistakes), full control of the board and settings, plus an approval-gated local MCP server (idea by R. L.).

Full notes: [Releases](https://github.com/RuruChess/ruru-chess/releases).

## Screenshots

| Shared Live Analysis & Video | Opponent Preparation |
| :---: | :---: |
| <img src="site/src/img/share-en.webp" alt="Shared live chess analysis with encrypted WebRTC voice, camera, shared engine, and embedded video" width="460"> | <img src="site/src/img/prep-en.webp" alt="Opponent preparation combining local FIDE/OTB databases with Lichess and Chess.com handles" width="460"> |
| **Opening Reference & Move Stats** | **Library, Friends & Study Teams** |
| <img src="site/src/img/reference-en.webp" alt="Opening reference tab with move frequency, win/draw/loss bars, and Elo performance" width="460"> | <img src="site/src/img/friends-en.webp" alt="Chess database library with Friends and Study Teams sidebar and direct PGN import" width="460"> |

## Download & Install

- **Windows:**
  - Installer (`Ruru-Chess-Setup.exe`): standalone Windows 10/11 (64-bit) installer with bundled Node.js and Electron (no admin rights required) and SHA-256 verified in-app updates.
  - Portable (`Ruru-Chess-Portable.zip`): unzip anywhere and run `Ruru.exe`.
- **macOS (12+):**
  - Apple Silicon (`Ruru-Chess-macOS-arm64.dmg`) and Intel (`Ruru-Chess-macOS-x64.dmg`): drag `Ruru Chess` to `/Applications`. Because the app is not notarized by Apple yet, if macOS reports it is damaged or cannot be opened, run once in Terminal:
    ```bash
    xattr -cr "/Applications/Ruru Chess.app"
    ```
- **Linux (x64 & arm64):**
  - AppImage (`Ruru-Chess-Linux-x64.AppImage` / `arm64.AppImage`): mark executable (`chmod +x`) and run.
  - Debian / Ubuntu (.deb): install with `sudo apt install ./Ruru-Chess-Linux-x64.deb`.
- **Checksums:** `SHA256SUMS.txt` is published on every GitHub Release.

## Features & Guides

- [Local Chess Database (.pgn, .cbh, .cbv, .si4, .si5, .hce)](https://ruruchess.com/open-cbh-cbv-files/): SQLite indexes with configurable position depth (12 moves to full game), search by player, Elo, ECO, exact position, pawn structure, material, or maneuvers, Library Database Groups, resizable game list columns, Prev/Next game in separate windows, Stockfish/Lc0/Maia analysis, 7-piece Syzygy tablebases, position setup from an image, [Lichess study import & online game sync](https://ruruchess.com/lichess-study-to-pgn-database/), and PGN export. ([Mac & Linux guide](https://ruruchess.com/chessbase-alternative-mac-linux/))
- [Live Shared Analysis, Wise Owl Quiz & Video](https://ruruchess.com/live-chess-analysis/): host a shared analysis room on `play.ruruchess.com` where guests join in any browser without an account. Includes synced moves, variations, arrows, the host's engine (one button hides it), Wise Owl live quizzes with private boards, encrypted WebRTC voice and multi-camera video, Raise Hand, Hide notation, synced YouTube/Twitch/Kick playback, and optional Friends & Study Teams (16+).
- Private Tournaments, 20 Owl Bots & Social Minigames: Swiss, round-robin, knockout, and double knockout for friends, a club, or a class, with bots as players, live bot games, printed pairings and standings, and the games in a local database. Play against 20 owl bots, 16 of which play like people of their rating (Maia-2), challenge friends in Night Flight tactics races (3 to 50 puzzles) or Wise Owl quizzes, or play Blindfold Chess against an owl or a friend, with typed or offline spoken moves.
- [PDF/EPUB Book Study, Book to Database & Screen Snip](https://ruruchess.com/pdf-chess-book-to-pgn/): read PDF and DRM-free EPUB books you own beside the board in Book View, convert them locally into playable databases (with variations, commentary, exercise mode, Greek and German notation, native macOS Vision OCR, optional PP-DocLayout-S layout model, and optional Scan Packs for Windows, Linux, and Apple Silicon), or use [Global Desktop Screen Snip](https://ruruchess.com/chess-screen-scanner-fen-pgn/) to capture diagrams and multi-page move lists from anywhere on screen.
- [Offline Full Game Review Coach & Engine Play](https://ruruchess.com/free-chess-game-review/): two-pass parallel Stockfish review with a deterministic board-verified Ruru Coach (no LLM), Game Story, phase accuracy, move quality badges (including `□` only-move), "Practise my mistakes", plus playing positions against any configured UCI engine or Maia-2 Human Play.
- [OTB Tournaments Finder & Opponent Prep](https://ruruchess.com/otb-chess-tournaments/): browse European OTB tournaments with personal entry fee calculation (by Elo, title, age, early-bird deadlines, and "Offers for me" across 79 currencies, with .ics export; always confirm details in the official brochure), and load Chess-Results .xlsx lists locally for 1-click [Opponent Prep](https://ruruchess.com/chess-opponent-preparation/) across FIDE/OTB, Lichess, and Chess.com.
- Repertoire Builder & Deviation Check: pick a position, a rating, a style, and a depth (with parallel Stockfish and local DB priority) to build trainable chapters with threat/refutation notes, and compare your own games against any repertoire to pinpoint the first deviation move with 1-click open and variation merge.
- Multi-step AI Assistant & Local MCP (optional, hidden until you turn it on in Settings): run multi-step workflows across your databases, books, shared rooms, minigames, bots, and OTB events with your own key (Gemini, OpenAI, Anthropic, OpenRouter) or a model on your computer (Ollama, LM Studio). A local MCP server, also off by default, lets AI programs on the same computer read your databases and engine analysis; every change or interactive app action needs your approval in the app.
- Improve Visual Hub, Watch Live & Themes: 11 interface languages, a Visual Hub for Tactics (Glicko-2 spaced repetition and Woodpecker cycles with PGN import and mistakes-only rounds), Openings, Endgames (36 lessons, drills, and endgames from your own games), Strategy (50 lessons), and Coordinates, plus Watch Live broadcasts, UI Zoom, customizable tabs, and classic/wood board themes.

## Run from Source

Requires Node.js 24.11+ (https://nodejs.org). See [CONTRIBUTING.md](CONTRIBUTING.md) if you want to submit a fix or improvement.

```bash
npm install
npm run build
npm start
```

Or double-click `Ruru.cmd` on Windows.

- Local server listens only on `http://127.0.0.1:4747`.
- Development mode with hot reload: `npm run dev` (`http://127.0.0.1:5317`).
- Tests and typecheck: `npm run typecheck`, `npm test`, `npm run smoke`, `npm run e2e`.

## Packaging & Website

- Windows release: `node scripts/make-release.mjs` builds `Ruru-Chess-Setup.exe`, `Ruru-Chess-Portable.zip`, and `SHA256SUMS.txt` into `release/ruru`.
- macOS release (on macOS): `node scripts/make-release-mac.mjs` builds `Ruru-Chess-macOS-<arch>.dmg` and `SHA256SUMS.txt` into `release/ruru-mac`.
- Linux release (on Linux): `node scripts/make-release-linux.mjs` builds `Ruru-Chess-Linux-<arch>.AppImage`, `Ruru-Chess-Linux-<arch>.deb`, and `SHA256SUMS.txt` into `release/ruru-linux`.
- Static website: `node scripts/build-site.mjs --check` builds the English (`/`) and Greek (`/el/`) site (guides, `sitemap.xml`, `robots.txt`, `_headers`, and `llms.txt`) into `site/dist`.

## Data Storage

- Databases are stored locally in `Documents\Ruru\*.kbdb` (SQLite) alongside position/opening indexes (`*.pos`, `*.tree`).
- Settings and catalog metadata live in a hidden subfolder inside your databases folder.
- Your original PGN, ChessBase, Scid, and HIARCS files are never modified; use Export PGN anytime.

## Privacy, Terms & Licenses

- Privacy Policy: [PRIVACY.md](PRIVACY.md) (English & Greek)
- Terms of Use: [TERMS.md](TERMS.md) (English & Greek)
- Third-Party Credits & Notices: [CREDITS.md](CREDITS.md) · [licenses/NOTICES.txt](licenses/NOTICES.txt)

## Code Signing

- Status: Windows release binaries are not signed yet, so Windows SmartScreen may ask once before the installer runs.
- Smart App Control (Windows 11): where it is on, it starts only signed or well-known programs. The installer notices this and its shortcuts then open Ruru in an Edge window, through the bundled and signed `node.exe`.
- Build & Origin: The packages of a release are built from this public repository with the scripts above, on GitHub-hosted runners ([`release.yml`](.github/workflows/release.yml), [`release-unix.yml`](.github/workflows/release-unix.yml)) or, for Windows, on the maintainer's computer. SHA-256 checksums are published on each release.
- Privacy & Behavior: Ruru Chess has no ads, analytics, or telemetry. Databases stay local; all optional network connections (such as update checks and tablebase queries, and how to disable them) are documented in [PRIVACY.md](PRIVACY.md).

---

Ruru Chess is licensed under [GPL-3.0-or-later](LICENSE), with components under [AGPL-3.0](licenses/AGPL-3.0.txt) from Lichess, provided with no warranty. Ruru Chess is not affiliated with ChessBase GmbH, HIARCS, Lichess, Chess.com, FIDE, YouTube, Twitch, Kick, Stockfish, GitHub, or any other mentioned service; all trademarks belong to their respective owners.
