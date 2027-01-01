import React, { useEffect, useState } from 'react';
import './ActivityBoard.css';

import { labels } from './activities';
import IdeaShow from './IdeaShow';
import PersonalTutor from './PersonalTutor';
import { FractionDisc, Guide, NumberColumns, Sparkles } from './LessonArt';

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
      miss(task.items[idx].link, 0, idx);
    }}>
      {!task.digits && <b>{wrong.includes(idx) ? '↻' : String.fromCharCode(65 + position)}</b>}
      <span dir="auto">{task.items[idx].text}</span>
    </button>
  ))}</div>;
}

function Arrange({ task, guided, solve, miss, onFocusItem }) {
  const digits = task.kind === 'place';
  const pieces = digits ? task.items[0].text.replaceAll(',', '').split('') : task.items.map(i => i.text);
  const [deck] = useState(() => mixed(pieces.length, true));
  const [chosen, setChosen] = useState(() => guided && pieces.length > 2 ? [0] : []);
  const value = (i, digit) => Number(digit) * 10 ** (pieces.length - 1 - i);
  const full = chosen.length === pieces.length;
  const mismatch = chosen.findIndex((id, i) => pieces[id] !== pieces[i]);
  const focus = mismatch < 0 ? Math.min(chosen.length, pieces.length - 1) : mismatch;
  useEffect(() => { onFocusItem(focus); }, [focus, onFocusItem]);
  const add = i => {
    if (!Number.isInteger(i) || !deck.includes(i) || chosen.includes(i)) return;
    setChosen([...chosen, i]);
  };
  function check() {
    const first = mismatch;
    if (first === -1) return solve();
    setChosen(chosen.slice(0, first));
    miss(digits ? 'Look at the place worth ' + value(first, 1).toLocaleString() + '. Which digit belongs there?'
      : first ? 'I kept the pieces that fit. What comes right after “' + pieces[first - 1] + '”?' : task.hint,
      first, chosen[first]);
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

function Connect({ task, guided, solve, miss, clear, onFocusItem }) {
  const { items, kind } = task;
  const sorting = kind === 'sort';
  const [deck] = useState(() => mixed(items.length));
  const [links] = useState(() => {
    const unique = [...new Set(items.map(i => i.link))];
    return mixed(unique.length).map(i => unique[i]);
  });
  const [count, setCount] = useState(guided && items.length > 2 ? 1 : 0);
  const [over, setOver] = useState('');
  const current = items[deck[count]];
  useEffect(() => { onFocusItem(deck[count]); }, [deck, count, onFocusItem]);
  const completed = deck.slice(0, count).map(i => items[i]);
  function assign(link) {
    if (link !== current.link) return miss(task.hint, deck[count], items.findIndex(i => i.link === link));
    if (count + 1 === items.length) return solve();
    clear();
    setCount(count + 1);
  }
  return <>
    <p>{sorting ? 'Drag the card into a group or tap the group.' : 'Drag the card to its clue or tap the matching clue.'} · {count + 1} of {items.length}</p>
    <div className="lab-focus" dir="auto" aria-live="polite" key={count} draggable
      onDragStart={event => event.dataTransfer.setData('text/plain', current.text)} onDragEnd={() => setOver('')}>
      {current.text}</div>
    <div className="lab-choices lab-targets">{links.map(link => {
      const matches = completed.filter(i => i.link === link);
      return <button key={link} disabled={!sorting && matches.length > 0} onClick={() => assign(link)}
        data-over={link === over} onDragOver={event => { event.preventDefault(); setOver(link); }}
        onDragLeave={() => setOver('')} onDrop={event => {
          event.preventDefault();
          setOver('');
          if (event.dataTransfer.getData('text/plain') === current.text && (sorting || !matches.length)) assign(link);
        }}>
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
      <strong><FractionDisc count={counts[i]} parts={d} colour={i ? '#46946d' : '#9369c5'}/>{n}/{d}</strong>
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
        ? solve() : miss('Compare the ends of the shaded strips. Which reaches farther?', 0, i)}>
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
  value: Choice, round: Choice,
  predict: Choice, evidence: Choice, match: Connect, sort: Connect, order: Arrange,
  place: Arrange, build: Arrange, fractions: FractionLab,
};

// Some older scenes have narration but no structured activity or page citations.
// Let the child recall words from the notes without grading an inferred answer.
export function WordReveal({ text, title, keywords, children }) {
  const [revealed, setRevealed] = useState([]);
  const lines = text?.match(/[^.!?。！？।\n]+[.!?。！？।]*/gu) || [];
  const clues = [];
  const seen = new Set();
  for (const line of lines) {
    if (line.length > 250) continue;
    const words = [...line.matchAll(/[\p{L}\p{M}]+/gu)];
    if (words.length < 3) continue;
    const candidates = words.filter(([word]) => !seen.has(word.toLowerCase()));
    const chosen = candidates.find(([w]) => keywords.has(w.toLowerCase())) ||
      candidates.filter(([w]) => w.length >= 4).sort((a,b) => b[0].length - a[0].length)[0];
    if (!chosen) continue;
    seen.add(chosen[0].toLowerCase());
    clues.push({ line, word: chosen[0], start: chosen.index });
    if (clues.length === 3) break;
  }
  if (!clues.length) return <section className="lab-reading"><h2>{title}</h2>{children}</section>;
  return <section className="lesson-lab" data-kind="evidence"
    data-reduced={localStorage.getItem('dotlink_reduce_motion') === 'true'}>
    <div className="lab-title"><Guide happy={revealed.length === clues.length}/><h1 dir="auto">{title}</h1></div>
    <div className="lab-desk">
      <h2>Can you guess the missing word?</h2>
      <p>Say it first, then tap the star to check.</p>
      <div className="demo-lineup">
        {clues.map(({ line, word, start }, i) => {
          const open = revealed.includes(i);
          return <button key={i} dir="auto" aria-pressed={open}
            onClick={() => setRevealed(open ? revealed.filter(n => n !== i) : [...revealed, i])}>
            <span>{line.slice(0,start)}<strong key={String(open)} className="lab-reveal">
              {open ? word : '⭐ …'}</strong>{line.slice(start + word.length)}</span>
          </button>;
        })}
      </div>
    </div>
    <details className="lab-reading"><summary>Lesson notes</summary>{children}</details>
  </section>;
}

export default function ActivityBoard({ task, mode, result, onComplete, onHelp, title, index, total, onDemo,
  sessionId, recent = [], usedHelp = false }) {
  const [misses, setMisses] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [hint, setHint] = useState(false);
  const [book, setBook] = useState(false);
  const [demo, setDemo] = useState(false);
  const [watched, setWatched] = useState(false);
  const [turn, setTurn] = useState(null);
  const [trail, setTrail] = useState([]);
  const [turnId, setTurnId] = useState(0);
  const [attempt, setAttempt] = useState({ position: 0, selected: null });
  const [focusItem, setFocusItem] = useState(0);
  const [startFrame, setStartFrame] = useState(0);
  const [emoji, label] = labels[task.kind];
  const Activity = activities[task.kind];
  const guided = mode === 'guided';
  const done = Boolean(result);
  function ask(reason, work = attempt, practice = null) {
    if (!done) onHelp();
    setTurnId(n => n + 1);
    setTurn({ scene_index: index, kind: task.kind, reason, ...work,
      misses: Math.min(20, misses + Number(reason === 'mistake')), recent, tried: trail, practice });
  }
  function miss(message, position, selected) {
    setMisses(n => n + 1);
    setFeedback(message || task.hint);
    const work = { position, selected };
    setAttempt(work);
    if (sessionId && misses < 2) {
      ask('mistake', work);
    } else {
      onHelp();
      setTurn(null);
    }
  }
  function explain(open, frame = 0) {
    if (open && !done) { onHelp(); setWatched(true); }
    setStartFrame(frame);
    onDemo?.(open);
    setDemo(open);
  }
  function finish(value) {
    setTurn(null);
    onComplete(value);
  }
  return <section className="lesson-lab" data-kind={task.kind}
    data-reduced={localStorage.getItem('dotlink_reduce_motion') === 'true'}>
    <div className="lab-head">
      <span>{index === 0 ? 'Explore' : index === total - 1 ? 'Final mission' : 'Practice'} · {index + 1} of {total}</span>
      <progress max={total} value={index + Number(done)} aria-label="Lesson steps" />
      <span>{guided ? 'Guided practice' : mode === 'stretch' && task.extension ? 'Extra challenge' : 'Page ' + task.items[0].page}</span>
    </div>
    <div className="lab-title">
      <Guide happy={done}/>
      {title && <h1 dir="auto">{title}</h1>}
      <button className="lab-watch" aria-haspopup="dialog" onClick={() => explain(true)}>
        <span aria-hidden="true">▶</span> Explain this idea
      </button>
    </div>
    {demo && <IdeaShow task={task} title={title} startFrame={startFrame} onClose={() => explain(false)}
      onWorked={done ? undefined : () => { explain(false); finish('shown'); }} />}
    <div className="lab-desk">
      <div className="lab-label"><span aria-hidden="true">{emoji}</span>{label}</div>
      <h2 dir="auto">{task.prompt}</h2>
      {(task.kind === 'value' || task.kind === 'round') &&
        <NumberColumns task={task} showUnit={guided || hint || done || misses > 0}/>}
      {done ? <div className="lab-success" role="status">
        {result !== 'shown' && <Sparkles/>}
        <strong>{result === 'shown' ? 'Worked example' : '✓ You got it!'}</strong>
        <Solution task={task} />
        <p dir="auto">{task.why}</p>
        {result === 'independent' && !guided && task.extension && (!sessionId || mode === 'stretch') && <details open={mode === 'stretch'}>
          <summary>Take it further</summary>
          <p>{task.extension.question}</p>
          <details><summary>Compare your thinking</summary>{task.extension.answer}</details>
        </details>}
      </div> : <>
        {guided && <p className="lab-guidance">💡 {task.hint}</p>}
        <Activity task={task} guided={guided} onFocusItem={setFocusItem} clear={() => {
          setFeedback(''); setTurn(null); setAttempt({ position: 0, selected: null }); setTrail([]);
        }}
          solve={() => finish(misses || hint || book || watched || usedHelp ? 'helped' : 'independent')} miss={miss} />
        {feedback && <p key={misses} role="status" className="lab-guidance">Try again. {feedback}</p>}
        <div className="lab-tools">
          {sessionId && !turn && <button className="lab-tutor-button" onClick={() =>
            ask('ask', attempt.position === focusItem ? attempt : { position: focusItem, selected: null })}>
            <Guide/> Ask my tutor
          </button>}
          {!guided && !hint && <button onClick={() => { setHint(true); onHelp(); }}>💡 Give me a hint</button>}
          <button aria-expanded={book} onClick={() => { setBook(!book); onHelp(); }}>📖 {book ? 'Hide the book' : 'Look in the book'}</button>
          {(misses >= 2 || hint || guided || book) && <button aria-haspopup="dialog" onClick={() => explain(true)}>Show me how</button>}
        </div>
        {hint && !feedback && <p className="lab-guidance" role="status">{task.hint}</p>}
      </>}
      {sessionId && !turn && result === 'independent' && !guided && mode !== 'stretch' && task.extension &&
        <button className="lab-tutor-button" onClick={() => ask('challenge')}><Guide/> Challenge me</button>}
      {turn && <PersonalTutor key={turnId} sessionId={sessionId} task={task} turn={turn}
        onTrail={setTrail}
        onClose={() => setTurn(null)} onWatch={frame => explain(true, frame)}
        onNext={practice => ask(practice === 'missed' ? 'retry' : 'another',
          { position: turn.position, selected: turn.selected }, practice)} />}
      {(book || done) && <details open={book}>
        <summary>From your textbook</summary><BookClue task={task} />
      </details>}
    </div>
  </section>;
}
