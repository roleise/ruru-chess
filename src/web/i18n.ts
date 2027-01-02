/**
 * Multi-language UI helper (`L(el, en)`).
 * Greek and English are built-in (0 KB extra); additional languages load lazily from JSON dictionaries
 * keyed by the English string, falling back cleanly to English when a key is not translated yet.
 * A key with numbered placeholders ("Removed {0} games") also translates the English text a template
 * literal built from it (L(el, `Removed ${n} games`)): each {n} carries the text found in its place.
 */
import { intlLocale, normalizeLang, type AppLang } from '../core/lang.ts';
import { opponentOfDb } from '../core/ownNames.ts';

const privateLocales: Partial<Record<AppLang, () => Promise<{ default: Record<string, string> }>>> = {
  de: () => import('./locales/private/de.json'),
  fr: () => import('./locales/private/fr.json'),
  es: () => import('./locales/private/es.json'),
  ru: () => import('./locales/private/ru.json'),
  uk: () => import('./locales/private/uk.json'),
  tr: () => import('./locales/private/tr.json'),
  uz: () => import('./locales/private/uz.json'),
  zh: () => import('./locales/private/zh.json'),
};
let lang: AppLang = 'en';
const cache = new Map<AppLang, Record<string, string>>();
let activeDict: Record<string, string> | null = null;
let reqSeq = 0;

interface Template {
  re: RegExp;
  /** longest fixed piece of the key: a cheap test before the regex */
  hint: string;
  out: string;
  fixed: number;
}
const PLACEHOLDER = /\{(\d+)\}/g;
const compiled = new WeakMap<Record<string, string>, Template[]>();
let templates: Template[] = [];
let templateHits = new Map<string, string>();

function compileTemplates(dict: Record<string, string>): Template[] {
  const done = compiled.get(dict);
  if (done) return done;
  const list: Template[] = [];
  for (const [key, out] of Object.entries(dict)) {
    if (!out || !/\{\d+\}/.test(key)) continue;
    const parts = key.split(/\{\d+\}/);
    const slots = [...key.matchAll(PLACEHOLDER)].map((m) => m[1]);
    const esc = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`));
    const body = esc.map((p, i) => (i ? `(?<p${slots[i - 1]}>[\\s\\S]*?)` : '') + p).join('');
    let re: RegExp;
    try {
      re = new RegExp(`^${body}$`);
    } catch {
      continue; // e.g. the same {n} twice in one key
    }
    const hint = parts.reduce((a, b) => (b.length > a.length ? b : a), '');
    list.push({ re, hint, out, fixed: parts.join('').length });
  }
  // the most specific key wins ("Removed {0} games" before "{0} games")
  list.sort((a, b) => b.fixed - a.fixed);
  compiled.set(dict, list);
  return list;
}

function useDict(dict: Record<string, string> | null): void {
  activeDict = dict;
  templates = dict ? compileTemplates(dict) : [];
  templateHits = new Map();
}

function fromTemplate(
  text: string,
  list: Template[] = templates,
  hits: Map<string, string> = templateHits,
  slot: (s: string) => string = (s) => s,
): string {
  const hit = hits.get(text);
  if (hit !== undefined) return hit;
  let res = text;
  for (const t of list) {
    if (!text.includes(t.hint)) continue;
    const g = t.re.exec(text)?.groups;
    if (!g) continue;
    res = t.out.replace(PLACEHOLDER, (_, n: string) => slot(g[`p${n}`] ?? ''));
    break;
  }
  if (hits.size >= 5000) hits.clear();
  hits.set(text, res);
  return res;
}

// ---------------------------------------------------------------------------
// Server messages: the server writes its errors, warnings and progress in Greek. Each language has a
// dictionary keyed by the Greek text (locales/server/<lang>.json, {n} placeholders as above); languages
// without one use the English dictionary.

const GREEK = /[Ͱ-Ͽἀ-῿]/;
const serverCache = new Map<AppLang, Record<string, string>>();
let serverDict: Record<string, string> | null = null;
let serverTemplates: Template[] = [];
let serverHits = new Map<string, string>();

function useServerDict(dict: Record<string, string> | null): void {
  serverDict = dict;
  serverTemplates = dict ? compileTemplates(dict) : [];
  serverHits = new Map();
}

/** The server messages dictionary for a language (English for languages without their own); null in Greek. */
async function loadServerTexts(l: AppLang): Promise<Record<string, string> | null> {
  if (l === 'el') return null;
  const key: AppLang = l === 'pt' ? 'pt' : 'en';
  let dict = serverCache.get(key);
  if (!dict) {
    const mod = key === 'pt' ? await import('./locales/server/pt.json') : await import('./locales/server/en.json');
    dict = mod.default as Record<string, string>;
    serverCache.set(key, dict);
  }
  return dict;
}

/** A message the server wrote (in Greek), in the current language; other text unchanged. */
export function Ls(text: string): string {
  if (lang === 'el' || !serverDict || !text || !GREEK.test(text)) return text;
  const tr = serverDict[text];
  if (tr) return tr;
  // a placeholder's text can itself be a server message ("First error: …")
  return serverTemplates.length ? fromTemplate(text, serverTemplates, serverHits, Ls) : text;
}

/** Fields of server replies and events that carry its messages; `name` only as a whole known text (folders). */
const SERVER_FIELDS = new Set(['error', 'message', 'title', 'note', 'name']);
/** The names that the server gives to the database of the user's own games (library.ts). */
const MY_GAMES = new Set(['My Games', 'Οι παρτίδες μου', 'Minhas Partidas']);

function localizeIn(v: unknown, depth: number): void {
  if (depth > 6 || !v || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (const x of v) if (x && typeof x === 'object') localizeIn(x, depth + 1);
    return;
  }
  const o = v as Record<string, unknown>;
  // the "My Games" database gets its name when created, in that language: shown in the current one
  if (o.kind === 'mygames' && MY_GAMES.has(o.name as string)) {
    const mine = L('Οι παρτίδες μου', 'My games');
    o.name = mine === 'My games' ? 'My Games' : mine;
  }
  // so does an opponent's preparation database ("Opponent - <player>")
  const opponent = typeof o.kind === 'string' && typeof o.name === 'string' ? opponentOfDb(o.name) : null;
  if (opponent !== null) o.name = `${L('Αντίπαλος', 'Opponent')} - ${opponent}`;
  for (const k of Object.keys(o)) {
    const x = o[k];
    if (typeof x === 'string') {
      if (!SERVER_FIELDS.has(k) || !GREEK.test(x)) continue;
      const tr = k === 'name' ? (serverDict?.[x] ?? x) : Ls(x);
      if (tr !== x) o[k] = tr;
    } else if (x && typeof x === 'object') localizeIn(x, depth + 1);
  }
}

/** Translates, in place, the server messages in a reply or event just parsed from JSON. */
export function localizeServer<T>(data: T): T {
  if (lang !== 'el' && serverDict) localizeIn(data, 0);
  return data;
}

// Opening names (ECO, written in English): Portuguese has a table of their pieces, the family and each
// variation ("Sicilian Defense: Najdorf Variation" -> "Defesa Siciliana: Variante Najdorf"); a piece the table
// does not know stays in English.

let openingsPt: Record<string, string> | null = null;

// Sections of the tactics collections are the source's file names, in English ("Decoy", "Mate in 2",
// "Endings, rooks and pawns"); STS positions are titled by their category ("Undermine.001").
let sectionsPt: Record<string, string> | null = null;

async function loadOpeningTexts(): Promise<void> {
  openingsPt ??= (await import('./locales/openings/pt.json')).default as Record<string, string>;
  sectionsPt ??= (await import('./locales/collections/pt.json')).default as Record<string, string>;
}

/** A collection section name (or an item title "Section.NNN") in the current language. */
export function Lsec(name: string): string {
  if (lang !== 'pt' || !sectionsPt || !name) return name;
  if (sectionsPt[name]) return sectionsPt[name];
  const m = /^(.+)\.(\d+)$/.exec(name);
  return m && sectionsPt[m[1]] ? `${sectionsPt[m[1]]}.${m[2]}` : name;
}

/** One " · " piece of a position title: a section prefix, a numbered section, a place with its year, "nach X". */
function titlePiece(p: string): string {
  const t = sectionsPt!;
  if (t[p]) return t[p];
  let m = /^(.+?): (.+)$/.exec(p); // Transsiberian: "Decoy: Moskau (1956)"
  if (m && t[m[1]]) return `${t[m[1]]}: ${titlePiece(m[2])}`;
  m = /^(.+) - (\d+)$/.exec(p); // UNED: "Pin - 12"
  if (m && t[m[1]]) return `${t[m[1]]} - ${m[2]}`;
  m = /^(.+) (\([^)]*\))$/.exec(p); // "Moskau (1956)", "Isla de El Hierro (2013.12.01)"
  if (m && t[m[1]]) return `${t[m[1]]} ${m[2]}`;
  m = /^(Nach|nach|aus) (.+)$/.exec(p); // Auerswald: "Nach Stamma" (after Stamma)
  if (m) return `${m[1] === 'Nach' ? 'Segundo' : m[1] === 'nach' ? 'segundo' : 'de'} ${m[2]}`;
  return p;
}

/**
 * A position title of a tactics collection in the current language. Titles come from the sources'
 * labels: players, events and problem books stay as they are; section names, notes ("Several
 * variants."), German and Spanish words, and the field names of the pawn endings ("Event: ...") change.
 */
export function Lpos(title: string): string {
  if (lang !== 'pt' || !sectionsPt || !title) return title;
  const t = sectionsPt;
  if (/^Event: /.test(title)) return title.replace(/\b(Event|Site|Date|White|Black|Result): /g, (_x, k: string) => `${t[`${k}:`] ?? `${k}:`} `);
  const sec = Lsec(title);
  if (sec !== title) return sec;
  return title.split(' · ').map(titlePiece).join(' · ');
}

/** One piece of a name; puzzle tags drop the apostrophe ("Kings Pawn Game"), so that spelling is tried too. */
function openingPiece(p: string): string {
  const t = openingsPt!;
  if (t[p]) return t[p];
  const ap = p.replace(/\b([A-Z][a-z]+)s (?=[A-Z])/g, "$1's ");
  return t[ap] ?? p;
}

/** An opening name in Portuguese, or null while the table is not loaded. */
export function openingPt(name: string): string | null {
  if (!openingsPt || !name) return openingsPt ? name : null;
  return name
    .split(/(: |, )/)
    .map((p, i) => (i % 2 ? p : openingPiece(p)))
    .join('');
}

/** An opening name in the current language (the English name for languages without a table). */
export function Lo(name: string): string {
  return lang === 'pt' ? (openingPt(name) ?? name) : name;
}

export function setLocaleDict(l: AppLang, dict: Record<string, string>): void {
  const next = normalizeLang(l);
  cache.set(next, dict);
  if (lang === next && next !== 'en' && next !== 'el') useDict(dict);
}

export function setLanguage(l: AppLang): void {
  const next = normalizeLang(l);
  lang = next;
  useDict(next === 'en' || next === 'el' ? null : (cache.get(next) ?? null));
  useServerDict(next === 'el' ? null : (serverCache.get(next === 'pt' ? 'pt' : 'en') ?? null));
  if (typeof document !== 'undefined') document.documentElement.lang = next;
}

export async function loadLanguage(l: AppLang): Promise<void> {
  const next = normalizeLang(l);
  const seq = ++reqSeq;
  const server = await loadServerTexts(next);
  if (next === 'pt') await loadOpeningTexts();
  if (seq !== reqSeq) return;
  useServerDict(server);
  if (next === 'en' || next === 'el') {
    setLanguage(next);
    return;
  }
  let dict = cache.get(next);
  if (!dict) {
    let mod: { default: Record<string, string> } | null = null;
    switch (next) {
      case 'fr':
        mod = await import('./locales/fr.json');
        break;
      case 'de':
        mod = await import('./locales/de.json');
        break;
      case 'es':
        mod = await import('./locales/es.json');
        break;
      case 'ru':
        mod = await import('./locales/ru.json');
        break;
      case 'uk':
        mod = await import('./locales/uk.json');
        break;
      case 'tr':
        mod = await import('./locales/tr.json');
        break;
      case 'uz':
        mod = await import('./locales/uz.json');
        break;
      case 'pt':
        mod = await import('./locales/pt.json');
        break;
      case 'zh':
        mod = await import('./locales/zh.json');
        break;
    }
    const extension = privateLocales[next];
    dict = { ...(mod?.default ?? {}), ...(extension ? (await extension()).default : {}) };
    cache.set(next, dict);
  }
  if (seq !== reqSeq) return;
  lang = next;
  useDict(dict);
  if (typeof document !== 'undefined') document.documentElement.lang = next;
}

export function language(): AppLang {
  return lang;
}

export function L(el: string, en: string): string {
  if (lang === 'el') return el;
  if (lang === 'en') return en;
  const tr = activeDict?.[en];
  if (tr !== undefined && tr !== '') return tr;
  return templates.length ? fromTemplate(en) : en;
}

/** Long-form text kept in the data itself ({ el, en } and, when translated there, { pt, … }). */
export type Texts = { el: string; en: string } & Partial<Record<AppLang, string>>;

/** The data's own text in the current language, else L(el, en). */
export function Lt(t: Texts): string {
  const own = t[lang];
  return typeof own === 'string' && own !== '' ? own : L(t.el, t.en);
}

/** L with values: each `{key}` in the text (and in its translations) becomes vars.key, so the text can be translated. */
export { Lv as LT };
export function Lv(el: string, en: string, vars: Record<string, string | number>): string {
  const keys = Object.keys(vars);
  const numbered = en.replace(/\{(\w+)\}/g, (m, key: string) => keys.includes(key) ? `{${keys.indexOf(key)}}` : m);
  const translated = lang !== 'el' && lang !== 'en' ? activeDict?.[en] ?? activeDict?.[numbered] : undefined;
  return (translated ?? L(el, en)).replace(/\{(\w+)\}/g, (m, k: string) => {
    const key = /^\d+$/.test(k) ? keys[Number(k)] : k;
    return Object.hasOwn(vars, key) ? String(vars[key]) : m;
  });
}

let numbers: { lang: AppLang; format: Intl.NumberFormat } | null = null;
/** One formatter per language: making one takes longer than writing a hundred numbers with it. */
const nf = (): Intl.NumberFormat => {
  if (numbers?.lang !== lang) numbers = { lang, format: new Intl.NumberFormat([intlLocale(lang), 'en']) };
  return numbers.format;
};

const dates = new Map<string, Intl.DateTimeFormat>();
/** A date in this locale. Its formatter is kept (see nf): a list writes hundreds of dates. */
export function fmtDay(d: Date, locale: string, opts: Intl.DateTimeFormatOptions): string {
  const key = locale + JSON.stringify(opts);
  let f = dates.get(key);
  if (!f) dates.set(key, (f = new Intl.DateTimeFormat(locale, opts)));
  return f.format(d);
}

export function fmtNum(n: number): string {
  return nf().format(n);
}

/** The current language's decimal separator ('.' in English, ',' in Greek or Portuguese). */
export function decimalSep(): string {
  return nf().formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 20040500 -> "2004.05.??" */
export function fmtDate(d: number): string {
  if (!d) return '';
  const y = Math.floor(d / 10000);
  const m = Math.floor(d / 100) % 100;
  const day = d % 100;
  if (!m) return String(y);
  if (!day) return `${y}.${String(m).padStart(2, '0')}`;
  return `${y}.${String(m).padStart(2, '0')}.${String(day).padStart(2, '0')}`;
}

export const RESULTS = ['*', '1-0', '½-½', '0-1'];

export function resultText(r: number): string {
  return RESULTS[r] ?? '*';
}
