/**
 * Θέματα εμφάνισης (φωτεινό, σκοτεινό και 6 pattern themes μαζί με το Χριστουγεννιάτικο),
 * απαλό χιόνι στο φόντο και πλαίσιο σκακιέρας.
 */

export type PatternTheme = 'velvet' | 'baroque' | 'chesterfield' | 'tartan' | 'argyle' | 'christmas';
export type UiTheme = 'light' | 'dark' | PatternTheme;
export type BoardFrame = 'none' | 'wood' | 'evergreen';

export const PATTERN_THEMES: readonly PatternTheme[] = ['velvet', 'baroque', 'chesterfield', 'tartan', 'argyle', 'christmas'];

const VALID_THEMES = new Set<string>(['light', 'dark', ...PATTERN_THEMES]);
const VALID_FRAMES = new Set<string>(['none', 'wood', 'evergreen']);

export function themeOf(ui?: Record<string, unknown>): UiTheme {
  const v = ui?.theme;
  return typeof v === 'string' && VALID_THEMES.has(v) ? (v as UiTheme) : 'light';
}

export function isPatternTheme(theme: UiTheme): theme is PatternTheme {
  return (PATTERN_THEMES as readonly string[]).includes(theme);
}

export function isDarkUiTheme(theme: UiTheme): boolean {
  return theme !== 'light';
}

export function boardFrameOf(ui?: Record<string, unknown>): BoardFrame {
  const v = ui?.boardFrame;
  if (typeof v === 'string' && VALID_FRAMES.has(v)) return v as BoardFrame;
  // στο χριστουγεννιάτικο θέμα το πράσινο πλαίσιο έλατου είναι προεπιλογή (εκτός αν ο χρήστης διάλεξε άλλο)
  if (v === undefined && themeOf(ui) === 'christmas') return 'evergreen';
  return 'none';
}

/** Απαλό χιόνι στο φόντο: ενεργό από προεπιλογή στο χριστουγεννιάτικο θέμα (αλλάζει ελεύθερα στις Ρυθμίσεις). */
export function snowOf(ui?: Record<string, unknown>): boolean {
  if (typeof ui?.snow === 'boolean') return ui.snow;
  return themeOf(ui) === 'christmas';
}
