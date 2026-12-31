-- DotLink backend only. The application owns its login credentials and IDs.
-- Keep this schema outside Supabase's publicly exposed Data API schemas.
CREATE SCHEMA IF NOT EXISTS dotlink;
REVOKE ALL ON SCHEMA dotlink FROM PUBLIC;
SET search_path TO dotlink;

CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    consent_given INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS children (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    age INTEGER NOT NULL,
    grade INTEGER NOT NULL,
    mascot_name TEXT NOT NULL,
    total_stars INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS textbooks (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    grade INTEGER NOT NULL,
    subject_tag TEXT NOT NULL,
    title TEXT NOT NULL,
    ncert_code TEXT NOT NULL,
    storage_path TEXT,
    page_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS preserve_chapters INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS topics (
    id TEXT PRIMARY KEY,
    textbook_id TEXT NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
    chapter_number INTEGER NOT NULL DEFAULT 1,
    chapter_title TEXT,
    chapter_name TEXT NOT NULL,
    topic_number INTEGER NOT NULL DEFAULT 1,
    name TEXT NOT NULL,
    description TEXT,
    subject_tag TEXT NOT NULL,
    start_page INTEGER NOT NULL,
    end_page INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'chunked',
    version INTEGER NOT NULL DEFAULT 1,
    flagged INTEGER NOT NULL DEFAULT 0,
    flag_reason TEXT,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS source_pages (
    id TEXT PRIMARY KEY,
    textbook_id TEXT NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
    topic_id TEXT REFERENCES topics(id) ON DELETE SET NULL,
    page_number INTEGER NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS lesson_bundles (
    id TEXT PRIMARY KEY,
    topic_id TEXT NOT NULL UNIQUE REFERENCES topics(id) ON DELETE CASCADE,
    scenes_json TEXT NOT NULL DEFAULT '[]',
    revision_bullets_json TEXT NOT NULL DEFAULT '[]',
    mini_game_config TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    question_type TEXT NOT NULL,
    question_data TEXT NOT NULL,
    correct_answer TEXT NOT NULL,
    hint_text TEXT NOT NULL,
    explanation_text TEXT NOT NULL,
    source_page INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    flagged INTEGER NOT NULL DEFAULT 0,
    flag_reason TEXT,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS agent_steps (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    topic_id TEXT REFERENCES topics(id) ON DELETE CASCADE,
    agent_name TEXT NOT NULL,
    step_num INTEGER NOT NULL,
    tool_name TEXT NOT NULL,
    args_json TEXT NOT NULL DEFAULT '{}',
    result_summary TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'active',
    last_scene_index INTEGER NOT NULL DEFAULT 0,
    unlocked_bullets_count INTEGER NOT NULL DEFAULT 0,
    active_focus_seconds INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US'),
    ended_at TEXT
);

CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    attempt_number INTEGER NOT NULL,
    is_correct INTEGER NOT NULL,
    time_taken DOUBLE PRECISION NOT NULL,
    hint_shown INTEGER NOT NULL DEFAULT 0,
    explanation_shown INTEGER NOT NULL DEFAULT 0,
    pop_up_game_triggered INTEGER NOT NULL DEFAULT 0,
    stars_earned INTEGER NOT NULL DEFAULT 0,
    silent_accuracy INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS quiz_submissions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    quiz_set TEXT NOT NULL,
    score_out_of_10 INTEGER NOT NULL,
    passed INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
);

CREATE TABLE IF NOT EXISTS idle_events (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    scene_or_question_id TEXT,
    prompted_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US'),
    responded INTEGER NOT NULL,
    auto_paused_at TEXT
);

-- The original file and its textbook are saved in the same database transaction.
CREATE TABLE IF NOT EXISTS textbook_files (
    textbook_id TEXT PRIMARY KEY REFERENCES textbooks(id) ON DELETE CASCADE,
    content BYTEA NOT NULL
);

CREATE TABLE IF NOT EXISTS chapter_files (
    textbook_id TEXT NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
    chapter_number INTEGER NOT NULL,
    chapter_title TEXT NOT NULL,
    start_page INTEGER NOT NULL,
    end_page INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    content BYTEA NOT NULL,
    PRIMARY KEY (textbook_id, chapter_number),
    UNIQUE (textbook_id, fingerprint)
);

-- Keep legacy rows with invalid foreign keys separate from live lessons.
CREATE TABLE IF NOT EXISTS migration_recovery (
    source_table TEXT NOT NULL,
    source_id TEXT NOT NULL,
    original_row JSONB NOT NULL,
    PRIMARY KEY (source_table, source_id)
);

CREATE INDEX IF NOT EXISTS idx_children_parent ON children(parent_id);
CREATE INDEX IF NOT EXISTS idx_textbooks_parent ON textbooks(parent_id);
CREATE INDEX IF NOT EXISTS idx_topics_textbook ON topics(textbook_id);
CREATE INDEX IF NOT EXISTS idx_topics_status ON topics(status);
CREATE INDEX IF NOT EXISTS idx_source_pages_textbook ON source_pages(textbook_id);
CREATE INDEX IF NOT EXISTS idx_source_pages_topic ON source_pages(topic_id);
CREATE INDEX IF NOT EXISTS idx_lesson_bundles_topic ON lesson_bundles(topic_id);
CREATE INDEX IF NOT EXISTS idx_questions_topic_type ON questions(topic_id, question_type);
CREATE INDEX IF NOT EXISTS idx_agent_steps_run ON agent_steps(run_id);
CREATE INDEX IF NOT EXISTS idx_agent_steps_topic ON agent_steps(topic_id);
CREATE INDEX IF NOT EXISTS idx_sessions_child ON sessions(child_id);
CREATE INDEX IF NOT EXISTS idx_sessions_topic ON sessions(topic_id);
CREATE INDEX IF NOT EXISTS idx_attempts_session ON attempts(session_id);
CREATE INDEX IF NOT EXISTS idx_attempts_question ON attempts(question_id);
CREATE INDEX IF NOT EXISTS idx_quiz_submissions_session ON quiz_submissions(session_id);
CREATE INDEX IF NOT EXISTS idx_idle_events_session ON idle_events(session_id);

-- Only the backend schema owner accesses these tables.
ALTER TABLE dotlink.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.children ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.textbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.source_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.lesson_bundles ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.agent_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.quiz_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.idle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.textbook_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.chapter_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE dotlink.migration_recovery ENABLE ROW LEVEL SECURITY;
