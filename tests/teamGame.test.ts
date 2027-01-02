import { expect, it, vi } from 'vitest';

// "Invite" in "Match": the invitation carries the colour of whoever accepts it (the host's colour
// flipped), for a friend and for a whole team (open challenge, "team_game").
it('πρόσκληση σε ματς: φίλος ή όλη η ομάδα, με το χρώμα αυτού που δέχεται', async () => {
  const sent: Array<Record<string, unknown>> = [];
  class FakeWebSocket {
    static OPEN = 1;
    static last: FakeWebSocket | null = null;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    constructor() {
      FakeWebSocket.last = this;
    }
    send(s: string) {
      sent.push(JSON.parse(s) as Record<string, unknown>);
    }
    // the store's own server-events socket
    addEventListener() {}
    close() {}
  }
  const rooms = ['abcd2345', 'efgh6789', 'jkmn2345'];
  const fetchMock = vi.fn(async (_url: string, _init: { body: string }) => ({ ok: true, status: 200, json: async () => ({ id: rooms.shift(), token: 't'.repeat(24) }) }));
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { hash: '', origin: 'http://127.0.0.1' });
  vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {} });
  vi.stubGlobal('document', { documentElement: {} });

  const { useApp } = await import('../src/web/store.ts');
  const { connectSocial, inviteToGame, useSocial } = await import('../src/web/social/social.ts');
  const server = 'http://127.0.0.1:8787';
  connectSocial({ server, userId: 'abcdefgh23456789', name: 'Ana', tag: '0001', key: 'K' });
  FakeWebSocket.last?.onmessage?.({
    data: JSON.stringify({
      t: 'hello',
      me: { id: 'abcdefgh23456789', name: 'Ana', tag: '0001' },
      friends: [{ id: 'bobbobbob2345678', name: 'Bob', tag: '0002', state: 'friend', p: { s: 'online' }, unread: 0, lastAt: 0 }],
      blocked: [],
      teams: [{ id: 'team23456789', name: 'Class A', role: 'owner', state: 'member', count: 25, unread: 0, lastAt: 0 }],
    }),
  });
  expect(useSocial.getState().status).toBe('open');
  const invites = () => sent.filter((m) => m.t === 'team_game' || m.t === 'invite');

  // the host plays White: the team member who accepts plays Black
  useApp.setState({ active: 'library', playCat: 'bots' });
  expect(await inviteToGame({ team: 'team23456789' }, { color: 'white', tc: '5+3' })).toBeNull();
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ color: 'white', tc: { base: 300, inc: 3 } });
  expect(invites()).toEqual([{ t: 'team_game', team: 'team23456789', room: 'abcd2345', tc: '5+3', color: 'black' }]);
  expect(useSocial.getState().hostGame).toEqual({ server, id: 'abcd2345', token: 't'.repeat(24), invited: 'Class A', team: true });
  expect(useApp.getState()).toMatchObject({ active: 'friend', playCat: 'match' });

  // a friend: same rule; random stays random
  expect(await inviteToGame({ peer: 'bobbobbob2345678' }, { color: 'black', tc: '3+2' })).toBeNull();
  expect(await inviteToGame({ team: 'team23456789' }, { color: 'random', tc: '' })).toBeNull();
  expect(invites().slice(1)).toEqual([
    { t: 'invite', peer: 'bobbobbob2345678', kind: 'game', room: 'efgh6789', tc: '3+2', color: 'white' },
    { t: 'team_game', team: 'team23456789', room: 'jkmn2345', tc: '', color: 'random' },
  ]);
  expect(useSocial.getState().hostGame).toMatchObject({ invited: 'Class A', team: true });

  // a team the user is not in: refused before any room is made
  expect(await inviteToGame({ team: 'other3456789' }, { color: 'white', tc: '5+3' })).not.toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(3);

  connectSocial(null);
  vi.unstubAllGlobals();
});
