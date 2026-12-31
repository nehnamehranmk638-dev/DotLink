import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '../../api';
import ChapterPicker from './ChapterPicker';

const learner = { id: 'child', name: 'Sam', grade: 4 };
const maths = { id: 'maths-book-id', title: 'Maths Magic', subject_tag: 'Maths', grade: 4 };
const topic = { chapter_number: 1, chapter_title: 'Big Numbers', topic_number: 1, name: 'Reading numbers',
  id: 'first-id', status: 'approved', version: 1 };
const second = { ...topic, topic_number: 2, name: 'Place value', id: 'second-id' };
const adding = { ...topic, id: 'fourth', name: 'Adding', chapter_number: 2, chapter_title: 'Addition', status: 'chunked' };
const progress = [
  { ...topic, is_mastered: true, is_unlocked: true },
  { ...second, is_unlocked: true, study_progress: 50, focus_seconds: 180, has_active_session: true },
];

beforeEach(() => {
  vi.spyOn(api, 'getActiveChild').mockReturnValue(learner);
  vi.spyOn(api, 'getTextbooks').mockResolvedValue([
    maths,
    { ...maths, id: 'other', title: 'Fractions', subject_tag: ' MATHS ', grade: 5 },
    { ...maths, id: 'science', title: 'Planets', subject_tag: 'Space Science' },
  ]);
  vi.spyOn(api, 'getTopics').mockResolvedValue([]);
  vi.spyOn(api, 'getPlayTopics').mockResolvedValue({ topics: [] });
  vi.spyOn(api, 'getBookTopics').mockResolvedValue({ outline: [
    second, topic, { ...topic, id: 'third', name: 'Rounding', topic_number: 3, status: 'chunked' },
    adding,
  ], topics: progress });
  vi.spyOn(api, 'startOrResumeSession').mockResolvedValue({ session_id: 'saved-session' });
  vi.spyOn(api, 'generateLesson').mockResolvedValue({ status: 'generating' });
});

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

function renderPicker() {
  render(<MemoryRouter initialEntries={['/chapters']}><Routes>
    <Route path="/chapters" element={<ChapterPicker />} />
    <Route path="/play/session/saved-session" element={<p>Lesson resumed</p>} />
  </Routes></MemoryRouter>);
}

async function choose(name) {
  fireEvent.click(await screen.findByRole('button', { name }));
}

async function openBook() {
  renderPicker();
  await choose('Maths');
  await choose(/Maths Magic/);
}

function openTrash(kind, index = 0) {
  const remove = screen.getAllByRole('button', { name: `Delete ${kind}` })[index];
  expect(remove.textContent).toBe('');
  expect(remove.querySelector('svg')).toBeInTheDocument();
  // jsdom doesn't implement native modal methods.
  const modal = remove.parentElement.querySelector('dialog');
  modal.showModal = () => { modal.open = true; };
  modal.close = () => { modal.open = false; };
  fireEvent.click(remove);
  return screen.getByRole('dialog', { name: `Delete ${kind}?` });
}

it('cancels or deletes just one topic and keeps its siblings', async () => {
  const remove = vi.spyOn(api, 'deleteTopic').mockResolvedValue({ deleted: second.id });
  await openBook();
  await choose(/Big Numbers/);
  expect(openTrash('topic', 1)).toHaveTextContent('Place value');
  await choose('Cancel');
  expect(remove).not.toHaveBeenCalled();
  openTrash('topic', 1);
  api.getBookTopics.mockResolvedValue({ outline: [topic, adding], topics: progress });
  await choose('Delete permanently');
  expect(await screen.findByRole('status')).toHaveTextContent(/Deleted.*Place value/);
  expect(remove).toHaveBeenCalledWith(maths.id, 1, second.id, false);
  expect(screen.queryByRole('button', { name: /Place value/ })).toBeNull();
  expect(await screen.findByRole('button', { name: /Reading numbers/ })).toBeInTheDocument();
});

it('warns before removing the last topic and returns to the remaining chapters', async () => {
  const remove = vi.spyOn(api, 'deleteTopic').mockResolvedValue({ deleted: adding.id });
  await openBook();
  await choose(/Addition/);
  expect(openTrash('topic')).toHaveTextContent(/last topic.*chapter.*removed/);
  api.getBookTopics.mockResolvedValue({ outline: [topic], topics: progress });
  await choose('Delete permanently');
  expect(await screen.findByRole('button', { name: /Big Numbers/ })).toBeInTheDocument();
  expect(remove).toHaveBeenCalledWith(maths.id, 2, adding.id, true);
});

it('deletes only the confirmed book from a subject without opening it', async () => {
  const remove = vi.spyOn(api, 'deleteTextbook').mockResolvedValue({ deleted: maths.id });
  renderPicker();
  await choose('Maths');
  const dialog = openTrash('textbook');
  expect(dialog).toHaveTextContent('Maths Magic');
  expect(dialog).toHaveTextContent(/all learners/i);
  await choose('Cancel');
  expect(remove).not.toHaveBeenCalled();
  expect(api.getBookTopics).not.toHaveBeenCalled();
  openTrash('textbook');
  api.getTextbooks.mockResolvedValue([{ ...maths, title: 'Fractions', id: 'other' }]);
  await choose('Delete permanently');
  expect(await screen.findByRole('status')).toHaveTextContent(/Deleted.*Maths Magic/);
  expect(remove).toHaveBeenCalledWith(maths.id);
  expect(screen.queryByRole('button', { name: /Maths Magic/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Fractions/ })).toBeInTheDocument();
});

it('removes the empty subject when the last book is deleted', async () => {
  vi.spyOn(api, 'deleteTextbook').mockResolvedValue({ deleted: 'science' });
  renderPicker();
  await choose('Space Science');
  openTrash('textbook');
  api.getTextbooks.mockResolvedValue([maths]);
  await choose('Delete permanently');
  expect(await screen.findByRole('button', { name: 'Maths' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Space Science' })).not.toBeInTheDocument();
});

it('retries a chapter deletion and keeps sibling progress and the book', async () => {
  const remove = vi.spyOn(api, 'deleteChapter').mockRejectedValueOnce(new Error('Lesson in progress'))
    .mockResolvedValue({ deleted: 2 });
  const deleteBook = vi.spyOn(api, 'deleteTextbook');
  await openBook();
  await screen.findByRole('group', { name: 'Chapters' });
  const dialog = openTrash('chapter', 1);
  expect(dialog).toHaveTextContent('Chapter 2: Addition');
  expect(dialog).toHaveTextContent(/other chapters will stay/);
  await choose('Delete permanently');
  expect(await screen.findByRole('alert')).toHaveTextContent('Lesson in progress');
  expect(screen.getByRole('button', { name: /Addition/ })).toBeInTheDocument();
  api.getBookTopics.mockResolvedValue({ outline: [topic, second, { ...topic, id: 'third', topic_number: 3 }], topics: progress });
  await choose('Delete permanently');
  expect(await screen.findByRole('status')).toHaveTextContent(/Deleted.*Addition/);
  expect(remove).toHaveBeenCalledWith(maths.id, 2, adding.id);
  expect(deleteBook).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Addition/ })).not.toBeInTheDocument();
  expect(await screen.findByRole('progressbar', { name: 'Chapter 1 progress' })).toHaveAttribute('aria-valuenow', '50');
});

it('leaves an empty book after the last chapter is deleted', async () => {
  api.getBookTopics.mockResolvedValue({ outline: [topic], topics: progress });
  vi.spyOn(api, 'deleteChapter').mockResolvedValue({ deleted: 1 });
  await openBook();
  await screen.findByRole('group', { name: 'Chapters' });
  openTrash('chapter');
  api.getBookTopics.mockResolvedValue({ outline: [], topics: [] });
  await choose('Delete permanently');
  expect(await screen.findByText(/No chapters have been added/)).toBeInTheDocument();
  expect(screen.getByText('Maths Magic')).toBeInTheDocument();
});

it('uses only uploaded subject covers, then plain book, chapter and topic lists', async () => {
  renderPicker();
  expect(screen.getByRole('heading', { name: 'Choose a Topic' })).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Space Science' })).toBeInTheDocument();
  expect(screen.queryByText('Hindi')).not.toBeInTheDocument();
  expect(screen.queryByText('Maths Magic')).not.toBeInTheDocument();
  await choose('Maths');
  expect(screen.getByRole('button', { name: /Fractions.*Grade 5/ })).toBeInTheDocument();
  expect(screen.queryByText('Planets')).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Subject folders' })).not.toBeInTheDocument();
  expect(api.getBookTopics).not.toHaveBeenCalled();
  await choose(/Maths Magic/);
  expect(await screen.findByRole('progressbar', { name: 'Chapter 1 progress' })).toHaveAttribute('aria-valuenow', '50');
  expect(api.getBookTopics).toHaveBeenCalledExactlyOnceWith(learner.id, maths.id);
  expect(api.getTopics).not.toHaveBeenCalled();
  expect(api.getPlayTopics).not.toHaveBeenCalled();
  expect(screen.queryByText('Place value')).not.toBeInTheDocument();
  await choose(/Addition/);
  await choose(/Adding/);
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeEnabled();
  expect(screen.getByText(/generate your lesson and quiz/)).toBeInTheDocument();
  expect(api.generateLesson).not.toHaveBeenCalled();
  await choose('All subjects');
  await choose('Space Science');
  expect(screen.getByText('Planets')).toBeInTheDocument();
  expect(screen.queryByText('Adding')).not.toBeInTheDocument();
});

it('resumes exactly the selected topic and displays that learner’s progress without IDs', async () => {
  await openBook();
  await choose(/Big Numbers/);
  await choose(/Place value/);
  expect(screen.getByRole('progressbar', { name: 'Topic progress' })).toHaveAttribute('aria-valuenow', '50');
  expect(screen.getByText(/3 minutes studied/)).toBeInTheDocument();
  expect(screen.queryByText(/maths-book-id|second-id/)).not.toBeInTheDocument();
  await choose('Start / Continue');
  expect(await screen.findByText('Lesson resumed')).toBeInTheDocument();
  expect(api.startOrResumeSession).toHaveBeenCalledWith(learner.id, second.id);
  expect(api.generateLesson).not.toHaveBeenCalled();
});

it('opens progress directly for a short chapter with no separate topics', async () => {
  api.getBookTopics.mockResolvedValue({ outline: [{ ...adding, name: 'Addition' }], topics: [] });
  await openBook();
  await choose(/Addition/);
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /Topic 2.1/ })).not.toBeInTheDocument();
});

async function openAdding() {
  await openBook();
  await choose(/Addition/);
  await choose(/Adding/);
}

function finishAdding(unlocked = true) {
  const ready = { ...adding, status: 'approved', is_unlocked: unlocked };
  api.getBookTopics.mockResolvedValue({ outline: [ready], topics: [ready] });
}

it('prepares a missing lesson and quiz once and opens the session only after generation finishes', async () => {
  await openAdding();
  api.getBookTopics.mockResolvedValue({ outline: [{ ...adding, status: 'generating' }], topics: [] });
  vi.useFakeTimers();
  const start = screen.getByRole('button', { name: 'Start / Continue' });
  await act(async () => { fireEvent.click(start); fireEvent.click(start); });
  expect(api.generateLesson).toHaveBeenCalledExactlyOnceWith(adding.id, { onlyIfMissing: true });
  expect(start).toBeDisabled();
  expect(screen.getByText(/Preparing your lesson and quiz/)).toBeInTheDocument();
  expect(api.startOrResumeSession).not.toHaveBeenCalled();
  finishAdding();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(api.startOrResumeSession).toHaveBeenCalledExactlyOnceWith(learner.id, adding.id);
  expect(screen.getByText('Lesson resumed')).toBeInTheDocument();
});

it('rechecks quiz locks after generation', async () => {
  await openAdding();
  finishAdding(false);
  await choose('Start / Continue');
  expect(await screen.findByText(/previous lesson/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeDisabled();
  expect(api.startOrResumeSession).not.toHaveBeenCalled();
});

it('prepares an approved topic with no lesson and reuses the result if opening fails', async () => {
  api.getBookTopics.mockResolvedValue({ outline: [{ ...adding, status: 'approved' }],
    topics: [{ ...adding, has_lesson: false, is_unlocked: true }] });
  api.startOrResumeSession.mockRejectedValueOnce(new Error('Could not open session'));
  await openAdding();
  finishAdding();
  await choose('Start / Continue');
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not open session');
  await choose('Start / Continue');
  expect(await screen.findByText('Lesson resumed')).toBeInTheDocument();
  expect(api.generateLesson).toHaveBeenCalledTimes(1);
});

it('allows a retry if generation returns to the unprepared state', async () => {
  await openAdding();
  await choose('Start / Continue');
  expect(await screen.findByRole('alert')).toHaveTextContent(/retry/);
  expect(api.startOrResumeSession).not.toHaveBeenCalled();
  finishAdding();
  await choose('Start / Continue');
  expect(await screen.findByText('Lesson resumed')).toBeInTheDocument();
});

it('joins an existing job without regenerating and stops auto-opening when the topic is closed', async () => {
  api.getBookTopics.mockResolvedValue({ outline: [{ ...adding, status: 'generating' }], topics: [] });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await openAdding();
  await choose('Start / Continue');
  expect(screen.getByRole('button', { name: 'Preparing…' })).toBeDisabled();
  await choose(/Adding/);
  finishAdding();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByRole('button', { name: /Ready.*Adding/ })).toBeInTheDocument();
  expect(api.generateLesson).not.toHaveBeenCalled();
  expect(api.startOrResumeSession).not.toHaveBeenCalled();
});

it('shows locked topics and keeps unfinished replacement versions out of the list', async () => {
  api.getBookTopics.mockResolvedValue({ outline: [topic, { ...topic, id: 'draft', name: 'Draft replacement', version: 2 }],
    topics: [{ ...topic, is_unlocked: false }] });
  await openBook();
  await choose(/Big Numbers/);
  expect(screen.queryByText('Draft replacement')).not.toBeInTheDocument();
  await choose(/Reading numbers/);
  expect(screen.getByText(/previous lesson/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeDisabled();
  expect(api.startOrResumeSession).not.toHaveBeenCalled();
});

it('lets parents browse a cached outline while fresh locks are still loading', async () => {
  vi.spyOn(api, 'cachedBookTopics').mockReturnValue({ outline: [topic, second], topics: progress });
  let finish;
  api.getBookTopics.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await openBook();
  await choose(/Big Numbers/);
  await choose(/Place value/);
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeDisabled();
  expect(api.cachedBookTopics).toHaveBeenCalledWith(learner.id, maths.id);
  await act(async () => finish({ outline: [topic, second], topics: [{ ...second, is_unlocked: false }] }));
  expect(screen.getByText(/previous lesson/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeDisabled();
  expect(api.startOrResumeSession).not.toHaveBeenCalled();
});

it('loads only the outline when no learner exists', async () => {
  api.getActiveChild.mockReturnValue(null);
  vi.spyOn(api, 'getChildren').mockResolvedValue([]);
  api.getTopics.mockResolvedValue([topic]);
  await openBook();
  await choose(/Big Numbers/);
  await choose(/Reading numbers/);
  expect(api.getBookTopics).not.toHaveBeenCalled();
  expect(api.getTopics).toHaveBeenCalledWith(maths.id);
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeDisabled();
});

it('does not show suggested subjects for an empty library and allows retrying a failed request', async () => {
  api.getTextbooks.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([]);
  renderPicker();
  expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
  await choose('Try again');
  expect(await screen.findByText(/No textbooks/)).toBeInTheDocument();
  expect(screen.queryByText('Maths')).not.toBeInTheDocument();
});
