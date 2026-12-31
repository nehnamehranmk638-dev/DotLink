import React, { useState } from 'react';
import './ActivityBoard.css';

import { labels } from './activities';

function mixed(count, avoidOriginal = false) {
  const arr = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  if (avoidOriginal && arr.every((v, i) => i === v)) arr.push(arr.shift());
  return arr;
}

function Choice({ task, guided, solve, miss }) {
  const [choices] = useState(() => mixed(guided ? 2 : task.items.length));
  const [wrong, setWrong] = useState([]);
  return <div className="lab-choices">{choices.map((idx, position) => (
    <button key={idx} disabled={wrong.includes(idx)} onClick={() => {
      if (idx === 0) return solve();
      setWrong([...wrong, idx]);
      miss(task.items[idx].link);
    }}>
      <b>{String.fromCharCode(65 + position)}</b> <span dir="auto">{task.items[idx].text}</span>
    </button>
  ))}</div>;
}

function Arrange({ task, guided, solve, miss }) {
  const digits = task.kind === 'place';
  const pieces = digits ? task.items[0].text.replaceAll(',', '').split('') : task.items.map(i => i.text);
  const [deck] = useState(() => mixed(pieces.length, true));
  const [chosen, setChosen] = useState(() => guided && pieces.length > 2 ? [0] : []);
  const value = (i, digit) => Number(digit) * 10 ** (pieces.length - 1 - i);
  const full = chosen.length === pieces.length;
  const add = i => {
    if (!Number.isInteger(i) || !deck.includes(i) || chosen.includes(i)) return;
    setChosen([...chosen, i]);
  };
  function check() {
    const first = chosen.findIndex((id, i) => pieces[id] !== pieces[i]);
    if (first === -1) return solve();
    setChosen(chosen.slice(0, first));
    miss(digits ? 'Look at the place worth ' + value(first, 1).toLocaleString() + '. Which digit belongs there?'
      : first ? 'I kept the pieces that fit. What comes right after “' + pieces[first - 1] + '”?' : task.hint);
  }
  return <>
    {digits && <div className="lab-sum">{pieces.map((d,i) => value(i,d)).filter(Boolean).join(' + ')}</div>}
    <p>Tap or drag the pieces into the tray. Tap a piece in the tray to take it back.</p>
    <div className={'lab-tray' + (digits ? ' lab-digits' : '')} aria-label="Your answer" role="group"
      onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault();
        const id = e.dataTransfer.getData('text/plain');
        if (/^\d+$/.test(id)) add(Number(id));
      }}>
      {chosen.map((id, i) => <button key={id} onClick={() => setChosen(chosen.filter(x => x !== id))}>
        {digits && <small>×{value(i, 1).toLocaleString()}</small>}{pieces[id]}
      </button>)}
      {!full && <span>{chosen.length ? '＋' : 'Start here'}</span>}
    </div>
    {digits && <p aria-live="polite">Value so far <strong>{chosen.reduce((n,id,i) => n + value(i,pieces[id]), 0).toLocaleString()}</strong></p>}
    <div className="lab-bank">{deck.filter(i => !chosen.includes(i)).map(i => (
      <button key={i} draggable onDragStart={e => e.dataTransfer.setData('text/plain', String(i))}
        onClick={() => add(i)}>{pieces[i]}</button>
    ))}</div>
    <button className="lab-check" disabled={!full} onClick={check}>Check my answer</button>
  </>;
}

function Connect({ task, guided, solve, miss, clear }) {
  const { items, kind } = task;
  const sorting = kind === 'sort';
  const [deck] = useState(() => mixed(items.length));
  const [links] = useState(() => {
    const unique = [...new Set(items.map(i => i.link))];
    return mixed(unique.length).map(i => unique[i]);
  });
  const [count, setCount] = useState(guided && items.length > 2 ? 1 : 0);
  const current = items[deck[count]];
  const completed = deck.slice(0, count).map(i => items[i]);
  function assign(link) {
    if (link !== current.link) return miss(task.hint);
    if (count + 1 === items.length) return solve();
    clear();
    setCount(count + 1);
  }
  return <>
    <p>{sorting ? 'Choose a group for this card.' : 'Choose the matching clue.'} · {count + 1} of {items.length}</p>
    <div className="lab-focus" dir="auto" aria-live="polite">{current.text}</div>
    <div className="lab-choices">{links.map(link => {
      const matches = completed.filter(i => i.link === link);
      return <button key={link} disabled={!sorting && matches.length > 0} onClick={() => assign(link)}>
        <span dir="auto">{link}{matches.map(i => <small key={i.text}>✓ {i.text}</small>)}</span>
      </button>;
    })}</div>
  </>;
}

function FractionLab({ task, guided, solve, miss }) {
  const targets = task.items.map(i => i.text.split('/').map(Number));
  const [counts, setCounts] = useState(guided ? [targets[0][0], 0] : [0, 0]);
  const built = counts.every((n,i) => targets[i][0] === n);
  return <>
    <p>Shade each strip to build the fraction on its left. Tap a piece to move the edge.</p>
    {targets.map(([n,d], i) => <div className="lab-fraction" key={i}>
      <strong>{n}/{d}</strong>
      <div role="group" aria-label={'Build ' + n + '/' + d}>
        {Array.from({ length: d }, (_, j) => <button key={j} aria-label={'Shade ' + (j + 1) + ' of ' + d}
          aria-pressed={j < counts[i]} onClick={() => {
            const next = [...counts];
            next[i] = counts[i] === j + 1 ? 0 : j + 1;
            setCounts(next);
          }} />)}
      </div>
      <span aria-live="polite">{counts[i]}/{d}{counts[i] === n ? ' ✓' : ''}</span>
    </div>)}
    {built ? <div className="lab-bank">{targets.map(([n,d], i) => (
      <button key={i} onClick={() => n * targets[1-i][1] > targets[1-i][0] * d
        ? solve() : miss('Compare the ends of the shaded strips. Which reaches farther?')}>
        {n}/{d} is larger
      </button>))}</div> : <p>Match both labels to unlock the comparison.</p>}
  </>;
}

function Solution({ task }) {
  const { items, kind } = task;
  if (kind === 'fractions') return <div className="lab-solution">{items.map(i => {
    const [n,d] = i.text.split('/').map(Number);
    return <div className="lab-fraction" key={i.text}><strong>{i.text}</strong>
      <progress max={d} value={n} aria-label={i.text} /></div>;
  })}</div>;
  if (['match','sort'].includes(kind)) return <ul className="lab-solution">{items.map(item =>
    <li key={item.text}><strong>{item.text}</strong> → {item.link}</li>)}</ul>;
  if (kind === 'order') return <ol className="lab-solution">{items.map(item =>
    <li key={item.text}>{item.text}</li>)}</ol>;
  if (kind === 'build') return null;
  return <p className="lab-solution"><strong>{items[0].text}</strong></p>;
}

function BookClue({ task }) {
  const quotes = [...new Map(task.items.map(i => [i.quote, i])).values()];
  return <div className="lab-source">{quotes.map(i => <blockquote key={i.quote}>
    <small>Page {i.page}</small><span dir="auto">{i.quote}</span>
  </blockquote>)}</div>;
}

const activities = {
  predict: Choice, evidence: Choice, match: Connect, sort: Connect, order: Arrange,
  place: Arrange, build: Arrange, fractions: FractionLab,
};

export default function ActivityBoard({ task, mode, result, onComplete, onHelp, title, index, total }) {
  const [misses, setMisses] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [hint, setHint] = useState(false);
  const [book, setBook] = useState(false);
  const [worked, setWorked] = useState(false);
  const [emoji, label] = labels[task.kind];
  const Activity = activities[task.kind];
  const guided = mode === 'guided';
  function miss(message) {
    setMisses(n => n + 1);
    setFeedback(message || task.hint);
    onHelp();
  }
  const done = Boolean(result);
  return <section className="lesson-lab" data-kind={task.kind}>
    <div className="lab-head">
      <span>{index === 0 ? 'Explore' : index === total - 1 ? 'Final mission' : 'Practice'} · {index + 1} of {total}</span>
      <progress max={total} value={index + Number(done)} aria-label="Lesson steps" />
      <span>{guided ? 'Guided practice' : mode === 'stretch' && task.extension ? 'Extra challenge' : 'Page ' + task.items[0].page}</span>
    </div>
    {title && <h1 dir="auto">{title}</h1>}
    <div className="lab-desk">
      <div className="lab-label"><span aria-hidden="true">{emoji}</span>{label}</div>
      <h2 dir="auto">{task.prompt}</h2>
      {done ? <div className="lab-success" role="status">
        <strong>{result === 'shown' ? 'Worked example' : '✓ You got it!'}</strong>
        <Solution task={task} />
        <p dir="auto">{task.why}</p>
        {result === 'independent' && !guided && task.extension && <details open={mode === 'stretch'}>
          <summary>Take it further</summary>
          <p>{task.extension.question}</p>
          <details><summary>Compare your thinking</summary>{task.extension.answer}</details>
        </details>}
      </div> : <>
        {guided && <p className="lab-guidance">💡 {task.hint}</p>}
        <Activity task={task} guided={guided} clear={() => setFeedback('')}
          solve={() => onComplete(misses || hint || book || worked ? 'helped' : 'independent')} miss={miss} />
        {feedback && <p role="status" className="lab-guidance">Try again. {feedback}</p>}
        <div className="lab-tools">
          {!guided && !hint && <button onClick={() => { setHint(true); onHelp(); }}>💡 Give me a hint</button>}
          <button aria-expanded={book} onClick={() => { setBook(!book); onHelp(); }}>📖 {book ? 'Hide the book' : 'Look in the book'}</button>
          {(misses >= 2 || hint || guided || book) && <button onClick={() => {
            setWorked(true); onHelp();
          }}>Show me how</button>}
        </div>
        {hint && !feedback && <p className="lab-guidance" role="status">{task.hint}</p>}
        {worked && <div className="lab-success"><Solution task={task} /><p>{task.why}</p>
          <button className="lab-check" onClick={() => onComplete('shown')}>Continue with help</button>
        </div>}
      </>}
      {(book || done) && <details open={book}>
        <summary>From your textbook</summary><BookClue task={task} />
      </details>}
    </div>
  </section>;
}
