/** Τα μαθήματα της εφαρμογής (ενσωματωμένες συλλογές): τίτλος, στόχος, εισαγωγή, λύση με σχόλια και πηγή, στη γλώσσα του χρήστη. */
import { L, language } from '../i18n.ts';
import type { Puzzle } from './api.ts';

export interface LessonInfo {
  title: string;
  /** τι πρέπει να πετύχει ο λύτης */
  goal: 'win' | 'draw';
  intro: string;
  /** τι κρατάς από το μάθημα */
  summary: string;
  /** η λύση σε PGN με {σχόλια} και (υποβαριάντες) */
  solution: string;
  article: string;
  url: string;
  /** Position reference; original Ruru annotations are credited separately. */
  book: string;
  author: string;
  year: number;
  originalAnnotations: boolean;
  page: number;
  diagram: number;
}

const text = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const x = o[language()] ?? (language() === 'el' ? o.el : o.en) ?? o.el;
    if (typeof x === 'string') return x;
  }
  return '';
};

export function lessonOf(p: Puzzle): LessonInfo | null {
  const m = p.meta;
  if (!m || m.lesson !== true) return null;
  const en = language() !== 'el' && typeof m.solutionEn === 'string';
  return {
    title: text(m.title),
    goal: m.goal === 'draw' ? 'draw' : 'win',
    intro: text(m.intro),
    summary: text(m.summary),
    solution: en ? (m.solutionEn as string) : text(m.solution),
    article: text(m.article),
    url: text(m.url),
    book: text(m.book),
    author: text(m.author),
    year: typeof m.year === 'number' ? m.year : 0,
    originalAnnotations: m.annotations === 'Ruru',
    page: typeof m.page === 'number' ? m.page : 0,
    diagram: typeof m.diagram === 'number' ? m.diagram : 0,
  };
}

/** «Στόχος: νίκη με τα λευκά». */
export function lessonGoal(color: 'white' | 'black', goal: 'win' | 'draw'): string {
  return goal === 'win'
    ? color === 'white' ? L('Στόχος: νίκη με τα λευκά.', 'Goal: White wins.') : L('Στόχος: νίκη με τα μαύρα.', 'Goal: Black wins.')
    : color === 'white' ? L('Στόχος: ισοπαλία με τα λευκά.', 'Goal: White draws.') : L('Στόχος: ισοπαλία με τα μαύρα.', 'Goal: Black draws.');
}

/** Αξιολόγηση (από τη σκοπιά του λύτη) που κρατά τον στόχο του μαθήματος, για κινήσεις εκτός της λύσης. */
export function keepsLessonGoal(goal: 'win' | 'draw', v: number | null): boolean {
  if (v === null) return false;
  return goal === 'win' ? v >= 300 : v >= -100;
}

/** Η πλευρά που μαθαίνει: αυτή που παίζει, ή η άλλη όταν πρώτα κινείται ο αντίπαλος. */
export function lessonSide(fen: string, pre?: boolean): 'white' | 'black' {
  const whiteToMove = fen.split(' ')[1] !== 'b';
  return whiteToMove !== Boolean(pre) ? 'white' : 'black';
}
