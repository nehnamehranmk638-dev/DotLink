import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '../../api';
import StudentDashboard from './StudentDashboard';
import App from '../../App';

const child = { id: 'learner-1', name: 'Learner', grade: 4 };
const topic = { id: 'ready-1', name: 'Curved Arches', chapter_title: 'Building with Bricks',
  chapter_number: 1, topic_number: 1, textbook_title: 'Maths', status: 'approved',
  subject_tag: 'Maths', start_page: 1, end_page: 6, is_unlocked: true };
beforeEach(() => {
  vi.spyOn(api, 'setActiveChild').mockImplementation(() => {});
  vi.spyOn(api, 'getActiveChild').mockReturnValue(child);
  vi.spyOn(api, 'getChildren').mockResolvedValue([child]);
  vi.spyOn(api, 'getPlayTopics').mockResolvedValue({ topics: [topic] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('displays an approved lesson and opens its session', async () => {
  vi.spyOn(api, 'startOrResumeSession').mockResolvedValue({ session_id: 'lesson-session' });
  render(<MemoryRouter initialEntries={['/play']}><Routes>
    <Route path="/play" element={<StudentDashboard />} />
    <Route path="/play/session/:id" element={<p>Animated lesson opened</p>} />
  </Routes></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: /Curved Arches/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Start Animated Lesson/ }));
  expect(await screen.findByText('Animated lesson opened')).toBeInTheDocument();
  expect(api.startOrResumeSession).toHaveBeenCalledWith(child.id, topic.id);
});

it('shows a loading error instead of an empty library and recovers on retry', async () => {
  api.getPlayTopics.mockRejectedValueOnce(new Error('Connection interrupted'));
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection interrupted');
  expect(screen.queryByText('No Approved Lessons Available Yet')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try loading lessons again' }));
  expect(await screen.findByRole('heading', { name: /Curved Arches/ })).toBeInTheDocument();
});

it('guides parents to generate a lesson when none are playable', async () => {
  api.getPlayTopics.mockResolvedValue({ topics: [{ ...topic, has_lesson: false }] });
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByText('Your lessons will appear here')).toBeInTheDocument();
  expect(screen.getByText(/Pick What to Learn/)).toBeInTheDocument();
  expect(screen.queryByText(topic.name)).not.toBeInTheDocument();
});

it('uses the QR learner, switches children and keeps only three header items', async () => {
  const other = { ...child, name: "Sam's's Learner", id: 'other' };
  api.getChildren.mockResolvedValue([child, other]);
  const logout = vi.spyOn(api, 'logout').mockImplementation(() => {});
  render(<MemoryRouter initialEntries={['/play?child_id=other']}><StudentDashboard /></MemoryRouter>);
  const select = await screen.findByRole('combobox');
  expect(select).toHaveDisplayValue('Sam');
  expect(api.getPlayTopics).toHaveBeenCalledWith(other.id);
  expect(api.setActiveChild).toHaveBeenCalledWith(other);
  expect(select.parentElement.children).toHaveLength(3);
  expect(screen.getByRole('button', { name: /Parent Dashboard/ })).toBeEnabled();
  expect(screen.queryByText(/Curriculum|Child Play Mode/)).toBeNull();
  fireEvent.change(select, { target: { value: child.id } });
  await screen.findByText(topic.name);
  expect(api.getPlayTopics).toHaveBeenLastCalledWith(child.id);
  fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
  expect(logout).toHaveBeenCalledOnce();
});

it('filters by subject and prevents starting locked or unfinished lessons', async () => {
  api.getPlayTopics.mockResolvedValue({ topics: [
    { ...topic, has_active_session: true, study_progress: 42 },
    { ...topic, id: 'locked', name: 'Windows', is_unlocked: false },
    { ...topic, id: 'new', name: 'Rain', subject_tag: 'English', status: 'generating' },
  ] });
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByRole('button', { name: /Resume lesson/ })).toBeEnabled();
  expect(screen.getByText('42%')).toBeInTheDocument();
  expect(screen.getByText(/Pass the previous quiz/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.queryByText(topic.name)).toBeNull();
  expect(screen.getByRole('button', { name: /Preparing lesson/ })).toBeDisabled();
});

it('plays a scene, retries an unavailable quiz and exits to Study Space', async () => {
  vi.spyOn(api, 'getUser').mockReturnValue({ id: 'parent' });
  vi.spyOn(api, 'startOrResumeSession').mockResolvedValue({ session_id: 'sample' });
  vi.spyOn(api, 'getSessionDetails').mockResolvedValue({
    scenes: [{ title: 'Sample lesson', narration_text: 'Welcome to your lesson' }],
  });
  vi.spyOn(api, 'getQuizQuestions').mockResolvedValueOnce([]).mockResolvedValue([
    { id: 'q', question_text: 'Which shape is round?', options: ['Circle', 'Square'] },
  ]);
  const original = window.location.href;
  try {
    window.history.replaceState({}, '', '/play');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /Start Animated Lesson/ }));
    const finish = await screen.findByRole('button', { name: /Finish Lesson/ }, { timeout: 6000 });
    expect(screen.queryByText(/Child Play Mode|Curriculum/)).toBeNull();
    expect(screen.getByText(/Voice unavailable/)).toBeDisabled();
    fireEvent.click(finish);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 6000 }));
    expect(await screen.findByText('Which shape is round?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Exit Quiz/ }));
    expect(await screen.findByText('Kids’ Study Space')).toBeInTheDocument();
  } finally {
    window.history.replaceState({}, '', original);
  }
});

it('shows a generated lesson and allows child to start playing immediately without parent approval', async () => {
  api.getPlayTopics.mockResolvedValue({ topics: [], pending_lessons: [
    { ...topic, is_unlocked: true, is_pending_review: true, status: 'approved' }
  ] });
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: /Curved Arches/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Start Animated Lesson/ })).toBeEnabled();
  expect(screen.queryByText('Waiting for parent approval')).not.toBeInTheDocument();
  expect(screen.queryByText('No Approved Lessons Available Yet')).not.toBeInTheDocument();
});
