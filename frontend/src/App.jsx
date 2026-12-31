import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Navbar from './components/Navbar';
import Landing from './pages/Landing';
import Login from './pages/parent/Login';
import ParentHub from './pages/parent/ParentHub';
import DailySnapshot from './pages/parent/DailySnapshot';
import WeeklyStudentDashboard from './pages/parent/WeeklyStudentDashboard';
import Curriculum from './pages/parent/Curriculum';
import ChapterPicker from './pages/child/ChapterPicker';
import StudentDashboard from './pages/child/StudentDashboard';
import StudyHeader from './pages/child/StudyHeader';
import { api, cloudPreview } from './api';

const KidsSpaceEntry = lazy(() => import('./pages/parent/KidsSpaceEntry'));
const CurriculumReview = lazy(() => import('./pages/parent/CurriculumReview'));
const AnimatedLessonPlayer = lazy(() => import('./pages/child/AnimatedLessonPlayer'));
const QuizView = lazy(() => import('./pages/child/QuizView'));
const RemediationDev = lazy(() => import('./pages/dev/RemediationDev'));

function StudyPlayer({ children }) {
  return <main className="study-player"><StudyHeader />{children}</main>;
}

function ProtectedRoute({ children }) {
  const location = useLocation();
  const user = api.getUser();
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname, search: location.search }} />;
  }
  return children;
}

function NavigationWrapper() {
  if (cloudPreview) {
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/curriculum" element={<ProtectedRoute><Curriculum /></ProtectedRoute>} />
        <Route path="/chapters" element={<ProtectedRoute><ChapterPicker /></ProtectedRoute>} />
        <Route path="*" element={<Navigate to="/curriculum" replace />} />
      </Routes>
    );
  }
  return (
      <Routes>
        {/* Splash Landing Screen with Cute Crab Pull Animation */}
        <Route path="/" element={<Landing />} />

        {/* Parent Hub */}
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <ParentHub />
            </ProtectedRoute>
          }
        />

        {/* Daily Snapshot Page */}
        <Route
          path="/daily-snapshot"
          element={
            <ProtectedRoute>
              <DailySnapshot />
            </ProtectedRoute>
          }
        />

        {/* Weekly Journey Page */}
        <Route
          path="/weekly-journey"
          element={
            <ProtectedRoute>
              <WeeklyStudentDashboard />
            </ProtectedRoute>
          }
        />

        {/* Legacy /analytics route defaults to Daily Snapshot */}
        <Route
          path="/analytics"
          element={
            <ProtectedRoute>
              <DailySnapshot />
            </ProtectedRoute>
          }
        />

        {/* Pick What to Learn */}
        <Route
          path="/chapters"
          element={
            <ProtectedRoute>
              <ChapterPicker />
            </ProtectedRoute>
          }
        />

        {/* Kids Space Entry with Real Scannable QR Code */}
        <Route
          path="/kids-entry"
          element={
            <ProtectedRoute>
              <KidsSpaceEntry />
            </ProtectedRoute>
          }
        />

        {/* Curriculum Upload & Ingestion */}
        <Route
          path="/curriculum"
          element={
            <ProtectedRoute>
              <Curriculum />
            </ProtectedRoute>
          }
        />

        <Route
          path="/review/:topicId"
          element={
            <ProtectedRoute>
              <Navbar />
              <CurriculumReview />
            </ProtectedRoute>
          }
        />

        {/* Child Play Study Space */}
        <Route
          path="/play"
          element={
            <ProtectedRoute>
              <StudentDashboard />
            </ProtectedRoute>
          }
        />

        <Route
          path="/play/session/:sessionId"
          element={
            <ProtectedRoute>
              <StudyPlayer><AnimatedLessonPlayer /></StudyPlayer>
            </ProtectedRoute>
          }
        />

        <Route
          path="/play/quiz/:sessionId"
          element={
            <ProtectedRoute>
              <StudyPlayer><QuizView /></StudyPlayer>
            </ProtectedRoute>
          }
        />

        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Login initialSignUp={true} />} />
        <Route path="/dev/remediation" element={<RemediationDev />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="study-page" role="status">Loading…</div>}>
        <NavigationWrapper />
      </Suspense>
    </BrowserRouter>
  );
}
