import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Curriculum from './Curriculum';
import { api } from '../../api';

vi.mock('animejs', () => ({
  animate: (_target, options) => { if (options.onComplete) queueMicrotask(options.onComplete); },
  createTimeline: (options) => {
    queueMicrotask(options.onComplete);
    const timeline = { add: () => timeline };
    return timeline;
  }
}));

const topic = { id: 'topic-1', chapter_number: 1, chapter_title: 'Shapes and Space',
  topic_number: 1, name: 'Recognising shapes', start_page: 1, end_page: 4, status: 'chunked' };
const book = { id: 'book-1', title: 'My Shapes', subject_tag: 'Maths', grade: 4 };

beforeEach(() => {
  vi.spyOn(api, 'getActiveChild').mockReturnValue({ id: 'child-1', name: 'Learner', grade: 4 });
  vi.spyOn(api, 'getChildren').mockResolvedValue([]);
  vi.spyOn(api, 'getTextbooks').mockResolvedValue([]);
  vi.spyOn(api, 'getTopics').mockResolvedValue([topic]);
  vi.spyOn(api, 'uploadAndChunkTextbook').mockResolvedValue({ textbook_id: book.id,
    title: book.title, subject_tag: book.subject_tag,
    chapters: [{ chapter_number: 1 }], topics: [topic] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function chooseShapes() {
  fireEvent.click(await screen.findByRole('button', { name: /^Maths .*book/ }));
  fireEvent.click(screen.getByRole('button', { name: /My Shapes/ }));
}

describe('Subject folders', () => {
  it('shows only uploaded subjects and loads chapters only after the parent picks a book', async () => {
    api.getTextbooks.mockResolvedValue([
      book,
      { ...book, id: 'book-2', title: 'Fractions', grade: 5, subject_tag: '  MATHS ' },
      { ...book, id: 'book-3', title: 'Poems', subject_tag: 'English' },
      { ...book, id: 'book-4', title: 'Rhythm', subject_tag: 'Music Theory' }
    ]);
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    const maths = await screen.findByRole('button', { name: 'Maths 2 books' });
    expect(screen.queryByText(/Hindi/)).not.toBeInTheDocument();
    expect(screen.queryByText(/My Shapes/)).not.toBeInTheDocument();
    expect(maths).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(maths);
    expect(screen.getByRole('button', { name: /My Shapes.*Grade 4/ })).toBeInTheDocument();
    expect(screen.queryByText(/Poems/)).not.toBeInTheDocument();
    expect(api.getTopics).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Fractions.*Grade 5/ }));
    expect(await screen.findByText(/Recognising shapes/)).toBeInTheDocument();
    expect(api.getTopics).toHaveBeenCalledWith('book-2');
    fireEvent.click(screen.getByRole('button', { name: 'English 1 book' }));
    expect(screen.queryByText(/Recognising shapes/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Fractions/)).not.toBeInTheDocument();
    expect(screen.getByText(/Poems/)).toBeInTheDocument();
    const music = screen.getByRole('button', { name: 'Music Theory 1 book' });
    fireEvent.click(music);
    expect(screen.getByText(/Rhythm/)).toBeInTheDocument();
    fireEvent.click(music);
    expect(screen.queryByText(/Rhythm/)).not.toBeInTheDocument();
  });

  it('ignores a late response from the previous folder', async () => {
    api.getTextbooks.mockResolvedValue([book, { ...book, id: 'eng', title: 'Poems', subject_tag: 'English' }]);
    let resolveFirst;
    api.getTopics.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
      .mockResolvedValueOnce([{ ...topic, name: 'Rhyme' }]);
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    fireEvent.click(screen.getByRole('button', { name: 'English 1 book' }));
    fireEvent.click(screen.getByRole('button', { name: /Poems/ }));
    expect(await screen.findByText(/Rhyme/)).toBeInTheDocument();
    await act(async () => resolveFirst([topic]));
    expect(screen.queryByText(/Recognising shapes/)).not.toBeInTheDocument();
    expect(screen.getByText(/Rhyme/)).toBeInTheDocument();
  });

  it('retries chapters inside the selected folder without losing the book list', async () => {
    api.getTextbooks.mockResolvedValue([book]);
    api.getTopics.mockRejectedValueOnce(new Error('Offline'));
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    expect(screen.queryByText(/No topics found/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry chapters' }));
    expect(await screen.findByText(/Recognising shapes/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Maths 1 book' })).toHaveAttribute('aria-expanded', 'true');
    expect(api.getTextbooks).toHaveBeenCalledTimes(1);
  });

  it('adds the custom subject from the upload without creating any suggested folders', async () => {
    api.uploadAndChunkTextbook.mockResolvedValue({
      textbook_id: 'new', title: 'Our Solar System', subject_tag: 'Astronomy', topics: [topic]
    });
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await waitFor(() => expect(api.getTextbooks).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('group', { name: 'Subject folders' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Textbook PDF'), {
      target: { files: [new File(['test pdf'], 'planets.pdf', { type: 'application/pdf' })] }
    });
    fireEvent.change(await screen.findByPlaceholderText('Type or pick a tag...'), { target: { value: 'Astronomy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    const astronomy = await screen.findByRole('button', { name: 'Astronomy 1 book' });
    expect(api.uploadAndChunkTextbook.mock.calls[0][0].get('subject_tag')).toBe('Astronomy');
    expect(screen.queryByText('Maths')).not.toBeInTheDocument();
    expect(screen.queryByText(/Our Solar System/)).not.toBeInTheDocument();
    fireEvent.click(astronomy);
    expect(screen.getByText(/Our Solar System/)).toBeInTheDocument();
  });
});

describe('Curriculum upload results', () => {
  it('rebuilds a saved chapter into independently playable topics', async () => {
    api.getTextbooks.mockResolvedValue([book]);
    api.getTopics.mockResolvedValue([{ ...topic, name: topic.chapter_title }]);
    vi.spyOn(api, 'rebuildTopics').mockResolvedValue({
      chapters: [{ chapter_number: 1 }],
      topics: [
        { ...topic, id: 'a', name: 'Circles', end_page: 1 },
        { ...topic, id: 'b', name: 'Squares', topic_number: 2, start_page: 2 }
      ]
    });
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    expect(await screen.findByText('Full chapter')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild topics' }));
    expect(await screen.findByText('Topic 1.1: Circles')).toBeInTheDocument();
    expect(screen.getByText('Topic 1.2: Squares')).toBeInTheDocument();
    expect(api.rebuildTopics).toHaveBeenCalledWith(book.id, topic.id);
    expect(screen.getAllByRole('button', { name: /Generate Lesson/ })).toHaveLength(2);
  });

  it('displays generated status and ready to play without review step', async () => {
    api.getTextbooks.mockResolvedValue([book]);
    api.getTopics.mockResolvedValue([{ ...topic, status: 'approved' }]);
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    expect(await screen.findByRole('button', { name: '✓ Generated', exact: true })).toBeInTheDocument();
    expect(screen.getByText('✓ Ready to Play')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rebuild topics' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review Lesson' })).not.toBeInTheDocument();
    expect(screen.queryByText('AWAITING PARENT REVIEW')).not.toBeInTheDocument();
  });

  it('shows saved textbooks and chapters after upload and after reopening the page', async () => {
    const view = render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await waitFor(() => expect(api.getTextbooks).toHaveBeenCalledTimes(1));
    api.getTextbooks.mockResolvedValue([book]);
    fireEvent.change(screen.getByLabelText('Textbook PDF'), {
      target: { files: [new File(['test pdf'], 'shapes.pdf', { type: 'application/pdf' })] }
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Done', exact: true }));
    await chooseShapes();
    expect(await screen.findByText(/Recognising shapes/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Uploaded Textbooks/ })).toBeInTheDocument();
    expect(api.uploadAndChunkTextbook.mock.calls[0][0].get('file').name).toBe('shapes.pdf');
    await waitFor(() => expect(api.getTopics).toHaveBeenCalledWith(book.id));
    view.unmount();
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    expect(await screen.findByText(/Recognising shapes/)).toBeInTheDocument();
  });

  it('retains uploaded chapters when refresh fails and lets the parent retry', async () => {
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await waitFor(() => expect(api.getTextbooks).toHaveBeenCalledTimes(1));
    api.getTextbooks.mockRejectedValue(new Error('Service unavailable'));
    fireEvent.change(screen.getByLabelText('Textbook PDF'), {
      target: { files: [new File(['test pdf'], 'shapes.pdf', { type: 'application/pdf' })] }
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Done', exact: true }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
    await chooseShapes();
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
    api.getTextbooks.mockResolvedValue([book]);
    fireEvent.click(screen.getByRole('button', { name: 'Try loading again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
  });
});
