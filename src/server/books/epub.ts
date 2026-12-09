/**
 * Βιβλία EPUB (ψηφιακά ebooks) για το «Βιβλίο σε βάση»: οι ίδιες παράγραφοι με το `readPdfBook` (`pdf.ts`), για τον ίδιο
 * αναλυτή (`core/bookparse.ts`, `pieces.ts`), χωρίς OCR: το κείμενο του EPUB είναι ήδη σωστό.
 *
 * - ZIP: διαβάζεται στη μνήμη (κανένα αρχείο δεν γράφεται στον δίσκο, άρα δεν υπάρχει zip-slip), με όρια στο μέγεθος μετά
 *   την αποσυμπίεση (zip-bomb). Ονόματα με «..», απόλυτες διαδρομές ή «\» αγνοούνται.
 * - `META-INF/container.xml` → `.opf`: τίτλος, συγγραφέας, έτος, και το spine για τη σειρά ανάγνωσης.
 * - DRM: κρυπτογραφημένο περιεχόμενο (όχι μόνο γραμματοσειρές) δίνει καθαρό μήνυμα· η «απόκρυψη» γραμματοσειρών (IDPF /
 *   Adobe), που έχουν και πολλά βιβλία χωρίς DRM, περνά, γιατί τις γραμματοσειρές δεν τις διαβάζουμε.
 * - XHTML + CSS: η κύρια γραμμή από τα έντονα (`<b>`, `<strong>`, κλάσεις και `style` με `font-weight` bold / 600–900),
 *   επικεφαλίδες (`<h1>`–`<h6>` ή μεγάλα γράμματα), λεζάντες, κεντραρισμένες γραμμές, σελίδες του έντυπου (όπου υπάρχουν).
 * - Κομμάτια: Unicode (♘), γραμματοσειρές figurine, και μικρές εικόνες μέσα στο κείμενο πριν από τετράγωνο: με `alt` που
 *   λέει το κομμάτι γίνονται το γράμμα του, αλλιώς ένας χαρακτήρας ανά εικόνα (`DIGITAL_FIG_BASE`) που ο αναλυτής μαθαίνει
 *   από τις κινήσεις.
 * - Διαγράμματα: οι μεγάλες εικόνες περνούν από την αναγνώριση σκακιέρας των PDF (`vision.ts`, `pieces.ts`, `diagramnet.ts`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DIGITAL_FIG_BASE, joinMoveRuns, type BookDiagram } from '../../core/bookparse.ts';
import { turnOf } from './diagrams.ts';
import { findDiagramNet, readDiagrams } from './diagramnet.ts';
import { decodeImage, imageSize } from './imgdecode.ts';
import { cropGray, dropStrayLabels, type Paragraph, type PdfBook, type ReadOptions, type Run } from './pdf.ts';
import { placements, readBoards, type BookBoards } from './pieces.ts';
import { boardCells, findBoards, resize, type BoardBox, type Cell, type Gray } from './vision.ts';

export type EpubBook = PdfBook & { year?: number };

// ---------------------------------------------------------------------------
// ZIP

/** Όρια ασφαλείας: πλήθος αρχείων, μέγεθος ενός αρχείου και όλων μαζί μετά την αποσυμπίεση. */
export const ZIP_LIMITS = { entries: 20_000, entry: 100 * 1024 * 1024, total: 1024 * 1024 * 1024 };

export const DRM_MSG = 'Το EPUB είναι κλειδωμένο με DRM (προστασία αντιγραφής του καταστήματος) και δεν μπορεί να διαβαστεί. Χρειάζεται αντίγραφο χωρίς DRM.';
const BOMB_MSG = 'Το EPUB είναι πολύ μεγάλο όταν αποσυμπιεστεί (όριο ασφαλείας): δεν διαβάστηκε.';

interface ZipEntry {
  method: number;
  flags: number;
  csize: number;
  size: number;
  offset: number;
}

/** Ένα όνομα του ZIP είναι ασφαλές: σχετική διαδρομή χωρίς «..», «\» ή γράμμα δίσκου. */
export function safeZipName(name: string): boolean {
  return !!name && !name.includes('\\') && !name.startsWith('/') && !/^[a-z]:/i.test(name) && !name.split('/').includes('..') && !name.includes('\0');
}

/** Αρχείο ZIP στη μνήμη: ο κατάλογος από το τέλος του αρχείου, τα περιεχόμενα μόνο όταν ζητηθούν. */
export class Zip {
  readonly entries = new Map<string, ZipEntry>();
  private used = 0;
  private readonly buf: Buffer;

  constructor(buf: Buffer) {
    this.buf = buf;
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]), buf.length - 22);
    if (eocd < 0 || buf.length - eocd > 22 + 0xffff) throw new Error('Το αρχείο δεν είναι EPUB (δεν είναι αρχείο ZIP).');
    const count = buf.readUInt16LE(eocd + 10);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('Το EPUB χρησιμοποιεί μορφή ZIP64, που δεν υποστηρίζεται.');
    if (count > ZIP_LIMITS.entries) throw new Error('Το EPUB έχει υπερβολικά πολλά αρχεία (όριο ασφαλείας).');
    let total = 0;
    for (let i = 0, p = cdOffset; i < count; i++) {
      if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Το EPUB είναι χαλασμένο (κατάλογος του ZIP).');
      const nameLen = buf.readUInt16LE(p + 28);
      const flags = buf.readUInt16LE(p + 8);
      const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen);
      const e: ZipEntry = { flags, method: buf.readUInt16LE(p + 10), csize: buf.readUInt32LE(p + 20), size: buf.readUInt32LE(p + 24), offset: buf.readUInt32LE(p + 42) };
      p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
      total += e.size;
      if (safeZipName(name) && !name.endsWith('/')) this.entries.set(name, e);
    }
    if (total > ZIP_LIMITS.total) throw new Error(BOMB_MSG);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** Τα περιεχόμενα ενός αρχείου (null αν δεν υπάρχει)· κρυπτογραφημένο ZIP: DRM. */
  read(name: string): Buffer | null {
    const e = this.entries.get(name);
    if (!e) return null;
    if (e.flags & 1) throw new Error(DRM_MSG);
    const b = this.buf;
    if (e.offset + 30 > b.length || b.readUInt32LE(e.offset) !== 0x04034b50) throw new Error('Το EPUB είναι χαλασμένο (αρχείο του ZIP).');
    const start = e.offset + 30 + b.readUInt16LE(e.offset + 26) + b.readUInt16LE(e.offset + 28);
    const data = b.subarray(start, start + e.csize);
    const room = Math.min(ZIP_LIMITS.entry, ZIP_LIMITS.total - this.used);
    let out: Buffer;
    if (e.method === 0) out = Buffer.from(data);
    else if (e.method === 8) {
      try {
        out = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, room) });
      } catch (err) {
        if (err instanceof RangeError || (err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new Error(BOMB_MSG);
        throw new Error('Το EPUB είναι χαλασμένο (αποσυμπίεση).');
      }
    } else throw new Error('Το EPUB χρησιμοποιεί συμπίεση ZIP που δεν υποστηρίζεται.');
    if (out.length > room) throw new Error(BOMB_MSG);
    this.used += out.length;
    return out;
  }

  text(name: string): string | null {
    const b = this.read(name);
    return b ? decodeText(b) : null;
  }
}

/** Κείμενο XML/XHTML: UTF-8 (ή UTF-16 με BOM, ή η κωδικοποίηση της δήλωσης XML). */
function decodeText(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  const enc = /^<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(b.subarray(0, 200).toString('latin1'))?.[1];
  try {
    if (enc && !/^utf-?8$/i.test(enc)) return new TextDecoder(enc).decode(b);
  } catch {
    /* άγνωστη κωδικοποίηση: UTF-8 */
  }
  return new TextDecoder('utf-8').decode(b).replace(/^\uFEFF/, '');
}

// ---------------------------------------------------------------------------
// XML / XHTML

const LATIN1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', lsaquo: '‹', rsaquo: '›',
  bull: '•', dagger: '†', Dagger: '‡', permil: '‰', prime: '′', Prime: '″', oline: '‾', euro: '€', trade: '™', minus: '−', infin: '∞',
  asymp: '≈', ne: '≠', equiv: '≡', le: '≤', ge: '≥', larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔', rArr: '⇒', lArr: '⇐', hArr: '⇔',
  ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', hairsp: '\u200A', zwnj: '', zwj: '', lrm: '', rlm: '', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š',
  Yuml: 'Ÿ', fnof: 'ƒ', circ: 'ˆ', tilde: '˜', check: '✓', cross: '✗', square: '□', loz: '◊', spades: '♠', clubs: '♣', hearts: '♥', diams: '♦',
};
LATIN1.split(' ').forEach((n, i) => (ENTITIES[n] ??= String.fromCharCode(160 + i)));

/** Αποκωδικοποίηση entities: αριθμητικά (`&#9816;`, `&#x2658;`) και τα συνηθισμένα ονομαστικά (`&nbsp;`, `&ndash;`…). */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

type Tok = { t: 'open'; name: string; attrs: Record<string, string>; self: boolean } | { t: 'close'; name: string } | { t: 'text'; text: string };

const TAG_RE = /<([a-zA-Z][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/y;
const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/** Ανεκτικός tokenizer για XML/XHTML: ετικέτες (ονόματα σε πεζά), ιδιότητες και κείμενο (με τα entities λυμένα). */
export function* tokens(s: string): Generator<Tok> {
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const end = lt < 0 ? s.length : lt;
    if (end > i) yield { t: 'text', text: decodeEntities(s.slice(i, end)) };
    if (lt < 0) return;
    i = lt;
    if (s.startsWith('<!--', i)) {
      const e = s.indexOf('-->', i + 4);
      i = e < 0 ? s.length : e + 3;
    } else if (s.startsWith('<![CDATA[', i)) {
      const e = s.indexOf(']]>', i + 9);
      yield { t: 'text', text: s.slice(i + 9, e < 0 ? s.length : e) };
      i = e < 0 ? s.length : e + 3;
    } else if (s[i + 1] === '!' || s[i + 1] === '?') {
      const e = s.indexOf('>', i);
      i = e < 0 ? s.length : e + 1;
    } else if (s[i + 1] === '/') {
      const e = s.indexOf('>', i);
      yield { t: 'close', name: s.slice(i + 2, e < 0 ? s.length : e).trim().toLowerCase() };
      i = e < 0 ? s.length : e + 1;
    } else {
      TAG_RE.lastIndex = i;
      const m = TAG_RE.exec(s);
      if (!m) {
        // «<» που δεν αρχίζει ετικέτα: κείμενο
        yield { t: 'text', text: '<' };
        i++;
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const a of m[2].matchAll(ATTR_RE)) attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
      yield { t: 'open', name: m[1].toLowerCase(), attrs, self: m[3] === '/' };
      i = TAG_RE.lastIndex;
    }
  }
}

/** Το όνομα χωρίς πρόθεμα namespace («dc:title» → «title», «opf:item» → «item»). */
const local = (name: string) => name.slice(name.lastIndexOf(':') + 1);

/** Διαδρομή μέσα στο ZIP από `href` σχετικό με ένα αρχείο· έξω από τη ρίζα: null. */
export function resolveHref(base: string, href: string): string | null {
  let h = href.split('#')[0].split('?')[0];
  if (!h || /^[a-z][\w+.-]*:/i.test(h)) return null;
  try {
    h = decodeURIComponent(h);
  } catch {
    /* «%» χωρίς κωδικό: όπως είναι */
  }
  const parts = (h.startsWith('/') ? h.slice(1) : path.posix.join(path.posix.dirname(base), h)).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') {
      if (!out.length) return null;
      out.pop();
    } else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

// ---------------------------------------------------------------------------
// Πακέτο: container.xml, OPF, DRM

export interface Package {
  opf: string;
  title: string;
  author: string;
  year?: number;
  spine: string[];
  /** href → media-type */
  types: Map<string, string>;
  /** `unique-identifier` του OPF (για IDPF/Adobe font de-obfuscation) */
  uniqueId?: string;
  /** όλα τα `dc:identifier` (για fallback UUID στο Adobe font de-obfuscation) */
  identifiers?: string[];
}

export function readPackage(zip: Zip): Package {
  if (!zip.has('META-INF/container.xml')) throw new Error('Το αρχείο δεν είναι έγκυρο EPUB (λείπει το META-INF/container.xml).');
  let opf = '';
  for (const t of tokens(zip.text('META-INF/container.xml') ?? ''))
    if (t.t === 'open' && local(t.name) === 'rootfile' && t.attrs['full-path'] && (!opf || /oebps-package/.test(t.attrs['media-type'] ?? ''))) {
      opf = resolveHref('', t.attrs['full-path']) ?? '';
      if (/oebps-package/.test(t.attrs['media-type'] ?? '')) break;
    }
  const xml = opf ? zip.text(opf) : null;
  if (!xml) throw new Error('Το αρχείο δεν είναι έγκυρο EPUB (λείπει το πακέτο .opf).');
  const pkg: Package = { opf, title: '', author: '', spine: [], types: new Map() };
  const items = new Map<string, { href: string; type: string }>();
  const authors: Array<{ name: string; aut: boolean }> = [];
  const identifiers: Array<{ id?: string; value: string }> = [];
  let uniqueIdAttr = '';
  let field: { name: string; attrs: Record<string, string>; text: string } | null = null;
  let date = '';
  for (const t of tokens(xml)) {
    if (t.t === 'open') {
      const n = local(t.name);
      if (n === 'package' && t.attrs['unique-identifier']) uniqueIdAttr = t.attrs['unique-identifier'];
      else if (t.name.includes(':') && ['title', 'creator', 'date', 'identifier'].includes(n) && !t.self) field = { name: n, attrs: t.attrs, text: '' };
      else if (n === 'item') {
        const href = resolveHref(opf, t.attrs.href ?? '');
        if (href && t.attrs.id) items.set(t.attrs.id, { href, type: t.attrs['media-type'] ?? '' });
        if (href) pkg.types.set(href, t.attrs['media-type'] ?? '');
      } else if (n === 'itemref' && t.attrs.linear !== 'no') {
        const it = items.get(t.attrs.idref ?? '');
        if (it) pkg.spine.push(it.href);
      }
    } else if (t.t === 'text' && field) field.text += t.text;
    else if (t.t === 'close' && field && local(t.name) === field.name) {
      const v = field.text.replace(/\s+/g, ' ').trim();
      if (field.name === 'title') pkg.title ||= v;
      else if (field.name === 'creator' && v) authors.push({ name: v, aut: /aut/.test(field.attrs['opf:role'] ?? field.attrs.role ?? 'aut') });
      else if (field.name === 'date') date ||= v;
      else if (field.name === 'identifier' && v) identifiers.push({ id: field.attrs.id, value: v });
      field = null;
    }
  }
  if (identifiers.length) {
    pkg.identifiers = identifiers.map((x) => x.value);
    pkg.uniqueId = (uniqueIdAttr ? identifiers.find((x) => x.id === uniqueIdAttr)?.value : undefined) ?? identifiers[0].value;
  }
  // (spine με idref πριν από το manifest, ή χωρίς spine: τα XHTML του manifest με τη σειρά τους)
  if (!pkg.spine.length) {
    for (const t of tokens(xml)) if (t.t === 'open' && local(t.name) === 'itemref') pkg.spine.push(items.get(t.attrs.idref ?? '')?.href ?? '');
    pkg.spine = pkg.spine.filter(Boolean);
  }
  if (!pkg.spine.length) pkg.spine = [...items.values()].filter((it) => /x?html/.test(it.type)).map((it) => it.href);
  pkg.spine = pkg.spine.filter((h) => /x?html|xml/i.test(pkg.types.get(h) ?? 'xhtml') || /\.x?html?$/i.test(h));
  pkg.author = (authors.find((a) => a.aut) ?? authors[0])?.name ?? '';
  const y = /\b(1[5-9]\d\d|20\d\d)\b/.exec(date)?.[1];
  if (y) pkg.year = Number(y);
  return pkg;
}

const FONT_RE = /\.(?:ttf|otf|woff2?|eot|pfb|pfm|afm)$/i;

/**
 * DRM: το `encryption.xml` κρυπτογραφεί κάτι που δεν είναι γραμματοσειρά (κείμενο, εικόνες, CSS), ή υπάρχει το `sinf.xml`
 * της Apple. Γραμματοσειρές μόνο (απόκρυψη IDPF ή Adobe): δεν είναι DRM, γιατί δεν τις χρειαζόμαστε.
 */
export function drmOf(zip: Zip, types: Map<string, string> = new Map()): boolean {
  if (zip.has('META-INF/sinf.xml')) return true;
  const xml = zip.has('META-INF/encryption.xml') ? zip.text('META-INF/encryption.xml') : null;
  if (!xml) return false;
  for (const t of tokens(xml)) {
    if (t.t !== 'open' || local(t.name) !== 'cipherreference') continue;
    const target = resolveHref('', t.attrs.uri ?? '') ?? t.attrs.uri ?? '';
    if (!FONT_RE.test(target) && !/font/i.test(types.get(target) ?? '')) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// CSS (απλός: κανόνες με ετικέτα / κλάση / id· από τους σύνθετους επιλογείς μετρά μόνο το τελευταίο κομμάτι)

export interface Decl {
  bold?: boolean;
  /** μέγεθος σε σχέση με το γονικό (1 = ίδιο) */
  size?: number;
  align?: string;
  /** αριστερό περιθώριο + padding, σε em */
  left?: number;
  family?: string;
  hidden?: boolean;
}

/** Ένα κομμάτι επιλογέα: ετικέτα, id, κλάσεις («p.center», «#x», «.chapter»). */
interface Compound {
  tag?: string;
  id?: string;
  classes: string[];
}

interface Rule extends Compound {
  /** οι πρόγονοι του επιλογέα («.chapter» στο «.chapter p.center»): πρέπει να υπάρχουν πάνω από το στοιχείο */
  anc: Compound[];
  spec: number;
  order: number;
  decl: Decl;
}

/** Κομμάτι επιλογέα, χωρίς [ιδιότητες] και :ψευδο-κλάσεις· «*» ή άδειο: null. */
function compound(s: string): Compound | null {
  const c = s.replace(/\[[^\]]*\]|:{1,2}[\w-]+(?:\([^)]*\))?/g, '');
  const tag = /^[a-z][\w-]*/i.exec(c)?.[0].toLowerCase();
  const id = /#([\w-]+)/.exec(c)?.[1];
  const classes = [...c.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  return tag || id || classes.length ? { tag, id, classes } : null;
}

const fits = (c: Compound, tag: string, id: string | undefined, classes: string[]) => (!c.tag || c.tag === tag) && (!c.id || c.id === id) && c.classes.every((k) => classes.includes(k));
const specOf = (c: Compound) => (c.id ? 100 : 0) + c.classes.length * 10 + (c.tag ? 1 : 0);

const SIZES: Record<string, number> = { 'xx-small': 0.6, 'x-small': 0.75, small: 0.89, medium: 1, large: 1.2, 'x-large': 1.5, 'xx-large': 2, smaller: 0.83, larger: 1.2 };

function length(v: string): number | undefined {
  const m = /^(-?[\d.]+)(em|rem|px|pt|%)?$/.exec(v.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === 'px' ? n / 16 : m[2] === 'pt' ? n / 12 : m[2] === '%' ? undefined : n;
}

/** Οι δηλώσεις ενός κανόνα ή ενός `style="…"` που μας ενδιαφέρουν. */
export function parseDecl(s: string): Decl {
  const d: Decl = {};
  let margin = 0;
  let padding = 0;
  for (const part of s.split(';')) {
    const c = part.indexOf(':');
    if (c < 0) continue;
    const k = part.slice(0, c).trim().toLowerCase();
    const v = part.slice(c + 1).replace(/!important/i, '').trim().toLowerCase();
    if (k === 'font-weight') d.bold = v === 'bold' || v === 'bolder' || (/^\d+$/.test(v) && Number(v) >= 600);
    else if (k === 'font') {
      if (/\b(?:bold|bolder|[6-9]00)\b/.test(v)) d.bold = true;
    } else if (k === 'font-size') {
      const pct = /^([\d.]+)%$/.exec(v);
      d.size = SIZES[v] ?? (pct ? Number(pct[1]) / 100 : /(?:px|pt)$/.test(v) ? length(v) : (length(v) ?? 1));
    } else if (k === 'text-align') d.align = v;
    else if (k === 'font-family') d.family = v;
    else if (k === 'display' && v === 'none') d.hidden = true;
    else if (k === 'margin-left' || k === 'padding-left') {
      const n = length(v) ?? 0;
      if (k === 'margin-left') margin = n;
      else padding = n;
    } else if (k === 'margin' || k === 'padding') {
      const vs = v.split(/\s+/);
      const n = length(vs[vs.length === 4 ? 3 : vs.length > 1 ? 1 : 0] ?? '') ?? 0;
      if (k === 'margin') margin = n;
      else padding = n;
    }
  }
  if (margin || padding) d.left = margin + padding;
  return d;
}

export function parseCss(css: string, order0 = 0): Rule[] {
  const rules: Rule[] = [];
  const s = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let i = 0;
  let order = order0;
  const block = (from: number): number => {
    // το τέλος του block που αρχίζει στο «{» της θέσης `from`
    let depth = 0;
    for (let j = from; j < s.length; j++) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return j;
    }
    return s.length;
  };
  while (i < s.length) {
    const open = s.indexOf('{', i);
    if (open < 0) break;
    const sel = s.slice(i, open).trim();
    const close = block(open);
    if (sel.startsWith('@')) {
      // @media: οι κανόνες του μετρούν (οι αναγνώστες είναι οθόνες)· @font-face, @page κ.λπ. όχι
      if (/^@media\b/i.test(sel)) rules.push(...parseCss(s.slice(open + 1, close), order + 1000));
    } else {
      const decl = parseDecl(s.slice(open + 1, close));
      if (Object.keys(decl).length)
        for (const one of sel.split(',')) {
          // χωρίς ::before / ::after (κείμενο που δεν υπάρχει στο βιβλίο)
          if (/::?(?:before|after)\b/i.test(one)) continue;
          // το στοιχείο είναι το τελευταίο κομμάτι· τα προηγούμενα είναι πρόγονοι (και τα «+», «~» που δεν είναι:
          // ο κανόνας τότε απλώς δεν ταιριάζει, κάτι που για τα έντονα και τα μεγέθη δεν πειράζει)
          const parts = one.trim().split(/\s*[\s>+~]\s*/);
          const last = parts.pop() ?? '';
          const c = last === '*' ? { classes: [] } : compound(last);
          if (!c) continue;
          const anc = parts.map(compound).filter((x): x is Compound => x !== null);
          rules.push({ ...c, anc, spec: specOf(c) + anc.reduce((n, a) => n + specOf(a), 0), order: order++, decl });
        }
    }
    i = close + 1;
  }
  return rules;
}

/** Οι κανόνες που ταιριάζουν σε ένα στοιχείο (με τους προγόνους του στο `stack`), με τη σειρά που εφαρμόζονται. */
function matching(rules: Rule[], tag: string, id: string | undefined, classes: string[], stack: Compound[]): Decl[] {
  return rules
    .filter((r) => fits(r, tag, id, classes) && r.anc.every((a) => stack.some((f) => fits(a, f.tag ?? '', f.id, f.classes))))
    .sort((a, b) => a.spec - b.spec || a.order - b.order)
    .map((r) => r.decl);
}

// ---------------------------------------------------------------------------
// XHTML σε παραγράφους

const BLOCK = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th', 'dt', 'dd', 'blockquote', 'figcaption', 'figure', 'caption', 'section', 'article', 'aside', 'header', 'footer', 'table', 'tr', 'ul', 'ol', 'dl', 'pre', 'body', 'nav', 'hr', 'center', 'address', 'main']);
const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'input', 'col', 'area', 'base', 'wbr', 'source', 'image']);
const TAG_DECL: Record<string, Decl> = {
  b: { bold: true }, strong: { bold: true }, th: { bold: true },
  h1: { bold: true, size: 2 }, h2: { bold: true, size: 1.5 }, h3: { bold: true, size: 1.17 }, h4: { bold: true }, h5: { bold: true, size: 0.83 }, h6: { bold: true, size: 0.67 },
  big: { size: 1.2 }, small: { size: 0.83 }, center: { align: 'center' }, blockquote: { left: 2.5 }, ul: { left: 2.5 }, ol: { left: 2.5 }, dd: { left: 2.5 },
};

interface Style {
  bold: boolean;
  size: number;
  align: string;
  left: number;
  family: string;
  hidden: boolean;
}

interface Frame {
  tag: string;
  style: Style;
  classes: string[];
  id?: string;
}

/** Εικόνα μέσα σε παράγραφο: θέση της στο κείμενο (χαρακτήρας U+FFFC) και το αρχείο της. */
interface ImgRef {
  src: string;
  alt: string;
}

const OBJ = '\uFFFC';
/** κίνηση ή τετράγωνο σε κείμενο (για το αν μια παράγραφος έχει κινήσεις) */
const MOVES_RE = /(?:^|[\s(.…])(?:[KQRBN♔-♟\uF100-\uF1FF]?[a-h]?[1-8]?x?[a-h][1-8]|O-O)(?![a-z\d])/;
/** μετά από σύμβολο-εικόνα: τετράγωνο ή αιχμαλωσία («f3», «xd5», «bd7», «1f3») */
const AFTER_FIG_RE = /^ ?(?=[a-h]?[1-8]?x?[a-h][1-8])/;
const PIECE_WORD: Record<string, string> = { king: 'K', queen: 'Q', rook: 'R', bishop: 'B', knight: 'N', pawn: '', βασιλιάς: 'K', βασίλισσα: 'Q', πύργος: 'R', αξιωματικός: 'B', ίππος: 'N', πιόνι: '' };
const FIGURINE_FONT_RE = /figurine/i;
/** σύμβολα γραμματοσειράς figurine που δεν είναι γράμματα: ιδιωτικής χρήσης ή σύμβολα του Latin-1 (όχι γράμματα, όχι «±») */
const FONT_FIG_RE = /[\p{Co}\xA1-\xAF\xB2-\xBF\xD7\xF7]/gu;
/** χαρακτήρες χωρίς πλάτος και soft hyphen */
const INVISIBLE_RE = /[\xAD\u200B-\u200D\u2060\uFEFF]/g;

/** Το κομμάτι που λέει το `alt` μιας εικόνας-συμβόλου («N», «♘», «knight», «white knight»), αλλιώς null. */
export function altPiece(alt: string): string | null {
  const a = alt.trim();
  if (/^[KQRBN]$/.test(a) || /^[♔-♟]$/.test(a)) return a;
  const w = /^(?:white |black |λευκός |μαύρος |λευκή |μαύρη |λευκό |μαύρο )?(\p{L}+)$/iu.exec(a)?.[1]?.toLowerCase();
  return w !== undefined && w in PIECE_WORD ? PIECE_WORD[w] : null;
}

/** Μια παράγραφος όπως μαζεύεται: κομμάτια κειμένου (με «\n» για τις αλλαγές γραμμής) και οι εικόνες της. */
interface Acc {
  runs: Run[];
  imgs: ImgRef[];
  block: Frame;
  caption: boolean;
  heading: boolean;
  // Count visibly enlarged text, including sizes applied only to nested spans.
  largeChars: number;
  chars: number;
}

/** Ό,τι χρειάζεται η μετατροπή ενός βιβλίου (κοινό σε όλα τα XHTML του). */
interface Ctx {
  zip: Zip;
  german: boolean;
  css: Map<string, Rule[]>;
  /** σύμβολο-εικόνα (hash των bytes) ή σύμβολο γραμματοσειράς figurine (γραμματοσειρά + χαρακτήρας) → χαρακτήρας U+F100… */
  figs: Map<string, string>;
  /** οι διαστάσεις των εικόνων (χωρίς αποκωδικοποίηση) */
  sizes: Map<string, { w: number; h: number } | null>;
  out: Paragraph[];
  /** οι μεγάλες εικόνες (υποψήφια διαγράμματα), με τη θέση της παραγράφου τους στο `out` */
  pics: Array<{ src: string; at: number }>;
  page: number;
  /** οι σελίδες του έντυπου από σημάδια στο κείμενο· αλλιώς ψευδο-σελίδες ανά ~3.000 χαρακτήρες */
  marks: boolean;
  chars: number;
  /** παράγραφοι στο κέντρο με κινήσεις (βιβλία που βάζουν την κύρια γραμμή στο κέντρο) */
  centeredMoves: number;
}

/** Μεγάλη εικόνα (υποψήφιο διάγραμμα), όχι σύμβολο μέσα στο κείμενο: ≥ 80 pixel σε κάθε πλευρά. */
function bigImage(ctx: Ctx, src: string): boolean {
  if (!ctx.sizes.has(src)) {
    const b = ctx.zip.read(src);
    ctx.sizes.set(src, b ? imageSize(b) : null);
  }
  const s = ctx.sizes.get(src);
  return !!s && s.w >= 80 && s.h >= 80;
}

/** Ο χαρακτήρας ενός συμβόλου-εικόνας χωρίς `alt` κομματιού: ένας ανά διαφορετική εικόνα (ως 256). */
function figChar(ctx: Ctx, key: string): string | null {
  let c = ctx.figs.get(key);
  if (!c) {
    if (ctx.figs.size >= 256) return null;
    c = String.fromCharCode(DIGITAL_FIG_BASE + ctx.figs.size);
    ctx.figs.set(key, c);
  }
  return c;
}

function imageKey(ctx: Ctx, src: string): string {
  const b = ctx.zip.read(src);
  return b ? crypto.createHash('sha1').update(b).digest('hex') : src;
}

/** Από την παράγραφο που μαζεύτηκε: παράγραφοι του βιβλίου (και των μεγάλων εικόνων ξεχωριστά). */
function flush(ctx: Ctx, acc: Acc | null): void {
  if (!acc) return;
  // πρώτα οι εικόνες μέσα στο κείμενο: σύμβολο κομματιού πριν από τετράγωνο, αλλιώς το `alt` (σύντομο κείμενο) ή τίποτα
  const all = acc.runs.map((r) => r.text).join('');
  let k = 0;
  let pos = 0;
  // κομμάτια κειμένου, και ανάμεσά τους οι μεγάλες εικόνες (το αρχείο τους)
  let cur: Run[] = [];
  const parts: Array<Run[] | string> = [cur];
  for (const r of acc.runs) {
    let text = '';
    for (const ch of r.text) {
      pos += ch.length;
      if (ch !== OBJ) {
        text += ch;
        continue;
      }
      const img = acc.imgs[k++];
      if (bigImage(ctx, img.src)) {
        // διάγραμμα (ή άλλη μεγάλη εικόνα) μέσα στην παράγραφο: τη χωρίζει
        cur.push({ text, main: r.main });
        text = '';
        parts.push(img.src, (cur = []));
        continue;
      }
      const after = all.slice(pos).replaceAll(OBJ, '');
      if (AFTER_FIG_RE.test(after) || /=\s?$/.test(text)) {
        const c = altPiece(img.alt) ?? figChar(ctx, imageKey(ctx, img.src));
        // («2 ♘ f3»: το κενό ανάμεσα στο σύμβολο και το τετράγωνο φεύγει, βλ. JOIN)
        if (c !== null) text += c + JOIN;
      } else {
        const alt = img.alt.trim();
        if (alt && alt.length <= 12 && !/\.(?:jpe?g|png|gif|svg)$|^images?$/i.test(alt)) text += alt;
      }
    }
    cur.push({ text, main: r.main });
  }
  for (const p of parts) {
    if (typeof p === 'string') {
      ctx.pics.push({ src: p, at: ctx.out.length });
      ctx.out.push({ page: ctx.page, indent: 0, heading: false, caption: false, runs: [], text: '', diagram: emptyDiagram() });
    } else emit(ctx, acc, p);
  }
  newPage(ctx);
}

/** μετά από σύμβολο κομματιού: το κενό που ακολουθεί φεύγει («2 ♘ f3» → «2 ♘f3») */
const JOIN = String.fromCharCode(2);
/** κομμάτι κειμένου που είναι μόνο ένα σύμβολο κομματιού */
const FIG_ONLY_RE = /^\s*[KQRBN♔-♟\p{Co}]\x02?\s*$/u;

function emptyDiagram(): BookDiagram {
  return { placement: '8/8/8/8/8/8/8/8', turn: null, label: null, caption: '' };
}

/** Localized algebraic notation, only in documents explicitly marked German. */
export function germanPieceLetters(text: string): string {
  const pieces: Record<string, string> = { K: 'K', D: 'Q', T: 'R', L: 'B', S: 'N' };
  return text
    .replace(/(^|[^\p{L}\d_])([KDTLS])(?=[a-h]?[1-8]?[-x×:–—−]?[a-h][1-8](?![\p{L}\d]))/gu, (_m, pre: string, p: string) => pre + pieces[p])
    .replace(/([a-h][18]=?)([DTLS])(?=[+#?!]*(?:$|[^\p{L}\d]))/gu, (_m, square: string, p: string) => square + pieces[p]);
}

/** Μια παράγραφος κειμένου: σύμπτυξη των κενών, αλλαγές γραμμής (`lineStarts`), επικεφαλίδα, λεζάντα, κέντρο. */
function emit(ctx: Ctx, acc: Acc, runs0: Run[]): void {
  runs0 = joinMoveRuns(runs0);
  if (ctx.german) for (const r of runs0) r.text = germanPieceLetters(r.text);
  // σύμβολο κομματιού (εικόνα) έξω από τα έντονα της κίνησης («<b>9 ...</b><img/> <b>f6</b>»): παίρνει τα έντονά της
  for (let i = 0; i + 1 < runs0.length; i++)
    if (!runs0[i].main && FIG_ONLY_RE.test(runs0[i].text) && runs0.slice(i + 1).find((r) => r.text.trim())?.main) runs0[i] = { ...runs0[i], main: true };
  const runs: Run[] = [];
  let text = '';
  let join = false;
  for (const r of runs0) {
    let t = r.text.replace(/[ \t\r\f\u00A0]+/g, ' ').replace(/ ?\n ?/g, '\n');
    if (join && t) {
      t = t.replace(/^ /, '');
      join = false;
    }
    if (t.endsWith(JOIN)) join = true;
    t = t.split(JOIN + ' ').join('').split(JOIN).join('');
    if (!text) t = t.replace(/^[ \n]+/, '');
    if (/[ \n]$/.test(text)) t = t.replace(/^ /, '');
    if (!t) continue;
    text += t;
    const last = runs[runs.length - 1];
    // (κενό ανάμεσα σε δύο έντονα: μένει στο ίδιο κομμάτι)
    if (last && (last.main === r.main || !t.trim())) last.text += t;
    else runs.push({ text: t, main: r.main });
  }
  // το τέλος: χωρίς κενά και αλλαγές γραμμής
  while (runs.length) {
    const last = runs[runs.length - 1];
    last.text = last.text.replace(/[ \n]+$/, '');
    if (last.text) break;
    runs.pop();
  }
  if (!runs.length) return;
  // οι αλλαγές γραμμής (`<br>`) γίνονται κενά, με τη θέση της αρχής κάθε γραμμής
  const lineStarts: number[] = [];
  let n = 0;
  for (const r of runs) {
    let t = '';
    for (const ch of r.text) {
      if (ch === '\n') {
        if (!/ $/.test(t)) t += ' ';
        lineStarts.push(n + t.length);
      } else t += ch;
    }
    r.text = t.replace(/ {2,}/g, ' ');
    n += r.text.length;
  }
  const full = runs.map((r) => r.text).join('');
  const st = acc.block.style;
  const moves = MOVES_RE.test(full);
  const heading = acc.heading || ((st.size >= 1.1 || (acc.chars > 0 && acc.largeChars / acc.chars >= 0.8)) && full.length <= 150 && !moves);
  const p: Paragraph = { page: ctx.page, indent: Math.round(st.left * 10), heading, caption: acc.caption && !moves, runs, text: full };
  if (st.align === 'center' && moves) ctx.centeredMoves++;
  else if (st.align === 'center') p.centered = true;
  if (lineStarts.length) p.lineStarts = lineStarts.filter((x) => x > 0 && x < full.length);
  ctx.out.push(p);
  ctx.chars += full.length;
}

/** Ψευδο-σελίδες (βιβλίο χωρίς σημάδια σελίδων): νέα σελίδα κάθε ~3.000 χαρακτήρες. */
function newPage(ctx: Ctx): void {
  if (!ctx.marks && ctx.chars >= 3000) {
    ctx.page++;
    ctx.chars = 0;
  }
}

/** Σημάδι σελίδας του έντυπου: `epub:type="pagebreak"`, `role="doc-pagebreak"`, ή `id="page_68"`. */
function pageMark(attrs: Record<string, string>): number | null {
  const pb = /pagebreak/.test(attrs['epub:type'] ?? '') || attrs.role === 'doc-pagebreak';
  const s = pb ? (attrs.title ?? attrs['aria-label'] ?? attrs.id ?? '') : (/^(?:page|pg)[_-]?(\d+)$/i.exec(attrs.id ?? '')?.[1] ?? '');
  const n = /(\d+)\s*$/.exec(s)?.[1];
  return n ? Number(n) : null;
}

/** Ένα XHTML του spine σε παραγράφους (στο `ctx.out`). */
function readDoc(ctx: Ctx, file: string, html: string): void {
  const documentLanguage = /<(?:html|body)\b[^>]*\b(?:xml:)?lang\s*=\s*["']([^"']+)["']/i.exec(html)?.[1] ?? '';
  ctx.german = /^de(?:[-_]|$)/i.test(documentLanguage);
  // τα φύλλα στυλ του αρχείου (με μνήμη ανά αρχείο CSS) και τα `<style>` του
  let rules: Rule[] = [];
  const stack: Frame[] = [];
  const base: Style = { bold: false, size: 1, align: 'left', left: 0, family: '', hidden: false };
  let inBody = false;
  let styleText: string | null = null;
  let acc: Acc | null = null;
  const top = () => stack[stack.length - 1];
  const block = () => [...stack].reverse().find((f) => BLOCK.has(f.tag)) ?? { tag: 'body', style: base, classes: [] };
  const start = (): Acc => {
    if (!acc) {
      const b = block();
      const tags = stack.map((f) => f.tag);
      acc = {
        runs: [],
        imgs: [],
        block: b,
        heading: tags.some((t) => /^h[1-6]$/.test(t)),
        largeChars: 0,
        chars: 0,
        caption: stack.some((f) => f.tag === 'figcaption' || f.tag === 'caption' || f.classes.some((c) => /caption|legend/i.test(c))),
      };
    }
    return acc;
  };
  const add = (text: string) => {
    const f = top();
    if (!f || f.style.hidden || !text) return;
    if (!acc && !text.trim()) return;
    const a = start();
    // (κενά, &nbsp; και αλλαγές γραμμής του αρχείου: ένα κενό· «1   d4» → «1 d4»)
    let t = text.replace(INVISIBLE_RE, '').replace(/\s+/g, ' ');
    // γραμματοσειρά figurine: τα γράμματα (K Q R B N) μένουν· σύμβολα σε άλλες θέσεις (ιδιωτικής χρήσης, Latin-1)
    // γίνονται ένας χαρακτήρας ανά σύμβολο, που ο αναλυτής μαθαίνει από τις κινήσεις
    if (FIGURINE_FONT_RE.test(f.style.family)) t = t.replace(FONT_FIG_RE, (c) => figChar(ctx, `${f.style.family}:${c}`) ?? c);
    const visible = t.replace(/\s/g, '').length;
    a.chars += visible;
    if (f.style.size >= 1.1) a.largeChars += visible;
    const main = f.style.bold;
    const last = a.runs[a.runs.length - 1];
    if (last && last.main === main) last.text += t;
    else a.runs.push({ text: t, main });
  };
  const end = () => {
    flush(ctx, acc);
    acc = null;
  };
  for (const t of tokens(html)) {
    if (t.t === 'text') {
      if (styleText !== null) styleText += t.text;
      else if (inBody) add(t.text);
      continue;
    }
    if (t.t === 'close') {
      const name = t.name.replace(/^[\w-]+:(?=\w)/, '');
      if (name === 'style' && styleText !== null) {
        rules = [...rules, ...parseCss(styleText, rules.length)];
        styleText = null;
        continue;
      }
      const at = stack.map((f) => f.tag).lastIndexOf(name);
      if (at < 0) continue;
      const closing = stack.splice(at);
      if (inBody && closing.some((f) => BLOCK.has(f.tag))) end();
      if (name === 'body') inBody = false;
      continue;
    }
    const name = t.name.replace(/^[\w-]+:(?=\w)/, '');
    if (name === 'link' && /stylesheet/i.test(t.attrs.rel ?? '') && t.attrs.href) {
      const href = resolveHref(file, t.attrs.href);
      if (href) {
        if (!ctx.css.has(href)) ctx.css.set(href, parseCss(ctx.zip.text(href) ?? ''));
        rules = [...rules, ...ctx.css.get(href)!];
      }
      continue;
    }
    if (name === 'style') {
      if (!t.self) styleText = '';
      continue;
    }
    if (name === 'body') inBody = true;
    if (!inBody) continue;
    const mark = pageMark(t.attrs);
    // EPUB reading order can interleave end-of-book solutions and earlier print pages.
    if (mark !== null && ctx.marks) ctx.page = mark;
    // το στυλ του στοιχείου: της ετικέτας, των κανόνων CSS, του `style`, με κληρονομικότητα από το γονικό
    const parent = top()?.style ?? base;
    const classes = (t.attrs.class ?? '').split(/\s+/).filter(Boolean);
    const decls = [TAG_DECL[name] ?? {}, ...matching(rules, name, t.attrs.id, classes, stack), t.attrs.style ? parseDecl(t.attrs.style) : {}];
    if (t.attrs.align) decls.push({ align: t.attrs.align.toLowerCase() });
    const style: Style = { ...parent };
    for (const d of decls) {
      if (d.bold !== undefined) style.bold = d.bold;
      if (d.size !== undefined) style.size = parent.size * d.size;
      if (d.align) style.align = d.align;
      if (d.family) style.family = d.family;
      if (d.hidden) style.hidden = true;
      if (d.left !== undefined && BLOCK.has(name)) style.left = parent.left + d.left;
    }
    // (υποσημειώσεις μέσα στις κινήσεις, «Nf3¹»: εκτός κειμένου)
    if ((name === 'sup' || name === 'sub' || (name === 'a' && /noteref/.test(t.attrs['epub:type'] ?? ''))) && !t.self) style.hidden = true;
    if (BLOCK.has(name)) end();
    if (name === 'br') {
      if (acc && !top()?.style.hidden) start().runs.push({ text: '\n', main: top()?.style.bold ?? false });
      continue;
    }
    if (name === 'img' || name === 'image') {
      const src = resolveHref(file, t.attrs.src ?? t.attrs['xlink:href'] ?? t.attrs.href ?? '');
      if (src && ctx.zip.has(src) && !style.hidden) {
        const a = start();
        a.imgs.push({ src, alt: t.attrs.alt ?? '' });
        a.runs.push({ text: OBJ, main: style.bold });
      }
      if (!t.self && !VOID.has(name)) stack.push({ tag: name, style, classes, id: t.attrs.id });
      continue;
    }
    if (t.self || VOID.has(name)) continue;
    stack.push({ tag: name, style, classes, id: t.attrs.id });
  }
  end();
}

/**
 * Οι λεζάντες κάτω από κάθε διάγραμμα (παράγραφοι-λεζάντες, ή σύντομες κεντραρισμένες χωρίς κινήσεις) μπαίνουν στο
 * διάγραμμα: η σειρά («White to move»), ο αριθμός άσκησης («12.», «Exercise 12») και το κείμενο. Αλλιώς έμεναν στο
 * κείμενο, συχνά με έντονα, σαν κύρια γραμμή.
 */
// Converted ebooks often leave turn captions left-aligned without a caption class.
// Require a caption-like start so ordinary prose mentioning a side is not consumed.
const TURN_CAPTION_RE = /^(?:(?:(?:diagram|exercise|puzzle|test|problem|position|example)\s*#?\s*\d{1,4}|\d{1,4}[.)])\s*[:.)–—-]?\s*)?(?:(?:white|black)\s+to\s+(?:move|play)\b|(?:weiß|weiss|schwarz)\s+(?:am\s+zug|zieht)\b|(?:παίζει|παίζουν)(?=\s))/iu;

function captions(out: Paragraph[]): Paragraph[] {
  const drop = new Set<Paragraph>();
  for (let i = 0; i < out.length; i++) {
    const d = out[i].diagram;
    if (!d) continue;
    const texts: string[] = [];
    for (let j = i + 1; j < out.length && texts.length < 3; j++) {
      const p = out[j];
      const turnCaption = texts.length === 0 && p.text.length <= 150 && TURN_CAPTION_RE.test(p.text) && turnOf(p.text) !== null;
      if (p.diagram || (p.heading && !turnCaption) || !(p.caption || (p.centered && p.text.length <= 80) || turnCaption)) break;
      texts.push(p.text);
      drop.add(p);
    }
    if (!texts.length) continue;
    const text = texts.join(' ');
    d.turn ??= turnOf(text);
    const label = /^(?:(?:diagram|exercise|puzzle|test|problem|position|example|άσκηση|διάγραμμα)\s*#?\s*)?\(?(\d{1,4})(?:[.):]|\s*$|\s)(?!\d)/i.exec(text);
    if (label) d.label = label[1];
    d.caption = text;
  }
  return out.filter((p) => !drop.has(p));
}

// ---------------------------------------------------------------------------
// Διαγράμματα-εικόνες

/**
 * Το πλαίσιο της σκακιέρας σε εικόνα διαγράμματος με συντεταγμένες (a–h, 1–8) γύρω της: οι ακριανές γραμμές και στήλες
 * με συνεχή σκούρα γραμμή σε πάνω από το 60% του πλάτους/ύψους. Τα γράμματα και οι αριθμοί δίπλα στο πλαίσιο κολλούσαν
 * στη σκακιέρα και η εύρεσή της αποτύγχανε.
 */
export function frameBox(img: Gray): [number, number, number, number] | null {
  const run = (n: number, dark: (i: number) => boolean) => {
    let best = 0;
    let cur = 0;
    let gap = 0;
    for (let i = 0; i < n; i++) {
      if (dark(i)) {
        cur += gap + 1;
        gap = 0;
        best = Math.max(best, cur);
      } else if (cur && gap < 2) gap++;
      else cur = gap = 0;
    }
    return best;
  };
  const rows: number[] = [];
  const cols: number[] = [];
  for (let y = 0; y < img.h; y++) if (run(img.w, (x) => img.px[y * img.w + x] < 140) >= img.w * 0.6) rows.push(y);
  for (let x = 0; x < img.w; x++) if (run(img.h, (y) => img.px[y * img.w + x] < 140) >= img.h * 0.6) cols.push(x);
  if (rows.length < 2 || cols.length < 2) return null;
  const [x0, x1, y0, y1] = [cols[0], cols[cols.length - 1] + 1, rows[0], rows[rows.length - 1] + 1];
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < img.w * 0.5 || h < img.h * 0.5 || Math.abs(w - h) > 0.15 * Math.max(w, h)) return null;
  return [x0, y0, x1, y1];
}

/** Οι σκακιέρες μιας εικόνας, όπως στα PDF (μεγέθυνση των μικρών εικόνων), αλλιώς μέσα στο πλαίσιό της. */
function boardsOf(img: Gray): Array<{ img: Gray; b: BoardBox }> {
  const scaled = (g: Gray) => {
    const k = Math.min(3, Math.max(1, 800 / Math.max(g.w, g.h)));
    return k > 1.3 ? resize(g, Math.round(g.w * k), Math.round(g.h * k)) : g;
  };
  const find = (g: Gray) => findBoards(g, Math.max(48, Math.min(g.w, g.h) * 0.08)).map((b) => ({ img: g, b }));
  const found = find(scaled(img));
  if (found.length) return found;
  const f = frameBox(img);
  return f ? find(scaled(cropGray(img, ...f))) : [];
}

// ---------------------------------------------------------------------------

/** Ολόκληρο το βιβλίο EPUB σε παραγράφους, με τα διαγράμματα-εικόνες του. */
export async function readEpubBook(file: string, opts: ReadOptions = {}): Promise<EpubBook> {
  const signal = opts.signal;
  const check = () => {
    if (signal?.aborted) throw new Error('cancelled');
  };
  const zip = new Zip(fs.readFileSync(file));
  const pkg = readPackage(zip);
  if (drmOf(zip, pkg.types)) throw new Error(DRM_MSG);
  // σημάδια σελίδων του έντυπου σε κάποιο XHTML: αυτά είναι οι σελίδες· αλλιώς ψευδο-σελίδες
  const docs = pkg.spine.map((h) => ({ h, html: zip.text(h) ?? '' }));
  const marks = docs.some((d) => /epub:type="[^"]*pagebreak|role="doc-pagebreak"|\sid="(?:page|pg)[_-]?\d+"/i.test(d.html));
  const ctx: Ctx = { zip, german: false, css: new Map(), figs: new Map(), sizes: new Map(), out: [], pics: [], page: 1, marks, chars: 0, centeredMoves: 0 };
  docs.forEach((d, i) => {
    check();
    if (i && !marks && ctx.chars) {
      ctx.page++;
      ctx.chars = 0;
    }
    readDoc(ctx, d.h, d.html);
  });
  // τα διαγράμματα: κάθε μεγάλη εικόνα αναγνωρίζεται μία φορά (κρατιούνται τα τετράγωνα, όχι η εικόνα)
  const images = opts.images !== false;
  const net = images ? (opts.diagramNet === undefined ? findDiagramNet() : opts.diagramNet) : null;
  const cells: Cell[][] = [];
  const crops: Array<Gray | null> = [];
  const seen = new Map<string, Array<{ cells: Cell[]; crop: Gray | null }>>();
  const extra = new Map<Paragraph, Paragraph[]>();
  for (let i = 0; images && i < ctx.pics.length; i++) {
    check();
    opts.onPage?.(i + 1, ctx.pics.length);
    const { src, at } = ctx.pics[i];
    let found = seen.get(src);
    if (!found) {
      const b = zip.read(src);
      const img = b ? await decodeImage(b) : null;
      found = (img ? boardsOf(img) : []).map(({ img: g, b: x }) => ({
        cells: boardCells(g, x),
        // (το απόκομμα για το πακέτο διαγραμμάτων, με περιθώριο 10% όπως στα PDF)
        crop: net ? cropGray(g, x.x - x.side * 0.1, x.y - x.side * 0.1, x.x + x.side * 1.1, x.y + (x.h ?? x.side) + x.side * 0.1) : null,
      }));
      seen.set(src, found);
    }
    const para = ctx.out[at];
    found.forEach((f, n) => {
      const d = { ...emptyDiagram(), id: cells.length };
      cells.push(f.cells);
      crops.push(f.crop);
      if (n === 0) para.diagram = d;
      else extra.set(para, [...(extra.get(para) ?? []), { ...para, diagram: d }]);
    });
  }
  // εικόνες χωρίς σκακιέρα (εξώφυλλα, φωτογραφίες, σχήματα): έξω
  let paragraphs = ctx.out.flatMap((p) => (p.diagram && p.diagram.id === undefined ? [] : [p, ...(extra.get(p) ?? [])]));
  // βιβλίο με την κύρια γραμμή στο κέντρο: το κέντρο δεν σημαίνει τέλος λύσης ή όνομα ενότητας (μια κίνηση με τυπογραφικό
  // λάθος, «14 Kh1» γραμμένο «14 hl», έκοβε αλλιώς την παρτίδα)
  if (ctx.centeredMoves > paragraphs.filter((p) => p.centered).length) for (const p of paragraphs) delete p.centered;
  paragraphs = captions(paragraphs);
  let boards: BookBoards | null = null;
  if (cells.length) {
    boards = readBoards(cells);
    if (net) {
      const read = await readDiagrams(net, crops, signal);
      boards.fixed = new Map(read.flatMap((r, i) => (r ? [[i, r.placement] as [number, string]] : [])));
      boards.candidates = new Map(read.flatMap((r, i) => r?.candidates ? [[i, r.candidates] as const] : []));
    }
    const pl = placements(boards);
    for (const p of paragraphs) if (p.diagram?.id !== undefined) p.diagram.placement = pl[p.diagram.id];
    // Explicit exercise/position captions are digital text, not stray page numbers.
    const namedLabel = /^(?:diagram|exercise|puzzle|test|problem|position|example|άσκηση|διάγραμμα)\s*#?\s*\(?\d{1,4}(?=[.):\s]|$)/i;
    dropStrayLabels(paragraphs.flatMap((p) => (p.diagram && !namedLabel.test(p.diagram.caption) ? [p.diagram] : [])));
  }
  check();
  const pages = Math.max(1, ...paragraphs.map((p) => p.page));
  return { title: pkg.title, author: pkg.author, ...(pkg.year ? { year: pkg.year } : {}), pages, paragraphs, fonts: {}, ocrPages: 0, boards };
}
