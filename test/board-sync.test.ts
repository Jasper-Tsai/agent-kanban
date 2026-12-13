import { describe, expect, it, vi } from 'vitest';
import { KanbanStore, type State } from '../src/store/store.ts';

type Card = State['cards'][number];
const card = (id: number, title = 'before') => ({ id, title, position: 1024, status: 'backlog', archived: false }) as Card;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

function pendingMove() {
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { finish = resolve; });
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/auth/logout')) return json({});
    if (url.endsWith('/move')) return response;
    throw new Error('offline');
  });
  const store = new KanbanStore(fetch);
  store.state = { ...store.state, auth: 'in', connected: true, loaded: true, cards: [card(1), card(2)] };
  const move = store.moveCard(1, 'review', [], {});
  expect(store.state.cards[0].status).toBe('review');
  return { store, move, finish, fetch };
}

describe('optimistic move reconciliation', () => {
  it('rolls back just the moved card, preserving concurrent updates and additions while offline', async () => {
    const { store, move, finish, fetch } = pendingMove();
    store.upsertCards([card(2, 'edited'), card(3)]);
    finish(json({ error: { message: 'busy' } }, 503));
    await move;
    expect(store.state.cards).toEqual([card(1), card(2, 'edited'), card(3)]);
    expect(store.state.toasts.at(-1)?.kind).toBe('error');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/cards/1/move', '/api/v1/cards/1']);
  });

  it('does not discard a newer version of the same card on failure', async () => {
    const { store, move, finish } = pendingMove();
    store.upsertCards([card(1, 'edited')]);
    finish(json({}, 409));
    await move;
    expect(store.state.cards[0]).toEqual(card(1, 'edited'));
  });

  it.each([200, 503])('does not resurrect a subsequently archived card on HTTP %i', async (status) => {
    const { store, move, finish } = pendingMove();
    store.upsertCards([{ ...card(1), archived: true }]);
    finish(json({ card: { ...card(1), status: 'review' } }, status));
    expect(await move).toBe(false);
    expect(store.state.cards).toEqual([card(2)]);
  });

  it.each([200, 503])('ignores a late move after logout on HTTP %i', async (status) => {
    const { store, move, finish, fetch } = pendingMove();
    await store.logout();
    finish(json({ card: card(1) }, status));
    await move;
    expect(store.state).toMatchObject({ auth: 'out', cards: [], toasts: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('accepts the position computed by the server', async () => {
    const { store, move, finish } = pendingMove();
    const changed = { ...card(1), position: 4096, status: 'review' };
    finish(json({ card: changed }));
    await move;
    expect(store.state.cards[0]).toEqual(changed);
  });
});

describe('session lifetime', () => {
  it('discards queued events after closing the previous stream', async () => {
    let open!: () => void;
    let broadcast!: (msg: { data: string }) => void;
    class FakeStream {
      set onopen(fn: () => void) { open = fn; }
      addEventListener(_type: string, fn: typeof broadcast) { broadcast = fn; }
      close() {}
    }
    vi.stubGlobal('EventSource', FakeStream);
    try {
      const store = new KanbanStore(async () => json({}));
      store.state = { ...store.state, auth: 'in', loaded: true };
      store.connect();
      open();
      expect(store.state.connected).toBe(true);
      await store.logout();
      open();
      broadcast({ data: JSON.stringify({ event: null, cards: [card(1)] }) });
      expect(store.state).toMatchObject({ auth: 'out', cards: [], connected: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([200, 401])('an edit from the previous login cannot affect the next one on HTTP %i', async (status) => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const store = new KanbanStore(async (url) => url.endsWith('/auth/logout') ? json({}) : pending);
    store.state = { ...store.state, auth: 'in', loaded: true, connected: true, cards: [card(1)] };
    const edit = store.patchCard(1, { title: 'previous user' });
    await store.logout();
    store.state = { ...store.state, auth: 'in', loaded: true, connected: true, cards: [card(2)] };
    finish(json({ card: card(1, 'previous user') }, status));
    await expect(edit).rejects.toMatchObject({ name: 'AbortError' });
    expect(store.state).toMatchObject({ auth: 'in', cards: [card(2)], toasts: [] });
  });
});
