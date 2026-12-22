/**
 * Τα διαγράμματα μιας σελίδας από την εικόνα της (PdfPanel → POST /api/book/page-diagrams): οι σκακιέρες με το
 * `findBoards` και η θέση καθεμιάς από το πακέτο διαγραμμάτων όταν είναι εγκατεστημένο, αλλιώς από τα σχήματα των
 * κομματιών (pieces.ts· με λίγα διαγράμματα και χωρίς το υπόλοιπο βιβλίο είναι πιο αδύναμη). `single`: ο χρήστης
 * έκοψε ο ίδιος την περιοχή ενός διαγράμματος.
 */
import { diagramFen } from '../../core/bookparse.ts';
import { validPlacement } from './diagrams.ts';
import { DiagramNet, findDiagramNet, netLanes, readWith, type NetBoard, type NetCrop } from './diagramnet.ts';
import { cropGray } from './pdf.ts';
import { placements, readBoards } from './pieces.ts';
import { align, boardCells, checkerScore, findBoards, integral, resize, type BoardBox, type Gray } from './vision.ts';

export interface PageDiagram {
  /** στην εικόνα που στάλθηκε, σε pixel: τα 64 τετράγωνα, χωρίς το πλαίσιο */
  box: { x: number; y: number; w: number; h: number };
  /** πρώτο πεδίο του FEN, από την πλευρά των λευκών */
  placement: string;
  /** FEN με τα λευκά να παίζουν (ροκέ όταν βασιλιάς και πύργος είναι στα αρχικά τους τετράγωνα) */
  fen: string;
  /** ένας βασιλιάς ανά χρώμα, όχι πιόνια στην 1η/8η γραμμή κ.λπ. */
  valid: boolean;
  /** από το πακέτο διαγραμμάτων ή από τα σχήματα των κομματιών */
  source: 'net' | 'shapes';
}

/** Οι θέσεις των αποκομμάτων (με περιθώριο γύρω από τη σκακιέρα)· null όπου δεν βρέθηκε. */
export type NetRead = (crops: NetCrop[]) => Promise<Array<NetBoard | null>>;

export async function pageDiagrams(src: Gray, opts: { single?: boolean; read?: NetRead | null } = {}): Promise<PageDiagram[]> {
  // μικρή εικόνα (π.χ. κομμένη περιοχή): μεγέθυνση, ώστε κάθε τετράγωνο να έχει αρκετά pixel (όπως στο pdf.ts)
  const k = Math.min(3, Math.max(1, 800 / Math.max(src.w, src.h)));
  const img = k > 1.3 ? resize(src, Math.round(src.w * k), Math.round(src.h * k)) : src;
  const f = img.w / src.w;
  const weak: BoardBox[] = [];
  let boxes = findBoards(img, Math.max(48, Math.min(img.w, img.h) * 0.08), weak);
  // περιοχές που μοιάζουν με σκακιέρα αλλά το findBoards δεν τις δέχτηκε: δεύτερη, πιο εξαντλητική ευθυγράμμιση
  const centre = (b: BoardBox) => ({ x: b.x + b.side / 2, y: b.y + (b.h ?? b.side) / 2 });
  const holds = (o: BoardBox, p: { x: number; y: number }) => p.x > o.x && p.x < o.x + o.side && p.y > o.y && p.y < o.y + (o.h ?? o.side);
  const extra: BoardBox[] = [];
  for (const w of weak) {
    if (boxes.some((o) => holds(o, centre(w)) || holds(w, centre(o)))) continue;
    const b = searchBoard(img, w);
    if (b) extra.push(b);
  }
  if (extra.length) boxes = [...boxes, ...extra].sort((p, q) => (Math.abs(p.y - q.y) < p.side / 2 ? p.x - q.x : p.y - q.y));
  // κομμένη περιοχή χωρίς σκακιέρα που αναγνωρίζεται: όλη η περιοχή (ευθυγραμμισμένη με το πλέγμα, αν μπορεί)
  let whole = false;
  if (opts.single) {
    boxes = boxes.sort((a, b) => b.side - a.side).slice(0, 1);
    if (!boxes.length) {
      boxes = [align(integral(img, 0, 0, img.w, img.h), { x: 0, y: 0, side: img.w, h: img.h }, true).b];
      whole = true;
    }
  }
  if (!boxes.length) return [];
  const high = (b: BoardBox) => b.h ?? b.side;
  const boards = readBoards(boxes.map((b) => boardCells(img, b)));
  if (opts.read) {
    // (το απόκομμα με περιθώριο 10%, όπως στις δοκιμές του πακέτου· ολόκληρη η περιοχή του χρήστη όπως είναι)
    // (με το πλέγμα του κουτιού μας, για όταν το πακέτο δεν βρίσκει μόνο του τη σκακιέρα, π.χ. πολύ ανοιχτά γκρι τετράγωνα)
    const crops = boxes.map((b, i): NetCrop => {
      const [x0, y0] = whole ? [0, 0] : [Math.max(0, Math.floor(b.x - b.side * 0.1)), Math.max(0, Math.floor(b.y - b.side * 0.1))];
      const c = whole ? img : cropGray(img, x0, y0, b.x + b.side * 1.1, b.y + high(b) + b.side * 0.1);
      const line = (from: number, len: number) => Array.from({ length: 9 }, (_, k) => from + (k * len) / 8);
      return {
        ...c,
        grid: { xs: line(b.x - x0, b.side), ys: line(b.y - y0, high(b)) },
        ...(whole ? {} : { occ: boards.cluster[i].map((cl) => cl >= 0) }),
      };
    });
    const read = await opts.read(crops);
    boards.fixed = new Map(read.flatMap((r, i) => (r ? [[i, r.placement] as [number, string]] : [])));
  }
  const pl = placements(boards);
  const px = (v: number) => Math.round(v / f);
  return boxes.map((b, i) => ({
    box: { x: px(Math.max(0, b.x)), y: px(Math.max(0, b.y)), w: px(b.side), h: px(high(b)) },
    placement: pl[i],
    fen: diagramFen(pl[i], 'w'),
    valid: validPlacement(pl[i]),
    source: boards.fixed?.has(i) ? 'net' : 'shapes',
  }));
}

/**
 * Σκακιέρα σε περιοχή που το findBoards κράτησε ως «αδύναμη»: π.χ. διάγραμμα από γραμματοσειρά με πολύ ανοιχτά γκρι
 * τετράγωνα, λεπτό πλαίσιο με λευκό περιθώριο μέσα του και κενά ανάμεσα στις γραμμές. Εκεί η αναρρίχηση του `align`
 * ξεκινά από το πλαίσιο και κολλάει νωρίς· εδώ πρώτα δοκιμάζεται ένα πλέγμα θέσεων και μεγεθών (βήμα 1/8 τετραγώνου)
 * και το `align` συνεχίζει από την καλύτερη. Null: ούτε έτσι δεν μοιάζει αρκετά με σκακιέρα (ίδιο κριτήριο με το findBoards).
 */
function searchBoard(img: Gray, w: BoardBox): BoardBox | null {
  const h = w.h ?? w.side;
  const st = w.side / 64;
  const dk = integral(img, w.x - w.side * 0.1, w.y - h * 0.1, w.side * 1.2, h * 1.2);
  const score = (s: ReturnType<typeof checkerScore>) => (s.dark - s.light) * s.ok;
  let best = { b: w, s: checkerScore(dk, w) };
  // (το πλαίσιο είναι συνήθως έξω από τα τετράγωνα: μικρότερα μεγέθη περισσότερο από μεγαλύτερα)
  for (let dx = -3; dx <= 3; dx++)
    for (let dy = -3; dy <= 3; dy++)
      for (let dw = -6; dw <= 2; dw++)
        for (let dh = -6; dh <= 2; dh++) {
          const b: BoardBox = { x: w.x + dx * st, y: w.y + dy * st, side: w.side + dw * st, h: h + dh * st };
          if (Math.abs(b.h! - b.side) > 0.06 * b.side) continue;
          const s = checkerScore(dk, b);
          if (score(s) > score(best.s)) best = { b, s };
        }
  const { b, s } = align(dk, best.b, true);
  return s.ok >= (s.dark - s.light > 0.15 ? 0.75 : 0.85) && s.dark - s.light >= 0.06 ? b : null;
}

/** Πόσο μένει ανοιχτό το πακέτο διαγραμμάτων χωρίς χρήση. */
const IDLE_MS = 120_000;
let warm: { entry: string; nets: DiagramNet[]; timer: ReturnType<typeof setTimeout> | null } | null = null;

/** Κλείνει τις διεργασίες του πακέτου που μένουν ανοιχτές ανάμεσα στις σελίδες. */
export function closeWarm(): void {
  if (!warm) return;
  if (warm.timer) clearTimeout(warm.timer);
  for (const n of warm.nets) n.close();
  warm = null;
}
process.once('exit', closeWarm);

/**
 * Το πακέτο διαγραμμάτων «ζεστό» ανάμεσα στις σελίδες (το φόρτωμα του μοντέλου κοστίζει κάθε φορά): οι ίδιες διεργασίες
 * για κάθε αίτημα, που κλείνουν μετά από 2′ χωρίς χρήση. Null: το πακέτο δεν είναι εγκατεστημένο.
 */
export function warmReader(): NetRead | null {
  const entry = findDiagramNet();
  if (warm && warm.entry !== entry) closeWarm();
  if (!entry) return null;
  return async (crops) => {
    warm ??= { entry, nets: [], timer: null };
    const w = warm;
    if (w.timer) clearTimeout(w.timer);
    w.timer = null;
    const lanes = netLanes(crops.length);
    w.nets = w.nets.filter((n) => !n.closed);
    while (w.nets.length < lanes) w.nets.push(new DiagramNet(entry));
    try {
      return await readWith(w.nets.slice(0, lanes), crops);
    } finally {
      if (warm === w) {
        w.timer = setTimeout(closeWarm, IDLE_MS);
        w.timer.unref();
      }
    }
  };
}
