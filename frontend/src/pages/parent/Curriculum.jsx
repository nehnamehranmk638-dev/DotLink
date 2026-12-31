import React, { useCallback, useId, useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { animate, createTimeline } from 'animejs';
import { api, cloudPreview } from '../../api';
import UploadDetails from './UploadDetails';
import './Curriculum.css';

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

function chapterLabel(chapter) {
  const title = chapter.chapter_title.replace(/^Chapter\s*\d+[:\s-]*/i, '');
  return `Chapter ${chapter.chapter_number}${title ? ': ' + title : ''}`;
}

function DeleteButton({ book, chapter, disabled, onDeleted }) {
  const id = useId();
  const kind = chapter ? 'chapter' : 'textbook';
  const dialog = useRef(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  async function confirmDelete() {
    if (deleting || disabled) return;
    setDeleting(true);
    setError('');
    try {
      const result = chapter
        ? await api.deleteChapter(book.id, chapter.chapter_number, chapter.topics[0].id)
        : await api.deleteTextbook(book.id);
      dialog.current?.close();
      onDeleted(chapter || book, result?.warning);
    } catch (err) {
      setError(err.message || `Could not delete the ${kind}. Please try again.`);
      setDeleting(false);
    }
  }

  return (
    <>
      <button type="button" className="book-delete" disabled={disabled}
        aria-describedby={chapter ? `chapter-${chapter.chapter_number}` : undefined}
        onClick={() => { setError(''); dialog.current.showModal(); }}>
        Delete {kind}
      </button>
      <dialog className="book-delete-dialog" ref={dialog} aria-labelledby={id}
        aria-describedby={`${id}-details ${id}-warning`} onCancel={event => { if (deleting) event.preventDefault(); }}>
        <h3 id={id}>Delete {kind}?</h3>
        <p id={`${id}-details`}>
          {chapter && <><strong>{chapterLabel(chapter)}</strong><br /></>}
          {book.title} · {book.subject_tag} · Grade {book.grade}
        </p>
        <p id={`${id}-warning`}>{chapter
          ? 'This removes this chapter’s topics, lessons, quizzes and progress for all learners on your account. The textbook and its other chapters will stay.'
          : 'This removes the book’s uploaded PDFs, chapters, lessons and quizzes. All learners on your account will lose their progress in this book.'
        } This cannot be undone.</p>
        {error && <p role="alert">{error}</p>}
        <div className="book-delete-actions">
          <button type="button" disabled={deleting} onClick={() => dialog.current.close()}>Cancel</button>
          <button type="button" disabled={deleting || disabled} onClick={confirmDelete}>
            {deleting ? 'Deleting…' : 'Delete permanently'}
          </button>
        </div>
      </dialog>
    </>
  );
}

export default function Curriculum() {
  const navigate = useNavigate();
  const [activeChild, setActiveChild] = useState(() => api.getActiveChild());
  const [textbooks, setTextbooks] = useState([]);
  const [loadingBooks, setLoadingBooks] = useState(true);
  const [bookId, setBookId] = useState(null);
  const selectedTextbook = textbooks.find(book => book.id === bookId);
  const [topics, setTopics] = useState([]);
  const [loadingTopics, setLoadingTopics] = useState(false);
  const [topicError, setTopicError] = useState('');
  const selection = useRef(0);
  const libraryRequest = useRef(0);
  const lastUpload = useRef(null);

  // Upload & Tag State
  const [pdfFiles, setPdfFiles] = useState([]);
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
    const request = ++libraryRequest.current;
    return api.getTextbooks().then(books => {
      if (request !== libraryRequest.current) return;
      const recent = lastUpload.current;
      setTextbooks(recent && !books.some(book => book.id === recent.id) ? [recent, ...books] : books);
      setCurriculumError('');
    }).catch(err => {
      if (request !== libraryRequest.current) return;
      setCurriculumError(`Couldn't load your textbooks. ${err.message || 'Please try again.'}`);
    }).finally(() => {
      if (request === libraryRequest.current) setLoadingBooks(false);
    });
  }, []);

  useEffect(() => {
    loadBooks();
    if (!api.getActiveChild()) {
      api.getChildren().then(kids => {
        if (!kids?.length) return;
        api.setActiveChild(kids[0]);
        setActiveChild(kids[0]);
      }).catch(err => setErrorMessage(err.message));
    }
  }, [loadBooks]);

  const handleSelectTextbook = async (tb, expanded = { 1: true }) => {
    const request = ++selection.current;
    const cached = lastUpload.current?.id === tb.id ? lastUpload.current.topics : null;
    setBookId(tb.id);
    setTopics(cached || []);
    setExpandedChapters(expanded);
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
  const selectFiles = (selection) => {
    if (isAnimating || loadingAction || showTagUI) return;
    const files = Array.from(selection || []);
    if (!files.length) return;
    if (files.some(file => file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))) {
      setErrorMessage('Choose a textbook PDF or one or more chapter PDFs.');
      return;
    }
    setIsAnimating(true);
    setPdfFiles(files);
    setStatusMessage('');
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

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    selectFiles(e.dataTransfer.files);
  };

  const handleUpload = async (formData) => {
    const chapters = formData.has('chapters');
    setLoadingAction(true);
    setStatusMessage(chapters ? 'Reading your chapters and finding topics…' : 'Reading the textbook and identifying chapters and topics…');
    setErrorMessage('');

    try {
      const res = await api.uploadAndChunkTextbook(formData);
      setStatusMessage(chapters
        ? `Added ${pdfFiles.length} ${pdfFiles.length === 1 ? 'chapter' : 'chapters'} to ${res.title}. ${res.topics.length} ${res.topics.length === 1 ? 'topic' : 'topics'} ready.`
        : outlineMessage(res));

      // Open the new upload immediately even if the book list refresh fails.
      const uploadedBook = {
        id: res.textbook_id,
        title: res.title,
        subject_tag: res.subject_tag || formData.get('subject_tag'),
        grade: Number(formData.get('grade'))
      };
      lastUpload.current = { ...uploadedBook, topics: res.topics || [] };
      setTextbooks((books) => [uploadedBook, ...books.filter((book) => book.id !== uploadedBook.id)]);
      const expanded = Object.fromEntries((res.topics || []).map(t => [t.chapter_number || 1, true]));
      resetUploadCard();
      if (formData.has('textbook_id')) {
        await Promise.all([handleSelectTextbook(uploadedBook, expanded), loadBooks()]);
      } else {
        selection.current++;
        setBookId(uploadedBook.id);
        setTopics(res.topics || []);
        setExpandedChapters(expanded);
        setTopicError('');
        setLoadingTopics(false);
        await loadBooks();
      }
    } catch (err) {
      setStatusMessage('');
      setErrorMessage(err.message || 'Textbook processing failed.');
    } finally {
      setLoadingAction(false);
    }
  };

  const resetUploadCard = () => {
    setShowTagUI(false);
    setPdfFiles([]);
    setErrorMessage('');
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

  const handleDeleted = (book, warning) => {
    // Ignore any outstanding library or topic reads from before the deletion.
    libraryRequest.current++;
    selection.current++;
    if (lastUpload.current?.id === book.id) lastUpload.current = null;
    setTextbooks(books => books.filter(item => item.id !== book.id));
    setBookId(null);
    setTopics([]);
    setExpandedChapters({});
    setTopicError('');
    setLoadingBooks(false);
    setLoadingTopics(false);
    setStatusMessage(warning ? '' : `Deleted “${book.title}”.`);
    setErrorMessage(warning || '');
  };

  const handleChapterDeleted = (chapter) => {
    selection.current++;
    if (lastUpload.current?.id === bookId) lastUpload.current = null;
    setTopics(previous => previous.filter(t => t.chapter_number !== chapter.chapter_number));
    setTopicError('');
    setErrorMessage('');
    setStatusMessage(`Deleted Chapter ${chapter.chapter_number} from “${selectedTextbook.title}”.`);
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

        {cloudPreview && (
          <button className="btn" type="button" onClick={() => navigate('/chapters')}
            style={{ background: '#45335d', color: 'white', borderRadius: '9999px' }}>
            Pick What to Learn →
          </button>
        )}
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
            role="status"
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
              maxWidth: showTagUI ? '540px' : '480px',
              padding: showTagUI ? '24px clamp(14px, 4vw, 32px) 30px' : '44px 36px',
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
              multiple
              onChange={e => selectFiles(e.target.files)}
            />

            {/* Animation Area isolates the moving parts */}
            <div
              className="animation-area"
              hidden={showTagUI}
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
                <div style={{ color: '#3b2a49', fontSize: '19px', fontWeight: 700, marginBottom: '4px' }}>
                  {isDragging ? 'Drop your PDFs here!' : 'Upload a lesson'}
                </div>
                <p className="upload-note">Drop a full textbook or one or more chapter PDFs here.</p>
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
                  {isAnimating ? 'Reading…' : 'Choose PDFs'}
                </button>
              </div>
            )}

            {pdfFiles.length > 0 && (
              <div hidden={!showTagUI}>
                <UploadDetails files={pdfFiles} textbooks={textbooks} initialGrade={activeChild?.grade || 4}
                  busy={loadingAction || rebuilding} onSave={handleUpload} onCancel={resetUploadCard} />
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
                  Select a book to see its chapters and topics
                </span>
              </div>

              <div className="uploaded-books" role="group" aria-label="Textbooks"
                style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '16px' }}>
                {textbooks.map((tb) => {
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
                      {tb.title} · {tb.subject_tag} · <span style={{ opacity: 0.8 }}>Grade {tb.grade}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Chapters & Topics List */}
            {selectedTextbook && topicError && (
              <div role="alert">
                <p>{topicError}</p>
                <button type="button" className="btn" onClick={() => handleSelectTextbook(selectedTextbook)}>Retry chapters</button>
              </div>
            )}
            {loadingTopics && <p role="status">Loading chapters…</p>}
            {selectedTextbook && !loadingTopics && (
              <div>
                <div style={{ borderTop: '2px dashed #cca9ef', paddingTop: '20px', marginBottom: '20px' }}>
                  <div className="book-heading">
                    <h3>{selectedTextbook.title}</h3>
                    {!cloudPreview && <DeleteButton key={selectedTextbook.id} book={selectedTextbook}
                      disabled={loadingAction || rebuilding} onDeleted={handleDeleted} />}
                  </div>
                  {(!topicError || topics.length > 0) && <p style={{ color: '#6b7280', fontSize: '14px', fontWeight: 600, margin: 0 }}>
                    Subject: {selectedTextbook.subject_tag} · Grade: {selectedTextbook.grade} · {chaptersList.length} {chaptersList.length === 1 ? 'chapter' : 'chapters'} · {topics.length} {topics.length === 1 ? 'topic' : 'topics'}
                  </p>}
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

                {topicError && !chaptersList.length ? null : chaptersList.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '36px', color: '#6b7280', fontWeight: 600 }}>
                    No chapters yet. Add a chapter PDF to this textbook to get started.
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
                          <div className="chapter-heading">
                            <button
                              type="button"
                              aria-expanded={isExpanded || false}
                              onClick={() => toggleChapter(ch.chapter_number)}
                              style={{
                                flex: '1 1 250px',
                                minWidth: 0,
                                overflowWrap: 'anywhere',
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
                                <span id={`chapter-${ch.chapter_number}`} style={{ fontWeight: 800, fontSize: '18px', color: '#4a315d' }}>
                                  {chapterLabel(ch)}
                                </span>
                                <span style={{ marginLeft: '12px', fontSize: '13px', fontWeight: 700, color: '#7c3aed' }}>
                                  {pageRange(ch.min_page, ch.max_page)} · {ch.topics.length === 1 ? '1 topic' : `${ch.topics.length} topics`}
                                </span>
                              </div>
                              <span style={{ fontSize: '18px', fontWeight: 800, color: '#6d28d9' }}>
                                {isExpanded ? '▲' : '▼'}
                              </span>
                            </button>
                            {!cloudPreview && <DeleteButton book={selectedTextbook} chapter={ch}
                              key={ch.topics[0].id} disabled={loadingAction || rebuilding}
                              onDeleted={handleChapterDeleted} />}
                          </div>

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
                                      ) : null}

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
