import React from 'react';

const columnNames = ['ones', 'tens', 'hundreds', 'thousands', 'ten-thousands',
  'hundred-thousands', 'millions', 'ten-millions', 'hundred-millions'];

export function NumberColumns({ task, focus = task.power, showUnit }) {
  const { digits } = task;
  const active = digits.length - 1 - focus;
  const unit = (10 ** focus).toLocaleString('en-US');
  return <div className="lab-columns" dir="ltr">
    <div aria-hidden="true">{[...digits].map((digit, index) =>
      <span key={index} data-active={index === active}>{digit}</span>)}</div>
    {showUnit && <strong>The {digits[active]} is in the {columnNames[focus]} column (× {unit}).</strong>}
  </div>;
}

// The guide and manipulatives are drawn directly so they stay sharp at any size.
export function Guide({ happy = false }) {
  return <svg className="lesson-guide" viewBox="0 0 100 100" aria-hidden="true">
    <path fill="#ffc454" stroke="#77435a" strokeWidth="3" strokeLinejoin="round"
      d="M44 14 Q50 3 56 14 L68 33 89 38 Q98 41 91 49 L76 65 77 86 Q77 94 68 91 L50 81 31 91 Q22 95 23 84 L25 65 9 49 Q2 40 12 37 L33 33Z" />
    <path fill="#ffe581" d="M45 14Q50 7 55 14L67 34 88 39Q94 41 88 47L72 61 73 81Q73 87 67 83L50 74 31 83Q26 86 27 78L29 62 11 46Q6 40 15 38L34 34Z" />
    <g fill="#ff9b87"><ellipse cx="29" cy="57" rx="7" ry="4"/><ellipse cx="71" cy="57" rx="7" ry="4"/></g>
    <g fill="#432c55">
      {happy ? <path d="M30 51q5-10 10 0m20 0q5-10 10 0" stroke="#432c55" strokeWidth="4" strokeLinecap="round" fill="none"/> :
        <><ellipse cx="36" cy="49" rx="3.7" ry="5.4"/><ellipse cx="64" cy="49" rx="3.7" ry="5.4"/></>}
      <path d="M43 56Q50 58 57 56Q56 66 50 66Q44 66 43 56Z"/>
    </g>
    <path fill="#ff8e92" d="M46 63q4-4 8 0q-4 4-8 0"/>
    <path fill="#9371d2" stroke="#49335f" strokeWidth="3" d="M33 28V15H67V28Q50 23 33 28M19 14 50 5 81 14 50 22Z"/>
    <path d="M76 16v13" stroke="#49335f" strokeWidth="3" strokeLinecap="round"/><circle cx="76" cy="30" r="4" fill="#ff9668"/>
    <path fill="#fff" d="M17 58l2 6 6 2-6 2-2 6-2-6-6-2 6-2zm63-20 2 4 4 2-4 2-2 4-2-4-4-2 4-2z"/>
  </svg>;
}

export function FractionDisc({ count, parts, colour, animate = false }) {
  const angle = Math.PI * 2 / parts;
  const point = (i, r) => [55 + Math.sin(angle * i) * r, 55 - Math.cos(angle * i) * r];
  return <svg viewBox="0 0 110 110" className="fraction-disc" aria-hidden="true">
    <circle cx="55" cy="57" r="51" fill="#4a315d20"/>
    <circle cx="55" cy="54" r="51" fill="white"/>
    {Array.from({ length: parts }, (_, i) => (
      <path key={i} className={animate && i < count ? 'disc-in' : ''}
        d={`M55 55L${point(i,46)} A46 46 0 0 1 ${point(i+1,46)}Z`}
        style={{ animationDelay: (i * 0.075) + 's' }} fill={i < count ? colour : '#ede8f8'}
        stroke="white" strokeWidth="2" strokeLinejoin="round" />
    ))}
    <circle cx="55" cy="55" r="46.5" fill="none" stroke="#48325a" strokeWidth="1.5"/>
    <circle cx="55" cy="55" r="3.5" fill="white"/>
  </svg>;
}

export function Sparkles() {
  return <span aria-hidden="true" className="lesson-sparkles">
    {Array.from({ length: 12 }, (_, i) =>
      <i key={i} style={{ '--rotate': (i*30) + 'deg', '--delay': (i%3)*0.09 + 's' }}>✦</i>)}
  </span>;
}
