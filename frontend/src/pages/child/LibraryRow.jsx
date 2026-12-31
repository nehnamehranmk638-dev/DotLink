import React, { useId, useRef, useState } from 'react';
import { api, cloudPreview } from '../../api';

export default function LibraryRow({ book, chapter, topic, expanded, onOpen, onDeleted, disableDelete, children }) {
  const id = useId();
  const dialog = useRef(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const kind = topic ? 'topic' : chapter ? 'chapter' : 'textbook';
  const lastTopic = topic && chapter.topics.length === 1;
  const label = topic ? topic.name : chapter ? `Chapter ${chapter.number}: ${chapter.title || chapter.topics[0].name}` : book.title;
  let warning = 'This removes the book’s uploaded PDFs, chapters, lessons and quizzes. All learners on your account will lose their progress in this book.';
  if (topic) {
    warning = 'This removes this topic’s lesson, quiz and progress for all learners on your account. ';
    warning += lastTopic
      ? 'This is the last topic, so the chapter and its separate chapter PDF, if any, will also be removed. The textbook will stay.'
      : 'The chapter and its other topics will stay.';
  } else if (chapter) {
    warning = 'This removes this chapter’s topics, lessons, quizzes and progress for all learners on your account. The textbook and its other chapters will stay.';
  }

  async function confirmDelete() {
    if (deleting) return;
    setDeleting(true);
    setError('');
    try {
      const result = topic
        ? await api.deleteTopic(book.id, chapter.number, topic.id, lastTopic)
        : chapter
        ? await api.deleteChapter(book.id, chapter.number, chapter.topics[0].id)
        : await api.deleteTextbook(book.id);
      dialog.current?.close();
      onDeleted(result?.warning || (lastTopic ? `Deleted “${label}” and its empty chapter.` : `Deleted “${label}”.`));
    } catch (err) {
      setError(err.message || `Could not delete the ${kind}. Please try again.`);
      setDeleting(false);
    }
  }

  return (
    <div className="pick-library-row">
      {onOpen
        ? <button className="pick-row" type="button" onClick={onOpen} aria-expanded={expanded} id={id}>{children}</button>
        : <h2 id={id}>{children}</h2>}
      {!cloudPreview && <>
        <button type="button" className="pick-trash" disabled={disableDelete} aria-label={`Delete ${kind}`}
          aria-describedby={id} title={`Delete ${label}`} aria-haspopup="dialog"
          onClick={() => { setError(''); dialog.current.showModal(); }}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 6h17M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5.5 6l1 13a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7" />
          </svg>
        </button>
        <dialog className="pick-delete-dialog" ref={dialog} aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-details ${id}-warning`} onCancel={event => { if (deleting) event.preventDefault(); }}>
          <h3 id={`${id}-title`}>Delete {kind}?</h3>
          <p id={`${id}-details`}>
            {chapter && <><strong>{topic && `Topic ${chapter.number}.${topic.topic_number} · `}{label}</strong><br /></>}
            {book.title} · {book.subject_tag} · Grade {book.grade}
          </p>
          <p id={`${id}-warning`}>{warning} This cannot be undone.</p>
          {error && <p role="alert">{error}</p>}
          <div className="pick-delete-actions">
            <button type="button" disabled={deleting} onClick={() => dialog.current.close()}>Cancel</button>
            <button type="button" disabled={deleting} onClick={confirmDelete}>
              {deleting ? 'Deleting…' : 'Delete permanently'}
            </button>
          </div>
        </dialog>
      </>}
    </div>
  );
}
