/** A window whose code is a file of its own: it is read when the window is first drawn (or asked for), and is then there for good. */
import { useEffect, useReducer, type ComponentType } from 'react';

export function later<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> & { preload: () => Promise<void> } {
  let Page: ComponentType<P> | null = null;
  let coming: Promise<void> | null = null;
  const preload = () =>
    (coming ??= load().then(
      (c) => void (Page = c),
      (e: Error) => {
        coming = null;
        throw e;
      },
    ));
  function Later(props: P) {
    const [, again] = useReducer((n: number) => n + 1, 0);
    const [failed, fail] = useReducer((_: Error | null, e: Error) => e, null);
    useEffect(() => {
      if (!Page) preload().then(again, fail);
    }, []);
    // (the error boundary around the window shows it, with a way to try again)
    if (failed) throw failed;
    return Page ? <Page {...props} /> : null;
  }
  return Object.assign(Later, { preload });
}
