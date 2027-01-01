import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { FractionDisc, Guide, NumberColumns } from './LessonArt';
import './IdeaShow.css';

const icons = {
  sun: '☀️', cloud: '☁️', water: '💧', plant: '🌱', animal: '🐾', person: '🧒',
  earth: '🌍', energy: '⚡', gear: '⚙️', clock: '🕰️', book: '📖', speech: '💬',
  idea: '💡', question: '❓', heart: '❤️', star: '⭐',
};

function hasDiagram(task) {
  return Array.isArray(task.diagram) && task.diagram.length >= 2 && task.diagram.length <= 4 &&
    task.diagram.every(f => f && typeof f.label === 'string' && typeof f.caption === 'string'
      && Object.hasOwn(icons, f.symbol) && Number.isInteger(f.evidence) && task.items[f.evidence - 1]);
}

function framesFor(task) {
  const { items, kind, why } = task;
  if (hasDiagram(task)) return task.diagram.map(frame => frame.caption);
  if (kind === 'value') return [
    ...Array.from({ length: task.power + 1 }, (_, power) => power === 0
      ? 'Start on the right. This is the ones column.'
      : 'Move one column left. Multiply the place value by 10.'),
    why,
  ];
  if (kind === 'round') return [task.hint, 'If this digit is 5 or more, round up. Otherwise round down.', why];
  if (kind === 'fractions') return [
    'Start with two equal wholes. The bottom number tells us how many equal slices to make.',
    ...items.map(({ text }) => {
      const [n, d] = text.split('/');
      return 'For ' + text + ', colour ' + n + ' of the ' + d + ' equal slices.';
    }),
    'Compare the coloured lengths. Try adding a slice or taking one away. Can you make them equal?',
  ];
  if (kind === 'place') {
    const digits = items[0].text.replaceAll(',', '');
    return [...digits].map((digit, i) => {
      const unit = 10 ** (digits.length - i - 1);
      return digit === '0' ? 'Zero keeps this place open so the other digits stay in the right columns.'
        : 'This ' + digit + ' is worth ' + digit + ' × ' + unit.toLocaleString() + ' = ' + (unit * digit).toLocaleString() + '.';
    });
  }
  if (kind === 'match' || kind === 'sort') return items.map(i => i.quote);
  if (kind === 'order' || kind === 'build') return items.map((item, i) => {
    if (i === items.length - 1) return why;
    if (kind === 'order') return item.quote === item.text ? 'What comes after this step?' : item.quote;
    return i ? 'What could follow this part?' : 'Start with the opening words. Which piece fits next?';
  });
  return [task.hint, 'Look closely at the clue from page ' + items[0].page + '.', why];
}

function NumberWalk({ task, frame }) {
  const focus = task.kind === 'value' ? Math.min(task.power, frame) : task.power - Number(frame === 1);
  return <div>
    <strong>{task.prompt}</strong>
    <NumberColumns task={task} focus={focus} showUnit />
  </div>;
}

function Compare({ task, frame }) {
  const values = task.items.map(i => i.text.split('/').map(Number));
  const [counts, setCounts] = useState(() => values.map(([n], i) => i < frame ? n : 0));
  const [a,b] = values.map(([,d], i) => counts[i] + '/' + d);
  const delta = counts[0] * values[1][1] - counts[1] * values[0][1];
  return <div className="demo-fractions">
    {values.map(([,d], i) => {
      const colour = i ? '#31a385' : '#9964d9';
      const adjust = by => setCounts(previous => previous.map((n,j) => j === i ? n + by : n));
      const side = i ? 'right' : 'left';
      return <div className="demo-whole" key={i}>
        <FractionDisc count={counts[i]} parts={d} colour={colour} animate={frame === i + 1}/>
        <div className="demo-counter">
          {frame === 3 && <button aria-label={'Remove a slice on the ' + side} disabled={!counts[i]} onClick={() => adjust(-1)}>−</button>}
          <strong>{counts[i]}/{d}</strong>
          {frame === 3 && <button aria-label={'Add a slice on the ' + side} disabled={counts[i] === d} onClick={() => adjust(1)}>+</button>}
        </div>
      </div>;
    })}
    <div className="demo-ruler" aria-hidden="true">
      {values.map(([,d], i) => <div className="demo-meter" key={i}>
        <div style={{ width: (counts[i] * 100 / d) + '%', background: i ? '#31a385' : '#9964d9' }} />
      </div>)}
    </div>
    {frame === 3 && <output data-equal={!delta}>{a} {delta > 0 ? '>' : delta < 0 ? '<' : '='} {b}
      {!delta && <span> · Equal!</span>}
    </output>}
  </div>;
}

function Places({ task, frame, jump }) {
  const digits = [...task.items[0].text.replaceAll(',', '')];
  const power = digits.length - frame - 1;
  return <div className="demo-places">
    <div className="demo-digit-row">{digits.map((n, i) =>
      <button key={i} aria-label={'Digit ' + n + ' in column ' + (i+1)} aria-pressed={i === frame}
        onClick={() => jump(i)}>{n}</button>)}</div>
    <div className="demo-place-value" key={frame}>
      <strong>{digits[frame]}</strong>
      {digits[frame] !== '0' && Array.from({ length: power }, (_, i) =>
        <span key={i} style={{ animationDelay: (.3 + .13 * i) + 's' }}>0</span>)}
    </div>
    <p>Tap a digit to see what its position does.</p>
  </div>;
}

function Diagram({ task, frame, jump }) {
  return <div className="demo-track">
    {task.diagram.map(({ label, symbol }, i) => <React.Fragment key={i}>
      {i > 0 && <span className="demo-link" data-lit={i <= frame} aria-hidden="true">➜</span>}
      <button onClick={() => jump(i)} aria-pressed={frame === i} data-lit={i <= frame}>
        <span className="demo-symbol" aria-hidden="true">{icons[symbol]}</span>
        <span dir="auto">{label}</span>
      </button>
    </React.Fragment>)}
  </div>;
}

function Lineup({ task, frame, jump }) {
  return <div className={'demo-lineup ' + (task.kind === 'build' ? 'demo-phrase' : '')}>
    {task.items.map((item, i) => <button key={i} aria-pressed={i === frame}
      aria-label={'Piece ' + (i+1) + (i <= frame ? ' ' + item.text : '')}
      onClick={() => jump(i)}>
      <b>{i+1}</b>{i <= frame ? <span dir="auto">{item.text}</span> : '?'}
    </button>)}
  </div>;
}

function Connections({ task, frame }) {
  const item = task.items[frame];
  const sorting = task.kind === 'sort';
  const categories = sorting ? [...new Set(task.items.map(i => i.link))] : [item.link];
  return <div className="demo-connections">
    <div className="demo-token" key={frame} dir="auto">{item.text}</div>
    <div className="demo-groups">
      {categories.map(link => <div key={link} data-active={link === item.link}>
        {item.link === link && <span className="demo-arrow" key={frame} aria-hidden="true">↓</span>}
        <strong dir="auto">{link}</strong>
        {sorting && <div className="demo-sorted">{task.items.slice(0, frame+1).filter(t => t.link === link).map(t =>
          <span key={t.text} dir="auto">{t.text}</span>)}</div>}
      </div>)}
    </div>
  </div>;
}

function Clues({ task, frame, jump }) {
  const answer = task.items[0];
  const quote = answer.quote;
  const blank = answer.text.includes('____') ? answer.text : task.prompt;
  const before = blank.split('____')[0];
  const after = blank.split('____')[1];
  // Highlight the missing word in cloze exercises, or a shared clue for prose.
  const missing = after !== undefined && quote.startsWith(before) && quote.endsWith(after) && answer.text.includes('____')
    ? quote.slice(before.length, quote.length - after.length) : '';
  const words = (task.prompt + ' ' + task.why).split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(w => w.length >= 3 && quote.toLowerCase().includes(w.toLowerCase())).sort((a,b) => b.length - a.length);
  const focus = missing || (quote.includes(answer.text) && quote !== answer.text ? answer.text : words[0]);
  const pos = focus ? quote.toLowerCase().indexOf(focus.toLowerCase()) : -1;
  return <div className="demo-clues">
    <div className="demo-question" dir="auto">{task.prompt}</div>
    <div className="demo-page" key={frame}>
      <span className="demo-lens" aria-hidden="true">🔎</span>
      {frame === 0 ? <button className="demo-open" onClick={() => jump(1)}>
        <span className="demo-lines" aria-hidden="true"><i/><i/><i/></span>
        Find a clue on page {answer.page} →
      </button> :
        <div dir="auto">{pos < 0 ? quote : <>{quote.slice(0,pos)}<mark>{quote.slice(pos,pos + focus.length)}</mark>{quote.slice(pos + focus.length)}</>}</div>}
    </div>
    {frame === 2 && (missing || answer.text !== quote) && <strong className="demo-answer" dir="auto">✓ {missing || answer.text}</strong>}
  </div>;
}

export default function IdeaShow({ task, title, onClose, onWorked, startFrame = 0 }) {
  const dialog = useRef(null);
  const heading = useId();
  const [reduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
    localStorage.getItem('dotlink_reduce_motion') === 'true');
  const steps = framesFor(task);
  const [frame, setFrame] = useState(() => Number.isInteger(startFrame) && startFrame >= 0 && startFrame < steps.length ? startFrame : 0);
  const [playing, setPlaying] = useState(!reduced);
  const [paused, setPaused] = useState(false);
  const last = frame === steps.length - 1;
  const caption = steps[frame];
  const Visual = hasDiagram(task) ? Diagram : ({
    value: NumberWalk, round: NumberWalk,
    fractions: Compare, place: Places, match: Connections, sort: Connections,
    order: Lineup, build: Lineup, evidence: Clues, predict: Clues,
  })[task.kind];
  useLayoutEffect(() => {
    const node = dialog.current;
    if (node.showModal) node.showModal();
    else node.setAttribute('open', '');
    return () => node.close?.();
  }, []);
  useEffect(() => {
    if (!playing || last) return;
    const timer = setTimeout(() => setFrame(i => i + 1), Math.min(9000, 3550 + caption.length * 26));
    return () => clearTimeout(timer);
  }, [playing, last, frame, caption]);
  function jump(i) {
    setPlaying(false);
    setPaused(false);
    setFrame(i);
  }
  function playback() {
    if (last) setFrame(0);
    setPaused(playing && !last);
    setPlaying(!playing || last);
  }
  return <dialog ref={dialog} className="idea-show" aria-labelledby={heading} data-reduced={reduced}
    data-paused={paused} onCancel={e => { e.preventDefault(); onClose(); }}>
    <header>
      <div><span>Explain this idea</span><h2 id={heading} dir="auto">{title || task.prompt}</h2></div>
      <button onClick={onClose} aria-label="Close explanation">✕</button>
    </header>
    <div className="demo-stage">
      <div className="demo-sky" aria-hidden="true"><i/><i/></div>
      <Visual key={Visual === Compare ? frame : undefined} task={task} frame={frame} jump={jump} />
    </div>
    {hasDiagram(task) && <details className="demo-evidence" key={frame}
      onToggle={event => { if (event.currentTarget.open) setPlaying(false); }}>
      <summary>See the clue on page {task.items[task.diagram[frame].evidence - 1].page}</summary>
      <p dir="auto">{task.items[task.diagram[frame].evidence - 1].quote}</p>
    </details>}
    <div className="demo-guide">
      <Guide happy={last}/>
      <p key={frame} aria-live="polite" dir="auto">{caption}</p>
    </div>
    <div className="demo-controls">
      <button disabled={!frame} onClick={() => jump(frame - 1)}>← Back</button>
      <button className="demo-play" onClick={playback}>{last ? '↻ Replay' : playing ? 'Ⅱ Pause' : '▶ Play'}</button>
      <button disabled={last} onClick={() => jump(frame + 1)}>Next →</button>
    </div>
    <div className="demo-dots">
      {steps.map((_, i) => <button key={i} aria-label={'Step ' + (i + 1) + ' of ' + steps.length}
        aria-current={i === frame ? 'step' : undefined} onClick={() => jump(i)} />)}
    </div>
    <footer>
      <button onClick={onClose}>Back to activity</button>
      {last && onWorked && <button className="demo-return" onClick={onWorked}>Continue with help →</button>}
    </footer>
  </dialog>;
}
