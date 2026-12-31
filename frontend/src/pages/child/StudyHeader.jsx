import React from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api';
import './StudySpace.css';

function displayName(name) {
  return name?.replace(/(?:['’]s){1,2} Learner$/i, '') || 'Learner';
}

export default function StudyHeader({ child = api.getActiveChild(), learners = [], onSelect, busy }) {
  const navigate = useNavigate();
  return (
    <header className="study-header">
      <button type="button" onClick={() => navigate('/dashboard')}>← Parent Dashboard</button>
      {learners.length > 1 && onSelect ? (
        <select aria-label="Child’s name" value={child?.id || ''} disabled={busy}
          onChange={event => onSelect(learners.find(kid => kid.id === event.target.value))}>
          {learners.map(kid => <option key={kid.id} value={kid.id}>{displayName(kid.name)}</option>)}
        </select>
      ) : <span>{displayName(child?.name)}</span>}
      <button type="button" onClick={() => { api.logout(); navigate('/login', { replace: true }); }}>Logout</button>
    </header>
  );
}
