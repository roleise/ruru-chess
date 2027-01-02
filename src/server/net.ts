/** What the user reads when a site does not answer: Node itself says only "fetch failed", "terminated" or a timeout. */
import { HttpError } from './library.ts';

export const NO_ANSWER = 'Δεν ήρθε απάντηση. Έλεγξε τη σύνδεση στο internet και δοκίμασε ξανά.';

/** An error of fetch (no connection, cut in the middle, too late) in the user's words. Every other error stays as it is. */
export function netError(e: unknown): Error {
  const err = e as Error;
  const lost = (err instanceof TypeError && /^(fetch failed|terminated)$/.test(err.message)) || err?.name === 'TimeoutError';
  return lost ? new HttpError(502, NO_ANSWER) : err;
}

/** fetch with these words. */
export const netFetch = (url: string, init?: RequestInit): Promise<Response> =>
  fetch(url, init).catch((e: unknown) => {
    throw netError(e);
  });
