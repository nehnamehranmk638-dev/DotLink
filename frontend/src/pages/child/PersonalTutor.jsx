import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { Guide } from './LessonArt';
import './PersonalTutor.css';

const titles = {
  practice: 'Try a smaller step', strategy: 'A little nudge', clue: 'Book detective',
  picture: 'Watch with me', challenge: 'Ready for a challenge?',
};

function BookLine({ reply }) {
  const { quote, focus, page } = reply;
  const start = focus ? quote.indexOf(focus) : -1;
  return <blockquote>
    <small>Page {page}</small>
    <div dir="auto">{start < 0 ? quote : <>{quote.slice(0, start)}<mark>{focus}</mark>{quote.slice(start + focus.length)}</>}</div>
  </blockquote>;
}

// One mounted card per turn. Cancelling a turn never resets the activity beneath it.
export default function PersonalTutor({ sessionId, turn, task, onTrail, onNext, onClose, onWatch }) {
  const [reply, setReply] = useState(null);
  const [pick, setPick] = useState(null);
  const panel = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    function fallback() {
      setReply(turn.tried.includes('strategy') ?
        { move: 'picture', message: 'Let’s watch this step together.', frame: 0 } :
        { move: 'strategy', message: task.hint });
    }
    const timer = setTimeout(() => { controller.abort(); fallback(); }, 11000);
    // Skip the first effect in a StrictMode remount before it can spend a model request.
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) return api.getTutorMove(sessionId, turn, controller.signal);
    }).then(data => {
      if (controller.signal.aborted) return;
      if (data?.message && Object.hasOwn(titles, data.move)) setReply(data);
      else fallback();
    }).catch(() => {
      if (!controller.signal.aborted) fallback();
    }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId, task, turn]);
  useEffect(() => {
    if (turn.reason === 'mistake') panel.current?.firstElementChild?.scrollIntoView?.({ block: 'nearest' });
  }, [turn]);
  useEffect(() => {
    if (reply) onTrail([...turn.tried, reply.move].slice(-5));
    if (turn.reason !== 'mistake') panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [turn, reply, onTrail]);

  const checked = pick !== null;
  const right = checked && pick === reply?.correct;
  return <aside className="personal-tutor" aria-label="My tutor" ref={panel}>
    <div className="tutor-head">
      <Guide happy={right}/>
      <div aria-live="polite">
        <small>My tutor</small>
        <h3>{reply ? titles[reply.move] : 'Finding a way to help…'}</h3>
      </div>
      <button aria-label="Close tutor" onClick={onClose}>✕</button>
    </div>
    {reply && <div className="tutor-body">
      {reply.move !== 'practice' && <p dir="auto">{reply.message}</p>}
      {reply.move === 'clue' && <BookLine reply={reply}/>}
      {reply.move === 'practice' && <>
        <strong dir="auto">{reply.question}</strong>
        <div className="tutor-options">
          {reply.choices.map((choice, i) => <button key={i} disabled={checked}
            data-correct={checked && i === reply.correct} aria-pressed={pick === i}
            onClick={() => setPick(i)} dir="auto">{checked && i === reply.correct && '✓ '}{choice}</button>)}
        </div>
        {checked && <div className="tutor-result" role="status">
          <b>{right ? 'You got that step!' : 'Here’s the clue.'}</b> <span dir="auto">{reply.feedback}</span>
        </div>}
      </>}
      {reply.move === 'challenge' && <details><summary>Check your thinking</summary><p dir="auto">{reply.reveal}</p></details>}
      <div className="tutor-actions">
        {reply.move === 'picture' && <button onClick={() => onWatch(reply.frame)}>▶ Watch this step</button>}
        {reply.move !== 'challenge' && <button onClick={() => onNext(checked ? (right ? 'correct' : 'missed') : null)}>
          {checked && !right ? 'Help me with that' : 'Try another way'}
        </button>}
        <button onClick={onClose}>{turn.reason === 'challenge' ? 'Done' : 'Back to my turn'}</button>
      </div>
    </div>}
  </aside>;
}
