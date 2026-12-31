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
  await expect(api.rebuildTopics('book', 'topic')).rejects.toThrow('view-only');
  await expect(api.generateLesson('topic')).rejects.toThrow('view-only');
  await expect(api.generateLesson('topic', { onlyIfMissing: true })).rejects.toThrow('view-only');
  await expect(api.updateSessionScene('session', 1)).rejects.toThrow('view-only');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  api.logout();
  expect(sessionStorage.getItem('dotlink_token')).toBeNull();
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
