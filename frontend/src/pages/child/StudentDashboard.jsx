import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import StudyHeader from './StudyHeader';
import './StudySpace.css';

function Lesson({ topic, busy, onStart, colour }) {
  const locked = !topic.is_unlocked && !topic.is_pending_review;
  const preparing = topic.status === 'generating';
  const resume = topic.has_active_session && !topic.is_mastered;
  const progress = topic.is_mastered ? 100 : topic.study_progress || 0;
  const action = topic.is_mastered ? 'Play again' : resume ? 'Resume lesson' : 'Start Animated Lesson';
  const chapter = topic.chapter_title || topic.chapter_name;
  return (
    <article className="study-lesson" data-colour={colour}>
      <div className="study-lesson-meta">
        <span>{topic.subject_tag} · Chapter {topic.chapter_number}</span>
        <strong>{preparing ? 'Preparing…' : locked ? '🔒 Locked' : topic.is_mastered ? '✓ Completed' : resume ? 'In progress' : 'Ready'}</strong>
      </div>
      <h2>{topic.name}</h2>
      <p>{[topic.textbook_title, chapter !== topic.name && chapter].filter(Boolean).join(' · ')}</p>
      <div className="study-progress">
        <progress value={progress} max="100" aria-label={`${topic.name} progress`} />
        <strong>{progress}%</strong>
      </div>
      {locked ? <p className="study-lock">Pass the previous quiz to unlock this lesson.</p> :
        <button type="button" className="study-play" onClick={onStart} disabled={Boolean(busy) || preparing}>
          {busy === topic.id ? 'Opening…' : preparing ? 'Preparing lesson…' : <>▶ {action}</>}
        </button>}
    </article>
  );
}

export default function StudentDashboard() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get('child_id');
  const [child, setChild] = useState(() => api.getActiveChild());
  const [learners, setLearners] = useState([]);
  const [lessons, setLessons] = useState(null);
  const [subject, setSubject] = useState('');
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  const [startError, setStartError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const starting = useRef(false);
  const mounted = useRef(false);
  const selectedId = requested || child?.id;

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let timer;
    let loading = false;
    async function load(initial) {
      if (loading || cancelled) return;
      loading = true;
      clearTimeout(timer);
      try {
        // The backend verifies ownership. Start both reads together while
        // confirming that a saved or QR-selected learner still belongs here.
        const [kids, result] = await Promise.all([
          initial ? api.getChildren() : null,
          selectedId ? api.getPlayTopics(selectedId).catch(failure => ({ failure })) : null,
        ]);
        if (cancelled) return;
        if (initial) {
          const match = kids.find(k => k.id === selectedId);
          if (!match && requested) throw new Error('This learner is unavailable. Open Study Space from the Parent Dashboard.');
          const current = match || kids[0];
          if (!current) throw new Error('Choose a learner in the Parent Dashboard first.');
          setLearners(kids);
          setChild(current);
          api.setActiveChild(current);
          if (!match) return; // The new selection triggers its own load.
        }
        if (result.failure) throw result.failure;
        const ready = [...(result.topics || []), ...(result.pending_lessons || [])]
          .filter(t => t.has_lesson !== false || t.status === 'generating');
        setLessons(ready);
        setError('');
        if (result.child?.id === selectedId) setChild(result.child);
        if (ready.some(t => t.status === 'generating') || !ready.length) {
          timer = setTimeout(refresh, 6000);
        } else {
          timer = setTimeout(refresh, 30000);
        }
      } catch (err) {
        if (cancelled) return;
        if (initial || [401, 403, 404].includes(err.status)) setError(err.message || 'Could not load lessons.');
        else timer = setTimeout(refresh, 15000);
      } finally {
        loading = false;
      }
    }
    function refresh() {
      if (!document.hidden && selectedId) load(false);
    }
    load(true);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      mounted.current = false;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [selectedId, requested, attempt]);

  async function start(topic) {
    if (starting.current || !child || child.id !== selectedId) return;
    starting.current = true;
    setStartError('');
    setOpening(topic.id);
    try {
      const session = await api.startOrResumeSession(child.id, topic.id);
      if (!mounted.current) return;
      if (!session.session_id) throw new Error('Could not open this lesson. Please try again.');
      navigate(`/play/session/${session.session_id}`);
    } catch (err) {
      setStartError(err.message || 'Could not open this lesson. Please try again.');
    } finally {
      starting.current = false;
      setOpening('');
    }
  }

  const subjects = new Map();
  for (const lesson of lessons || []) {
    const name = lesson.subject_tag?.trim();
    if (name && !subjects.has(name.toLowerCase())) subjects.set(name.toLowerCase(), name);
  }
  const filter = subjects.has(subject) ? subject : '';
  const visible = filter ? lessons.filter(t => t.subject_tag?.trim().toLowerCase() === filter) : lessons;
  return (
    <main className="study-page">
      <StudyHeader child={child} learners={learners} busy={Boolean(opening)}
        onSelect={kid => {
          setError('');
          setStartError('');
          setSubject('');
          setLessons(null);
          setChild(kid);
          api.setActiveChild(kid);
          if (requested) setParams({ child_id: kid.id }, { replace: true });
        }} />
      <section className="study-paper">
        <h1>Kids’ Study Space</h1>
        <div className="study-filters">
          <div role="group" aria-label="Filter by subject">
            <button type="button" aria-pressed={!filter} onClick={() => setSubject('')}>All Subjects</button>
            {[...subjects].map(([key, name]) =>
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setSubject(key)}>{name}</button>)}
          </div>
          <span className="study-stars">⭐ {child?.total_stars || 0} {child?.total_stars === 1 ? 'star' : 'stars'}</span>
        </div>
        {startError && <p role="alert">{startError}</p>}
        {error ? (
          <div className="study-message" role="alert">
            <p>{error}</p>
            <button className="study-play" onClick={() => {
              setLessons(null);
              setError('');
              setAttempt(n => n + 1);
            }}>Try loading lessons again</button>
          </div>
        ) : !visible ? (
          <div className="study-message" role="status">Loading your lessons…</div>
        ) : !visible.length ? (
          <div className="study-message">
            <span aria-hidden="true">📚</span>
            <h2>Your lessons will appear here</h2>
            <p>Ask a parent to open Pick What to Learn, choose a topic and press Start / Continue.</p>
          </div>
        ) : (
          <div className="study-grid">
            {visible.map((topic, index) =>
              <Lesson key={topic.id} topic={topic} colour={index % 4} busy={opening} onStart={() => start(topic)} />)}
          </div>
        )}
      </section>
    </main>
  );
}
