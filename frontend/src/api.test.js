import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

it('uses live login and textbook reads in the isolated cloud preview, blocking edits before fetch', async () => {
  vi.stubEnv('MODE', 'cloud-preview');
  vi.stubEnv('VITE_API_URL', 'http://localhost:8000');
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'preview-only', user: { id: 'parent' } }) })
    .mockResolvedValue({ ok: true, json: async () => [] });
  vi.stubGlobal('fetch', fetchMock);
  const { api, cloudPreview } = await import('./api');
  expect(cloudPreview).toBe(true);
  await api.login('test@example.com', 'placeholder');
  await api.getTextbooks();
  await api.getTopics('book');
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    'https://dotlink-backend.onrender.com/auth/login',
    'https://dotlink-backend.onrender.com/textbooks',
    'https://dotlink-backend.onrender.com/textbooks/book/topics'
  ]);
  expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer preview-only');
  expect(localStorage.getItem('dotlink_token')).toBeNull();
  expect(sessionStorage.getItem('dotlink_token')).toBe('preview-only');
  await expect(api.signup('test', 'test@example.com', 'placeholder', true)).rejects.toThrow('view-only');
  await expect(api.uploadAndChunkTextbook(new FormData())).rejects.toThrow('view-only');
  await expect(api.deleteTextbook('book')).rejects.toThrow('view-only');
  await expect(api.deleteChapter('book', 2, 'topic')).rejects.toThrow('view-only');
  await expect(api.deleteTopic('book', 1, 'topic', false)).rejects.toThrow('view-only');
  await expect(api.rebuildTopics('book', 'topic')).rejects.toThrow('view-only');
  await expect(api.generateLesson('topic')).rejects.toThrow('view-only');
  await expect(api.generateLesson('topic', { onlyIfMissing: true })).rejects.toThrow('view-only');
  await expect(api.updateSessionScene('session', 1)).rejects.toThrow('view-only');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  api.logout();
  expect(sessionStorage.getItem('dotlink_token')).toBeNull();
});

it('shares pending library reads, refreshes recent lists, and isolates them by login', async () => {
  const { api } = await import('./api');
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ id: 'book' }] });
  vi.stubGlobal('fetch', fetchMock);
  localStorage.setItem('dotlink_token', 'first-parent');
  try {
    await Promise.all([api.getTextbooks(), api.getTextbooks()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.cachedTextbooks()).toEqual([{ id: 'book' }]);
    await api.getTextbooks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await api.getTopics('book');
    localStorage.setItem('dotlink_token', 'second-parent');
    expect(api.cachedTextbooks()).toBeUndefined();
    expect(api.cachedTopics('book')).toBeUndefined();
    await api.getTextbooks();
    api.logout();
    expect(api.cachedTextbooks()).toBeUndefined();
  } finally {
    localStorage.removeItem('dotlink_token');
  }
});

it('discards library responses that started before a deletion', async () => {
  const { api } = await import('./api');
  const response = items => ({ ok: true, json: async () => items });
  let resolveBooks, resolveTopics;
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(response([{ id: 'a' }, { id: 'b' }]))
    .mockReturnValueOnce(new Promise(resolve => { resolveBooks = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { resolveTopics = resolve; }))
    .mockResolvedValue(response({ deleted: 'a' }));
  vi.stubGlobal('fetch', fetchMock);
  await api.getTextbooks();
  const pending = Promise.all([api.getTextbooks(), api.getTopics('a')]);
  await api.deleteTextbook('a');
  resolveBooks(response([{ id: 'a' }]));
  resolveTopics(response([{ id: 'old' }]));
  await pending;
  expect(api.cachedTextbooks()).toEqual([{ id: 'b' }]);
  expect(api.cachedTopics('a')).toBeUndefined();
});

it('reuses the lesson on navigation and gets fresh session details on a later visit', async () => {
  const { api } = await import('./api');
  const data = { child_id: 'kid', topic_id: 'topic', session_id: 's',
    lesson_bundle: { scenes: [{ title: 'Shapes' }], highlighted_words: [] } };
  const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => data })
    .mockResolvedValue({ ok: true, json: async () => ({ last_scene_index: 2 }) });
  vi.stubGlobal('fetch', fetchMock);
  api.setActiveChild({ id: 'kid' });
  await api.startOrResumeSession('kid', 'topic');
  const results = await Promise.all([api.getSessionDetails('s'), api.getSessionDetails('s')]);
  expect(results[0].scenes).toEqual(data.lesson_bundle.scenes);
  expect(results[1]).toEqual(results[0]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect((await api.getSessionDetails('s')).last_scene_index).toBe(2);
  api.logout();
});

it('invalidates the saved outline after chapter edits and a rebuild', async () => {
  const { api } = await import('./api');
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ id: 'topic' }] });
  vi.stubGlobal('fetch', fetchMock);
  await api.getTopics('book');
  expect(api.cachedTopics('book')).toEqual([{ id: 'topic' }]);
  await api.deleteChapter('book', 1, 'topic');
  expect(api.cachedTopics('book')).toBeUndefined();
  await api.getTopics('book');
  await api.deleteTopic('book', 1, 'topic', false);
  expect(api.cachedTopics('book')).toBeUndefined();
  await api.getTopics('book');
  await api.rebuildTopics('book', 'topic');
  expect(api.cachedTopics('book')).toBeUndefined();
});

it('shares a single picker request per learner and book and drops all versions on edit', async () => {
  const { api } = await import('./api');
  const data = { outline: [{ id: 'a' }], topics: [] };
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => data });
  vi.stubGlobal('fetch', fetchMock);
  await Promise.all([api.getBookTopics('sam', 'book'), api.getBookTopics('sam', 'book')]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe('/play/topics/sam/textbooks/book');
  expect(api.cachedBookTopics('sam', 'book')).toEqual(data);
  expect(api.cachedBookTopics('maya', 'book')).toBeUndefined();
  expect(api.cachedBookTopics('sam', 'other')).toBeUndefined();
  await api.getBookTopics('maya', 'book');
  await api.deleteChapter('book', 1, 'a');
  expect(api.cachedBookTopics('sam', 'book')).toBeUndefined();
  expect(api.cachedBookTopics('maya', 'book')).toBeUndefined();
});

it('targets one chapter with a topic ID from the current outline', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ deleted: 2 }) });
  vi.stubGlobal('fetch', fetchMock);
  const { api } = await import('./api');
  await api.deleteChapter('book', 2, 'topic-3');
  const [url, options] = fetchMock.mock.calls[0];
  expect(new URL(url).pathname).toEqual('/textbooks/book/chapters/2');
  expect(new URL(url).searchParams.get('current_topic_id')).toEqual('topic-3');
  expect(options.method).toBe('DELETE');
});

it('deletes a textbook by ID and passes back the reason if blocked', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ detail: 'Lesson in progress' }) });
  vi.stubGlobal('fetch', fetchMock);
  const { api } = await import('./api');
  await expect(api.deleteTextbook('book-1')).rejects.toThrow('Lesson in progress');
  expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe('/textbooks/book-1');
  expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
});

it('requests generation only when missing for the picker and keeps explicit regeneration separate', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal('fetch', fetchMock);
  const { api } = await import('./api');
  await api.generateLesson('topic', { onlyIfMissing: true });
  await api.generateLesson('topic');
  expect(fetchMock.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?only_if_missing=true', '']);
});

it('sends suggestions, whole books and batches to separate upload endpoints', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal('fetch', fetchMock);
  const { api } = await import('./api');
  const file = new File(['file'], 'unit.pdf');
  await api.inspectPdf(file);
  const full = new FormData();
  full.append('file', file);
  await api.uploadAndChunkTextbook(full);
  const batch = new FormData();
  batch.append('chapters', '[]');
  await api.uploadAndChunkTextbook(batch);
  expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    '/curriculum/inspect-pdf', '/curriculum/upload-textbook', '/curriculum/upload-chapters'
  ]);
});

it('loads child lessons from the configured API and surfaces request errors', async () => {
  vi.stubEnv('VITE_API_URL', 'http://localhost:8001');
  vi.resetModules();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ topics: [{ id: 'ready' }] }) })
    .mockResolvedValueOnce({ ok: false, json: async () => ({ detail: 'Lessons temporarily unavailable' }) });
  vi.stubGlobal('fetch', fetchMock);
  const { api } = await import('./api');
  expect(await api.getPlayTopics('child-1')).toEqual({ topics: [{ id: 'ready' }] });
  expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8001/play/topics/child-1');
  await expect(api.getPlayTopics('child-1')).rejects.toThrow('Lessons temporarily unavailable');
});

it('uses the configured API for lesson loading, scene progress and pausing', async () => {
  vi.stubEnv('VITE_API_URL', 'http://localhost:8001');
  vi.resetModules();
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal('fetch', fetchMock);
  const { api } = await import('./api');
  await api.getSessionDetails('session-1');
  await api.updateSessionScene('session-1', 2);
  await api.pauseSession('session-1', 2);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    'http://localhost:8001/sessions/session-1/details',
    'http://localhost:8001/sessions/session-1/update-scene',
    'http://localhost:8001/sessions/session-1/pause'
  ]);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ scene_index: 2 });
  expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ scene_index: 2 });
});
