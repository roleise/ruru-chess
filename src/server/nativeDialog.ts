import crypto from 'node:crypto';

export interface NativeDialogRequest {
  kind: 'open' | 'save' | 'savebook' | 'savedb' | 'exe' | 'book';
  initialDir: string;
  name: string;
}

/** Ask the Electron parent to own the panel so it appears above the application. */
export function electronDialog(request: NativeDialogRequest): Promise<string[]> | null {
  if (process.env.RURU_ELECTRON !== '1' || !process.connected || !process.send) return null;
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      process.off('message', receive);
      process.off('disconnect', disconnected);
    };
    const disconnected = () => { cleanup(); reject(new Error('The desktop window disconnected')); };
    const receive = (message: unknown) => {
      const response = message as { type?: string; id?: string; paths?: unknown; error?: string };
      if (response?.type !== 'native-dialog-result' || response.id !== id) return;
      cleanup();
      if (response.error) reject(new Error(response.error));
      else if (Array.isArray(response.paths) && response.paths.every((p) => typeof p === 'string')) resolve(response.paths);
      else reject(new Error('Invalid desktop file dialog response'));
    };
    process.on('message', receive);
    process.once('disconnect', disconnected);
    process.send!({ type: 'native-dialog', id, ...request }, (error) => {
      if (error) { cleanup(); reject(error); }
    });
  });
}
