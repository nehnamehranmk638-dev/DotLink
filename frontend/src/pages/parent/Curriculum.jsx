import React, { useCallback, useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { animate, createTimeline } from 'animejs';
import { api, cloudPreview } from '../../api';
import './Curriculum.css';

const AVAILABLE_TAGS = [
  'Maths',
  'Science',
  'History',
  'Geography',
  'English',
  'EVS',
  'Hindi',
  'Social Studies'
];

function groupBySubject(books) {
  const folders = new Map();
  for (const book of books) {
    const label = book.subject_tag?.trim().replace(/\s+/g, ' ') || 'Uncategorised';
    const key = label.toLowerCase();
    if (!folders.has(key)) {
      const name = AVAILABLE_TAGS.find(tag => tag.toLowerCase() === key) || label;
      folders.set(key, { key, name, books: [] });
    }
    folders.get(key).books.push(book);
  }
  return [...folders.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function SubjectFolders({ folders, openFolder, onSelect, disabled }) {
  return (
    <div className="curriculum-folders" role="group" aria-label="Subject folders">
      {folders.map(folder => {
        const open = openFolder === folder;
        const count = folder.books.length;
        const bookCount = `${count} ${count === 1 ? 'book' : 'books'}`;
        return (
          <button
            type="button"
            className="curriculum-folder"
            key={folder.key}
            aria-label={`${folder.name} ${bookCount}`}
            aria-expanded={open}
            aria-controls={open ? 'subject-books' : undefined}
            disabled={disabled}
            onClick={() => onSelect(open ? null : folder.key)}
          >
            <svg aria-hidden="true" width="38" height="34" viewBox="0 0 40 34" fill="none">
              <path d="M2 8a5 5 0 0 1 5-5h8l5 5h13a4 4 0 0 1 4 4v14a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5Z" fill="currentColor" />
              <rect x="6" y="10" width="27" height="13" rx="2" fill="white" />
              <path d="M2 15a3 3 0 0 1 3-3h30a3 3 0 0 1 3 3l-2 12a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z" fill={open ? '#a7dbb2' : '#d8b4fe'} />
            </svg>
            <span>
              {folder.name}
              <small>{bookCount}</small>
            </span>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d={open ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        );
      })}
    </div>
  );
}

function pageRange(start, end) {
  return start === end ? `Page ${start}` : `Pages ${start}–${end}`;
}

function outlineMessage(result) {
  const chapters = result.chapters?.length || 1;
  const topics = result.topics?.length || 0;
  const counts = `${chapters} ${chapters === 1 ? 'chapter' : 'chapters'} and ${topics} ${topics === 1 ? 'topic' : 'topics'}`;
  if (result.outline_method === 'fallback') {
    return `Found ${counts}. Some sections used local analysis because AI results were unavailable or could not be verified. You can retry with Rebuild topics.`;
  }
  const method = result.outline_method === 'ai' ? 'AI and textbook structure' : 'textbook structure';
  return `Found ${counts} using ${method}.`;
}

export default function Curriculum() {
  const navigate = useNavigate();
  const [activeChild, setActiveChild] = useState(() => api.getActiveChild());
  const [textbooks, setTextbooks] = useState([]);
  const [loadingBooks, setLoadingBooks] = useState(true);
  const [subjectKey, setSubjectKey] = useState(null);
  const [bookId, setBookId] = useState(null);
  const folders = groupBySubject(textbooks);
  const openFolder = folders.find(folder => folder.key === subjectKey);
  const selectedTextbook = openFolder?.books.find(book => book.id === bookId);
  const [topics, setTopics] = useState([]);
  const [loadingTopics, setLoadingTopics] = useState(false);
  const [topicError, setTopicError] = useState('');
  const selection = useRef(0);
  const lastUpload = useRef(null);

  // Upload & Tag State
  const [pdfFile, setPdfFile] = useState(null);
  const [tag, setTag] = useState('Maths');
  const [grade, setGrade] = useState(activeChild?.grade || 4);
  const [showTagUI, setShowTagUI] = useState(false);
  const [isAnimating, setIsAnimating] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [loadingAction, setLoadingAction] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [curriculumError, setCurriculumError] = useState('');

  // Chapter Accordion State
  const [expandedChapters, setExpandedChapters] = useState({ 1: true });

  // Agent Steps Trace Modal
  const [selectedTopicSteps, setSelectedTopicSteps] = useState(null);
  const [traceLogs, setTraceLogs] = useState([]);

  const fileInputRef = useRef(null);

  const loadBooks = useCallback(() => {
    return api.getTextbooks().then(books => {
      const recent = lastUpload.current;
      setTextbooks(recent && !books.some(book => book.id === recent.id) ? [recent, ...books] : books);
      setCurriculumError('');
    }).catch(err => {
      setCurriculumError(`Couldn't load your textbooks. ${err.message || 'Please try again.'}`);
    }).finally(() => setLoadingBooks(false));
  }, []);

  useEffect(() => {
    loadBooks();
    if (!api.getActiveChild()) {
      api.getChildren().then(kids => {
        if (!kids?.length) return;
        api.setActiveChild(kids[0]);
        setActiveChild(kids[0]);
        setGrade(kids[0].grade || 4);
      }).catch(err => setErrorMessage(err.message));
    }
  }, [loadBooks]);

  const handleSelectSubject = (key) => {
    selection.current++;
    setSubjectKey(key);
    setBookId(null);
    setTopics([]);
    setTopicError('');
    setLoadingTopics(false);
  };

  const handleSelectTextbook = async (tb) => {
    const request = ++selection.current;
    const cached = lastUpload.current?.id === tb.id ? lastUpload.current.topics : null;
    setBookId(tb.id);
    setTopics(cached || []);
    setExpandedChapters({ 1: true });
    setLoadingTopics(!cached);
    setTopicError('');
    try {
      const topList = await api.getTopics(tb.id);
      if (request !== selection.current) return;
      setTopics(topList || []);
      if (cached) lastUpload.current = null;
    } catch (err) {
      if (request === selection.current) {
        setTopicError(`Couldn't load chapters for "${tb.title}". ${err.message || 'Please try again.'}`);
      }
    } finally {
      if (request === selection.current) setLoadingTopics(false);
    }
  };

  // Play Upload Animation upon File Selection
  const triggerUploadAnimation = (file) => {
    if (isAnimating) return;
    setIsAnimating(true);
    setPdfFile(file);
    setErrorMessage('');

    // Reset anime element values
    animate('.ring-fill', { strokeDashoffset: 226, duration: 0 });
    animate('.icon-check', { opacity: 0, scale: 0, duration: 0 });
    animate('.icon-arrow', { opacity: 1, scale: 1, translateY: 0, duration: 0 });
    animate('.moving-file', { translateX: 0, translateY: 0, scale: 1, opacity: 0, duration: 0 });

    const tl = createTimeline({
      ease: 'outExpo',
      onComplete: () => {
        setIsAnimating(false);
        // Switch from Upload UI to Tag Selection UI
        animate('#upload-action-ui', {
          opacity: 0,
          duration: 250,
          ease: 'linear',
          onComplete: () => {
            setShowTagUI(true);
            setTimeout(() => {
              animate('#tag-ui', {
                opacity: [0, 1],
                translateY: [15, 0],
                duration: 400,
                ease: 'outBack'
              });
            }, 50);
          }
        });
      }
    });

    tl
      .add('.icon-arrow', {
        translateY: 10,
        duration: 300,
        ease: 'inQuad'
      })
      .add('.moving-file', {
        opacity: [0, 1],
        translateX: -120,
        translateY: -5,
        duration: 600,
        ease: 'outQuart'
      }, '-=100')
      .add('.icon-arrow', {
        scale: 0,
        opacity: 0,
        duration: 300
      }, '-=400')
      .add('.ring-fill', {
        strokeDashoffset: [226, 0],
        duration: 1000,
        ease: 'inOutSine'
      })
      .add('.moving-file', {
        opacity: 0,
        scale: 0,
        duration: 300
      }, '-=200')
      .add('.icon-check', {
        opacity: 1,
        scale: [0, 1],
        duration: 500,
        ease: 'outBack'
      }, '-=100');
  };

  const handleFileChange = (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) {
      if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
        setErrorMessage('Please choose a valid PDF textbook document.');
        return;
      }
      triggerUploadAnimation(file);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) {
      if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
        setErrorMessage('Please choose a valid PDF textbook document.');
        return;
      }
      triggerUploadAnimation(file);
    }
  };

  const handleSaveTagAndProcess = async () => {
    if (!tag.trim()) {
      setErrorMessage('Please select or type a subject tag!');
      return;
    }
    if (!pdfFile) {
      setErrorMessage('No PDF file selected.');
      return;
    }

    setLoadingAction(true);
    setStatusMessage('Reading the textbook and identifying chapters and topics…');
    setErrorMessage('');

    try {
      const formData = new FormData();
      formData.append('file', pdfFile);
      formData.append('subject_tag', tag.trim());
      formData.append('grade', grade || activeChild?.grade || 4);

      const res = await api.uploadAndChunkTextbook(formData);
      setStatusMessage(outlineMessage(res));

      // Keep the upload accessible through its folder even if the refresh fails.
      const uploadedBook = {
        id: res.textbook_id,
        title: res.title,
        subject_tag: res.subject_tag || tag.trim(),
        grade: Number(grade || activeChild?.grade || 4)
      };
      lastUpload.current = { ...uploadedBook, topics: res.topics || [] };
      setTextbooks((books) => [uploadedBook, ...books.filter((book) => book.id !== uploadedBook.id)]);
      handleSelectSubject(null);

      // Reset upload card for subsequent uploads
      resetUploadCard();

      await loadBooks();
    } catch (err) {
      setStatusMessage('');
      setErrorMessage(err.message || 'Textbook processing failed.');
    } finally {
      setLoadingAction(false);
    }
  };

  const resetUploadCard = () => {
    setShowTagUI(false);
    setPdfFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    const actionUI = document.getElementById('upload-action-ui');
    if (actionUI) {
      actionUI.style.display = 'block';
      actionUI.style.opacity = '1';
    }
    animate('.ring-fill', { strokeDashoffset: 226, duration: 0 });
    animate('.icon-check', { opacity: 0, scale: 0, duration: 0 });
    animate('.icon-arrow', { opacity: 1, scale: 1, translateY: 0, duration: 0 });
  };

  const handleRebuildTopics = async () => {
    setRebuilding(true);
    setCurriculumError('');
    try {
      const result = await api.rebuildTopics(selectedTextbook.id, topics[0].id);
      setTopics(result.topics);
      setExpandedChapters(Object.fromEntries(result.chapters.map(ch => [ch.chapter_number, true])));
      setStatusMessage(outlineMessage(result));
    } catch (err) {
      setCurriculumError(err.message);
    } finally {
      setRebuilding(false);
    }
  };

  const handleGenerateLesson = async (topicId) => {
    const request = selection.current;
    try {
      setStatusMessage('Starting Agent 2 (Lesson & Revision) and Agent 3 (Quiz & Retest) in background...');
      await api.generateLesson(topicId);
      if (request !== selection.current) return;
      setTopics(current => current.map(t => t.id === topicId ? { ...t, status: 'generating' } : t));
    } catch (err) {
      if (request === selection.current) setErrorMessage(err.message);
    }
  };

  // Follow generation only in the open book, including when a parent returns to it.
  useEffect(() => {
    if (!bookId || !topics.some(t => t.status === 'generating')) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const fresh = await api.getTopics(bookId);
        if (cancelled) return;
        setTopics(fresh);
        const ready = fresh.find(t =>
          ['generated', 'approved'].includes(t.status) &&
          topics.some(prev => prev.id === t.id && prev.status === 'generating')
        );
        if (ready) setStatusMessage(`Lesson generated for "${ready.name}"! Ready to play.`);
      } catch (err) {
        if (!cancelled) setTopicError(err.message);
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [bookId, topics]);

  const handleViewTrace = async (topic) => {
    setSelectedTopicSteps(topic);
    try {
      const steps = await api.getAgentSteps(topic.id);
      setTraceLogs(steps);
    } catch (err) {
      console.error(err);
    }
  };

  const toggleChapter = (chapterNum) => {
    setExpandedChapters((prev) => ({
      ...prev,
      [chapterNum]: !prev[chapterNum]
    }));
  };

  // Group topics by chapter
  const groupedChapters = {};
  topics.forEach((t) => {
    const chNum = t.chapter_number || 1;
    const chTitle = t.chapter_title || t.chapter_name || `Chapter ${chNum}`;
    if (!groupedChapters[chNum]) {
      groupedChapters[chNum] = {
        chapter_number: chNum,
        chapter_title: chTitle,
        min_page: t.start_page,
        max_page: t.end_page,
        topics: []
      };
    }
    groupedChapters[chNum].topics.push(t);
    groupedChapters[chNum].min_page = Math.min(groupedChapters[chNum].min_page, t.start_page);
    groupedChapters[chNum].max_page = Math.max(groupedChapters[chNum].max_page, t.end_page);
  });
  const chaptersList = Object.values(groupedChapters).sort((a, b) => a.chapter_number - b.chapter_number);

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#a8be8f', // Sage / olive green from user template
        fontFamily: "'Baloo 2', 'Segoe UI', sans-serif",
        padding: '32px 20px',
        color: '#3b2a49'
      }}
    >
      {/* Top Header & Navigation */}
      <div
        style={{
          maxWidth: '1000px',
          margin: '0 auto 28px auto',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '16px'
        }}
      >
        <button
          onClick={() => {
            if (cloudPreview) api.logout();
            navigate(cloudPreview ? '/login' : '/dashboard');
          }}
          style={{
            backgroundColor: '#ffffff',
            border: '3px solid #cca9ef',
            borderRadius: '9999px',
            padding: '10px 22px',
            color: '#3b2a49',
            fontWeight: 800,
            fontSize: '16px',
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
        >
          {cloudPreview ? 'Log out' : '← Parent Hub'}
        </button>

        {cloudPreview && <strong>Live textbooks · View only</strong>}

        {activeChild && (
          <div
            style={{
              backgroundColor: '#ffffff',
              border: '3px solid #cca9ef',
              borderRadius: '9999px',
              padding: '8px 20px',
              fontWeight: 700,
              color: '#3b2a49',
              fontSize: '15px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            <span>🎒 Active Learner:</span>
            <span style={{ color: '#6a9a73', fontWeight: 800 }}>{activeChild.name}</span>
            <span style={{ color: '#6b7280', fontSize: '14px' }}>(Grade {activeChild.grade})</span>
          </div>
        )}
      </div>

      {/* Main Container */}
      <div style={{ maxWidth: '1000px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '32px' }}>

        {/* Status Alerts */}
        {curriculumError && (
          <div role="alert" style={{ background: '#fff', border: '3px solid #cca9ef', borderRadius: '20px', padding: '14px 20px' }}>
            <p>{curriculumError}</p>
            <button type="button" onClick={loadBooks}>Try loading again</button>
          </div>
        )}
        {statusMessage && (
          <div
            style={{
              backgroundColor: '#d1fae5',
              border: '3px solid #6ee7b7',
              color: '#065f46',
              padding: '14px 20px',
              borderRadius: '20px',
              fontWeight: 700,
              fontSize: '16px',
              boxShadow: '0 4px 12px rgba(0,0,0,0.05)'
            }}
          >
            {statusMessage}
          </div>
        )}
        {errorMessage && (
          <div
            style={{
              backgroundColor: '#ffe4e6',
              border: '3px solid #fecdd3',
              color: '#9f1239',
              padding: '14px 20px',
              borderRadius: '20px',
              fontWeight: 700,
              fontSize: '16px',
              boxShadow: '0 4px 12px rgba(0,0,0,0.05)'
            }}
          >
            ⚠ {errorMessage}
          </div>
        )}

        {/* ==============================================================
           UPLOAD CARD WITH CIRCULAR PROGRESS RING & TAG PICKER (Template 3)
           ============================================================== */}
        {!cloudPreview && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <div
            className="upload-card"
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            style={{
              background: '#ffffff',
              width: '100%',
              maxWidth: '480px',
              padding: '44px 36px',
              border: '8px solid #cca9ef',
              borderRadius: '28px',
              boxShadow: isDragging ? '0 15px 30px rgba(106, 154, 115, 0.35)' : '0 10px 24px rgba(0, 0, 0, 0.1)',
              textAlign: 'center',
              minHeight: '290px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              boxSizing: 'border-box',
              position: 'relative',
              transition: 'box-shadow 0.2s'
            }}
          >
            {/* Hidden File Input */}
            <input
              ref={fileInputRef}
              type="file"
              aria-label="Textbook PDF"
              accept=".pdf"
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />

            {/* Animation Area isolates the moving parts */}
            <div
              className="animation-area"
              style={{
                position: 'relative',
                width: '80px',
                height: '80px',
                margin: '0 auto 30px auto'
              }}
            >
              <svg
                className="progress-ring"
                width="80"
                height="80"
                style={{ transform: 'rotate(-90deg)', position: 'absolute', top: 0, left: 0 }}
              >
                <circle cx="40" cy="40" r="36" fill="transparent" stroke="#f0f0f0" strokeWidth="6" />
                <circle
                  className="ring-fill"
                  cx="40"
                  cy="40"
                  r="36"
                  fill="transparent"
                  stroke="#cca9ef"
                  strokeWidth="6"
                  strokeDasharray="226"
                  strokeDashoffset="226"
                  strokeLinecap="round"
                />
              </svg>

              <div
                className="icons"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center'
                }}
              >
                <svg
                  className="icon-arrow"
                  viewBox="0 0 24 24"
                  style={{ width: '26px', height: '26px', fill: '#cca9ef' }}
                >
                  <path d="M12 4l-8 8h6v8h4v-8h6z" />
                </svg>
                <svg
                  className="icon-check"
                  viewBox="0 0 24 24"
                  style={{
                    width: '36px',
                    height: '36px',
                    fill: '#6a9a73',
                    opacity: 0,
                    transform: 'scale(0)',
                    position: 'absolute'
                  }}
                >
                  <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
                </svg>
              </div>

              {/* Moving File Badge */}
              <div
                className="moving-file"
                style={{
                  position: 'absolute',
                  width: '34px',
                  height: '42px',
                  background: '#ffffff',
                  border: '2px solid #cca9ef',
                  borderRadius: '6px',
                  right: '-100px',
                  top: '19px',
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  fontSize: '11px',
                  fontWeight: 800,
                  color: '#3b2a49',
                  opacity: 0,
                  boxShadow: '0 4px 10px rgba(0,0,0,0.05)',
                  zIndex: 10
                }}
              >
                PDF
              </div>
            </div>

            {/* Initial Upload UI */}
            {!showTagUI && (
              <div id="upload-action-ui">
                <div style={{ color: '#3b2a49', fontSize: '19px', fontWeight: 700, marginBottom: '22px' }}>
                  {isDragging ? 'Drop PDF textbook right here!' : 'Drag files to upload, or'}
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current && fileInputRef.current.click()}
                  disabled={isAnimating}
                  style={{
                    background: '#6a9a73',
                    color: 'white',
                    border: 'none',
                    padding: '14px 36px',
                    borderRadius: '30px',
                    fontSize: '17px',
                    fontWeight: 700,
                    cursor: isAnimating ? 'wait' : 'pointer',
                    outline: 'none',
                    boxShadow: '0 5px 0 #4f7757',
                    transition: 'background 0.2s, transform 0.1s'
                  }}
                  onMouseDown={(e) => {
                    e.currentTarget.style.transform = 'translateY(4px)';
                    e.currentTarget.style.boxShadow = '0 1px 0 #4f7757';
                  }}
                  onMouseUp={(e) => {
                    e.currentTarget.style.transform = 'translateY(0)';
                    e.currentTarget.style.boxShadow = '0 5px 0 #4f7757';
                  }}
                >
                  {isAnimating ? 'Uploading...' : 'Choose File'}
                </button>
              </div>
            )}

            {/* Tag Selection UI (Appears after upload animation completes) */}
            {showTagUI && (
              <div id="tag-ui" style={{ opacity: 1 }}>
                <div style={{ color: '#3b2a49', fontSize: '20px', fontWeight: 800, marginBottom: '10px' }}>
                  PDF selected. Add a subject tag:
                </div>

                {pdfFile && (
                  <div
                    style={{
                      display: 'inline-block',
                      backgroundColor: '#f3e8ff',
                      color: '#4a315d',
                      padding: '4px 14px',
                      borderRadius: '9999px',
                      fontSize: '13px',
                      fontWeight: 700,
                      marginBottom: '16px',
                      maxWidth: '85%',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    📄 {pdfFile.name}
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
                  <input
                    type="text"
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    list="tag-options"
                    placeholder="Type or pick a tag..."
                    style={{
                      width: '88%',
                      padding: '12px 18px',
                      border: '2px solid #cca9ef',
                      borderRadius: '14px',
                      fontSize: '16px',
                      fontFamily: 'inherit',
                      fontWeight: 700,
                      outline: 'none',
                      color: '#3b2a49',
                      backgroundColor: '#faf5ff'
                    }}
                  />
                  <datalist id="tag-options">
                    {AVAILABLE_TAGS.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>

                  {/* Grade Selector */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px' }}>
                    <span style={{ fontSize: '14px', fontWeight: 700, color: '#6b7280' }}>Grade:</span>
                    <select
                      value={grade}
                      onChange={(e) => setGrade(Number(e.target.value))}
                      style={{
                        padding: '6px 14px',
                        borderRadius: '10px',
                        border: '2px solid #cca9ef',
                        fontWeight: 700,
                        color: '#3b2a49',
                        outline: 'none',
                        cursor: 'pointer'
                      }}
                    >
                      {Array.from({ length: 12 }, (_, index) => index + 1).map((g) => (
                        <option key={g} value={g}>Grade {g}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', marginTop: '22px' }}>
                  <button
                    type="button"
                    onClick={handleSaveTagAndProcess}
                    disabled={loadingAction || rebuilding}
                    style={{
                      background: '#6a9a73',
                      color: 'white',
                      border: 'none',
                      padding: '12px 36px',
                      borderRadius: '30px',
                      fontSize: '17px',
                      fontWeight: 800,
                      cursor: loadingAction ? 'wait' : 'pointer',
                      outline: 'none',
                      boxShadow: '0 5px 0 #4f7757',
                      transition: 'background 0.2s, transform 0.1s'
                    }}
                    onMouseDown={(e) => {
                      e.currentTarget.style.transform = 'translateY(4px)';
                      e.currentTarget.style.boxShadow = '0 1px 0 #4f7757';
                    }}
                    onMouseUp={(e) => {
                      e.currentTarget.style.transform = 'translateY(0)';
                      e.currentTarget.style.boxShadow = '0 5px 0 #4f7757';
                    }}
                  >
                    {loadingAction ? 'Processing Textbook...' : 'Done'}
                  </button>

                  <button
                    type="button"
                    onClick={resetUploadCard}
                    disabled={loadingAction}
                    style={{
                      background: '#f3f4f6',
                      color: '#4b5563',
                      border: '2px solid #e5e7eb',
                      padding: '12px 20px',
                      borderRadius: '30px',
                      fontSize: '15px',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        )}
        {/* ==============================================================
           TEXTBOOK & CHUNKED CHAPTERS BROWSER
           ============================================================== */}
        {cloudPreview && !curriculumError && textbooks.length === 0 && (
          <p role="status" style={{ textAlign: 'center', fontWeight: 700 }}>
            {loadingBooks ? 'Loading your textbooks…' : 'No textbooks have been uploaded to this account yet.'}
          </p>
        )}
        {textbooks.length > 0 && (
          <div
            style={{
              backgroundColor: '#ffffff',
              borderRadius: '28px',
              padding: '32px',
              border: '6px solid #cca9ef',
              boxShadow: '0 10px 20px rgba(0, 0, 0, 0.08)'
            }}
          >
            <div style={{ marginBottom: selectedTextbook ? '24px' : 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
                <h2 style={{ fontSize: '24px', fontWeight: 800, margin: 0, color: '#3b2a49' }}>
                  📚 Uploaded Textbooks
                </h2>
                <span style={{ fontSize: '15px', fontWeight: 700, color: '#6b7280' }}>
                  {openFolder ? 'Select a book to see its chapters and topics' : 'Choose a subject to see its books'}
                </span>
              </div>

              <SubjectFolders
                folders={folders}
                openFolder={openFolder}
                onSelect={handleSelectSubject}
                disabled={rebuilding}
              />
              {openFolder && (
                <div id="subject-books" role="group" aria-label={`${openFolder.name} textbooks`}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '16px' }}>
                  {openFolder.books.map((tb) => {
                    const isSelected = selectedTextbook?.id === tb.id;
                    return (
                      <button
                        type="button"
                        key={tb.id}
                        aria-pressed={isSelected}
                        disabled={rebuilding}
                        onClick={() => handleSelectTextbook(tb)}
                        style={{
                          overflowWrap: 'anywhere',
                          padding: '10px 20px',
                          borderRadius: '16px',
                          fontWeight: 700,
                          fontSize: '15px',
                          cursor: 'pointer',
                          border: isSelected ? '3px solid #6a9a73' : '2px solid #e5e7eb',
                          backgroundColor: isSelected ? '#ecfdf5' : '#f9fafb',
                          color: isSelected ? '#065f46' : '#374151',
                          boxShadow: isSelected ? '0 4px 10px rgba(106, 154, 115, 0.2)' : 'none',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        {tb.title} · <span style={{ opacity: 0.8 }}>Grade {tb.grade}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Chapters & Topics List */}
            {selectedTextbook && topicError && (
              <div role="alert">
                <p>{topicError}</p>
                <button type="button" className="btn" onClick={() => handleSelectTextbook(selectedTextbook)}>Retry chapters</button>
              </div>
            )}
            {loadingTopics && <p role="status">Loading chapters…</p>}
            {selectedTextbook && !loadingTopics && (!topicError || topics.length > 0) && (
              <div>
                <div style={{ borderTop: '2px dashed #cca9ef', paddingTop: '20px', marginBottom: '20px' }}>
                  <h3 style={{ fontSize: '20px', fontWeight: 800, margin: '0 0 4px 0', color: '#4a315d' }}>
                    {selectedTextbook.title}
                  </h3>
                  <p style={{ color: '#6b7280', fontSize: '14px', fontWeight: 600, margin: 0 }}>
                    Subject: {selectedTextbook.subject_tag} · Grade: {selectedTextbook.grade} · {chaptersList.length} {chaptersList.length === 1 ? 'chapter' : 'chapters'} · {topics.length} {topics.length === 1 ? 'topic' : 'topics'}
                  </p>
                  {!cloudPreview && topics.length > 0 && topics.every(t => t.status === 'chunked') && (
                    <button
                      type="button"
                      className="btn"
                      disabled={rebuilding || loadingAction}
                      onClick={handleRebuildTopics}
                      style={{ marginTop: '10px', padding: '6px 14px', fontSize: '14px', background: '#f3e8ff', color: '#6b21a8' }}
                    >
                      {rebuilding ? 'Rebuilding topics…' : 'Rebuild topics'}
                    </button>
                  )}
                </div>

                {chaptersList.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '36px', color: '#6b7280', fontWeight: 600 }}>
                    No topics found for this textbook.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    {chaptersList.map((ch) => {
                      const isExpanded = expandedChapters[ch.chapter_number];
                      return (
                        <div
                          key={ch.chapter_number}
                          style={{
                            border: '2px solid #e5e7eb',
                            borderRadius: '18px',
                            overflow: 'hidden',
                            backgroundColor: '#faf5ff'
                          }}
                        >
                          {/* Chapter Header */}
                          <button
                            type="button"
                            onClick={() => toggleChapter(ch.chapter_number)}
                            style={{
                              width: '100%',
                              padding: '16px 20px',
                              backgroundColor: '#f3e8ff',
                              border: 'none',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            <div>
                              <span style={{ fontWeight: 800, fontSize: '18px', color: '#4a315d' }}>
                                Chapter {ch.chapter_number}: {(ch.chapter_title || '').replace(/^Chapter\s*\d+[:\s-]*/i, '')}
                              </span>
                              <span style={{ marginLeft: '12px', fontSize: '13px', fontWeight: 700, color: '#7c3aed' }}>
                                {pageRange(ch.min_page, ch.max_page)} · {ch.topics.length === 1 ? '1 topic' : `${ch.topics.length} topics`}
                              </span>
                            </div>
                            <span style={{ fontSize: '18px', fontWeight: 800, color: '#6d28d9' }}>
                              {isExpanded ? '▲' : '▼'}
                            </span>
                          </button>

                          {/* Topics List in Chapter */}
                          {isExpanded && (
                            <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px', backgroundColor: '#ffffff' }}>
                              {ch.topics.map((t) => {
                                const isGenerated = t.status === 'approved' || t.status === 'generated' || t.status === 'needs_review';
                                const isGenerating = t.status === 'generating';
                                const isChunked = !isGenerated && !isGenerating;
                                const cleanTopicName = (t.name || '').replace(/^(?:Topic\s*\d+(?:\.\d+)?|\d+\.\d+)[:\s-]+/i, '');
                                const topicDisplayTitle = ch.topics.length === 1 && cleanTopicName === ch.chapter_title
                                  ? 'Full chapter'
                                  : `Topic ${ch.chapter_number}.${t.topic_number || 1}: ${cleanTopicName}`;

                                return (
                                  <div
                                    key={t.id}
                                    style={{
                                      border: '1px solid #e5e7eb',
                                      borderRadius: '16px',
                                      padding: '16px 20px',
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      flexWrap: 'wrap',
                                      gap: '14px',
                                      backgroundColor: '#fcfbf7'
                                    }}
                                  >
                                    <div style={{ flex: '1 1 320px' }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                        <span style={{ fontWeight: 800, fontSize: '16px', color: '#3b2a49' }}>
                                          {topicDisplayTitle}
                                        </span>
                                        <span style={{ fontSize: '12px', fontWeight: 700, color: '#4b5563', backgroundColor: '#e5e7eb', padding: '2px 8px', borderRadius: '6px' }}>
                                          {pageRange(t.start_page, t.end_page)}
                                        </span>
                                        {isGenerated && (
                                          <span style={{ backgroundColor: '#dcfce7', color: '#15803d', fontSize: '12px', fontWeight: 800, padding: '2px 8px', borderRadius: '6px' }}>
                                            ✓ Ready to Play
                                          </span>
                                        )}
                                        {isGenerating && (
                                          <span style={{ backgroundColor: '#fef3c7', color: '#b45309', fontSize: '12px', fontWeight: 800, padding: '2px 8px', borderRadius: '6px' }}>
                                            ⚙️ Generating...
                                          </span>
                                        )}
                                        {isChunked && (
                                          <span style={{ backgroundColor: '#e0e7ff', color: '#3730a3', fontSize: '11px', fontWeight: 800, padding: '2px 8px', borderRadius: '6px' }}>
                                            CHUNKED
                                          </span>
                                        )}
                                      </div>

                                      {t.description && (
                                        <p style={{ margin: '6px 0 0 0', fontSize: '13px', color: '#4b5563', lineHeight: '1.4' }}>
                                          {t.description}
                                        </p>
                                      )}

                                      <div style={{ display: 'flex', gap: '8px', marginTop: '6px', flexWrap: 'wrap' }}>
                                        <span style={{ fontSize: '12px', color: '#6b7280', fontWeight: 600 }}>
                                          ⏱ {t.estimated_minutes || 5} mins
                                        </span>
                                        {t.cognitive_flags?.map((flag, idx) => (
                                          <span
                                            key={idx}
                                            style={{
                                              fontSize: '11px',
                                              backgroundColor: '#e0e7ff',
                                              color: '#3730a3',
                                              padding: '2px 8px',
                                              borderRadius: '6px',
                                              fontWeight: 700
                                            }}
                                          >
                                            {flag}
                                          </span>
                                        ))}
                                      </div>
                                    </div>

                                    {/* Action Buttons */}
                                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                      {isGenerated ? (
                                        <button
                                          type="button"
                                          disabled
                                          style={{
                                            backgroundColor: '#dcfce7',
                                            color: '#15803d',
                                            border: '2px solid #86efac',
                                            borderRadius: '9999px',
                                            padding: '8px 18px',
                                            fontWeight: 800,
                                            fontSize: '14px',
                                            cursor: 'default',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '6px'
                                          }}
                                        >
                                          ✓ Generated
                                        </button>
                                      ) : isGenerating ? (
                                        <button
                                          type="button"
                                          disabled
                                          style={{
                                            backgroundColor: '#fef3c7',
                                            color: '#b45309',
                                            border: '2px solid #fcd34d',
                                            borderRadius: '9999px',
                                            padding: '8px 18px',
                                            fontWeight: 800,
                                            fontSize: '14px',
                                            cursor: 'wait',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '6px'
                                          }}
                                        >
                                          ⚙️ Generating...
                                        </button>
                                      ) : cloudPreview ? null : (
                                        <button
                                          type="button"
                                          onClick={() => handleGenerateLesson(t.id)}
                                          disabled={rebuilding}
                                          style={{
                                            backgroundColor: '#6a9a73',
                                            color: '#ffffff',
                                            fontWeight: 700,
                                            fontSize: '14px',
                                            padding: '8px 18px',
                                            borderRadius: '9999px',
                                            border: 'none',
                                            cursor: 'pointer',
                                            boxShadow: '0 3px 0 #4f7757'
                                          }}
                                        >
                                          ✨ Generate Lesson & Quiz
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() => handleViewTrace(t)}
                                        style={{
                                          backgroundColor: '#ffffff',
                                          color: '#4a315d',
                                          border: '2px solid #cca9ef',
                                          fontWeight: 700,
                                          fontSize: '13px',
                                          padding: '7px 14px',
                                          borderRadius: '9999px',
                                          cursor: 'pointer'
                                        }}
                                      >
                                        🔍 View Agent Steps
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ==============================================================
         AGENT TRACE MODAL
         ============================================================== */}
      {selectedTopicSteps && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.55)',
            zIndex: 100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px'
          }}
        >
          <div
            style={{
              backgroundColor: '#ffffff',
              borderRadius: '24px',
              padding: '28px',
              width: '100%',
              maxWidth: '650px',
              maxHeight: '85vh',
              overflowY: 'auto',
              boxShadow: '0 20px 40px rgba(0,0,0,0.25)',
              border: '6px solid #cca9ef'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '20px', fontWeight: 800, margin: 0, color: '#4a315d' }}>
                Agent Trace: {selectedTopicSteps.name}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedTopicSteps(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '22px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  color: '#6b7280'
                }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {traceLogs.length === 0 ? (
                <p style={{ color: '#6b7280', fontWeight: 600 }}>No agent step logs recorded yet for this topic.</p>
              ) : (
                traceLogs.map((log, index) => (
                  <div
                    key={index}
                    style={{
                      backgroundColor: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: '12px',
                      padding: '12px 14px',
                      fontSize: '13px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                      <span style={{ fontWeight: 800, color: '#4a315d' }}>
                        Step {log.step_num || log.step_number || index + 1}: {log.agent_name}
                      </span>
                      <span style={{ color: '#64748b', fontSize: '11px' }}>
                        {log.created_at ? new Date(log.created_at).toLocaleTimeString() : ''}
                      </span>
                    </div>
                    <div style={{ color: '#0369a1', fontWeight: 700, fontSize: '12px', marginBottom: '4px' }}>
                      Tool: <code>{log.tool_name}</code>
                    </div>
                    {log.args_json && Object.keys(log.args_json).length > 0 && (
                      <div style={{ color: '#6b7280', fontSize: '11px', marginBottom: '4px', fontStyle: 'italic' }}>
                        Args: {typeof log.args_json === 'string' ? log.args_json : JSON.stringify(log.args_json)}
                      </div>
                    )}
                    {log.error ? (
                      <div style={{ color: '#b91c1c', fontWeight: 600 }}>Error: {log.error}</div>
                    ) : (
                      <div style={{ color: '#334155', whiteSpace: 'pre-wrap', fontFamily: 'monospace', fontSize: '12px', backgroundColor: '#f1f5f9', padding: '6px 8px', borderRadius: '6px' }}>
                        {log.result_summary || log.output_summary || 'Execution completed successfully.'}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
