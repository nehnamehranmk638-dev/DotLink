import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '../../api';
import ActivityBoard from './ActivityBoard';
import AnimatedLessonPlayer from './AnimatedLessonPlayer';
import { playable } from './activities';

const item = (text, link = '') => ({ text, link, page: 8, quote: 'Read about ' + text });
const activity = (kind, items) => ({ kind, items, version: 1, prompt: 'What do you think?',
  hint: 'Check the diagram.', why: 'Here is what happened.' });
const button = name => screen.getByRole('button', { name });
function show(task) {
  const complete = vi.fn();
  render(<ActivityBoard task={task} index={0} total={1} onComplete={complete} onHelp={vi.fn()} />);
  return complete;
}
beforeEach(() => sessionStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('makes children build both fraction strips before comparing the shaded lengths', () => {
  const complete = show(activity('fractions', [item('2/5'), item('3/8')]));
  expect(screen.queryByText(/is larger/)).toBeNull();
  fireEvent.click(button('Shade 2 of 5'));
  fireEvent.click(button('Shade 3 of 8'));
  fireEvent.click(button('3/8 is larger'));
  expect(screen.getByRole('status')).toHaveTextContent('reaches farther');
  expect(complete).not.toHaveBeenCalled();
  fireEvent.click(button('2/5 is larger'));
  expect(complete).toHaveBeenCalledWith('helped');
});

it('accepts repeated digit tiles and zero placeholders in the correct positions', () => {
  const complete = show(activity('place', [item('8,308')]));
  expect(screen.getByText('8000 + 300 + 8')).toBeInTheDocument();
  for (const d of '8308') fireEvent.click(screen.getAllByRole('button', { name: d })[0]);
  fireEvent.click(button('Check my answer'));
  expect(complete).toHaveBeenCalledWith('independent');
});

it('keeps the correct prefix and lets a child repair an out of order sequence', () => {
  const complete = show(activity('order', ['Roots', 'Stem', 'Leaves'].map(t => item(t))));
  for (const word of ['Roots', 'Leaves', 'Stem']) fireEvent.click(button(word));
  fireEvent.click(button('Check my answer'));
  const tray = screen.getByRole('group', { name: 'Your answer' });
  expect(tray).toHaveTextContent('Roots');
  expect(tray).not.toHaveTextContent('Leaves');
  fireEvent.click(button('Stem'));
  fireEvent.click(button('Leaves'));
  fireEvent.click(button('Check my answer'));
  expect(complete).toHaveBeenCalledWith('helped');
});

it.each(['match', 'sort'])('tracks every connection in a %s task', kind => {
  const pairs = [item('Seed', 'Start'), item('Plant', 'Later')];
  if (kind === 'sort') pairs.push(item('Flower', 'Later'));
  const complete = show(activity(kind, pairs));
  for (let i = 0; i < pairs.length; i++) {
    const current = pairs.find(p => screen.queryByText(p.text, { selector: '.lab-focus' }));
    fireEvent.click(button(new RegExp(current.link)));
  }
  expect(complete).toHaveBeenCalledOnce();
});

it('rejects unknown, empty or oversized visual instructions', () => {
  expect(playable(activity('script', [item('x'), item('y')]))).toBe(false);
  expect(playable(activity('order', []))).toBe(false);
  expect(playable(activity('fractions', [item('1/9999'), item('3/8')]))).toBe(false);
});

const first = activity('predict', [item('Rise'), item('Fall', 'The air is warmer.'), item('Stop')]);
const next = { ...activity('build', [item('Warm'), item('air'), item('rises')]),
  extension: { question: 'What about cooler air?', answer: 'Compare their densities.' } };
function openLesson() {
  vi.spyOn(api, 'getSessionDetails').mockResolvedValue({
    topic_name: 'Air currents', scenes: [first, next].map(task => ({ activity: task, narration_text: 'Sample note.' })),
  });
  vi.spyOn(api, 'updateSessionScene').mockResolvedValue({});
  render(<MemoryRouter initialEntries={['/play/session/s']}><Routes>
    <Route path="/play/session/:sessionId" element={<AnimatedLessonPlayer />} />
  </Routes></MemoryRouter>);
}

it('uses prior errors for guided practice and speaks only on request', async () => {
  vi.stubGlobal('speechSynthesis', { speak: vi.fn(), cancel: vi.fn() });
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  openLesson();
  await screen.findByText('Air currents');
  expect(window.speechSynthesis.speak).not.toHaveBeenCalled();
  fireEvent.click(button(/Listen/));
  expect(window.speechSynthesis.speak).toHaveBeenCalledWith(expect.objectContaining({ text: first.prompt }));
  expect(button(/Continue →/)).toBeDisabled();
  fireEvent.click(button(/Fall/));
  expect(screen.getByRole('status')).toHaveTextContent('warmer');
  fireEvent.click(button(/Rise/));
  fireEvent.click(button(/Continue →/));
  expect(screen.getByText('Guided practice')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Your answer' })).getByText('Warm')).toBeInTheDocument();
  expect(window.speechSynthesis.speak).toHaveBeenCalledTimes(1);
});

it('offers a transfer exercise after independent success', async () => {
  openLesson();
  await screen.findByText('Air currents');
  fireEvent.click(button(/Rise/));
  fireEvent.click(button(/Continue →/));
  for (const part of ['Warm', 'air', 'rises']) fireEvent.click(button(part));
  fireEvent.click(button('Check my answer'));
  fireEvent.click(screen.getByText('Take it further'));
  expect(screen.getByText(next.extension.question)).toBeInTheDocument();
});
