import React, { useEffect, useState } from 'react';
import { api } from '../../api';
import { AVAILABLE_TAGS } from '../../utils/subjectFolders';

const key = value => value.trim().replace(/\s+/g, ' ').toLowerCase();

export default function UploadDetails({ files, textbooks, initialGrade, busy, onSave, onCancel }) {
  const [hints, setHints] = useState(null);
  const [manual, setManual] = useState(false);
  const [mode, setMode] = useState('');
  const [subject, setSubject] = useState(null);
  const [grade, setGrade] = useState(null);
  const [book, setBook] = useState('');
  const [title, setTitle] = useState('');
  const [edits, setEdits] = useState({});
  const [error, setError] = useState('');
  const [outline, setOutline] = useState(null);

  useEffect(() => {
    if (manual) return;
    const controller = new AbortController();
    const results = [];
    let nextFile = 0;
    async function inspect() {
      while (!controller.signal.aborted && nextFile < files.length) {
        const i = nextFile++;
        try {
          results[i] = await api.inspectPdf(files[i], controller.signal);
        } catch {
          results[i] = null;
        }
      }
    }
    Promise.all([inspect(), inspect()]).then(() => {
      if (!controller.signal.aborted) setHints(results);
    });
    return () => controller.abort();
  }, [files, manual]);

  const suggestion = hints?.[0];
  const chapterMode = files.length > 1 || (mode || suggestion?.kind) === 'chapter';
  const tag = subject ?? suggestion?.subject ?? 'Maths';
  const year = grade ?? (suggestion?.grade >= 1 && suggestion.grade <= 12 ? suggestion.grade : initialGrade);
  const matches = textbooks.filter(t => Number(t.grade) === year && key(t.subject_tag) === key(tag));
  const existing = matches.find(t => t.id === book);
  const destination = existing?.id || (book === 'new' || !matches.length ? 'new' : '');

  useEffect(() => {
    if (!chapterMode || !existing) return;
    let cancelled = false;
    api.getTopics(existing.id).then(topics => {
      if (!cancelled) setOutline({ id: existing.id, topics });
    }).catch(() => { /* The server also checks for duplicates on save. */ });
    return () => { cancelled = true; };
  }, [chapterMode, existing]);

  const saved = existing && outline?.id === existing.id ? outline.topics : [];
  const used = new Set(saved.map(t => t.chapter_number));
  const chapters = files.map((file, i) => ({
    title: edits[i]?.title ?? hints?.[i]?.title ?? file.name.replace(/\.pdf$/i, '').replaceAll('_', ' '),
    number: edits[i]?.number ?? hints?.[i]?.number,
  }));
  let next = Math.max(0, ...used) + 1;
  const taken = new Set(chapters.map(c => Number(c.number)));
  for (const chapter of chapters) {
    if (chapter.number == null) {
      while (taken.has(next)) next++;
      chapter.number = next++;
    }
  }

  function changeChapter(i, field, value) {
    setEdits(current => ({ ...current, [i]: { ...current[i], [field]: value } }));
    setError('');
  }

  function submit(event) {
    event.preventDefault();
    if (busy || !hints) return;
    if (tag.trim().length < 2) return setError('Enter a subject.');
    const form = new FormData();
    form.append('subject_tag', existing && chapterMode ? existing.subject_tag : tag.trim());
    form.append('grade', year);
    if (chapterMode) {
      if (!destination) return setError('Choose a textbook or create a new one.');
      if (existing) form.append('textbook_id', existing.id);
      else if (title.trim().length < 2) return setError('Enter a name for the new textbook.');
      const numbers = new Set(used);
      const titles = new Set(saved.map(t => key(t.chapter_title || t.chapter_name || '')));
      for (const ch of chapters) {
        const number = Number(ch.number);
        if (!Number.isInteger(number) || number < 1 || ch.title.trim().length < 2) {
          return setError('Give each chapter a positive number and a title of at least two characters.');
        }
        if (numbers.has(number) || titles.has(key(ch.title))) {
          return setError('Each chapter needs a unique number and title in this book.');
        }
        numbers.add(number);
        titles.add(key(ch.title));
      }
      files.forEach(file => form.append('files', file));
      form.append('chapters', JSON.stringify(chapters.map(c => ({ number: Number(c.number), title: c.title.trim() }))));
    } else {
      form.append('file', files[0]);
    }
    if ((!chapterMode || !existing) && title.trim()) form.append('title', title.trim());
    setError('');
    onSave(form);
  }

  return (
    <form className="upload-details" id="tag-ui" onSubmit={submit} onChange={() => setError('')}>
      <h3>What are you uploading?</h3>
      {files.length === 1 && <div className="upload-filename">{files[0].name}</div>}
      <fieldset disabled={busy}>
        <div className="upload-options" role="group" aria-label="Upload type">
          <button type="button" disabled={files.length > 1} aria-pressed={!chapterMode}
            onClick={() => { setMode('textbook'); setError(''); }}>Full textbook</button>
          <button type="button" aria-pressed={chapterMode}
            onClick={() => { setMode('chapter'); setError(''); }}>
            {files.length > 1 ? 'Individual chapters' : 'Individual chapter'}
          </button>
        </div>
        <p className="upload-note" aria-live="polite">
          {!hints ? 'Checking PDF details…' : files.length > 1 ? 'Each PDF becomes one chapter in the same textbook.'
            : chapterMode ? 'Check the chapter details before saving.' : 'DotLink will find the chapters and topics.'}
        </p>
        {!hints && <button type="button" onClick={() => { setManual(true); setHints([]); }}>Enter details manually</button>}
        <div className="upload-fields">
          <label>Subject
            <input value={tag} list="tag-options" placeholder="Choose or type a subject" maxLength={100}
              onChange={e => { setSubject(e.target.value); setBook(''); }} />
            <datalist id="tag-options">
              {[...new Set([...AVAILABLE_TAGS, ...textbooks.map(t => t.subject_tag)])].map(t => <option key={t} value={t} />)}
            </datalist>
          </label>
          <label>Grade
            <select value={year} onChange={e => { setGrade(Number(e.target.value)); setBook(''); }}>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>Grade {i + 1}</option>)}
            </select>
          </label>
        </div>
        {chapterMode && matches.length > 0 && (
          <label>Textbook
            <select value={destination} onChange={e => setBook(e.target.value)}>
              <option value="" disabled>Choose a textbook</option>
              {matches.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
              <option value="new">+ Create new textbook</option>
            </select>
          </label>
        )}
        {(!chapterMode || destination === 'new') && (
          <label>{chapterMode ? 'New textbook name' : 'Textbook name (optional)'}
            <input value={title} maxLength={200} placeholder={chapterMode ? 'Enter a textbook name' : 'Detect from PDF'}
              onChange={e => setTitle(e.target.value)} />
          </label>
        )}
        {chapterMode && chapters.map((c, i) => (
          <div className="upload-chapter" key={i}>
            {files.length > 1 && <div className="upload-filename">{files[i].name}</div>}
            <div className="upload-fields">
              <label>Number
                <input aria-label="Chapter number" type="number" min="1" step="1" value={c.number} onChange={e => changeChapter(i, 'number', e.target.value)} />
              </label>
              <label>Chapter title
                <input maxLength={200} value={c.title} onChange={e => changeChapter(i, 'title', e.target.value)} />
              </label>
            </div>
          </div>
        ))}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="upload-actions">
        <button type="submit" disabled={busy || !hints}>
          {busy ? 'Processing…' : !chapterMode ? 'Done' : files.length === 1 ? 'Add chapter' : 'Add chapters'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}
