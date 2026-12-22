/**
 * Το pdf.js της Mozilla για την προβολή PDF δίπλα στη σκακιέρα (PdfPanel). Φορτώνεται μόνο όταν ανοίξει ένα PDF και
 * δουλεύει χωρίς internet: ο worker μπαίνει στο build του Vite (dist/web/assets) και οι χάρτες χαρακτήρων, οι βασικές
 * γραμματοσειρές και τα wasm (εικόνες JBIG2 / JPX των σκαναρισμένων) έρχονται από τον τοπικό server (/api/pdfjs/…).
 */
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';

let lib: Promise<typeof import('pdfjs-dist')> | null = null;

function loadPdfjs(): Promise<typeof import('pdfjs-dist')> {
  lib ??= import('pdfjs-dist').then(
    (m) => {
      m.GlobalWorkerOptions.workerSrc = workerUrl;
      return m;
    },
    (e: unknown) => {
      lib = null;
      throw e;
    },
  );
  return lib;
}

/** Άνοιγμα από τα bytes του αρχείου (το pdf.js τα παίρνει: ο πίνακας μένει άδειος μετά). */
export async function openPdf(data: Uint8Array): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfjs();
  // απόλυτες διευθύνσεις: τις διαβάζει ο worker, που έχει άλλη βάση από τη σελίδα
  const at = (dir: string) => new URL(`/api/pdfjs/${dir}/`, location.href).href;
  return pdfjs.getDocument({ data, cMapUrl: at('cmaps'), standardFontDataUrl: at('standard_fonts'), wasmUrl: at('wasm') }).promise;
}
