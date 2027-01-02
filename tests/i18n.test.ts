import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_LANGS,
  baseLang,
  googleTranslateCode,
  intlLocale,
  isAppLang,
  normalizeLang,
  type AppLang,
} from '../src/core/lang.ts';
import { cleanFeedback } from '../src/core/feedback.ts';
import { opponentDbName, opponentOfDb } from '../src/core/ownNames.ts';
import { buildTranslateUrl, countryDisplayName } from '../src/core/otb.ts';
import { L, Lo, Lpos, Ls, Lsec, decimalSep, fmtNum, language, loadLanguage, localizeServer, openingPt, setLanguage, setLocaleDict } from '../src/web/i18n.ts';
import { folderLabel } from '../src/web/libraryView.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'src', 'web', 'locales');
const LOCALE_FILES: Array<Exclude<AppLang, 'en' | 'el'>> = ['fr', 'de', 'es', 'ru', 'uk', 'tr', 'uz', 'zh'];

function walkTs(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'locales') continue;
      walkTs(p, out);
    } else if (/\.(ts|tsx)$/.test(ent.name)) {
      out.push(p);
    }
  }
  return out;
}

/** `templates`, when given, also receives each template literal with expressions as a dictionary key: `Removed ${n} games` -> "Removed {0} games". */
function extractStringLiterals(src: string, templates?: Set<string>): Set<string> {
  const out = new Set<string>();
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '\'' || c === '"') {
      const q = c;
      i++;
      let s = '';
      while (i < n && src[i] !== q) {
        if (src[i] === '\\' && i + 1 < n) {
          const nx = src[i + 1];
          if (nx === 'n') s += '\n';
          else if (nx === 't') s += '\t';
          else if (nx === 'r') s += '\r';
          else if (nx === 'u' && i + 5 < n) {
            const hex = src.slice(i + 2, i + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              s += String.fromCharCode(parseInt(hex, 16));
              i += 6;
              continue;
            }
            s += nx;
          } else s += nx;
          i += 2;
        } else {
          s += src[i++];
        }
      }
      i++;
      out.add(s);
      continue;
    }
    if (c === '`') {
      i++;
      let s = '';
      let key = '';
      let hasExpr = false;
      let slots = 0;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\' && i + 1 < n) {
          const nx = src[i + 1];
          const ch = nx === 'n' ? '\n' : nx === 't' ? '\t' : nx;
          s += ch;
          key += ch;
          i += 2;
        } else if (src[i] === '$' && src[i + 1] === '{') {
          hasExpr = true;
          key += `{${slots++}}`;
          i += 2;
          const exprStart = i;
          let depth = 1;
          while (i < n && depth > 0) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}') depth--;
            i++;
          }
          const exprSrc = src.slice(exprStart, i - 1);
          for (const nested of extractStringLiterals(exprSrc, templates)) out.add(nested);
        } else {
          key += src[i];
          s += src[i++];
        }
      }
      i++;
      if (!hasExpr) out.add(s);
      else templates?.add(key);
      continue;
    }
    i++;
  }
  return out;
}

afterEach(() => {
  setLanguage('en');
});

describe('core/lang helpers', () => {
  it('recognizes APP_LANGS and normalizes BCP-47 locale tags', () => {
    expect(APP_LANGS.map((l) => l.code)).toEqual(['en', 'el', 'fr', 'de', 'es', 'ru', 'uk', 'tr', 'uz', 'pt', 'zh']);
    expect(isAppLang('fr')).toBe(true);
    expect(isAppLang('ru')).toBe(true);
    expect(isAppLang('uk')).toBe(true);
    expect(isAppLang('tr')).toBe(true);
    expect(isAppLang('uz')).toBe(true);
    expect(isAppLang('zh')).toBe(true);
    expect(isAppLang('pt')).toBe(true);
    expect(isAppLang('xx')).toBe(false);
    expect(normalizeLang('fr-CA')).toBe('fr');
    expect(normalizeLang('de_AT')).toBe('de');
    expect(normalizeLang('ru-RU')).toBe('ru');
    expect(normalizeLang('el-GR')).toBe('el');
    expect(normalizeLang('es-MX')).toBe('es');
    expect(normalizeLang('uk-UA')).toBe('uk');
    expect(normalizeLang('tr-TR')).toBe('tr');
    expect(normalizeLang('uz-Latn-UZ')).toBe('uz');
    expect(normalizeLang('zh-CN')).toBe('zh');
    expect(normalizeLang('zh-Hans')).toBe('zh');
    expect(normalizeLang('pt-BR')).toBe('pt');
    expect(normalizeLang('EN-gb')).toBe('en');
    expect(normalizeLang('unknown', 'en')).toBe('en');
    expect(normalizeLang(null, 'el')).toBe('el');
  });

  it('maps intlLocale, googleTranslateCode, and baseLang cleanly', () => {
    expect(intlLocale('en')).toBe('en-US');
    expect(intlLocale('el')).toBe('el-GR');
    expect(intlLocale('fr')).toBe('fr-FR');
    expect(intlLocale('de')).toBe('de-DE');
    expect(intlLocale('es')).toBe('es-ES');
    expect(intlLocale('ru')).toBe('ru-RU');
    expect(intlLocale('uk')).toBe('uk-UA');
    expect(intlLocale('tr')).toBe('tr-TR');
    expect(intlLocale('uz')).toBe('uz-UZ');
    expect(intlLocale('zh')).toBe('zh-CN');
    expect(intlLocale('pt')).toBe('pt-BR');

    expect(googleTranslateCode('fr')).toBe('fr');
    expect(googleTranslateCode('de')).toBe('de');
    expect(googleTranslateCode('es')).toBe('es');
    expect(googleTranslateCode('ru')).toBe('ru');
    expect(googleTranslateCode('uk')).toBe('uk');
    expect(googleTranslateCode('tr')).toBe('tr');
    expect(googleTranslateCode('uz')).toBe('uz');
    expect(googleTranslateCode('zh')).toBe('zh-CN');
    expect(googleTranslateCode('pt')).toBe('pt');

    expect(baseLang('el')).toBe('el');
    expect(baseLang('en')).toBe('en');
    expect(baseLang('fr')).toBe('en');
    expect(baseLang('de')).toBe('en');
    expect(baseLang('es')).toBe('en');
    expect(baseLang('ru')).toBe('en');
    expect(baseLang('uk')).toBe('en');
    expect(baseLang('tr')).toBe('en');
    expect(baseLang('uz')).toBe('en');
    expect(baseLang('zh')).toBe('en');
    expect(baseLang('pt')).toBe('en');
  });
});

describe('locale JSON files integrity', () => {
  const dicts = Object.fromEntries(
    LOCALE_FILES.map((code) => {
      const raw = fs.readFileSync(path.join(LOCALES_DIR, `${code}.json`), 'utf8');
      return [code, { raw, data: JSON.parse(raw) as Record<string, string> }];
    }),
  ) as Record<(typeof LOCALE_FILES)[number], { raw: string; data: Record<string, string> }>;

  it('all 8 locale JSONs have >= 500 keys, 100% key parity, non-empty values, LF, and 0 em/en-dashes', () => {
    const baseKeys = Object.keys(dicts.fr.data);
    expect(baseKeys.length).toBeGreaterThanOrEqual(500);

    for (const code of LOCALE_FILES) {
      const { raw, data } = dicts[code];
      expect(raw.includes('\r\n')).toBe(false);
      expect(/[\u2013\u2014]/.test(raw)).toBe(false);

      const keys = Object.keys(data);
      expect(keys).toEqual(baseKeys);
      for (const k of keys) {
        expect(typeof data[k]).toBe('string');
        expect(data[k].trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('every key in locale JSONs exists verbatim in src/web, src/core, or relay/web', () => {
    const literals = new Set<string>();
    for (const rel of ['src/web', 'src/core', 'relay/web']) {
      for (const file of walkTs(path.join(ROOT, rel))) {
        const src = fs.readFileSync(file, 'utf8');
        for (const lit of extractStringLiterals(src)) literals.add(lit);
      }
    }
    const orphan = Object.keys(dicts.fr.data).filter((k) => !literals.has(k));
    expect(orphan).toEqual([]);
  });

  it('every guide topic English string is translated in all 8 JSON locales and pt.json', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'core', 'guideTopics.ts'), 'utf8');
    const ast = parseAst(src, { lang: 'tsx' }) as Record<string, any>;
    const guideKeys = new Set<string>();
    const visit = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(visit);
      if (!n || typeof n !== 'object') return;
      const node = n as Record<string, any>;
      if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'L' && node.arguments?.length >= 2) {
        const arg = node.arguments[1];
        if (arg?.type === 'Literal' && typeof arg.value === 'string') guideKeys.add(arg.value);
      }
      for (const v of Object.values(node)) visit(v);
    };
    visit(ast);
    expect(guideKeys.size).toBeGreaterThanOrEqual(40);
    const pt = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'pt.json'), 'utf8')) as Record<string, string>;
    for (const code of LOCALE_FILES) {
      const missing = [...guideKeys].filter((k) => !dicts[code].data[k]);
      expect(missing, code).toEqual([]);
    }
    expect([...guideKeys].filter((k) => !pt[k]), 'pt').toEqual([]);
  });
});

describe('pt.json (Brazilian Portuguese, full dictionary)', () => {
  const raw = fs.readFileSync(path.join(LOCALES_DIR, 'pt.json'), 'utf8');
  const pt = JSON.parse(raw) as Record<string, string>;
  const fr = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'fr.json'), 'utf8')) as Record<string, string>;

  it('has every shared key, non-empty values, LF, and 0 em/en-dashes in the translations', () => {
    expect(raw.includes('\r\n')).toBe(false);
    expect(/[\u2013\u2014]/.test(Object.values(pt).join(''))).toBe(false);
    expect(Object.keys(fr).filter((k) => !(k in pt))).toEqual([]);
    for (const [k, v] of Object.entries(pt)) {
      expect(typeof v, k).toBe('string');
      expect(v.trim().length, k).toBeGreaterThan(0);
    }
  });

  it('every key exists verbatim in the sources or in the puzzle themes', () => {
    const literals = new Set<string>();
    for (const rel of ['src/web', 'src/core', 'src/server', 'relay/web']) {
      for (const file of walkTs(path.join(ROOT, rel))) {
        const src = fs.readFileSync(file, 'utf8');
        for (const lit of extractStringLiterals(src, literals)) literals.add(lit);
      }
    }
    const walkEn = (o: unknown): void => {
      if (Array.isArray(o)) o.forEach(walkEn);
      else if (o && typeof o === 'object') {
        const { en, descEn } = o as { en?: unknown; descEn?: unknown };
        if (typeof en === 'string') literals.add(en);
        // puzzle theme descriptions (the tooltip of each theme)
        if (typeof descEn === 'string') literals.add(descEn);
        Object.values(o).forEach(walkEn);
      }
    };
    walkEn(JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'puzzle-themes.json'), 'utf8')));
    // endgame course part names reach the lesson list as plain English (meta.fileEn)
    walkEn(JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'lessons', 'endgame.json'), 'utf8')));
    expect(Object.keys(pt).filter((k) => !literals.has(k))).toEqual([]);
  });

  it('every lesson text has a pt translation, and translated PGN keeps the same moves', () => {
    const moves = (pgn: string) => pgn.replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
    const missing: string[] = [];
    const changed: string[] = [];
    for (const file of ['endgame', 'games', 'playouts']) {
      const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'lessons', `${file}.json`), 'utf8')) as { items: unknown[] };
      const walk = (o: unknown, at: string, key: string): void => {
        if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${at}.${i}`, key));
        else if (o && typeof o === 'object') {
          const t = o as Record<string, unknown>;
          if (typeof t.el === 'string' && typeof t.en === 'string') {
            if (typeof t.pt !== 'string' || !t.pt.trim()) missing.push(at);
            else if ((key === 'pgn' || key === 'solution') && moves(t.pt) !== moves(t.en)) changed.push(at);
          }
          for (const [k, v] of Object.entries(t)) walk(v, `${at}.${k}`, k);
        }
      };
      walk(data.items, file, '');
    }
    expect(missing).toEqual([]);
    expect(changed).toEqual([]);
  });

  it('the Electron screen snip overlay has pt texts for every English one', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
    const start = src.indexOf('const SNIP_TEXT = {');
    const block = src.slice(start + 'const SNIP_TEXT = '.length, src.indexOf('\n};\n', start) + 2);
    const texts = new Function(`return ${block}`)() as Record<string, Record<string, unknown>>;
    expect(Object.keys(texts.pt).sort()).toEqual(Object.keys(texts.en).sort());
    expect(Object.keys(texts.el).sort()).toEqual(Object.keys(texts.en).sort());
    const pt = texts.pt as Record<string, string | ((n: number, max: number) => string)>;
    expect((pt.step as (n: number, max: number) => string)(2, 8)).toBe('Recorte 2/8');
    for (const v of Object.values(pt)) if (typeof v === 'string') expect(v).not.toMatch(/[–—]/);
  });

  it('legal texts in pt keep the English structure', () => {
    const blocks = (s: string) => s.replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
    for (const [file, own] of [['TERMS.md', 'terms.pt.md'], ['PRIVACY.md', 'privacy.pt.md']]) {
      const en = blocks(fs.readFileSync(path.join(ROOT, file), 'utf8').split('<!-- el -->')[0]);
      const ptText = blocks(fs.readFileSync(path.join(LOCALES_DIR, 'legal', own), 'utf8'));
      // one extra paragraph: the note that the English text prevails
      expect(ptText.length, own).toBe(en.length + 1);
      expect(ptText.filter((b) => b.startsWith('#')).length, own).toBe(en.filter((b) => b.startsWith('#')).length);
    }
  });

  it('translates through L()', async () => {
    await loadLanguage('pt');
    expect(language()).toBe('pt');
    expect(L('Βάσεις', 'Databases')).toBe('Bancos de dados');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Capivarada');
    expect(L('Κεφαλίδα', 'Header')).toBe('Cabeçalho');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');
    expect(fmtNum(1234.5)).toBe('1.234,5');
    expect(decimalSep()).toBe(',');
    // keys with placeholders translate the text a template literal built
    const n = 42;
    expect(L(`Σελίδα ${n}`, `Page ${n}`)).toBe('Página 42');
  });
});

describe('L() with placeholder keys', () => {
  it('fills {n} from the English text, most specific key first, in any order', () => {
    setLocaleDict('pt', {
      '{0} games': '{0} parties',
      'Removed {0} games': '{0} parties supprimées',
      'On the board: {0} ({1})': 'Sur l’échiquier : {1}, {0}',
      Save: 'Enregistrer',
    });
    setLanguage('pt');
    const k = 7;
    expect(L(`${k} παρτίδες`, `${k} games`)).toBe('7 parties');
    expect(L(`Αφαιρέθηκαν ${k}`, `Removed ${k} games`)).toBe('7 parties supprimées');
    expect(L('…', 'On the board: Nf3 (2 of 5)')).toBe('Sur l’échiquier : 2 of 5, Nf3');
    expect(L('…', 'Save')).toBe('Enregistrer');
    expect(L('…', 'Removed games!')).toBe('Removed games!');
    expect(L('…', 'a.b games')).toBe('a.b parties');

    setLocaleDict('pt', { '{0} games': '{0} Partien' });
    expect(L('…', `${k} games`)).toBe('7 Partien');
  });
});

describe('web/i18n runtime L() and loadLanguage()', () => {
  it('translates keys in FR/DE/ES/RU and falls back to English for unknown keys', async () => {
    await loadLanguage('el');
    expect(language()).toBe('el');
    expect(L('Βάσεις', 'Databases')).toBe('Βάσεις');

    await loadLanguage('en');
    expect(language()).toBe('en');
    expect(L('Βάσεις', 'Databases')).toBe('Databases');

    await loadLanguage('fr');
    expect(language()).toBe('fr');
    expect(L('Βάσεις', 'Databases')).toBe('Bases de données');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Gaffe');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');

    await loadLanguage('de');
    expect(language()).toBe('de');
    expect(L('Βάσεις', 'Databases')).toBe('Datenbanken');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Patzer');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');

    await loadLanguage('es');
    expect(language()).toBe('es');
    expect(L('Βάσεις', 'Databases')).toBe('Bases de datos');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Error grave');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');

    await loadLanguage('ru');
    expect(language()).toBe('ru');
    expect(L('Βάσεις', 'Databases')).toBe('Базы данных');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Зевок');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');
    expect(fmtNum(1234)).toContain('234');

    await loadLanguage('uk');
    expect(language()).toBe('uk');
    expect(L('Βάσεις', 'Databases')).toBe('Бази даних');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Позіх');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');

    await loadLanguage('tr');
    expect(language()).toBe('tr');
    expect(L('Βάσεις', 'Databases')).toBe('Veritabanları');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Büyük hata');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');

    await loadLanguage('uz');
    expect(language()).toBe('uz');
    expect(L('Βάσεις', 'Databases')).toBe('Bazalar');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('Qo\'pol xato');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');

    await loadLanguage('zh');
    expect(language()).toBe('zh');
    expect(L('Βάσεις', 'Databases')).toBe('棋谱库');
    expect(L('Σοβαρό λάθος', 'Blunder')).toBe('漏着');
    expect(L('Κάτι άγνωστο', 'Unknown synthetic key 123')).toBe('Unknown synthetic key 123');
  });

  it('translates Stream A PDF Header Snip & layout model keys across all 8 JSON languages', async () => {
    const streamAKeys = [
      'Header',
      'Page layout model',
      'Page layout model: installed',
      'Back to the built-in dictionary',
    ] as const;

    for (const code of LOCALE_FILES) {
      await loadLanguage(code);
      for (const key of streamAKeys) {
        const val = L(key, key);
        expect(val.length).toBeGreaterThan(0);
        expect(val).not.toBe(key);
      }
    }

    await loadLanguage('fr');
    expect(L('Κεφαλίδα', 'Header')).toBe('En-tête');
    expect(L('Μοντέλο διάταξης σελίδας', 'Page layout model')).toBe('Modèle de mise en page');
    expect(L('Μοντέλο διάταξης σελίδας: εγκαταστάθηκε', 'Page layout model: installed')).toBe('Modèle de mise en page : installé');
    expect(L('Πίσω στο ενσωματωμένο λεξικό', 'Back to the built-in dictionary')).toBe('Retour au dictionnaire intégré');

    await loadLanguage('zh');
    expect(L('Κεφαλίδα', 'Header')).toBe('对局头');
    expect(L('Μοντέλο διάταξης σελίδας', 'Page layout model')).toBe('页面版面模型');
    expect(L('Μοντέλο διάταξης σελίδας: εγκαταστάθηκε', 'Page layout model: installed')).toBe('页面版面模型：已安装');
    expect(L('Πίσω στο ενσωματωμένο λεξικό', 'Back to the built-in dictionary')).toBe('返回内置词典');
  });

  it('supports setLocaleDict for isolated tests and resets dictionary for EN/EL', async () => {
    setLocaleDict('fr', { Save: 'Enregistrer-Test' });
    setLanguage('fr');
    expect(L('Αποθήκευση', 'Save')).toBe('Enregistrer-Test');

    await loadLanguage('en');
    expect(L('Αποθήκευση', 'Save')).toBe('Save');
  });
});

describe('OTB and feedback multi-language integration', () => {
  it('formats country names and Google Translate URL for all 8 JSON languages', () => {
    expect(countryDisplayName('GR', 'fr')).toBe('Grèce');
    expect(countryDisplayName('GR', 'de')).toBe('Griechenland');
    expect(countryDisplayName('GR', 'es')).toBe('Grecia');
    expect(countryDisplayName('GR', 'ru')).toBe('Греция');
    expect(countryDisplayName('GR', 'uk')).toBe('Греція');
    expect(countryDisplayName('GR', 'tr')).toBe('Yunanistan');
    expect(countryDisplayName('GR', 'uz')).toBe('Gretsiya');
    expect(countryDisplayName('GR', 'zh')).toBe('希腊');
    expect(countryDisplayName('GR', 'pt')).toBe('Grécia');

    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'fr')).toContain('tl=fr');
    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'de')).toContain('tl=de');
    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'ru')).toContain('tl=ru');
    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'uk')).toContain('tl=uk');
    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'tr')).toContain('tl=tr');
    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'uz')).toContain('tl=uz');
    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'zh')).toContain('tl=zh-CN');
    expect(buildTranslateUrl('https://example.org/brochure.pdf', 'pt')).toContain('tl=pt');
  });

  it('preserves new AppLang codes in cleanFeedback', () => {
    expect(cleanFeedback({ kind: 'idea', text: 'Great app', lang: 'fr' })?.lang).toBe('fr');
    expect(cleanFeedback({ kind: 'bug', text: 'Bug report', lang: 'de-DE' })?.lang).toBe('de');
    expect(cleanFeedback({ kind: 'other', text: 'Hola', lang: 'es' })?.lang).toBe('es');
    expect(cleanFeedback({ kind: 'idea', text: 'Привет', lang: 'ru' })?.lang).toBe('ru');
    expect(cleanFeedback({ kind: 'idea', text: 'Привіт', lang: 'uk-UA' })?.lang).toBe('uk');
    expect(cleanFeedback({ kind: 'idea', text: 'Merhaba', lang: 'tr-TR' })?.lang).toBe('tr');
    expect(cleanFeedback({ kind: 'idea', text: 'Salom', lang: 'uz-Latn-UZ' })?.lang).toBe('uz');
    expect(cleanFeedback({ kind: 'idea', text: '你好世界', lang: 'zh-CN' })?.lang).toBe('zh');
    expect(cleanFeedback({ kind: 'idea', text: 'Olá', lang: 'pt-BR' })?.lang).toBe('pt');
  });
});

describe('server messages (Greek on the server, translated by the window)', () => {
  const SERVER_DIR = path.join(LOCALES_DIR, 'server');
  const readDict = (l: string) => JSON.parse(fs.readFileSync(path.join(SERVER_DIR, `${l}.json`), 'utf8')) as Record<string, string>;
  const slots = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort().join(',');

  it('en and pt cover the same messages, with the same placeholders and no Greek left', () => {
    const en = readDict('en');
    const pt = readDict('pt');
    expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort());
    const bad: string[] = [];
    for (const [k, v] of [...Object.entries(en), ...Object.entries(pt)].map(([k, v]) => [k, v] as const)) {
      if (!v.trim() || slots(v) !== slots(k) || /[Ͱ-Ͽ]/.test(v) || /[–—«»]/.test(v)) bad.push(`${k} → ${v}`);
    }
    expect(bad).toEqual([]);
  });

  it('every key is still written by the server or the core (its fixed pieces appear in src/server or src/core)', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory()) walk(p);
        else if (f.name.endsWith('.ts')) files.push(fs.readFileSync(p, 'utf8'));
      }
    };
    walk(path.join(ROOT, 'src', 'server'));
    walk(path.join(ROOT, 'src', 'core'));
    const all = files.join('\n').replace(/\\(['"`])/g, '$1');
    // pieces between placeholders, and between sentences (a message can be built from strings joined with +)
    const pieces = (k: string) => k.split(/\{\d+\}|(?<=\.) /);
    const stale = Object.keys(readDict('en')).filter((k) => pieces(k).some((piece) => piece.trim().length >= 3 && !all.includes(piece)));
    expect(stale).toEqual([]);
  });

  it('every error, message and job title that the server writes in Greek has its English and Portuguese text', async () => {
    const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;
    type Ast = Record<string, any>;
    const nameOf = (n: Ast | null | undefined): string => (n?.type === 'Identifier' ? n.name : n?.type === 'MemberExpression' ? nameOf(n.property) : '');
    /** What an expression can say, with "x" for values. A pair chosen by the language of the request has its own English. */
    const texts = (n: Ast, src: string): string[] => {
      const join = (parts: string[][]) => parts.reduce((all, p) => all.flatMap((a) => p.map((b) => a + b)), ['']);
      if (n.type === 'Literal' && typeof n.value === 'string') return [n.value];
      if (n.type === 'TemplateLiteral') return join(n.quasis.flatMap((q: Ast, i: number) => [[q.value.cooked], ...(i < n.expressions.length ? [texts(n.expressions[i], src)] : [])]));
      if (n.type === 'BinaryExpression' && n.operator === '+') return join([texts(n.left, src), texts(n.right, src)]);
      if (n.type === 'ConditionalExpression') return /\bel\b/.test(src.slice(n.test.start, n.test.end)) ? ['x'] : [...texts(n.consequent, src), ...texts(n.alternate, src)];
      if (n.type === 'LogicalExpression') return [...texts(n.left, src), ...texts(n.right, src)];
      return ['x'];
    };
    const found = new Set<string>();
    const visit = (n: unknown, src: string): void => {
      if (Array.isArray(n)) return n.forEach((x) => visit(x, src));
      if (!n || typeof n !== 'object') return;
      const node = n as Ast;
      const key = node.type === 'Property' ? nameOf(node.key) : '';
      if (key === 'el') return;
      const said: Ast | undefined =
        node.type === 'NewExpression' && /Error$/.test(nameOf(node.callee)) ? node.arguments[nameOf(node.callee) === 'HttpError' ? 1 : 0]
        : node.type === 'CallExpression' && ['runJob', 'enqueue'].includes(nameOf(node.callee)) ? node.arguments[1]
        : node.type === 'CallExpression' && ['newJob', 'tick', 'progress'].includes(nameOf(node.callee)) ? node.arguments[2]
        : node.type === 'CallExpression' && nameOf(node.callee) === 'push' && nameOf(node.callee.object) === 'warnings' ? node.arguments[0].properties?.find((p: Ast) => nameOf(p.key) === 'text')?.value
        : ['error', 'message', 'title', 'note'].includes(key) ? node.value
        : node.type === 'AssignmentExpression' && ['error', 'message', 'title', 'note'].includes(nameOf(node.left)) ? node.right
        : undefined;
      if (said) for (const t of texts(said, src)) if (GREEK.test(t)) found.add(t);
      for (const v of Object.values(node)) visit(v, src);
    };
    for (const dir of ['server', 'core']) {
      for (const f of fs.readdirSync(path.join(ROOT, 'src', dir), { recursive: true, encoding: 'utf8' })) {
        if (!f.endsWith('.ts')) continue;
        const src = fs.readFileSync(path.join(ROOT, 'src', dir, f), 'utf8');
        visit(parseAst(src, { lang: 'ts' }), src);
      }
    }
    // Also verify parseGame's invalid-move errors directly via Ls()
    found.add('Άκυρη κίνηση «Ke3» μετά το 1...e5');
    found.add('Άκυρη κίνηση «Ke3»');
    found.add('Άκυρο FEN: Κενό FEN');
    expect(found.size).toBeGreaterThan(300);
    for (const l of ['en', 'pt'] as const) {
      await loadLanguage(l);
      expect([...found].filter((t) => GREEK.test(Ls(t))), l).toEqual([]);
    }
  });

  it('Ls() and localizeServer() translate server text, nested messages included', async () => {
    const pt = readDict('pt');
    await loadLanguage('pt');
    expect(Ls('Άγνωστη διαδρομή')).toBe(pt['Άγνωστη διαδρομή']);
    expect(Ls('Πρώτο σφάλμα: άγνωστο σφάλμα')).toBe(pt['Πρώτο σφάλμα: {0}'].replace('{0}', pt['άγνωστο σφάλμα']));
    expect(Ls('Άκυρο FEN: «x»')).toBe(pt['Άκυρο FEN: «{0}»'].replace('{0}', 'x'));
    expect(Ls('Not a server message')).toBe('Not a server message');
    const reply = { error: 'Άγνωστη διαδρομή', items: [{ name: 'Λήψεις', white: 'Άγνωστη διαδρομή' }], job: { progress: { message: 'Ευρετήρια βάσης…' } } };
    localizeServer(reply);
    expect(reply.error).toBe(pt['Άγνωστη διαδρομή']);
    expect(reply.items[0].name).toBe(pt['Λήψεις']);
    // user data in other fields stays as it is
    expect(reply.items[0].white).toBe('Άγνωστη διαδρομή');
    expect(reply.job.progress.message).toBe(pt['Ευρετήρια βάσης…']);
  });

  it('Greek keeps the server text; languages without their own dictionary get English', async () => {
    await loadLanguage('el');
    expect(Ls('Άγνωστη διαδρομή')).toBe('Άγνωστη διαδρομή');
    await loadLanguage('fr');
    expect(Ls('Άγνωστη διαδρομή')).toBe(readDict('en')['Άγνωστη διαδρομή']);
    await loadLanguage('en');
    expect(Ls('Άγνωστη διαδρομή')).toBe(readDict('en')['Άγνωστη διαδρομή']);
  });
});

describe('the "My Games" database name', () => {
  afterEach(async () => {
    await loadLanguage('en');
  });

  it('shows in the current language when it kept its default name; other databases keep theirs', async () => {
    const reply = () => ({ items: [{ id: 'a', kind: 'mygames', name: 'My Games' }, { id: 'b', kind: 'user', name: 'My Games' }, { id: 'c', kind: 'mygames', name: 'Club games' }] });
    await loadLanguage('en');
    expect(localizeServer(reply()).items.map((d) => d.name)).toEqual(['My Games', 'My Games', 'Club games']);
    setLocaleDict('pt', JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'pt.json'), 'utf8')) as Record<string, string>);
    await loadLanguage('pt');
    expect(localizeServer(reply()).items.map((d) => d.name)).toEqual(['Minhas Partidas', 'My Games', 'Club games']);
  });

  it('an opponent preparation database ("Opponent - …"), made in any language, shows its prefix in the current one', async () => {
    expect(APP_LANGS.map((l) => opponentDbName(l.code, 'x')).filter((n) => opponentOfDb(n) !== 'x')).toEqual([]);
    expect(['el', 'en', 'pt', 'de'].map((l) => opponentDbName(l as AppLang, 'x'))).toEqual(['Αντίπαλος - x', 'Opponent - x', 'Adversário - x', 'Opponent - x']);
    expect(opponentOfDb('Opponents - 2026')).toBeNull();
    const reply = () => ({ items: [{ id: 'p', kind: 'user', name: 'Αντίπαλος - Magnus Carlsen' }, { id: 'q', kind: 'user', name: 'Αντίπαλος' }], prep: { name: 'Αντίπαλος - x' } });
    setLocaleDict('pt', JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'pt.json'), 'utf8')) as Record<string, string>);
    await loadLanguage('pt');
    const r = localizeServer(reply());
    expect(r.items.map((d) => d.name)).toEqual(['Adversário - Magnus Carlsen', 'Αντίπαλος']);
    // only database entries (with a kind), not other objects' names
    expect(r.prep.name).toBe('Αντίπαλος - x');
    await loadLanguage('en');
    expect(localizeServer(reply()).items[0].name).toBe('Opponent - Magnus Carlsen');
    await loadLanguage('pt');
    expect(localizeServer({ kind: 'user', name: 'Opponent - Magnus Carlsen' }).name).toBe('Adversário - Magnus Carlsen');
  });
});

describe('bots in Portuguese', () => {
  afterEach(async () => {
    await loadLanguage('en');
  });

  it('every bot has its description and lines in Portuguese', async () => {
    const { OWLS, LEELA_BOT, maiaBot, customBot } = await import('../src/core/play/owls.ts');
    // other tests leave a small test dictionary cached for pt
    setLocaleDict('pt', JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'pt.json'), 'utf8')) as Record<string, string>);
    await loadLanguage('pt');
    const t2 = (p: [string, string]) => L(p[0], p[1]);
    const left: string[] = [];
    for (const b of [...OWLS, LEELA_BOT, maiaBot(1500), customBot({ elo: 1500 })])
      for (const p of [b.blurb, b.says.hi, b.says.won, b.says.lost]) if (t2(p) === p[1]) left.push(p[1]);
    expect(left).toEqual([]);
  });
});

describe('puzzle themes in Portuguese', () => {
  it('every theme has its name and description in pt.json, with no Greek or English left', () => {
    const pt = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'pt.json'), 'utf8')) as Record<string, string>;
    const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'puzzle-themes.json'), 'utf8')) as {
      groups: Record<string, { en: string }>;
      categories: Record<string, { en: string }>;
      difficulty: Record<string, { en: string }>;
      themes: Array<{ key: string; en: string; descEn: string }>;
    };
    const texts = [...Object.values(data.groups), ...Object.values(data.categories), ...Object.values(data.difficulty)].map((x) => x.en);
    for (const t of data.themes) texts.push(t.en, t.descEn);
    expect(texts.filter((k) => !pt[k])).toEqual([]);
    const bad = /[Ͱ-Ͽ]|\b(the|with|and|move|piece|king|mate in)\b/;
    expect(data.themes.map((t) => pt[t.descEn]).filter((v) => bad.test(v))).toEqual([]);
    // names are labels: capitalised, without an article
    expect(data.themes.map((t) => pt[t.en]).filter((v) => !/^[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/.test(v))).toEqual([]);
  });
});

describe('tactics collection sections in Portuguese (locales/collections/pt.json)', () => {
  afterEach(async () => {
    await loadLanguage('en');
  });

  it('every section of every collection has Portuguese, and Lsec() uses it', async () => {
    const { SOURCES } = await import('../src/server/tactics/sources.ts');
    const table = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'collections', 'pt.json'), 'utf8')) as Record<string, string>;
    const parts = new Set(SOURCES.flatMap((s) => (s.files ?? []).map((f) => f.path.split('/').pop()!.replace(/\.(fns|lst)$/, ''))));
    // proper names that stay as they are
    const keep = new Set(['Giri-Nakamura']);
    expect([...parts].filter((p) => !table[p] && !keep.has(p))).toEqual([]);
    // STS categories (from the ids in the EPD file: "STS(v1.0) Undermine.001")
    const sts = ['Undermine', 'Open Files and Diagonals', 'Knight Outposts/Repositioning/Centralization', 'Square Vacancy', 'Bishop vs Knight', 'Recapturing', 'Offer of Simplification', 'AKPC', 'Advancement of a/b/c pawns', 'Simplification', 'King Activity', 'Center Control', 'Pawn Play in the Center', '7th Rank', 'AT'];
    expect(sts.filter((p) => !table[p])).toEqual([]);
    expect(Object.values(table).filter((v) => /\b(the|and|with|of|Mate in|Level|Endings)\b/.test(v))).toEqual([]);
    expect(Lsec('Decoy')).toBe('Decoy');
    await loadLanguage('pt');
    expect(Lsec('Decoy')).toBe('Atração');
    expect(Lsec('Endings, rooks and pawns')).toBe('Finais, torres e peões');
    expect(Lsec('Undermine.001')).toBe('Solapamento.001');
    expect(Lsec('Giri-Nakamura')).toBe('Giri-Nakamura');
    expect(Lsec('Kasparov – Topalov, Wijk aan Zee, 1999')).toBe('Kasparov – Topalov, Wijk aan Zee, 1999');
  });

  it('Lpos() translates the words of position titles and keeps names', async () => {
    expect(Lpos('Decoy - 33 · UNED chess school')).toBe('Decoy - 33 · UNED chess school');
    await loadLanguage('pt');
    expect(Lpos('Decoy - 33 · UNED chess school')).toBe('Atração - 33 · Escola de xadrez da UNED');
    expect(Lpos('Removal: Moskau (1955) · Borissenko-Simagin')).toBe('Liberação: Moscou (1955) · Borissenko-Simagin');
    expect(Lpos('N.N.-N.N. · Several variants.')).toBe('N.N.-N.N. · Várias variantes.');
    expect(Lpos('Nach Stamma · Just to get an advantage.')).toBe('Segundo Stamma · Só para obter vantagem.');
    expect(Lpos('Finales desde básicos a complejos · Isla de El Hierro (2013.11.30)')).toBe('Finais do básico ao complexo · Ilha de El Hierro (2013.11.30)');
    expect(Lpos('Event: Open, Site: Pula CRO, Date: 2009.06.28, White: Saric, Ante-Black: Luca, Ionel, Result: 1-0')).toBe(
      'Torneio: Open, Local: Pula CRO, Data: 2009.06.28, Brancas: Saric, Ante-Pretas: Luca, Ionel, Resultado: 1-0',
    );
    expect(Lpos('Undermine.001')).toBe('Solapamento.001');
    // players, events and places without a Portuguese name stay as they are
    expect(Lpos('Wroclaw (1979) · Gliksman-Popovic')).toBe('Wroclaw (1979) · Gliksman-Popovic');
    expect(Lpos('Anish Giri – Hikaru Nakamura, Tata Steel, 2011')).toBe('Anish Giri – Hikaru Nakamura, Tata Steel, 2011');
  });
});

describe('opening names in Portuguese (locales/openings/pt.json)', () => {
  const table = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'openings', 'pt.json'), 'utf8')) as Record<string, string>;
  const names = fs
    .readFileSync(path.join(ROOT, 'src', 'data', 'openings.tsv'), 'utf8')
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split('\t')[1])
    .filter(Boolean);
  const pieces = new Set(names.flatMap((n) => n.split(/: |, /)));

  afterEach(async () => {
    await loadLanguage('en');
  });

  it('every key is a piece of a name in openings.tsv', () => {
    expect(Object.keys(table).filter((k) => !pieces.has(k))).toEqual([]);
  });

  it('no English word is left in the Portuguese', () => {
    const EN = /\b(Variation|Defense|Gambit|Attack|Opening|Game|System|Line|Accepted|Declined|Deferred|Knights?|Pawns?|Queen|King|Exchange|Advance|Classical|Modern|Closed|Main|with|and|the)\b/;
    expect(Object.entries(table).filter(([, v]) => EN.test(v))).toEqual([]);
  });

  it('Lo() translates in Portuguese only, piece by piece, puzzle spellings too', async () => {
    await loadLanguage('pt');
    expect(Lo('Sicilian Defense: Najdorf Variation')).toBe('Defesa Siciliana: Variante Najdorf');
    expect(Lo("Queen's Gambit Declined: Semi-Slav, Main Line")).toBe('Gambito da Dama Recusado: Semi-Eslava, Linha Principal');
    expect(Lo('French Defense: Winawer Variation, Poisoned Pawn Variation')).toBe('Defesa Francesa: Variante Winawer, Variante do Peão Envenenado');
    expect(Lo('Kings Pawn Game')).toBe('Abertura do Peão do Rei');
    expect(Lo('Unknown Opening Name')).toBe('Unknown Opening Name');
    // every name of the book comes out without its English head words
    const left = names.map((n) => openingPt(n)!).filter((n) => /\b(Variation|Defense|Gambit|Opening)\b/.test(n));
    expect(left).toEqual([]);
    await loadLanguage('fr');
    expect(Lo('Sicilian Defense')).toBe('Sicilian Defense');
  });
});

describe('folders Ruru makes in its databases folder', () => {
  afterEach(async () => {
    await loadLanguage('en');
  });

  it('are named in Portuguese there; elsewhere, and in other languages, folders with an English name keep it', async () => {
    const db = 'C:/Users/u/Documents/Ruru';
    setLocaleDict('pt', JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'pt.json'), 'utf8')) as Record<string, string>);
    await loadLanguage('pt');
    expect(['Τακτική', 'engines', '_downloads', 'Chess'].map((n) => folderLabel(n, `${db}/`, db.toLowerCase()))).toEqual(['Táticas', 'Motores', 'Downloads', 'Chess']);
    expect(folderLabel('engines', 'C:/Users/u/Desktop', db)).toBe('engines');
    // Windows paths, with a trailing backslash
    expect(folderLabel('engines', 'C:\\Ruru\\', 'C:\\Ruru')).toBe('Motores');
    expect(folderLabel('Τακτική', db, undefined)).toBe('Τακτική');
    await loadLanguage('en');
    expect(folderLabel('engines', db, db)).toBe('engines');
    // the one named by the language of the first start, in every language
    for (const name of ['Τακτική', 'Tactics']) expect(folderLabel(name, db, db)).toBe('Tactics');
    await loadLanguage('el');
    for (const name of ['Τακτική', 'Tactics']) expect(folderLabel(name, db, db)).toBe('Τακτική');
  });
});
