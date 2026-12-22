// Η διεργασία του πακέτου διαγραμμάτων (βλ. diagramnet.ts): φορτώνει το `recognize.js` του πακέτου (όρισμα) και
// απαντά σε μηνύματα { id, w, h, px } με τη θέση. Τερματίζεται μόνο με kill.
import { pathToFileURL } from 'node:url';
import { netCandidates, netPlacement, pickNetBoard, type NetPickCandidate, type NetResult } from './netorient.ts';

type Grid = { xs: number[]; ys: number[] };
type RawResult = NetResult & { ok: boolean; confidence?: number };
type Recognize = (img: { w: number; h: number; d: Float32Array }, opts?: { grid?: Grid }) => RawResult;
let recognize: Recognize | null = null;
let failed = '';
try {
  recognize = ((await import(pathToFileURL(process.argv[2]).href)) as { recognize: Recognize }).recognize;
} catch (e) {
  failed = String((e as Error)?.message ?? e);
}

const toCandidate = (r: RawResult): NetPickCandidate | null => {
  const placement = r.ok && r.placement ? netPlacement(r) : undefined;
  return placement ? { placement, confidence: r.confidence ?? 0, grid: r.grid, orientation: r.orientation, candidates: netCandidates(r) } : null;
};

process.on('message', (m: { id: number; w: number; h: number; px: Uint8Array; grid?: Grid; occ?: boolean[] }) => {
  if (!recognize) {
    process.send!({ id: m.id, error: failed || 'no recognize' });
    return;
  }
  try {
    const d = new Float32Array(m.w * m.h);
    for (let i = 0; i < d.length; i++) d[i] = m.px[i] / 255;
    const rA = recognize({ w: m.w, h: m.h, d });
    if (m.grid && m.occ) {
      // με γνωστή πληρότητα τετραγώνων (π.χ. διαγράμματα σελίδας): δοκιμάζονται και τα δύο πλέγματα και κρατιέται το πιο πιστό
      const rG = recognize({ w: m.w, h: m.h, d }, { grid: m.grid });
      const picked = pickNetBoard(toCandidate(rA), toCandidate(rG), m.occ);
      process.send!({ id: m.id, ok: Boolean(picked), placement: picked?.placement, confidence: picked?.confidence ?? 0, candidates: picked?.candidates });
      return;
    }
    let r = rA;
    // το πακέτο δεν βρήκε μόνο του τη σκακιέρα: με τις γραμμές του πλέγματος που βρήκαμε εμείς (όταν δόθηκαν)
    if (!(r.ok && r.placement) && m.grid) r = recognize({ w: m.w, h: m.h, d }, { grid: m.grid });
    // (χωρίς συντεταγμένες, γύρισμα 180° από τα πιόνια μόνο σε καθαρό άνοιγμα/μέσο παιχνίδι: βλ. netorient.ts)
    process.send!({ id: m.id, ok: r.ok && Boolean(r.placement), placement: netPlacement(r), confidence: r.confidence ?? 0, candidates: netCandidates(r) });
  } catch (e) {
    process.send!({ id: m.id, error: String((e as Error)?.message ?? e) });
  }
});
