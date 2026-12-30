import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '../../api';
import ChapterPicker from './ChapterPicker';

const learner = { id: 'child', name: 'Sam', grade: 4 };
const maths = { id: 'maths-book-id', title: 'Maths Magic', subject_tag: 'Maths', grade: 4 };
const topic = { chapter_number: 1, chapter_title: 'Big Numbers', topic_number: 1, name: 'Reading numbers',
  id: 'first-id', status: 'approved', version: 1 };
const second = { ...topic, topic_number: 2, name: 'Place value', id: 'second-id' };

beforeEach(() => {
  vi.spyOn(api, 'getActiveChild').mockReturnValue(learner);
  vi.spyOn(api, 'getTextbooks').mockResolvedValue([
    maths,
    { ...maths, id: 'other', title: 'Fractions', subject_tag: ' MATHS ', grade: 5 },
    { ...maths, id: 'science', title: 'Planets', subject_tag: 'Space Science' },
  ]);
  vi.spyOn(api, 'getTopics').mockResolvedValue([
    second, topic, { ...topic, id: 'third', name: 'Rounding', topic_number: 3, status: 'chunked' },
    { ...topic, id: 'fourth', name: 'Adding', chapter_number: 2, chapter_title: 'Addition', status: 'chunked' },
  ]);
  vi.spyOn(api, 'getPlayTopics').mockResolvedValue({ topics: [
    { ...topic, is_mastered: true, is_unlocked: true },
    { ...second, is_unlocked: true, study_progress: 50, focus_seconds: 180, has_active_session: true },
  ] });
  vi.spyOn(api, 'startOrResumeSession').mockResolvedValue({ session_id: 'saved-session' });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
  expect(api.getTopics).not.toHaveBeenCalled();
  await choose(/Maths Magic/);
  expect(await screen.findByRole('progressbar', { name: 'Chapter 1 progress' })).toHaveAttribute('aria-valuenow', '50');
  expect(api.getTopics).toHaveBeenCalledWith(maths.id);
  expect(screen.queryByText('Place value')).not.toBeInTheDocument();
  await choose(/Addition/);
  await choose(/Adding/);
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeDisabled();
  expect(screen.getByText(/Generate Lesson & Quiz/)).toBeInTheDocument();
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
});

it('shows locked topics and keeps unfinished replacement versions out of the list', async () => {
  api.getTopics.mockResolvedValue([topic, { ...topic, id: 'draft', name: 'Draft replacement', version: 2 }]);
  api.getPlayTopics.mockResolvedValue({ topics: [{ ...topic, is_unlocked: false }] });
  await openBook();
  await choose(/Big Numbers/);
  expect(screen.queryByText('Draft replacement')).not.toBeInTheDocument();
  await choose(/Reading numbers/);
  expect(screen.getByText(/previous lesson/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Start / Continue' })).toBeDisabled();
  expect(api.startOrResumeSession).not.toHaveBeenCalled();
});

it('does not show suggested subjects for an empty library and allows retrying a failed request', async () => {
  api.getTextbooks.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([]);
  renderPicker();
  expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
  await choose('Try again');
  expect(await screen.findByText(/No textbooks/)).toBeInTheDocument();
  expect(screen.queryByText('Maths')).not.toBeInTheDocument();
});
