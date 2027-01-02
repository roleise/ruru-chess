/**
 * The speech model for spoken moves (`moveEars.ts`), downloaded once when the user asks for it. One archive with the files
 * of MODEL_FILES, on the GitHub release that first had it: a new archive has a new SHA-256, so change both here. The
 * program that runs it (onnxruntime) comes with the Scan Pack (`books/scanpack.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ModelDownload } from '../../core/assistant/types.ts';
import { fetchScanPack, type PackSource } from '../books/scanpack.ts';
import { runQuiet, sevenZipPath } from '../db/importer.ts';
import type { Router } from '../http.ts';
import { appLocalDir } from '../rename.ts';

export const MODEL_FILES = ['hear.onnx', 'say.onnx', 'words.json'];

export const VOICE_MODEL: PackSource = {
  url: 'https://github.com/RuruChess/ruru-chess/releases/download/v5.0.0/Ruru-Chess-Voice-Model-v5.0.zip',
  bytes: 131_918_853,
  sha256: '6fbf2813295180ae5cf6ff60c2d5ad5d7dff83a7e2d56e711136a678b49b46bf',
};

export const modelDir = (): string => process.env.KNIGHTBASE_SPEECH_DIR?.trim() || path.join(appLocalDir(), 'speech', 'base.en');
export const modelInstalled = (): boolean => MODEL_FILES.every((f) => fs.existsSync(path.join(modelDir(), f)));

/** Downloads the archive under `dir` (SHA-256 checked) and moves its files to `dest`; if anything fails, `dest` stays as it was. */
export async function installVoiceModel(src: PackSource, dir: string, dest: string, progress: (got: number) => void): Promise<void> {
  const zip = await fetchScanPack(src, dir, progress, new AbortController().signal);
  const tmp = `${dest}.new`;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    await runQuiet(sevenZipPath(), ['e', '-y', `-o${tmp}`, zip, ...MODEL_FILES, '-r']);
    for (const f of MODEL_FILES) if (!fs.existsSync(path.join(tmp, f))) throw new Error(`Το μοντέλο φωνής δεν έχει το αρχείο ${f}`);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(zip, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** `POST /api/assistant/moves/install` starts the download; progress goes out as `voiceModel` events. Returns its state. */
export function registerVoiceModel(r: Router, src = VOICE_MODEL, dir = appLocalDir): () => ModelDownload | null {
  let state: ModelDownload | null = null;
  const activeSrc = (): PackSource => {
    const override = process.env.KNIGHTBASE_VOICE_MODEL_URL?.trim();
    return override ? { ...src, url: override } : src;
  };
  r.post('/api/assistant/moves/install', () => {
    if (state?.status === 'downloading') return state;
    const target = activeSrc();
    const st: ModelDownload = { status: 'downloading', got: 0, total: target.bytes };
    state = st;
    const emit = () => r.broadcast('voiceModel', st);
    let last = 0;
    void installVoiceModel(target, dir(), modelDir(), (got) => {
      st.got = got;
      if (Date.now() - last < 400) return;
      last = Date.now();
      emit();
    })
      .then(
        () => (st.status = 'done'),
        (e: Error) => {
          st.status = 'error';
          st.error = e.message;
        },
      )
      .then(emit);
    emit();
    return st;
  });
  return () => state;
}
