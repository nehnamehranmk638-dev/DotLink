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
  vi.spyOn(api, 'inspectPdf').mockResolvedValue({ kind: 'textbook' });
  vi.spyOn(api, 'uploadAndChunkTextbook').mockResolvedValue({ textbook_id: book.id,
    title: book.title, subject_tag: book.subject_tag,
    chapters: [{ chapter_number: 1 }], topics: [topic] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function chooseShapes() {
  fireEvent.click(await screen.findByRole('button', { name: /My Shapes/ }));
}

function enableDialog(dialog) {
  // jsdom does not yet implement the native dialog methods.
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
}

describe('Delete chapter', () => {
  beforeEach(() => {
    api.getTextbooks.mockResolvedValue([book]);
    vi.spyOn(api, 'deleteTextbook');
    vi.spyOn(api, 'deleteChapter').mockResolvedValue({ deleted: 1 });
  });

  it('confirms only the chosen chapter and keeps the book and sibling chapters open', async () => {
    api.getTopics.mockResolvedValue([
      topic, { ...topic, id: 'another', topic_number: 2, name: 'Circles' },
      { ...topic, id: 'other', chapter_number: 3, chapter_title: 'Patterns', name: 'Repeating patterns' }
    ]);
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    fireEvent.click(await screen.findByRole('button', { name: /Chapter 3: Patterns/ }));
    const remove = screen.getAllByRole('button', { name: 'Delete chapter' })[0];
    enableDialog(remove.nextElementSibling);
    fireEvent.click(remove);
    const prompt = screen.getByRole('dialog', { name: 'Delete chapter?' });
    expect(prompt).toHaveTextContent('Chapter 1: Shapes and Space');
    expect(prompt).toHaveTextContent(/other chapters will stay/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.deleteChapter).not.toHaveBeenCalled();
    fireEvent.click(remove);
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Deleted Chapter 1/);
    expect(api.deleteChapter).toHaveBeenCalledWith(book.id, 1, topic.id);
    expect(api.deleteTextbook).not.toHaveBeenCalled();
    expect(screen.queryByText(/Recognising shapes|Circles/)).not.toBeInTheDocument();
    expect(screen.getByText(/Repeating patterns/)).toBeInTheDocument();
    expect(screen.getByText(/1 chapter · 1 topic/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /My Shapes/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('retains the last chapter on error and shows an empty textbook after a successful retry', async () => {
    api.deleteChapter.mockRejectedValueOnce(new Error('Lesson in progress'));
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    const remove = await screen.findByRole('button', { name: 'Delete chapter' });
    enableDialog(remove.nextElementSibling);
    fireEvent.click(remove);
    const confirm = screen.getByRole('button', { name: 'Delete permanently' });
    fireEvent.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent('Lesson in progress');
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
    fireEvent.click(confirm);
    expect(await screen.findByText(/No chapters yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete textbook' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rebuild topics' })).not.toBeInTheDocument();
  });
});

describe('Delete textbook', () => {
  beforeEach(async () => {
    api.getTextbooks.mockResolvedValue([book, { ...book, id: 'other', title: 'Patterns' }]);
    vi.spyOn(api, 'deleteTextbook').mockResolvedValue({ deleted: book.id });
    const { container } = render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    const remove = await screen.findByRole('button', { name: 'Delete textbook' });
    enableDialog(container.querySelector('dialog'));
    fireEvent.click(remove);
  });

  it('names the book and allows cancellation without deleting anything', () => {
    const prompt = screen.getByRole('dialog', { name: 'Delete textbook?' });
    expect(prompt).toHaveTextContent('My Shapes');
    expect(prompt).toHaveTextContent(/all learners/i);
    expect(prompt).toHaveTextContent(/cannot be undone/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.deleteTextbook).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
  });

  it('keeps the book after a failure and removes only the confirmed book on retry', async () => {
    api.deleteTextbook.mockRejectedValueOnce(new Error('Lesson in progress'));
    const confirm = screen.getByRole('button', { name: 'Delete permanently' });
    fireEvent.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent('Lesson in progress');
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(await screen.findByRole('status')).toHaveTextContent(/Deleted.*My Shapes/);
    expect(api.deleteTextbook.mock.calls).toEqual([[book.id], [book.id]]);
    expect(screen.queryByRole('button', { name: /My Shapes/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Recognising shapes/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Patterns/ })).toBeInTheDocument();
  });
});

describe('Uploaded textbooks', () => {
  it('shows a flat list of books across subjects with grades', async () => {
    api.getTextbooks.mockResolvedValue([
      book,
      { ...book, id: 'book-2', title: 'Fractions', grade: 5 },
      { ...book, id: 'book-3', title: 'Poems', subject_tag: 'English' }
    ]);
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: /My Shapes.*Maths.*Grade 4/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Poems.*English.*Grade 4/ })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Subject folders' })).not.toBeInTheDocument();
    expect(api.getTopics).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Fractions.*Grade 5/ }));
    expect(await screen.findByText(/Recognising shapes/)).toBeInTheDocument();
    expect(api.getTopics).toHaveBeenCalledWith('book-2');
  });

  it('ignores a late response from the previous book', async () => {
    api.getTextbooks.mockResolvedValue([book, { ...book, id: 'eng', title: 'Poems', subject_tag: 'English' }]);
    let resolveFirst;
    api.getTopics.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
      .mockResolvedValueOnce([{ ...topic, name: 'Rhyme' }]);
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    fireEvent.click(screen.getByRole('button', { name: /Poems/ }));
    expect(await screen.findByText(/Rhyme/)).toBeInTheDocument();
    await act(async () => resolveFirst([topic]));
    expect(screen.queryByText(/Recognising shapes/)).not.toBeInTheDocument();
    expect(screen.getByText(/Rhyme/)).toBeInTheDocument();
  });

  it('retries chapters for the selected book without losing the book list', async () => {
    api.getTextbooks.mockResolvedValue([book]);
    api.getTopics.mockRejectedValueOnce(new Error('Offline'));
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    await chooseShapes();
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    expect(screen.queryByText(/No topics found/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry chapters' }));
    expect(await screen.findByText(/Recognising shapes/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /My Shapes/ })).toHaveAttribute('aria-pressed', 'true');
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
    fireEvent.change(await screen.findByLabelText('Subject'), { target: { value: 'Astronomy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('button', { name: /Our Solar System.*Astronomy.*Grade 4/ })).toHaveAttribute('aria-pressed', 'true');
    expect(api.uploadAndChunkTextbook.mock.calls[0][0].get('subject_tag')).toBe('Astronomy');
    expect(screen.queryByText('Maths')).not.toBeInTheDocument();
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
  });
});

describe('Curriculum upload results', () => {
  it('suggests a single chapter, filters books and appends editable metadata to an existing book', async () => {
    api.getTextbooks.mockResolvedValue([book, { ...book, id: '2', title: 'Next year', grade: 5 },
      { ...book, id: '3', title: 'Poems', subject_tag: 'English' }]);
    api.inspectPdf.mockResolvedValue({ kind: 'chapter', number: 2, title: 'Squares', subject: 'Maths', grade: 4 });
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Textbook PDF'), {
      target: { files: [new File(['pdf'], 'two.pdf', { type: 'application/pdf' })] }
    });
    expect(await screen.findByRole('button', { name: 'Individual chapter' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('option', { name: 'Next year' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Poems' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Textbook'), { target: { value: book.id } });
    await waitFor(() => expect(api.getTopics).toHaveBeenCalledWith(book.id));
    expect(screen.getByLabelText('Chapter title')).toHaveValue('Squares');
    fireEvent.change(screen.getByLabelText('Chapter title'), { target: { value: 'New squares' } });
    fireEvent.change(screen.getByLabelText('Chapter number'), { target: { value: 1 } });
    fireEvent.click(screen.getByRole('button', { name: 'Add chapter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('unique number');
    expect(api.uploadAndChunkTextbook).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Chapter number'), { target: { value: 3 } });
    const added = { ...topic, id: 'next', chapter_number: 3, chapter_title: 'New squares', name: 'Drawing' };
    api.getTopics.mockResolvedValue([topic, added]);
    api.uploadAndChunkTextbook.mockResolvedValue({ textbook_id: book.id, title: book.title, topics: [added] });
    fireEvent.click(screen.getByRole('button', { name: 'Add chapter' }));
    expect(await screen.findByText(/Topic 3.1: Drawing/)).toBeInTheDocument();
    expect(screen.getByText(/2 chapters · 2 topics/)).toBeInTheDocument();
    const form = api.uploadAndChunkTextbook.mock.calls[0][0];
    expect(form.get('textbook_id')).toEqual(book.id);
    expect(JSON.parse(form.get('chapters'))).toEqual([{ number: 3, title: 'New squares' }]);
    expect(form.get('files').name).toEqual('two.pdf');
  });

  it('accepts multiple PDFs for one new book, even without automatic suggestions', async () => {
    api.inspectPdf.mockRejectedValue(new Error('Offline'));
    render(<MemoryRouter><Curriculum /></MemoryRouter>);
    const files = ['Introduction.pdf', 'Activities.pdf'].map(name => new File([name], name, { type: 'application/pdf' }));
    fireEvent.drop(screen.getByLabelText('Textbook PDF'), { dataTransfer: { files } });
    expect(await screen.findByRole('button', { name: 'Full textbook' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Music' } });
    fireEvent.change(screen.getByLabelText('New textbook name'), { target: { value: 'Making music' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add chapters' }));
    await waitFor(() => expect(api.uploadAndChunkTextbook).toHaveBeenCalledTimes(1));
    const form = api.uploadAndChunkTextbook.mock.calls[0][0];
    expect(form.getAll('files').map(file => file.name)).toEqual(files.map(file => file.name));
    expect(form.get('title')).toEqual('Making music');
    expect(form.get('subject_tag')).toEqual('Music');
    expect(JSON.parse(form.get('chapters'))).toEqual([{ number: 1, title: 'Introduction' }, { number: 2, title: 'Activities' }]);
  });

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
    expect(screen.queryByRole('button', { name: /Generate Lesson/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /View Agent Steps/ })).toHaveLength(2);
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
    expect(await screen.findByText(/Recognising shapes/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Uploaded Textbooks/ })).toBeInTheDocument();
    expect(api.uploadAndChunkTextbook.mock.calls[0][0].get('file').name).toBe('shapes.pdf');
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
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
    api.getTextbooks.mockResolvedValue([book]);
    fireEvent.click(screen.getByRole('button', { name: 'Try loading again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByText(/Recognising shapes/)).toBeInTheDocument();
  });
});
