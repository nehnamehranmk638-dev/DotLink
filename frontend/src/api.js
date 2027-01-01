export const cloudPreview = import.meta.env.DEV && import.meta.env.MODE === 'cloud-preview';
const liveApi = 'https://dotlink-backend.onrender.com';
const defaultBase = import.meta.env.DEV ? 'http://localhost:8000' : liveApi;
let rawApiBase = cloudPreview ? liveApi : (import.meta.env.VITE_API_URL || defaultBase);
if (rawApiBase && !rawApiBase.startsWith('http://') && !rawApiBase.startsWith('https://')) {
  rawApiBase = `https://${rawApiBase}`;
}
const API_BASE = rawApiBase.replace(/\/+$/, '');
const storage = cloudPreview ? sessionStorage : localStorage;

// In the optional local preview the only POST is the normal parent login.
function request(path, options = {}) {
  const method = options.method || 'GET';
  if (cloudPreview && method !== 'GET' && !(method === 'POST' && path === '/auth/login')) {
    throw new Error('This preview is view-only. Use the live site to make changes.');
  }
  return fetch(API_BASE + path, options);
}

function getAuthHeader() {
  const token = storage.getItem('dotlink_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// Keep recent library reads in this tab's memory only. Views can paint the
// last result immediately while refreshing it, and share an in-flight request.
const library = new Map();
const libraryLifetime = 2 * 60 * 1000;
let libraryToken;
let openedSession;
function currentLibrary() {
  const token = storage.getItem('dotlink_token');
  if (token !== libraryToken) {
    library.clear();
    libraryToken = token;
  }
  return library;
}

function cachedList(path) {
  const entry = currentLibrary().get(path);
  return entry?.expires > Date.now() ? entry.items : undefined;
}

function readList(path, fallback) {
  const cache = currentLibrary();
  const owner = libraryToken;
  let entry = cache.get(path);
  if (entry?.pending) return entry.pending;
  entry = entry || {};
  cache.set(path, entry);
  entry.pending = request(path, { headers: getAuthHeader() }).then(async res => {
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      if (cache.get(path) === entry) {
        if ([401, 403].includes(res.status)) cache.clear();
        if (res.status === 404) cache.delete(path);
      }
      throw Object.assign(new Error(formatErrorMessage(err, fallback)), { status: res.status });
    }
    const items = await res.json();
    if (storage.getItem('dotlink_token') !== owner) {
      throw Object.assign(new Error('Your login has changed. Please reload.'), { status: 401 });
    }
    // Clearing a key detaches its pending response from future reads.
    entry.items = items;
    entry.expires = Date.now() + libraryLifetime;
    return items;
  }).finally(() => { entry.pending = null; });
  return entry.pending;
}

const topicsPath = id => `/textbooks/${encodeURIComponent(id)}/topics`;
const bookPlayPath = (childId, bookId) =>
  `/play/topics/${encodeURIComponent(childId)}/textbooks/${encodeURIComponent(bookId)}`;

function invalidateOutline(bookId) {
  library.delete(topicsPath(bookId));
  for (const path of library.keys()) {
    if (path.startsWith('/play/topics/') && path.endsWith(`/textbooks/${encodeURIComponent(bookId)}`)) {
      library.delete(path);
    }
  }
}

export function formatErrorMessage(err, fallback = 'Operation failed') {
  if (!err) return fallback;
  if (typeof err.detail === 'string') return err.detail;
  if (Array.isArray(err.detail)) {
    return err.detail
      .map((item) => {
        if (typeof item === 'string') return item;
        const field = item.loc && item.loc.length > 1 ? item.loc[item.loc.length - 1] : '';
        const msg = item.msg || 'Validation error';
        return field ? `${field}: ${msg}` : msg;
      })
      .join(', ');
  }
  if (err.detail && typeof err.detail === 'object') {
    return err.detail.msg || JSON.stringify(err.detail);
  }
  if (typeof err.message === 'string') return err.message;
  return fallback;
}

export const api = {
  // Auth
  async signup(name, email, password, consentGiven) {
    const res = await request(`/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password, consent_given: consentGiven })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Signup failed'));
    }
    const data = await res.json();
    storage.setItem('dotlink_token', data.access_token);
    storage.setItem('dotlink_user', JSON.stringify(data.user));
    return data;
  },

  async login(email, password) {
    const res = await request(`/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Login failed'));
    }
    const data = await res.json();
    storage.setItem('dotlink_token', data.access_token);
    storage.setItem('dotlink_user', JSON.stringify(data.user));
    return data;
  },

  logout() {
    openedSession = undefined;
    library.clear();
    libraryToken = undefined;
    storage.removeItem('dotlink_token');
    storage.removeItem('dotlink_user');
    storage.removeItem('dotlink_active_child');
  },

  getUser() {
    const u = storage.getItem('dotlink_user');
    return u ? JSON.parse(u) : null;
  },

  getActiveChild() {
    const c = storage.getItem('dotlink_active_child');
    return c ? JSON.parse(c) : null;
  },

  setActiveChild(child) {
    storage.setItem('dotlink_active_child', JSON.stringify(child));
  },

  // Children
  async getChildren() {
    return readList('/children', 'Failed to fetch children');
  },

  async createChild(childData) {
    const res = await request(`/children`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(childData)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to create child profile'));
    }
    return res.json();
  },

  async getQuizQuestions(sessionId, quizSet) {
    const response = await request(`/sessions/${sessionId}/quiz-questions?quiz_set=${quizSet}`, { headers: getAuthHeader() });
    if (!response.ok) throw new Error('Could not load your quiz. Please try again.');
    return response.json();
  },

  // Curriculum & Textbooks
  async inspectPdf(file, signal) {
    const form = new FormData();
    form.append('file', file);
    const res = await request('/curriculum/inspect-pdf', {
      method: 'POST', headers: getAuthHeader(), body: form, signal
    });
    if (!res.ok) throw new Error('Enter the PDF details manually.');
    return res.json();
  },

  async uploadAndChunkTextbook(formData) {
    const endpoint = formData.has('chapters') ? 'upload-chapters' : 'upload-textbook';
    const res = await request(`/curriculum/${endpoint}`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
      body: formData
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to upload and chunk textbook'));
    }
    const data = await res.json();
    library.delete('/textbooks');
    invalidateOutline(data.textbook_id);
    return data;
  },

  async fetchAndChunk(formData) {
    const res = await request(`/ncert/fetch-and-chunk`, {
      method: 'POST',
      headers: { ...getAuthHeader() },
      body: formData
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to fetch and chunk NCERT chapter'));
    }
    library.clear();
    return res.json();
  },

  cachedTextbooks: () => cachedList('/textbooks'),
  cachedTopics: id => cachedList(topicsPath(id)),

  getTextbooks() {
    return readList('/textbooks', 'Failed to fetch textbooks');
  },

  async deleteTextbook(textbookId) {
    const res = await request(`/textbooks/${encodeURIComponent(textbookId)}`, {
      method: 'DELETE', headers: getAuthHeader()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Could not delete the textbook. Please try again.'));
    }
    const books = cachedList('/textbooks');
    invalidateOutline(textbookId);
    library.delete('/textbooks');
    if (books) library.set('/textbooks', {
      items: books.filter(b => b.id !== textbookId), expires: Date.now() + libraryLifetime
    });
    return res.json();
  },

  async deleteChapter(textbookId, chapterNumber, currentTopicId) {
    const query = new URLSearchParams({ current_topic_id: currentTopicId });
    const res = await request(`/textbooks/${encodeURIComponent(textbookId)}/chapters/${chapterNumber}?${query}`, {
      method: 'DELETE', headers: getAuthHeader()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Could not delete the chapter. Please try again.'));
    }
    invalidateOutline(textbookId);
    library.delete('/textbooks');
    return res.json();
  },

  async deleteTopic(bookId, chapterNumber, topicId, lastTopic) {
    const path = `/textbooks/${encodeURIComponent(bookId)}/chapters/${chapterNumber}/topics/${encodeURIComponent(topicId)}`;
    const res = await request(`${path}?last_topic=${Boolean(lastTopic)}`, { method: 'DELETE', headers: getAuthHeader() });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Could not delete the topic. Please try again.'));
    }
    invalidateOutline(bookId);
    if (lastTopic) library.delete('/textbooks');
    return res.json();
  },

  getTopics(textbookId) {
    return readList(topicsPath(textbookId), 'Failed to fetch topics');
  },

  async rebuildTopics(textbookId, currentTopicId) {
    const query = new URLSearchParams({ current_topic_id: currentTopicId });
    const res = await request(`/textbooks/${textbookId}/rebuild-topics?${query}`, {
      method: 'POST',
      headers: getAuthHeader()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to rebuild topics'));
    }
    invalidateOutline(textbookId);
    return res.json();
  },

  async getTopic(topicId) {
    const res = await request(`/topics/${topicId}`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to fetch topic'));
    }
    return res.json();
  },

  async generateLesson(topicId, { onlyIfMissing = false } = {}) {
    const query = onlyIfMissing ? '?only_if_missing=true' : '';
    const res = await request(`/topics/${topicId}/generate${query}`, {
      method: 'POST',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to trigger lesson generation'));
    }
    return res.json();
  },

  async getAgentSteps(topicId) {
    const res = await request(`/topics/${topicId}/agent-steps`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to fetch agent trace'));
    }
    return res.json();
  },

  async getLessonBundle(topicId) {
    const res = await request(`/topics/${topicId}/lesson-bundle`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to fetch lesson bundle'));
    }
    return res.json();
  },

  async updateLessonBundle(topicId, patch) {
    const res = await request(`/topics/${topicId}/lesson-bundle`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(patch)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to update lesson bundle'));
    }
    return res.json();
  },

  async getQuestions(topicId) {
    const res = await request(`/topics/${topicId}/questions`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to fetch questions'));
    }
    return res.json();
  },

  async patchQuestion(questionId, patch) {
    const res = await request(`/questions/${questionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(patch)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to update question'));
    }
    return res.json();
  },

  async deleteQuestion(questionId) {
    const res = await request(`/questions/${questionId}`, {
      method: 'DELETE',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to delete question'));
    }
    return res.json();
  },

  async getSourcePages(topicId) {
    const res = await request(`/topics/${topicId}/source-pages`, {
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to fetch source pages'));
    }
    return res.json();
  },

  async approveTopic(topicId) {
    const res = await request(`/topics/${topicId}/approve`, {
      method: 'POST',
      headers: { ...getAuthHeader() }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Approval blocked'));
    }
    return res.json();
  },

  // Sessions & Live Adaptive Interaction
  cachedBookTopics: (childId, bookId) => cachedList(bookPlayPath(childId, bookId)),

  getBookTopics(childId, bookId) {
    return readList(bookPlayPath(childId, bookId), 'Could not load chapters and progress.');
  },

  async getPlayTopics(childId) {
    return readList(`/play/topics/${encodeURIComponent(childId)}`, 'Could not load lessons');
  },

  async startOrResumeSession(childId, topicId) {
    const owner = storage.getItem('dotlink_token');
    const res = await request(`/sessions/start-or-resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ child_id: childId, topic_id: topicId })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to start/resume session'));
    }
    const data = await res.json();
    if (owner !== storage.getItem('dotlink_token')) throw new Error('Your login has changed. Please reload.');
    if (data.child_id === childId && data.topic_id === topicId && data.lesson_bundle?.highlighted_words) {
      openedSession = { owner, data, expires: Date.now() + 15000 };
    }
    return data;
  },

  async getSessionDetails(sessionId) {
    // Share the start response only with this navigation, including StrictMode's second mount.
    const recent = openedSession;
    if (recent && recent.data.session_id === sessionId && recent.expires > Date.now()
        && recent.owner === storage.getItem('dotlink_token') && recent.data.child_id === api.getActiveChild()?.id) {
      queueMicrotask(() => { if (openedSession === recent) openedSession = undefined; });
      const { lesson_bundle, ...session } = recent.data;
      return { ...session, ...lesson_bundle };
    }
    const res = await request(`/sessions/${sessionId}/details`, { headers: getAuthHeader() });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Could not load this lesson'));
    }
    return res.json();
  },

  async getTutorMove(sessionId, turn, signal) {
    const res = await request(`/sessions/${sessionId}/tutor`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(turn), signal
    });
    if (!res.ok) throw new Error('Tutor unavailable');
    return res.json();
  },

  async updateSessionScene(sessionId, sceneIndex) {
    const res = await request(`/sessions/${sessionId}/update-scene`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ scene_index: sceneIndex })
    });
    if (!res.ok) throw new Error('Could not save lesson progress');
    return res.json();
  },

  async pauseSession(sessionId, sceneIndex) {
    const res = await request(`/sessions/${sessionId}/pause`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ scene_index: sceneIndex })
    });
    if (!res.ok) throw new Error('Could not pause this lesson');
    return res.json();
  },

  async adaptiveInteract(payload) {
    const res = await request(`/api/adaptive/interact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to evaluate interaction'));
    }
    return res.json();
  },

  async postIdle(sessionId, payload) {
    const res = await request(`/api/sessions/${sessionId}/idle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(payload)
    });
    return res.json();
  },

  async postHeartbeat(sessionId) {
    const res = await request(`/api/sessions/${sessionId}/heartbeat`, {
      method: 'POST',
      headers: { ...getAuthHeader() }
    });
    return res.json();
  },

  async submitQuiz(sessionId, payload) {
    const res = await request(`/api/sessions/${sessionId}/quiz-submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(formatErrorMessage(err, 'Failed to submit quiz'));
    }
    return res.json();
  },

  async getAnalytics(childId) {
    return readList(`/api/analytics/${encodeURIComponent(childId)}`, 'Failed to fetch analytics');
  },

  getLiveStreamUrl(childId) {
    const token = storage.getItem('dotlink_token') || '';
    return `${API_BASE}/api/live/${childId}?token=${encodeURIComponent(token)}`;
  }
};
