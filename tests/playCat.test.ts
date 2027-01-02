import { expect, it, vi } from 'vitest';

// "Play" holds Friend, Bots, Tournaments and Minigames. A match that starts while Bots was shown last must open Friend,
// otherwise it would run hidden with its clock ticking.
it('ματς που ξεκινά ανοίγει το «Παίξε» στην κατηγορία Φίλος, ακόμα κι αν τελευταία ήταν τα Bots', async () => {
  class FakeWebSocket {
    static OPEN = 1;
    readyState = 0;
    addEventListener() {}
    send() {}
    close() {}
  }
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) })));
  vi.stubGlobal('location', { hash: '', origin: 'http://127.0.0.1' });
  vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {} });
  vi.stubGlobal('document', { documentElement: {} });

  const { useApp } = await import('../src/web/store.ts');
  const { connectSocial, joinRoom, useSocial } = await import('../src/web/social/social.ts');
  connectSocial({ server: 'http://127.0.0.1:8787', userId: 'abcdefgh23456789', name: 'Ana', tag: '0001', key: 'K' });

  // "Join" on an invite (also from a team challenge)
  useApp.setState({ active: 'library', playCat: 'bots' });
  joinRoom('game', 'abcd2345');
  expect(useApp.getState()).toMatchObject({ active: 'friend', playCat: 'match' });
  expect(useSocial.getState().joinGame).toMatchObject({ id: 'abcd2345' });

  // "Watch" a friend's game
  useApp.setState({ active: 'library', playCat: 'bots' });
  joinRoom('game', 'efgh6789', true);
  expect(useApp.getState()).toMatchObject({ active: 'friend', playCat: 'match' });

  // a shared analysis does not touch the Play category
  useApp.setState({ active: 'library', playCat: 'bots' });
  joinRoom('analysis', 'abcd2345');
  expect(useApp.getState()).toMatchObject({ active: 'share', playCat: 'bots' });

  // the store action itself (used by the invite dialog and "your friend joined")
  useApp.setState({ active: 'library', playCat: 'bots' });
  useApp.getState().openPlay('match');
  expect(useApp.getState()).toMatchObject({ active: 'friend', playCat: 'match' });

  connectSocial(null);
  vi.unstubAllGlobals();
});
