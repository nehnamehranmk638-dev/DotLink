export const AVAILABLE_TAGS = [
  'Maths',
  'Science',
  'History',
  'Geography',
  'English',
  'EVS',
  'Hindi',
  'Social Studies'
];

export function groupBySubject(books) {
  const folders = new Map();
  for (const book of books) {
    const label = book.subject_tag?.trim().replace(/\s+/g, ' ') || 'Uncategorised';
    const key = label.toLowerCase();
    if (!folders.has(key)) {
      const name = AVAILABLE_TAGS.find(tag => tag.toLowerCase() === key) || label;
      folders.set(key, { key, name, books: [] });
    }
    folders.get(key).books.push(book);
  }
  return [...folders.values()].sort((a, b) => a.name.localeCompare(b.name));
}
