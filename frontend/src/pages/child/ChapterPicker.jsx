import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, cloudPreview } from '../../api';
import { groupBySubject } from '../../utils/subjectFolders';
import LibraryRow from './LibraryRow';
import './ChapterPicker.css';

// The picker snapshot includes ungenerated topics as well as the learner's
// progress and the version of each chapter currently available to play.
function buildChapters(outline, play) {
  const playable = new Map([...(play.pending_lessons || []), ...(play.topics || [])].map(t => [t.id, t]));
  const byChapter = new Map();
  for (const topic of outline) {
    const number = topic.chapter_number || 1;
    if (!byChapter.has(number)) byChapter.set(number, []);
    byChapter.get(number).push(topic);
  }
  return [...byChapter].sort(([a], [b]) => a - b).map(([number, rows]) => {
    const live = rows.find(row => playable.has(row.id));
    const version = live ? live.version || 1 : Math.max(...rows.map(t => t.version || 1));
    const topics = rows.filter(t => (t.version || 1) === version)
      .sort((a, b) => a.topic_number - b.topic_number || a.start_page - b.start_page)
      .map(t => {
        const lesson = playable.get(t.id);
        return {
          ...t,
          status: lesson?.status === 'generating' ? 'generating' : t.status,
          lesson: lesson?.has_lesson === false ? undefined : lesson,
        };
      });
    const first = topics[0];
    const title = (first.chapter_title || first.chapter_name || '').replace(/^chapter\s*\d+[:\s-]*/i, '');
    const total = topics.reduce((sum, t) => sum + progressOf(t), 0);
    return { number, title, topics, progress: Math.round(total / topics.length) };
  });
}

function progressOf(topic) {
  if (topic.lesson?.is_mastered) return 100;
  return Math.max(0, Math.min(100, topic.lesson?.study_progress || 0));
}

function SubjectCover({ folder, onClick }) {
  return (
    <button className="pick-subject" type="button" onClick={onClick}>
      <span className="pick-notebook" aria-hidden="true">
        <span className="pick-cover">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="#f28c28">
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
          </svg>
        </span>
      </span>
      {folder.name}
    </button>
  );
}

function Steps({ folder, book, chapter, select }) {
  const steps = [
    { name: 'All subjects', path: {} },
    { name: folder.name, path: { subject: folder.key } },
  ];
  if (book) steps.push({ name: book.title, path: { subject: folder.key, book: book.id } });
  if (chapter) steps.push({ name: `Chapter ${chapter.number}` });
  return (
    <nav className="pick-steps" aria-label="Learning path">
      {steps.map(({ name, path }, index) => (
        <React.Fragment key={index}>
          {index > 0 && <span aria-hidden="true">›</span>}
          {index === steps.length - 1
            ? <strong aria-current="page">{name}</strong>
            : <button type="button" onClick={() => select(path)}>{name}</button>}
        </React.Fragment>
      ))}
    </nav>
  );
}

function Progress({ value, label }) {
  return (
    <div className="pick-progress">
      <div role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${value}%` }} />
      </div>
      <strong>{value}%</strong>
    </div>
  );
}

function topicStatus(topic) {
  if (topic.status === 'generating') return 'Generating…';
  if (!topic.lesson) return 'Lesson needed';
  if (topic.lesson.is_mastered) return 'Completed';
  if (!topic.lesson.is_unlocked) return 'Locked';
  if (topic.lesson.has_active_session || progressOf(topic)) return 'In progress';
  return 'Ready';
}

function TopicProgress({ topic, child, onQueued, checking }) {
  const navigate = useNavigate();
  const [phase, setPhase] = useState('idle');
  const requesting = useRef(false);
  const [error, setError] = useState('');
  const lesson = topic.lesson;
  const seconds = lesson?.focus_seconds || 0;
  const minutes = Math.round(seconds / 60);
  const duration = seconds > 0 && minutes === 0 ? 'Less than a minute' : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const generating = topic.status === 'generating';
  const unlocked = lesson?.is_unlocked;
  const canStart = child && !cloudPreview && !checking && (!lesson || unlocked);
  const preparing = phase === 'requesting' || phase === 'waiting';
  const start = async () => {
    if (!canStart || phase !== 'idle' || requesting.current) return;
    setError('');
    if (generating) return setPhase('waiting');
    if (lesson) return setPhase('opening');
    requesting.current = true;
    setPhase('requesting');
    try {
      await api.generateLesson(topic.id, { onlyIfMissing: true });
      onQueued(topic.id);
      setPhase('waiting');
    } catch (err) {
      setError(err.message || 'Could not prepare this lesson. Please try again.');
      setPhase('idle');
    } finally {
      requesting.current = false;
    }
  };

  // Only the expanded topic remembers the click. Leaving it cancels auto-open
  // while the book continues to track any background jobs.
  if (phase === 'waiting' && !generating) {
    if (unlocked == null) setError('Could not generate the lesson and quiz. Select Start / Continue to retry.');
    setPhase(unlocked ? 'opening' : 'idle');
  }

  useEffect(() => {
    if (phase !== 'waiting') return;
    const timer = setTimeout(() => {
      setError('This is taking longer than usual. Select Start / Continue to check again.');
      setPhase('idle');
    }, 180000);
    return () => clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== 'opening') return;
    let cancelled = false;
    api.startOrResumeSession(child.id, topic.id).then(session => {
      if (!cancelled) navigate(`/play/session/${session.session_id}`);
    }).catch(err => {
      if (cancelled) return;
      setError(err.message || 'Could not start this lesson. Please try again.');
      setPhase('idle');
    });
    return () => { cancelled = true; };
  }, [phase, child, topic.id, navigate]);

  let message = topicStatus(topic);
  if (cloudPreview) message = 'This preview is view-only. Use the live site to start lessons.';
  else if (checking) message = 'Checking progress…';
  else if (!child) message = 'Choose a learner in Study Space to start.';
  else if (preparing) message = 'Preparing your lesson and quiz. Your lesson will open when ready.';
  else if (generating) message = 'Your lesson and quiz are being prepared.';
  else if (!lesson) message = 'Start to generate your lesson and quiz.';
  else if (!lesson.is_unlocked) message = 'Pass the previous lesson’s quiz to unlock this topic.';
  else if (lesson.is_mastered) message = 'Completed! Great job. 🏆';
  else if (!progressOf(topic) && !lesson.has_active_session) message = 'Ready to dive in? 🚀';

  return (
    <section className="pick-detail" aria-label="Topic progress">
      {!checking && <Progress label="Topic progress" value={progressOf(topic)} />}
      <p aria-live="polite">{!checking && `${duration} studied · `}{message}</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="pick-start" disabled={!canStart || phase !== 'idle'} onClick={start}>
        {preparing ? 'Preparing…' : phase === 'opening' ? 'Opening…' : 'Start / Continue'}
      </button>
    </section>
  );
}

function BookContents({ folder, book, child, path, select, notify }) {
  const [chapters, setChapters] = useState(() => {
    const saved = child && api.cachedBookTopics(child.id, book.id);
    if (saved) return buildChapters(saved.outline, saved);
    // A recently viewed upload can supply headings, but only the learner's
    // snapshot can tell us which replacement versions and locks are current.
    const outline = api.cachedTopics(book.id);
    if (!outline?.length || outline.some(t => t.version > 1)) return null;
    return buildChapters(outline, {});
  });
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const chapter = chapters?.find(item => item.number === path.chapter);
  const shortChapter = chapter?.topics.length === 1 && chapter.topics[0].name === chapter.title;
  function removeTopic(topic, message) {
    const last = chapter.topics.length === 1;
    setChapters(current => current.flatMap(ch => {
      if (ch.number !== chapter.number) return [ch];
      return last ? [] : [{ ...ch, topics: ch.topics.filter(t => t.id !== topic.id) }];
    }));
    if (last) select({ subject: folder.key, book: book.id }, true);
    else if (path.topic === topic.id) select({ ...path, topic: null }, true);
    notify(message);
    setChecking(true);
    setAttempt(value => value + 1);
  }
  function watchGeneration(id) {
    setChapters(current => current.map(ch => ({
      ...ch,
      topics: ch.topics.map(t => t.id === id ? { ...t, status: 'generating' } : t),
    })));
    setAttempt(value => value + 1);
  }
  useEffect(() => {
    let cancelled = false;
    let timer;
    async function load() {
      try {
        const play = child
          ? await api.getBookTopics(child.id, book.id)
          : { outline: await api.getTopics(book.id) };
        if (cancelled) return;
        const result = buildChapters(play.outline, play);
        setChapters(result);
        setChecking(false);
        setError('');
        if (result.some(ch => ch.topics.some(t => t.status === 'generating'))) {
          timer = setTimeout(load, 5000);
        }
      } catch (err) {
        if (!cancelled) setError(err.message || 'Could not load chapters and progress.');
      }
    }
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [book.id, child, attempt]);

  return (
    <>
      <Steps folder={folder} book={book} chapter={chapter} select={select} />
      {error ? (
        <p role="alert">{error} <button type="button" onClick={() => { setError(''); setAttempt(attempt + 1); }}>Try again</button></p>
      ) : !chapters ? (
        <p role="status">Loading chapters…</p>
      ) : !chapters.length ? (
        <p>No chapters have been added to this book yet.</p>
      ) : !chapter ? (
        <div className="pick-list" role="group" aria-label="Chapters">
          {chapters.map(ch => (
            <LibraryRow key={ch.topics[0].id} book={book} chapter={ch} disableDelete={checking}
              onOpen={() => select({ subject: folder.key, book: book.id, chapter: ch.number })}
              onDeleted={message => {
                setChapters(current => current.filter(item => item.number !== ch.number));
                notify(message);
                setChecking(true);
                // Cancel any old poll and refresh the remaining lessons' unlock state.
                setAttempt(value => value + 1);
              }}>
              <span>
                <small>Chapter {ch.number} · {ch.topics.length} {ch.topics.length === 1 ? 'topic' : 'topics'}</small>
                {ch.title || ch.topics[0].name}
              </span>
              {checking ? <small>Updating…</small>
                : <Progress value={ch.progress} label={`Chapter ${ch.number} progress`} />}
              <span aria-hidden="true">›</span>
            </LibraryRow>
          ))}
        </div>
      ) : (
        <div className="pick-list" role="group" aria-label="Topics">
          {chapter.title && !shortChapter && <h2>{chapter.title}</h2>}
          {chapter.topics.map((topic, index) => {
            const expanded = shortChapter || path.topic === topic.id;
            return (
              <div key={topic.id} className="pick-topic">
                <LibraryRow book={book} chapter={chapter} topic={topic} expanded={expanded}
                  disableDelete={checking || topic.status === 'generating'}
                  onDeleted={message => removeTopic(topic, message)}
                  onOpen={shortChapter ? undefined : () => select({ ...path, topic: expanded ? null : topic.id }, true)}>
                  {shortChapter ? chapter.title : <>
                  <span>
                    <small>Topic {chapter.number}.{topic.topic_number || index + 1} · {checking ? 'Updating…' : topicStatus(topic)}</small>
                    {topic.name.replace(/^Topic\s*\d+(?:\.\d+)?[:\s-]+/i, '')}
                  </span>
                  {!checking && !expanded && <strong>{progressOf(topic)}%</strong>}
                  <span aria-hidden="true">{expanded ? '−' : '+'}</span>
                  </>}
                </LibraryRow>
                {expanded && <TopicProgress topic={topic} child={child} checking={checking} onQueued={watchGeneration} />}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

export default function ChapterPicker() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const path = state?.picker || {};
  const [child, setChild] = useState(() => api.getActiveChild());
  const [folders, setFolders] = useState(() => {
    const saved = api.cachedTextbooks();
    return saved ? groupBySubject(saved) : null;
  });
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const folder = folders?.find(item => item.key === path.subject);
  const book = folder?.books.find(item => item.id === path.book);
  const select = (picker, replace = false) => {
    setNotice('');
    navigate('/chapters', { state: { picker }, replace });
  };

  function removeBook(item, message) {
    const remaining = folders.flatMap(group => group.books).filter(b => b.id !== item.id);
    setFolders(groupBySubject(remaining));
    if (folder.books.length === 1) select({}, true);
    setNotice(message);
    setAttempt(value => value + 1);
  }

  useEffect(() => {
    let cancelled = false;
    async function loadLibrary() {
      try {
        const [books, kids] = await Promise.all([
          api.getTextbooks(),
          api.getActiveChild() ? [] : api.getChildren(),
        ]);
        if (cancelled) return;
        if (kids.length) {
          api.setActiveChild(kids[0]);
          setChild(kids[0]);
        }
        setFolders(groupBySubject(books));
      } catch (err) {
        if (!cancelled) setError(err.message || 'Could not load your textbooks.');
      }
    }
    loadLibrary();
    return () => { cancelled = true; };
  }, [attempt]);

  return (
    <main className="pick-page">
      <header className="pick-header">
        <button type="button" onClick={() => navigate(cloudPreview ? '/curriculum' : '/dashboard')}>
          {cloudPreview ? '← Uploaded Textbooks' : '← Parent Hub'}
        </button>
        {child && <span>👧 {child.name} (Grade {child.grade})</span>}
        {cloudPreview
          ? <strong>View only</strong>
          : <button type="button" className="pick-study" onClick={() => navigate('/play')}>Study Space →</button>}
      </header>
      <div className="pick-card">
        <h1>Choose a Topic</h1>
        {notice && <p role="status">{notice}</p>}
        {error ? (
          <p role="alert">{error} <button type="button" onClick={() => { setError(''); setAttempt(attempt + 1); }}>Try again</button></p>
        ) : !folders ? (
          <p role="status">Loading subjects…</p>
        ) : !folders.length ? (
          <div className="pick-empty">
            <p>No textbooks have been uploaded yet.</p>
            {!cloudPreview && <button type="button" onClick={() => navigate('/curriculum')}>Upload a Lesson</button>}
          </div>
        ) : !folder ? (
          <div className="pick-subjects" role="group" aria-label="Subject folders">
            {folders.map(item => (
              <SubjectCover key={item.key} folder={item} onClick={() => select({ subject: item.key })} />
            ))}
          </div>
        ) : !book ? (
          <>
            <Steps folder={folder} select={select} />
            <div className="pick-list" role="group" aria-label="Textbooks">
              {folder.books.map(item => (
                <LibraryRow key={item.id} book={item} onDeleted={message => removeBook(item, message)}
                  onOpen={() => select({ subject: folder.key, book: item.id })}>
                  <span>{item.title}</span>
                  <strong>Grade {item.grade}</strong>
                  <span aria-hidden="true">›</span>
                </LibraryRow>
              ))}
            </div>
          </>
        ) : (
          <BookContents key={`${book.id}:${child?.id}`} folder={folder} book={book} path={path} child={child} select={select} notify={setNotice} />
        )}
      </div>
    </main>
  );
}
