export const labels = {
  value: ['🔢', 'Place value'], round: ['🎯', 'Rounding'],
  predict: ['💭', 'Make a prediction'], evidence: ['🔎', 'Find the evidence'],
  order: ['🧩', 'Put it in order'], build: ['✏️', 'Rebuild the passage'],
  match: ['🔗', 'Make connections'], sort: ['🗂️', 'Sort the clues'],
  fractions: ['🍰', 'Fraction lab'], place: ['🔢', 'Build a number'],
};

export function playable(task) {
  if (task?.version !== 1 || !Object.hasOwn(labels, task.kind) || !Array.isArray(task.items)) return false;
  const { items, kind } = task;
  if (![task.prompt, task.hint, task.why].every(value => typeof value === 'string' && value)) return false;
  if (!items.length || items.length > 8 || !items.every(i => i && typeof i.text === 'string'
    && typeof i.link === 'string' && typeof i.quote === 'string')) return false;
  if (kind === 'place') return /^[1-9]\d{1,8}$/.test(items[0].text.replaceAll(',', ''));
  if (kind === 'value' || kind === 'round') {
    return items.length >= 2 && typeof task.digits === 'string' && /^[1-9]\d{1,8}$/.test(task.digits)
      && Number.isInteger(task.power) && task.power >= (kind === 'round' ? 1 : 0) && task.power < task.digits.length;
  }
  if (kind === 'fractions') return items.length === 2 && items.every(i => {
    const [n, d] = i.text.split('/').map(Number);
    return Number.isInteger(n) && Number.isInteger(d) && n > 0 && n < d && d <= 16;
  });
  return items.length >= 2;
}
