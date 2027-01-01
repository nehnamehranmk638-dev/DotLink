import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '../../api';
import ActivityBoard, { WordReveal } from './ActivityBoard';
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
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function openShow() {
  fireEvent.click(button(/Explain this idea/));
  return within(screen.getByRole('dialog'));
}

it('pauses, replays and experiments without changing the child’s own fraction answer', () => {
  vi.useFakeTimers();
  const complete = show(activity('fractions', [item('1/2'), item('2/3')]));
  fireEvent.click(button('Shade 1 of 2'));
  const demo = openShow();
  fireEvent.click(button(/Pause/));
  act(() => vi.advanceTimersByTime(12000));
  expect(demo.getByText('0/2')).toBeInTheDocument();
  fireEvent.click(button(/Play/));
  act(() => vi.advanceTimersByTime(8200));
  expect(demo.getByText('1/2')).toBeInTheDocument();
  fireEvent.click(button('Step 4 of 4'));
  expect(demo.getByText('1/2 < 2/3')).toBeInTheDocument();
  fireEvent.click(button('Add a slice on the left'));
  expect(demo.getByText('2/2 > 2/3')).toBeInTheDocument();
  fireEvent.click(button('Add a slice on the right'));
  expect(demo.getByText('2/2 = 3/3')).toHaveTextContent('Equal!');
  fireEvent.click(button(/Replay/));
  expect(demo.getByText('0/2')).toBeInTheDocument();
  fireEvent.click(button('Back to activity'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(button('Shade 1 of 2')).toHaveAttribute('aria-pressed', 'true');
  expect(button('Shade 2 of 3')).toHaveAttribute('aria-pressed', 'false');
  expect(complete).not.toHaveBeenCalled();
});

it('reveals key words in older notes without losing the original text', () => {
  const text = 'पौधों को पानी चाहिए।';
  render(<WordReveal title="Plants" text={text} keywords={new Set(['पानी'])}>
    <p>{text}</p>
  </WordReveal>);
  const card = button(/पौधों/);
  expect(card).not.toHaveTextContent('पानी');
  fireEvent.click(card);
  expect(card).toHaveTextContent(text);
  expect(screen.getByText(text, { selector: 'p' })).not.toBeVisible();
  fireEvent.click(screen.getByText('Lesson notes'));
  expect(screen.getByText(text, { selector: 'p' })).toBeVisible();
});

it('lets a child choose a column, including zero, and honours reduced motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  show(activity('place', [item('3,057')]));
  const demo = openShow();
  expect(demo.getByRole('button', { name: /Play/ })).toBeInTheDocument();
  fireEvent.click(button('Digit 0 in column 2'));
  expect(demo.getByText(/Zero keeps/)).toBeInTheDocument();
  fireEvent.click(button('Digit 5 in column 3'));
  expect(demo.getByText(/5 × 10 = 50/)).toBeInTheDocument();
});

it.each(['match', 'sort', 'order', 'build', 'predict', 'evidence'])('steps through %s and records worked help only on confirmation', kind => {
  const complete = show(activity(kind, [item('Wind', 'Moves air'), item('Sun', 'Gives light')]));
  const demo = openShow();
  const steps = demo.getAllByRole('button', { name: /Step [0-9]+ of/ });
  fireEvent.click(steps.at(-1));
  expect(complete).not.toHaveBeenCalled();
  fireEvent.click(button(/Continue with help/));
  expect(complete).toHaveBeenCalledWith('shown');
});

it('allows direct navigation through evidence-backed concept diagrams', () => {
  const task = activity('predict', [item('Sun'), item('Plant')]);
  task.diagram = [
    { symbol: 'sun', label: 'Sun', caption: 'The sun provides light.', evidence: 1 },
    { symbol: 'plant', label: 'Plant', caption: 'Leaves use light.', evidence: 2 },
  ];
  show(task);
  const demo = openShow();
  fireEvent.click(demo.getByRole('button', { name: 'Plant' }));
  expect(demo.getByText('Leaves use light.')).toBeInTheDocument();
  fireEvent.click(demo.getByText('See the clue on page 8'));
  expect(demo.getByText('Read about Plant')).toBeVisible();
});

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

it('shows place value by moving left from the ones column and gives specific feedback', () => {
  const task = { ...activity('value', [item('30,000'), item('3,000', 'Look left of the thousands.')]),
    digits: '36254', power: 4, why: '3 × 10,000 = 30,000.' };
  expect(playable(task)).toBe(true);
  expect(playable({ ...task, power: 5 })).toBe(false);
  const complete = show(task);
  fireEvent.click(button('3,000'));
  expect(screen.getByRole('status')).toHaveTextContent('Look left of the thousands.');
  expect(complete).not.toHaveBeenCalled();
  const demo = openShow();
  expect(demo.getByText(/The 4 is in the ones column/)).toBeInTheDocument();
  fireEvent.click(button('Step 6 of 6'));
  expect(demo.getByText(task.why)).toBeInTheDocument();
  fireEvent.click(button('Back to activity'));
  fireEvent.click(button('30,000'));
  expect(complete).toHaveBeenCalledWith('helped');
});

it('rounds by checking the column immediately to the right', () => {
  const task = { ...activity('round', [item('3,800'), item('3,900')]), digits: '3847', power: 2 };
  expect(playable(task)).toBe(true);
  expect(playable({ ...task, power: 0 })).toBe(false);
  show(task);
  const demo = openShow();
  expect(demo.getByText(/The 8 is in the hundreds column/)).toBeInTheDocument();
  fireEvent.click(button('Step 2 of 3'));
  expect(demo.getByText(/The 4 is in the tens column/)).toBeInTheDocument();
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
  const tutor = vi.spyOn(api, 'getTutorMove').mockResolvedValue({ move: 'strategy', message: 'Watch the air.' });
  vi.spyOn(api, 'getSessionDetails').mockResolvedValue({
    topic_name: 'Air currents', scenes: [first, next].map(task => ({ activity: task, narration_text: 'Sample note.' })),
  });
  vi.spyOn(api, 'updateSessionScene').mockResolvedValue({});
  render(<MemoryRouter initialEntries={['/play/session/s']}><Routes>
    <Route path="/play/session/:sessionId" element={<AnimatedLessonPlayer />} />
  </Routes></MemoryRouter>);
  return tutor;
}

it('coaches the actual mistake, changes approach and leaves the main answer to the child', async () => {
  const tutor = openLesson();
  tutor.mockResolvedValueOnce({ move: 'practice', message: 'Think about temperature.',
    question: 'Which word belongs?', choices: ['Warm', 'Cold'], correct: 0, feedback: 'Warm air rises.' })
    .mockResolvedValueOnce({ move: 'picture', message: 'Look closely.', frame: 1 });
  await screen.findByText('Air currents');
  fireEvent.click(button(/Fall/));
  await screen.findByText('Which word belongs?');
  expect(tutor.mock.calls[0][1]).toMatchObject({ reason: 'mistake', selected: 1, misses: 1, scene_index: 0 });
  fireEvent.click(button('Cold'));
  expect(button(/Continue →/)).toBeDisabled();
  fireEvent.click(button('Help me with that'));
  await screen.findByText(/Watch this step/);
  expect(tutor.mock.calls[1][1]).toMatchObject({ practice: 'missed', tried: ['practice'], selected: 1 });
  fireEvent.click(button(/Watch this step/));
  expect(button('Step 2 of 3')).toHaveAttribute('aria-current', 'step');
  fireEvent.click(button('Back to activity'));
  expect(button(/Fall/)).toBeDisabled();
  fireEvent.click(button(/Rise/));
  expect(screen.queryByRole('complementary', { name: 'My tutor' })).toBeNull();
  fireEvent.click(button(/Continue →/));
  fireEvent.click(button('Ask my tutor'));
  await screen.findByText('Watch the air.');
  expect(tutor.mock.calls[2][1].recent).toEqual(['helped']);
});

it('cancels stale help and keeps guidance available when the tutor is offline', async () => {
  const tutor = openLesson();
  tutor.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => new Promise(() => {}));
  await screen.findByText('Air currents');
  fireEvent.click(button('Ask my tutor'));
  await screen.findByText('Check the diagram.');
  fireEvent.click(button('Try another way'));
  await waitFor(() => expect(tutor).toHaveBeenCalledTimes(2));
  const signal = tutor.mock.calls[1][2];
  fireEvent.click(button(/Rise/));
  expect(signal.aborted).toBe(true);
  expect(button(/Continue →/)).toBeEnabled();
});

it('asks about the next empty column without wiping completed pieces', async () => {
  const tutor = vi.spyOn(api, 'getTutorMove').mockResolvedValue({ move: 'strategy', message: 'Find the next column.' });
  render(<ActivityBoard sessionId="demo" task={activity('place', [item('3,057')])} index={0}
    total={1} onHelp={vi.fn()} onComplete={vi.fn()}/>);
  fireEvent.click(button('3'));
  fireEvent.click(button('0'));
  fireEvent.click(button('Ask my tutor'));
  await screen.findByText('Find the next column.');
  expect(tutor.mock.calls[0][1]).toMatchObject({ kind: 'place', position: 2, selected: null });
  expect(screen.getByRole('group', { name: 'Your answer' })).toHaveTextContent('3');
});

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
