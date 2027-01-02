/**
 * The photo of a scoresheet: the user's own AI copies what is written in each box. It does not make the game: the
 * boxes go to core/scoresheet.ts, which finds the legal moves.
 */
import type { SheetBox } from '../../core/scoresheet.ts';
import { HttpError } from '../library.ts';
import { callJsonBatch } from './bookAi.ts';
import type { AssistantConfigStore } from './config.ts';
import type { LlmImagePart } from './providers.ts';

const SYSTEM = [
  'You copy a photo of a chess scoresheet: a game that a player wrote by hand while playing.',
  'Scoresheets differ: one to four blocks of columns, each with the move number, the move of White and the move of Black. Read a block from top to bottom, then the next block to its right. The printed words can be in any language. More pictures are more pages of the same scoresheet, in this order.',
  'Copy every box exactly as you see it, in the letters of the sheet (for example Nf3, Sf3, Cf3, Ιf3 or Кf3). Do not correct the game and do not add moves that are not written: a program compares each box with the legal moves afterwards, and it needs what is really on the paper.',
  'When a sign can be two things, give both readings with | between them, the likelier first: "Nf3|Nf5". A box that is empty or cannot be read is "". Of a move that is crossed out, copy only what replaced it. Leave out clock times, draw offers and notes.',
  'If the sheet uses descriptive notation (P-K4, N-KB3), write the algebraic move that is meant.',
  'Answer with JSON only: {"headers":{"Event":"","Site":"","Date":"YYYY.MM.DD","Round":"","White":"","Black":"","WhiteElo":"","BlackElo":"","Result":"1-0, 0-1 or 1/2-1/2"},"moves":[[1,"e4","e5"],[2,"Nf3","Nc6|Nc5"]]}',
  'What is not on the sheet stays "". In the date, ?? stands for a part that is missing.',
].join('\n');

export interface SheetReading {
  headers: Record<string, string>;
  boxes: SheetBox[];
}

const text = (json: string): string => {
  try {
    return String(JSON.parse(json)).trim();
  } catch {
    return json.slice(1, -1).trim();
  }
};

/** The answer of the AI. It is read piece by piece, so that an answer that was cut short still gives its moves. */
export function parseSheetReading(raw: string): SheetReading {
  const headers: Record<string, string> = {};
  for (const [, key, value] of raw.matchAll(/"(Event|Site|Date|Round|White|Black|WhiteElo|BlackElo|Result)"\s*:\s*("(?:[^"\\]|\\.)*"|\d+)/g)) {
    const v = value[0] === '"' ? text(value) : value;
    if (v && !(key in headers)) headers[key] = v.slice(0, 120);
  }
  const rows = [...raw.matchAll(/\[\s*"?(\d{1,3})\.?"?\s*,\s*("(?:[^"\\]|\\.)*"|null)(?:\s*,\s*("(?:[^"\\]|\\.)*"|null))?\s*[\],]/g)].slice(0, 400).map((m) => ({ n: Number(m[1]), cells: [m[2], m[3] ?? '""'] }));
  // the numbers on the paper tell where a row is missing, unless the player numbered them wrong
  const ordered = rows.every((r, i) => i === 0 || (r.n > rows[i - 1].n && r.n - rows[i - 1].n <= 3));
  const boxes: SheetBox[] = [];
  rows.forEach((r, i) => {
    const at = 2 * (ordered ? r.n - rows[0].n : i);
    while (boxes.length < at) boxes.push([]);
    for (const c of r.cells) boxes.push(c === 'null' ? [] : text(c).split('|').map((t) => t.trim().slice(0, 24)).filter(Boolean).slice(0, 4));
  });
  while (boxes.length && !boxes[boxes.length - 1].length) boxes.pop();
  return { headers, boxes };
}

/** Reads the pictures of one scoresheet with the AI of the user. */
export async function readScoresheet(config: AssistantConfigStore, images: LlmImagePart[]): Promise<SheetReading> {
  let raw: string;
  try {
    raw = await callJsonBatch(config, SYSTEM, 'Copy this scoresheet.', { maxTokens: 6000, timeoutMs: 170_000, images });
  } catch (err) {
    const why = (err as Error).message;
    if (/HTTP 4(00|04|15|22)\b.*(image|vision|multimodal|modalit)/is.test(why)) throw new HttpError(400, 'Το μοντέλο που διάλεξες στις Ρυθμίσεις δεν διαβάζει εικόνες. Διάλεξε άλλο.');
    throw new HttpError(502, why);
  }
  const reading = parseSheetReading(raw);
  if (!reading.boxes.length) throw new HttpError(422, 'Δεν διαβάστηκαν κινήσεις. Χρειάζεται μια καθαρή φωτογραφία, με όλο το παρτιδόφυλλο μέσα.');
  return reading;
}
