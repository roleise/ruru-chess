/** Chess positions in a picture (server: books/pagediagrams.ts). */
import { L, Ls } from '../i18n.ts';

export interface DetectedDiagram {
  box: { x: number; y: number; w: number; h: number };
  fen: string;
  valid: boolean;
  source: 'net' | 'shapes';
}

/** First as a picture of one board, then as a page that may have more. */
export async function findDiagrams(png: Blob): Promise<DetectedDiagram[]> {
  const run = async (single: boolean) => {
    const res = await fetch(`/api/book/page-diagrams${single ? '?single=1' : ''}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: png,
    });
    const data = (await res.json().catch(() => null)) as { diagrams?: DetectedDiagram[]; error?: string } | null;
    if (!res.ok || !data) throw new Error(Ls(data?.error ?? `HTTP ${res.status}`));
    return Array.isArray(data.diagrams) ? data.diagrams : [];
  };
  const first = await run(true);
  if (first.length > 0) return first;
  return await run(false);
}

/** Any picture that the browser opens, as a PNG of a sensible size. */
export async function asPng(picture: Blob): Promise<Blob> {
  const img = await createImageBitmap(picture).catch(() => {
    throw new Error(L('Το αρχείο δεν ανοίγει ως εικόνα.', 'The file does not open as an image.'));
  });
  const k = Math.min(1, 2400 / Math.max(img.width, img.height));
  const canvas = new OffscreenCanvas(Math.round(img.width * k), Math.round(img.height * k));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: 'image/png' });
}
