import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import ActivityBoard, { WordReveal } from './ActivityBoard';
import { playable } from './activities';
import { sound } from '../../utils/soundEffects';
import { useRemediationFlow } from '../../remediation';
import StudentInactivity from '../../components/StudentInactivity';

function loadJourney(id) {
  try {
    const saved = JSON.parse(sessionStorage.getItem('lesson-steps:' + id));
    if (saved && typeof saved === 'object') return saved;
  } catch { /* Optional, tab-local progress. */ }
  return {};
}

export default function AnimatedLessonPlayer() {
  const { sessionId } = useParams();
  return <Lesson key={sessionId} sessionId={sessionId} />;
}

function Lesson({ sessionId }) {
  const navigate = useNavigate();
  const [steps, setSteps] = useState(() => loadJourney(sessionId));
  useEffect(() => {
    try { sessionStorage.setItem('lesson-steps:' + sessionId, JSON.stringify(steps)); }
    catch { /* Server scene progress still works with storage disabled. */ }
  }, [steps, sessionId]);

  // Session & Bundle State
  const [session, setSession] = useState(null);
  const [sessionError, setSessionError] = useState('');
  const [scenes, setScenes] = useState([]);
  const [currentSceneIdx, setCurrentSceneIdx] = useState(0);
  const activityPanel = useRef(null);
  useEffect(() => {
    const panel = activityPanel.current;
    if (panel && panel.getBoundingClientRect().top < 0) {
      panel.scrollIntoView?.({ block: 'start' });
    }
  }, [currentSceneIdx]);
  const [highlightedWords, setHighlightedWords] = useState([]);
  const [revisionBullets, setRevisionBullets] = useState([]);
  const [unlockedBullets, setUnlockedBullets] = useState([]);
  const [inVideoQuestions, setInVideoQuestions] = useState([]);
  const [activeQuestion, setActiveQuestion] = useState(null);

  // Resume Modal State (Acceptance Check: Shows unlocked bullets FIRST on resume)
  const [showResumeModal, setShowResumeModal] = useState(false);

  // Audio / SpeechSynthesis State & Word-by-Word Karaoke Tracking
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(() => Boolean(window.speechSynthesis && window.SpeechSynthesisUtterance));
  const [voicePaused, setVoicePaused] = useState(false);
  const [speechRate, setSpeechRate] = useState(0.95);
  const [currentSpokenWordIdx, setCurrentSpokenWordIdx] = useState(-1);
  const [isMuted, setIsMuted] = useState(sound.muted);
  const fallbackIntervalRef = useRef(null);

  // Live Revision Sheet Drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [justUnlockedIndex, setJustUnlockedIndex] = useState(null);

  // Question Button Lock Countdown (3s lock)
  const [buttonLocked, setButtonLocked] = useState(false);
  const [lockCountdown, setLockCountdown] = useState(0);
  const [selectedAnswer, setSelectedAnswer] = useState(null);
  const [attemptNumber, setAttemptNumber] = useState(1);
  const [hintText, setHintText] = useState(null);
  const [explanationText, setExplanationText] = useState(null);
  const [evaluationFeedback, setEvaluationFeedback] = useState(null);

  const [idlePaused, setIdlePaused] = useState(false);
  const [watching, setWatching] = useState(false);
  const [answerPending, setAnswerPending] = useState(false);
  const [answerError, setAnswerError] = useState('');
  const completedQuestions = useRef(new Set());
  const practiceResponse = useRef(null);
  const busy = useRef(false);
  const responseClock = useRef(0);
  const feedbackTimer = useRef(null);
  const flow = useRemediationFlow({ reduceMotion: localStorage.getItem('dotlink_reduce_motion') === 'true', soundEnabled: !isMuted });
  const paused = flow.isRemediating || idlePaused || showResumeModal;
  useEffect(() => {
    if (paused || lockCountdown <= 0) return;
    const timer = setTimeout(() => {
      setLockCountdown(value => Math.max(0, value - 1));
      if (lockCountdown <= 1) { setButtonLocked(false); responseClock.current = 0; }
    }, 1000);
    return () => clearTimeout(timer);
  }, [paused, lockCountdown]);
  useEffect(() => {
    if (paused || !activeQuestion || answerPending || explanationText) return;
    const timer = setInterval(() => { if (!buttonLocked) responseClock.current += .1; }, 100);
    return () => clearInterval(timer);
  }, [paused, activeQuestion, answerPending, buttonLocked, explanationText]);
  useEffect(() => {
    if (paused || !session) return;
    const timer = setInterval(() => api.postHeartbeat(sessionId).catch(() => {}), 10000);
    return () => clearInterval(timer);
  }, [paused, session, sessionId]);
  useEffect(() => () => { clearTimeout(feedbackTimer.current); }, []);

  const [sessionAttempt, setSessionAttempt] = useState(0);

  // Speak Narration using Web SpeechSynthesis API with karaoke word-by-word tracking
  const speakScene = (text, rateOverride = null) => {
    if (fallbackIntervalRef.current) {
      clearInterval(fallbackIntervalRef.current);
      fallbackIntervalRef.current = null;
    }

    if (!text || !window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setSpeechSupported(false);
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const activeRate = rateOverride || speechRate;
    utterance.rate = activeRate;
    utterance.pitch = 1.08; // Cheerful, warm kid-friendly pitch

    const words = text.split(/\s+/).filter(Boolean);

    utterance.onstart = () => {
      setIsSpeaking(true);
      setCurrentSpokenWordIdx(0);

      // Fallback interval in case browser omits onboundary events
      let currentIdx = 0;
      const intervalMs = Math.max(160, Math.round(290 / activeRate));
      fallbackIntervalRef.current = setInterval(() => {
        if (window.speechSynthesis.paused) return;
        currentIdx++;
        if (currentIdx < words.length) {
          setCurrentSpokenWordIdx(currentIdx);
        } else {
          clearInterval(fallbackIntervalRef.current);
          fallbackIntervalRef.current = null;
        }
      }, intervalMs);
    };

    utterance.onboundary = (e) => {
      if (e.name === 'word' || e.charIndex !== undefined) {
        let charCount = 0;
        for (let i = 0; i < words.length; i++) {
          charCount += words[i].length + 1;
          if (charCount > e.charIndex) {
            setCurrentSpokenWordIdx(i);
            break;
          }
        }
      }
    };

    utterance.onend = () => {
      setVoicePaused(false);
      setIsSpeaking(false);
      setCurrentSpokenWordIdx(-1);
      if (fallbackIntervalRef.current) {
        clearInterval(fallbackIntervalRef.current);
        fallbackIntervalRef.current = null;
      }
    };

    utterance.onerror = () => {
      setVoicePaused(false);
      setIsSpeaking(false);
      setCurrentSpokenWordIdx(-1);
      if (fallbackIntervalRef.current) {
        clearInterval(fallbackIntervalRef.current);
        fallbackIntervalRef.current = null;
      }
    };

    window.speechSynthesis.speak(utterance);
  };

  useEffect(() => {
    let cancelled = false;
    api.getSessionDetails(sessionId).then(data => {
      if (cancelled) return;
      if (!data.scenes?.length) throw new Error('This lesson has no scenes yet. Ask a parent to check Pick What to Learn.');
      setSession(data);
      setScenes(data.scenes);
      setRevisionBullets(data.revision_bullets || []);
      setUnlockedBullets(data.unlocked_bullets || []);
      setHighlightedWords(data.highlighted_words || []);
      const distinct = new Set();
      setInVideoQuestions((data.in_video_questions || []).filter(q => {
        const text = q.question_text?.trim().toLowerCase();
        if (!text || distinct.has(text) || !Array.isArray(q.options) || q.options.length < 2) return false;
        distinct.add(text);
        return true;
      }));
      const resume = Boolean(data.is_resume && (data.unlocked_bullets?.length || data.last_scene_index > 0));
      setShowResumeModal(resume);
      setCurrentSceneIdx(resume ? Math.min(data.last_scene_index || 0, data.scenes.length - 1) : 0);
    }).catch(err => {
      if (!cancelled) setSessionError(err.message || 'Could not load this lesson. Please try again.');
    });
    return () => {
      cancelled = true;
      clearInterval(fallbackIntervalRef.current);
      window.speechSynthesis?.cancel();
    };
  }, [sessionId, sessionAttempt]);

  const handleStopSpeaking = () => {
    setVoicePaused(false);
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    if (fallbackIntervalRef.current) {
      clearInterval(fallbackIntervalRef.current);
      fallbackIntervalRef.current = null;
    }
    setIsSpeaking(false);
    setCurrentSpokenWordIdx(-1);
  };

  const handleReplayNarration = () => {
    sound.playPop();
    if (voicePaused) {
      window.speechSynthesis.resume();
      setVoicePaused(false);
    } else speakScene(spokenText);
  };

  const handleRateChange = (newRate) => {
    setSpeechRate(newRate);
    sound.playPop();
    if (isSpeaking) {
      setVoicePaused(false);
      speakScene(spokenText, newRate);
    }
  };

  // Check 1: Click Highlighted Word
  const handleWordClick = async (wordObj) => {
    sound.playPop();
    try {
      const res = await api.adaptiveInteract({
        session_id: sessionId,
        interaction_type: 'highlight_click',
        word: wordObj.word,
        scene_num: currentSceneIdx + 1
      });

      if (res.unlocked_bullet) {
        setUnlockedBullets((prev) => [...prev, res.unlocked_bullet]);
        setJustUnlockedIndex(unlockedBullets.length);
        setDrawerOpen(true);
        // Play triumphant fanfare upon unlocking revision bullet
        sound.playSuccess();
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Check 2: Mid-Lesson Questions with Anti-Rushing Lock
  const triggerQuestionModal = (q) => {
    handleStopSpeaking();
    setActiveQuestion(q);
    setSelectedAnswer(null);
    setAttemptNumber(1);
    setHintText(null);
    setExplanationText(null);
    setEvaluationFeedback(null);

    setButtonLocked(true); setLockCountdown(3); responseClock.current = 0;
  };

  const finishQuestion = () => {
    if (activeQuestion) completedQuestions.current.add(activeQuestion.id);
    setActiveQuestion(null); setExplanationText(null); setEvaluationFeedback(null);
    goToNextScene();
  };
  const handleAnswerSubmit = async ans => {
    if (buttonLocked || paused || busy.current || !activeQuestion || explanationText || evaluationFeedback === 'correct') return;
    setSelectedAnswer(ans);
    if (practiceResponse.current) {
      setExplanationText(practiceResponse.current.explanation_text || activeQuestion.explanation_text);
      practiceResponse.current = null; setEvaluationFeedback('explained'); return;
    }
    busy.current = true; setAnswerPending(true); setAnswerError('');
    try {
      const res = await api.adaptiveInteract({ session_id: sessionId, interaction_type: 'answer_submit',
        question_id: activeQuestion.id, selected_answer: ans, attempt_number: attemptNumber,
        time_taken: Math.min(300, Math.max(.1, responseClock.current)) });
      if (!res.is_correct || res.lesson_variant === 'simplified') record({ needsHelp: true });
      if (flow.triggerRemediation(res, () => {
        practiceResponse.current = res; setSelectedAnswer(null); setHintText(null); setEvaluationFeedback('practice'); responseClock.current = 0;
      }, { sessionId, quizSet: 'quiz_a', questionId: activeQuestion.id })) { setEvaluationFeedback('remediation'); return; }
      if (res.is_correct) {
        setEvaluationFeedback('correct'); sound.playSuccess();
        if (res.unlocked_bullet) setUnlockedBullets(prev => [...prev, res.unlocked_bullet]);
        feedbackTimer.current = setTimeout(finishQuestion, 1500);
      } else if (res.can_retry) {
        setHintText(res.hint_text); setAttemptNumber(2); setEvaluationFeedback('hint');
        setButtonLocked(true); setLockCountdown(2); responseClock.current = 0;

      } else { setExplanationText(res.explanation_text); setEvaluationFeedback('explained'); }
    } catch (error) { setAnswerError(error.message); }
    finally { busy.current = false; setAnswerPending(false); }
  };

  const goToNextScene = async () => {
    handleStopSpeaking();
    sound.playChime();
    const questionForScene = inVideoQuestions.find(q =>
      q.scene_num === (currentScene.scene_num || currentSceneIdx + 1) && !completedQuestions.current.has(q.id));
    if (questionForScene) { triggerQuestionModal(questionForScene); return; }
    const nextIdx = currentSceneIdx + 1;
    if (nextIdx < scenes.length) {
      setCurrentSceneIdx(nextIdx);
      // Save position to server
      await api.updateSessionScene(sessionId, nextIdx).catch(() => {});
    } else {
      // Lesson finished -> Launch Quiz Set A
      sound.playSuccess();
      navigate(`/play/quiz/${sessionId}`);
    }
  };

  const handlePauseAndExit = async () => {
    handleStopSpeaking();
    sound.playPop();
    await api.pauseSession(sessionId, currentSceneIdx).catch(() => {});
    navigate('/play');
  };

  const currentScene = scenes[currentSceneIdx];
  const task = playable(currentScene?.activity) ? currentScene.activity : null;
  const step = steps[currentSceneIdx] || {};
  const previous = steps[currentSceneIdx - 1];
  const guided = previous?.needsHelp || ['shown', 'helped'].includes(previous?.result);
  const mode = guided ? 'guided' : previous?.result === 'independent' ? 'stretch' : 'standard';
  const variant = guided ? 'simplified' : mode === 'stretch' ? 'short' : 'standard';
  const explanation = currentScene?.narration_variants?.[variant] || currentScene?.narration_text;
  const spokenText = task ? step.result ? task.why : task.prompt : explanation;
  function record(change) {
    setSteps(old => ({ ...old, [currentSceneIdx]: { ...old[currentSceneIdx], ...change } }));
  }

  // Tokenized Karaoke & Clickable Word Replacement
  const renderInteractiveNarration = (text) => {
    if (!text) return null;
    const words = text.split(/\s+/).filter(Boolean);

    // Build map for highlighted concept keywords
    const highlightLookup = new Map();
    (highlightedWords || []).forEach((hw) => {
      if (hw?.word) highlightLookup.set(hw.word.toLowerCase(), hw);
    });

    return words.map((w, idx) => {
      // Clean word for concept lookup
      const cleanWord = w.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '').toLowerCase();
      const hw = highlightLookup.get(cleanWord);
      const isCurrentlySpoken = isSpeaking && idx === currentSpokenWordIdx;

      if (hw) {
        return (
          <span
            key={`word-${idx}`}
            className="pulsing-word"
            style={{
              margin: '0 4px',
              border: isCurrentlySpoken ? '2px solid #fef08a' : undefined,
              boxShadow: isCurrentlySpoken ? '0 0 18px #905500' : undefined,
              transform: isCurrentlySpoken ? 'scale(1.15)' : undefined
            }}
            title={`Key Concept: ${hw.key_point}. Click to add to your Revision Sheet!`}
            onClick={(e) => {
              e.stopPropagation();
              handleWordClick(hw);
            }}
          >
            ✨ {w}{' '}
          </span>
        );
      }

      if (isCurrentlySpoken) {
        return (
          <span key={`word-${idx}`} className="karaoke-current-word">
            {w}{' '}
          </span>
        );
      }

      return <span key={`word-${idx}`}>{w} </span>;
    });
  };

  return (
    <div style={{ maxWidth: '920px', margin: '0 auto', position: 'relative' }}>
      {flow.remediationPopup}
      <StudentInactivity paused={flow.isRemediating || showResumeModal || watching || !session}
        onPause={() => { setIdlePaused(true); handleStopSpeaking(); }}
        onResume={() => { setIdlePaused(false); api.postIdle(sessionId, { responded: true }).catch(() => {}); }}
        onAutoPause={() => { api.postIdle(sessionId, { responded: false }).catch(() => {}); handlePauseAndExit(); }} />
      <div inert={flow.isRemediating || idlePaused ? true : undefined}>
      {/* Top Session Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap',  alignItems: 'center', gap: '12px' }}>
          <button className="btn btn-secondary" onClick={handlePauseAndExit}>
            ⏸ Pause & Save Lesson
          </button>
          <button
            className="btn btn-secondary"
            style={{ padding: '8px 14px', fontSize: '0.9rem' }}
            onClick={() => {
              const muted = sound.toggleMute();
              setIsMuted(muted);
            }}
            title={isMuted ? 'Sound FX Muted - Tap to Unmute' : 'Sound FX Active - Tap to Mute'}
          >
            {isMuted ? '🔇 Sound Muted' : '🔊 Sound FX On'}
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap',  alignItems: 'center', gap: '14px' }}>
          <span style={{ fontSize: '0.95rem', color: 'var(--text-muted)', fontWeight: 600 }}>
            {session?.subject_tag}
          </span>
          <button
            className="btn btn-primary"
            style={{ padding: '8px 18px', position: 'relative' }}
            onClick={() => {
              sound.playPop();
              setDrawerOpen(true);
            }}
          >
            📋 Revision Sheet ({unlockedBullets.length}/{revisionBullets.length})
            {justUnlockedIndex !== null && (
              <span style={{ position: 'absolute', top: '-6px', right: '-6px', width: '14px', height: '14px', borderRadius: '50%', background: '#ec4899', border: '2px solid white', animation: 'ping 1.2s infinite' }} />
            )}
          </button>
        </div>
      </div>

      {/* Main Animated Scene Card */}
      {sessionError ? (
        <div role="alert" className="glass-panel" style={{ padding: '32px' }}>
          <p>{sessionError}</p>
          <button className="btn btn-primary" onClick={() => {
            setSessionError('');
            setSessionAttempt(n => n + 1);
          }}>Try opening lesson again</button>
        </div>
      ) : currentScene ? (
        <div className="glass-panel-elevated" ref={activityPanel} style={{ padding: 'clamp(12px, 3vw, 26px)' }}>
          {task ? <>
            <ActivityBoard key={currentSceneIdx} task={task} mode={mode}
              title={session.topic_name || currentScene.title} index={currentSceneIdx} total={scenes.length}
              result={step.result} sessionId={sessionId} usedHelp={step.needsHelp}
              recent={[3, 2, 1].map(offset => steps[currentSceneIdx - offset]?.result).filter(Boolean)}
              onDemo={open => { if (open) handleStopSpeaking(); setWatching(open); }}
              onHelp={() => record({ needsHelp: true })}
              onComplete={result => {
                handleStopSpeaking();
                record({ result });
                sound.playSuccess();
              }} />
            {explanation && <details className="lab-reading" key={'reading-' + currentSceneIdx}
              onToggle={event => { if (event.currentTarget.open && !step.result) record({ needsHelp: true }); }}>
              <summary>Lesson notes</summary>
              <p dir="auto">{renderInteractiveNarration(explanation)}</p>
            </details>}
          </> :
            <WordReveal key={currentSceneIdx} text={explanation} title={currentScene.title || session.topic_name}
              keywords={new Set(highlightedWords.map(hw => hw?.word?.toLowerCase()))}>
              <p dir="auto">{renderInteractiveNarration(explanation)}</p>
            </WordReveal>}
          <div className="lab-foot">
            <button className="btn btn-secondary" disabled={currentSceneIdx === 0}
              onClick={() => { handleStopSpeaking(); setCurrentSceneIdx(currentSceneIdx - 1); }}>
              ← Back
            </button>
            <div className="lab-voice">
              {speechSupported && <select aria-label="Voice speed" value={speechRate}
                onChange={e => handleRateChange(Number(e.target.value))}>
                <option value="0.8">0.8×</option><option value="0.95">1×</option><option value="1.2">1.2×</option>
              </select>}
              {isSpeaking && !voicePaused
                ? <button className="btn btn-secondary" onClick={() => {
                  window.speechSynthesis.pause(); setVoicePaused(true);
                }}>Pause voice</button>
                : <button className="btn btn-secondary" onClick={handleReplayNarration} disabled={!speechSupported}>
                  {!speechSupported ? 'Voice unavailable' : voicePaused ? 'Resume voice' : '🔊 Listen'}
                </button>}
              {isSpeaking && <button className="btn btn-secondary" onClick={handleStopSpeaking}>Stop</button>}
            </div>
            <button className="btn btn-primary" disabled={Boolean(task && !step.result)} onClick={goToNextScene}>
              {currentSceneIdx + 1 === scenes.length ? 'Finish Lesson & Take Quiz →' : 'Continue →'}
            </button>
          </div>
        </div>
      ) : (
        <div className="glass-panel" style={{ padding: '40px', textAlign: 'center' }}>
          <p role="status">Getting your lesson ready…</p>
        </div>
      )}

      {/* Acceptance Requirement: Resume-With-Revision Modal */}
      {showResumeModal && (
        <div className="modal-overlay">
          <div className="glass-panel modal-content" style={{ maxWidth: '640px', textAlign: 'center' }}>
            <div style={{ fontSize: '3rem', marginBottom: '12px' }}>🌟</div>
            <h2 style={{ fontSize: '1.8rem', marginBottom: '8px' }}>Welcome Back, Explorer!</h2>
            <p style={{ color: 'var(--text-muted)', marginBottom: '24px' }}>
              Before we continue at <strong>Step {currentSceneIdx + 1}</strong>, look back at what you unlocked.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '28px', textAlign: 'left', maxHeight: '40vh', overflowY: 'auto' }}>
              {unlockedBullets.length === 0 ? (
                <p style={{ color: 'var(--text-dim)', textAlign: 'center' }}>No revision bullets unlocked yet. Ready to learn!</p>
              ) : (
                unlockedBullets.map((b, idx) => (
                  <div key={idx} style={{ background: '#f6f0ff', border: '1px solid #10b981', padding: '14px 18px', borderRadius: 'var(--radius-sm)', display: 'flex', gap: '12px', alignItems: 'center' }}>
                    <span style={{ color: '#10b981', fontSize: '1.2rem' }}>✓</span>
                    <span style={{ fontSize: '0.95rem' }}>{b.text}</span>
                  </div>
                ))
              )}
            </div>

            <button
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              onClick={() => {
                setShowResumeModal(false);
              }}
            >
              Continue at step {currentSceneIdx + 1} →
            </button>
          </div>
        </div>
      )}

      {/* Mid-Video Question Modal with 3s Anti-Rushing Lock */}
      {activeQuestion && (
        <div className="modal-overlay">
          <div className="glass-panel modal-content" style={{ maxWidth: '600px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px',  justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <span className="badge badge-accent">Mid-Lesson Check</span>
              {buttonLocked && (
                <span className="badge badge-warning" style={{ background: '#f59e0b', color: '#111827' }}>
                  ⏳ Please read: Take a moment to read
                </span>
              )}
            </div>

            <h3 style={{ fontSize: '1.3rem', marginBottom: '20px', lineHeight: '1.5' }}>
              {activeQuestion.question_text}
            </h3>

            {answerError && <p role="alert">{answerError}</p>}
            {evaluationFeedback === 'correct' && <p role="status">🎉 Nice work! You’ve got it!</p>}
            {evaluationFeedback === 'practice' && <p role="status">Let’s try the same question with our new steps.</p>}
            {explanationText && <button className="btn btn-primary" style={{ minHeight: 56 }} onClick={finishQuestion}>Continue →</button>}
            {hintText && (
              <div style={{ background: 'rgba(245, 158, 11, 0.15)', border: '1px solid #f59e0b', color: '#804500', padding: '12px', borderRadius: 'var(--radius-sm)', marginBottom: '16px', fontSize: '0.9rem' }}>
                💡 <strong>Hint:</strong> {hintText}
              </div>
            )}

            {explanationText && (
              <div style={{ background: 'rgba(56, 189, 248, 0.15)', border: '1px solid #38bdf8', color: '#15527b', padding: '12px', borderRadius: 'var(--radius-sm)', marginBottom: '16px', fontSize: '0.9rem' }}>
                📘 <strong>Explanation:</strong> {explanationText}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {activeQuestion.options.map((opt, idx) => (
                <button
                  key={idx}
                  id={`${activeQuestion.id}-option-${idx}`}
                  className={`btn btn-secondary quiz-option ${flow.highlightedId === `${activeQuestion.id}-option-${idx}` ? 'aha-glow' : ''}`}
                  disabled={buttonLocked || paused || answerPending || !!explanationText || evaluationFeedback === 'correct'}
                  style={{
                    justifyContent: 'flex-start',
                    padding: '16px 20px',
                    fontSize: '1rem',
                    textAlign: 'left',
                    background: selectedAnswer === opt
                      ? evaluationFeedback === 'correct'
                        ? 'rgba(16, 185, 129, 0.3)'
                        : 'rgba(164, 183, 134, 0.2)'
                      : '#f6f0ff',
                    borderColor: selectedAnswer === opt
                      ? evaluationFeedback === 'correct' ? '#10b981' : '#a4b786'
                      : 'var(--border-subtle)'
                  }}
                  onClick={() => handleAnswerSubmit(opt)}
                >
                  <strong style={{ marginRight: '12px', color: 'var(--color-primary-light)' }}>
                    {String.fromCharCode(65 + idx)}.
                  </strong>
                  {opt}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Live Side-Panel Revision Sheet Drawer */}
      {drawerOpen && (
        <div className="modal-overlay" onClick={() => setDrawerOpen(false)}>
          <div
            className="glass-panel"
            style={{
              position: 'fixed',
              top: 0,
              right: 0,
              bottom: 0,
              width: '400px',
              maxWidth: '90vw',
              padding: '28px',
              borderRadius: '20px 0 0 20px',
              zIndex: 150,
              overflowY: 'auto'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px',  justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3>📝 Revision Sheet</h3>
              <button className="btn btn-secondary" style={{ padding: '4px 10px' }} onClick={() => setDrawerOpen(false)}>✕</button>
            </div>

            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: '20px' }}>
              Points unlocked by clicking highlighted words during the lesson:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {unlockedBullets.length === 0 ? (
                <p style={{ color: 'var(--text-dim)', textAlign: 'center', marginTop: '40px' }}>
                  No points unlocked yet! Watch for glowing keywords in the narration and tap them.
                </p>
              ) : (
                unlockedBullets.map((b, idx) => (
                  <div
                    key={idx}
                    style={{
                      background: '#f6f0ff',
                      border: idx === justUnlockedIndex ? '2px solid #ec4899' : '1px solid var(--border-subtle)',
                      padding: '14px',
                      borderRadius: 'var(--radius-sm)'
                    }}
                  >
                    <span className="badge badge-science" style={{ marginBottom: '6px' }}>Takeaway {idx + 1}</span>
                    <p style={{ fontSize: '0.9rem', lineHeight: '1.5' }}>{b.text}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
