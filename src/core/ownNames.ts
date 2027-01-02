/**
 * Names that Ruru itself gives to what it saves or shows outside its own window: databases, folders, files,
 * filters of the file window. They stay on the disk, so they are written once, in the language of the program
 * at that moment (Greek, Portuguese, otherwise English); what was saved in another language is still recognized.
 */
import type { AppLang } from './lang.ts';

export function ownName(lang: AppLang, el: string, en: string, pt: string): string {
  return lang === 'el' ? el : lang === 'pt' ? pt : en;
}

const OPPONENT_DB = /^(?:Αντίπαλος|Opponent|Adversário) - /;

/** Name of the database with an opponent's games: "Opponent - <player>". */
export function opponentDbName(lang: AppLang, player: string): string {
  return `${ownName(lang, 'Αντίπαλος', 'Opponent', 'Adversário')} - ${player}`;
}

/** The player of an opponent's database, in whatever language it was named; null for any other database. */
export function opponentOfDb(name: string): string | null {
  return OPPONENT_DB.test(name) ? name.replace(OPPONENT_DB, '') : null;
}

/** Folder of the puzzles and the user's results, inside the databases folder: the Greek name (the only one up to 4.2.0) and the other. */
export const TACTICS_FOLDER_EL = 'Τακτική';
export const TACTICS_FOLDER = 'Tactics';
