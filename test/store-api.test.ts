import { expect, it, vi } from 'vitest';
import { KanbanStore } from '../src/store/store.ts';
import { makeTestApp, PASSWORD } from './helpers/server.ts';

it('recovers a committed move whose response was lost via the single-card API', async () => {
  const server = makeTestApp();
  let cookie = '';
  const paths: string[] = [];
  const store = new KanbanStore(async (url, init) => {
    paths.push(url);
    const headers = new Headers(init?.headers);
    if (cookie) headers.set('cookie', cookie);
    const response = await server.app.request(url, { ...init, headers });
    if (url.endsWith('/auth/login')) cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    if (url.endsWith('/move') && response.ok) throw new Error('simulated connection loss');
    return response;
  });
  try {
    await store.login(PASSWORD);
    await store.rest.post('/projects', { id: 'test-project', name: 'Demo' });
    const item = await store.createCard({ project_id: 'test-project', title: 'Demo', status: 'backlog' });
    paths.length = 0;
    await store.moveCard(item.id, 'in_progress', [], {});
    await vi.waitFor(() => expect(store.state.cards[0].status).toBe('in_progress'));
    expect(paths).toContain(`/api/v1/cards/${item.id}`);
    expect(paths).not.toContain('/api/v1/cards');
    expect(store.state.toasts.at(-1)?.kind).toBe('error');
    await store.logout();
    expect(store.state.cards).toEqual([]);
  } finally {
    server.cleanup();
  }
});
