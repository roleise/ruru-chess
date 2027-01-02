/**
 * Safe local PDF / EPUB book discovery for Ruru Assistant ("Study a book" beside the board).
 * Scans only standard user folders (`quickFolders()`) and non-temp parent folders of existing library entries,
 * and serves discovered files through ephemeral in-memory tokens (never accepting arbitrary client paths).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Library } from '../library.ts';
import { quickFolders } from '../paths.ts';

export interface LocalBookFile {
  path: string;
  name: string;
  ext: '.pdf' | '.epub';
  size: number;
  mtimeMs: number;
  /** its name or a folder of it says chess: only then may an AI service hear the name */
  chess: boolean;
}

const MAX_SCAN_FILES = 2000;
const MAX_DEPTH = 2;
const MAX_TOKENS = 80;
const SKIP_DIR_RE = /^(?:\.|node_modules|__pycache__|windows|appdata|program files|cache|temp|tmp)$/i;

const tokens = new Map<string, { path: string; name: string; ext: '.pdf' | '.epub' }>();

function normText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Words that mean chess by themselves, in the languages of the app and a few more ("Schachtel" is a box, "Chessington" a town). */
const CHESS_RE = new RegExp(
  ' (?:(?:li)?chess(?!ington)|σκακ|skaki|xadrez|enxadris|ajedre|echecs |echiquier|schach(?!t(?!akt|rain|urn|heor|isch))|шахмат|шахов|шахи |шахів |шахіст|satranc|shaxmat|scacch|schaak|szach(?!t)' +
    '|pgn |zugzwang|fianchett|middle ?game|najdorf|caro kann|nimzo|gru?e?nfeld |ruy lopez|benoni |(?:queen|king) ?s (?:indian|gambit)|1 (?:e4|d4|c4|nf3) )|象棋',
);
/** Words of chess that other files have too: one of the first with any other one is enough ("endgame strategy", but not "defense strategy"). */
const RARE_WORD_RE = /^(?:endgames?|gambits?|grandmasters?|rooks?|pawns?|checkmates?|sicilian|φιναλε|πυργ(?:ο[σς]|οι|ων)|πιονι(?:α|ων)?|γκαμπι|γκρανμετρ)$/;
const COMMON_WORD_RE =
  /^(?:openings?|endings?|strateg(?:y|ies)|tactics?|attack(?:s|ing)?|defen[cs]es?|kings?|queens?|knights?|bishops?|positional|sacrifices?|combinations?|mat(?:e|ing)|repertoires?|variations?|structures?|manual|studies|ανοιγμα(?:τα)?|στρατηγικη|τακτικη|αμυνα|επιθεση|θυσι(?:α|ε[σς])|ματ|ρεπερτοριο|συνδυασμοι)$/;

/**
 * Is it about chess, by the name of a file or folder? An AI service hears only such names: a letter, an invoice or a book about anything
 * else stays out, even when its name has "opening", "king" or "strategy" in it.
 */
export function isChessName(name: string): boolean {
  const words = normText(name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')).split(/[^\p{L}\d]+/u);
  if (CHESS_RE.test(` ${words.join(' ')} `)) return true;
  const rare = new Set(words.filter((w) => RARE_WORD_RE.test(w))).size;
  return rare > 1 || (rare === 1 && words.some((w) => COMMON_WORD_RE.test(w)));
}

function isTempDir(dir: string): boolean {
  const low = path.resolve(dir).toLowerCase();
  const tmp = path.resolve(os.tmpdir()).toLowerCase();
  return low.startsWith(tmp) || /[\\/]temp[\\/]/i.test(low);
}

/** The folders of a file, without the ones up to the home folder: that one has the name of the user, not of what is in it. */
function inChessFolder(dir: string): boolean {
  const below = path.relative(os.homedir(), dir);
  return (below.startsWith('..') || path.isAbsolute(below) ? dir : below).split(/[\\/]+/).some(isChessName);
}

function collectRoots(lib: Library): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  const add = (dir: string | undefined) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    const key = resolved.toLowerCase();
    if (seen.has(key)) return;
    try {
      if (!fs.statSync(resolved).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(key);
    roots.push(resolved);
  };

  for (const q of quickFolders()) add(q.path);
  // Also include non-temp source folders from already-imported user databases/books
  for (const e of lib.entries) {
    if (e.source?.path && !isTempDir(path.dirname(e.source.path))) add(path.dirname(e.source.path));
  }
  return roots;
}

/** Scan safe user folders (depth <= 2) for local PDF and EPUB books, the ones about chess first. */
export function scanLocalBookFiles(lib: Library): LocalBookFile[] {
  const roots = collectRoots(lib);
  const seenFiles = new Set<string>();
  const out: LocalBookFile[] = [];

  const walk = (dir: string, depth: number) => {
    if (out.length >= MAX_SCAN_FILES || depth > MAX_DEPTH) return;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const chessFolder = inChessFolder(dir);
    for (const ent of ents) {
      if (out.length >= MAX_SCAN_FILES) break;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIR_RE.test(ent.name) && depth < MAX_DEPTH) walk(full, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (ext !== '.pdf' && ext !== '.epub') continue;
      const key = path.resolve(full).toLowerCase();
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      try {
        const st = fs.statSync(full);
        if (st.size <= 0 || st.size > 512 * 1024 * 1024) continue;
        out.push({
          path: full,
          name: ent.name,
          ext,
          size: st.size,
          mtimeMs: st.mtimeMs,
          chess: chessFolder || isChessName(ent.name.slice(0, -ext.length)),
        });
      } catch {
        // skip unreadable file
      }
    }
  };

  for (const r of roots) walk(r, 0);

  out.sort((a, b) => {
    if (a.chess !== b.chess) return a.chess ? -1 : 1;
    return b.mtimeMs - a.mtimeMs;
  });
  return out;
}

const BOOK_QUERY_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'in', 'to', 'for', 'with', 'on', 'at', 'by', 'from', 'my',
  'book', 'books', 'pdf', 'epub', 'file', 'chess', 'study', 'read', 'open',
  'ενα', 'εναν', 'μια', 'το', 'τη', 'την', 'τα', 'του', 'της', 'των', 'και', 'η', 'με', 'σε', 'στο', 'στη', 'στην', 'απο', 'για', 'μου',
  'βιβλιο', 'βιβλια', 'σκακι', 'σκακιου', 'σκακιστικο', 'αρχειο', 'μελετη', 'διπλα', 'ανοιξε',
]);

/**
 * Match a local PDF/EPUB file by optional query (accent-insensitive, stopword-aware token match). A file that is not about chess is found
 * only by all the words the user said, and is never among the candidates.
 */
export function findLocalBookFile(
  lib: Library,
  query?: string,
): { match: LocalBookFile | null; candidates: LocalBookFile[] } {
  const all = scanLocalBookFiles(lib);
  const chess = all.filter((f) => f.chess);
  const q = normText(query ?? '');
  const allWords = q.split(/[^\p{L}\d]+/u).filter((w) => w.length >= 2);
  const distinctive = allWords.filter((w) => !BOOK_QUERY_STOPWORDS.has(w));
  // No query, or a generic one like "chess book pdf" -> the newest chess book
  if (!distinctive.length) return { match: chess[0] ?? null, candidates: chess.slice(0, 12) };

  const minHits = distinctive.length >= 2 ? Math.ceil(distinctive.length * 0.5) : 1;
  // "an opening book", "something on tactics": of chess, never the strategy paper of a company
  const general = distinctive.every((w) => RARE_WORD_RE.test(w) || COMMON_WORD_RE.test(w));
  const scored = (general ? chess : all)
    .map((f) => {
      const hay = normText(f.name);
      let score = 0;
      if (hay.includes(q)) {
        score += 100;
      } else {
        let hits = 0;
        for (const w of distinctive) if (hay.includes(w)) hits++;
        if (hits >= (f.chess ? minHits : distinctive.length)) {
          score += hits === distinctive.length ? 75 : Math.round((hits / distinctive.length) * 55);
        }
      }
      if (score > 0 && f.chess) score += 10;
      return { f, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.f.mtimeMs - a.f.mtimeMs);

  const found = scored.map((x) => x.f).filter((f) => f.chess);
  return { match: scored[0]?.f ?? null, candidates: (found.length ? found : chess).slice(0, 12) };
}

/** Register an ephemeral read-only download token for a server-discovered PDF/EPUB file. */
export function registerLocalBookToken(file: Pick<LocalBookFile, 'path' | 'name' | 'ext'>): string {
  for (const [tok, entry] of tokens) {
    if (entry.path === file.path) return tok;
  }
  const token = crypto.randomBytes(12).toString('hex');
  tokens.set(token, { path: file.path, name: file.name, ext: file.ext });
  while (tokens.size > MAX_TOKENS) {
    const oldest = tokens.keys().next().value;
    if (oldest === undefined) break;
    tokens.delete(oldest);
  }
  return token;
}

export function resolveLocalBookToken(token: string): { path: string; name: string; ext: '.pdf' | '.epub' } | null {
  const hit = tokens.get(token);
  if (!hit) return null;
  try {
    if (!fs.statSync(hit.path).isFile()) return null;
  } catch {
    return null;
  }
  return hit;
}
