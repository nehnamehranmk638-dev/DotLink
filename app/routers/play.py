import json
import uuid
import datetime
from typing import Dict, Any, List, Optional
from fastapi import APIRouter, Depends, HTTPException, status
from app.db import get_db
from app.deps import (authenticated_parent_id, get_current_parent, require_parent_consent,
                      verify_child_ownership, verify_topic_ownership)
from app.postgres import PostgresDatabase
from app.models.schemas import SessionStartResumeRequest, QuizSubmitRequest, QuizSubmitResponse
from app.services.mastery_gate import evaluate_mastery_submission
from app.agents.activity_planner import review_tasks, upgrade_legacy
from app.agents.personal_tutor import TutorTurn, tutor_reply

router = APIRouter(tags=["play"])

async def _study_rows(db, parent_id, child_id, textbook_id=None):
    """Read the outline and learner activity in one snapshot without fetching scene bodies."""
    scenes = "lb.scenes_json::json" if isinstance(db, PostgresDatabase) else "lb.scenes_json"
    cursor = await db.execute(f"""
        WITH outline AS (
            SELECT p.consent_given, c.id AS learner, b.id AS owned_book, b.grade, b.title AS textbook_title,
                   b.created_at AS book_created,
                   t.id, t.textbook_id, t.chapter_number, t.chapter_title, t.chapter_name, t.topic_number,
                   t.name, t.description, t.subject_tag, t.start_page, t.end_page, t.status, t.version
            FROM profiles p
            LEFT JOIN children c ON c.parent_id = p.id AND c.id = ? AND p.consent_given = 1
            LEFT JOIN textbooks b ON b.parent_id = c.parent_id AND (? IS NULL OR b.id = ?)
            LEFT JOIN topics t ON t.textbook_id = b.id
            WHERE p.id = ?
        ), visits AS (
            SELECT s.topic_id, s.id, s.status, s.last_scene_index, s.active_focus_seconds,
                   CASE WHEN EXISTS (SELECT 1 FROM quiz_submissions q
                                     WHERE q.session_id = s.id AND q.passed = 1) THEN 1 ELSE 0 END AS passed,
                   ROW_NUMBER() OVER (PARTITION BY s.topic_id ORDER BY
                       CASE WHEN s.status IN ('active', 'paused') THEN 0 ELSE 1 END,
                       s.started_at DESC, s.id DESC) AS priority
            FROM sessions s JOIN outline o ON o.id = s.topic_id AND o.learner = s.child_id
            WHERE s.child_id = ?
        ), progress AS (
            SELECT topic_id, MAX(passed) AS mastered, MAX(last_scene_index) AS furthest,
                   SUM(active_focus_seconds) AS focus_seconds,
                   MAX(CASE WHEN priority = 1 AND status IN ('active', 'paused') THEN id END) AS active_id,
                   MAX(CASE WHEN priority = 1 AND status IN ('active', 'paused') THEN last_scene_index END) AS active_scene
            FROM visits GROUP BY topic_id
        )
        SELECT o.*, lb.topic_id IS NOT NULL AS has_lesson,
               CASE WHEN a.furthest IS NOT NULL THEN json_array_length({scenes}) END AS scene_count,
               a.mastered, a.furthest, a.focus_seconds, a.active_id, a.active_scene
        FROM outline o
        LEFT JOIN lesson_bundles lb ON lb.topic_id = o.id
        LEFT JOIN progress a ON a.topic_id = o.id
        ORDER BY o.textbook_id, o.chapter_number, o.topic_number, o.start_page
    """, (child_id, textbook_id, textbook_id, parent_id, child_id))
    return await cursor.fetchall()


def _playable_topics(rows):
    # Original chapters are playable topic by topic. A replacement only takes
    # over once every topic in that version is ready.
    versions = {}
    for row in rows:
        if row["id"] is None:
            continue
        key = (row["textbook_id"], row["chapter_number"])
        ready = row["status"] == "approved" or row["has_lesson"]
        versions.setdefault(key, {}).setdefault(row["version"], []).append(ready)
    live = {}
    for key, groups in versions.items():
        first = min(groups)
        live[key] = max((v for v, flags in groups.items()
                         if (v == first and any(flags)) or all(flags)), default=None)

    result = []
    previous_mastered = {}
    for row in rows:
        book = row["textbook_id"]
        if row["id"] is None or row["version"] != live[book, row["chapter_number"]]:
            continue
        if row["status"] != "approved" and not row["has_lesson"]:
            continue
        mastered = bool(row["mastered"])
        count = row["scene_count"] or 0
        progress = 0
        if count and row["furthest"] is not None:
            progress = round(100 * min(count, row["furthest"] + 1) / count)
        topic = {field: row[field] for field in (
            "id", "textbook_id", "textbook_title", "grade", "chapter_number", "chapter_name",
            "topic_number", "name", "description", "status", "subject_tag", "start_page", "end_page"
        )}
        topic.update(
            chapter_title=row["chapter_title"] or row["chapter_name"] or f"Chapter {row['chapter_number']}",
            has_lesson=bool(row["has_lesson"]), is_unlocked=previous_mastered.get(book, True),
            is_mastered=mastered, has_active_session=bool(row["active_id"]), active_session_id=row["active_id"],
            last_scene_index=row["active_scene"] or 0, study_progress=100 if mastered else progress,
            focus_seconds=row["focus_seconds"] or 0,
        )
        result.append(topic)
        previous_mastered[book] = mastered
    return result


async def get_child_topics_with_lock_state(child_id: str, db, parent_id: Optional[str] = None) -> List[Dict[str, Any]]:
    if not parent_id:
        cursor = await db.execute("SELECT parent_id FROM children WHERE id = ?", (child_id,))
        child = await cursor.fetchone()
        if not child:
            return []
        parent_id = child["parent_id"]
    return _playable_topics(await _study_rows(db, parent_id, child_id))


@router.get("/play/topics/{child_id}/textbooks/{textbook_id}")
async def get_book_topics(child_id: str, textbook_id: str, parent_id: str = Depends(authenticated_parent_id)):
    """Return a single book's picker outline and current learner's progress together."""
    db = await get_db()
    try:
        rows = await _study_rows(db, parent_id, child_id, textbook_id)
        require_parent_consent(rows[0] if rows else None)
        if not rows[0]["learner"]:
            raise HTTPException(404, "Learner not found.")
        if not rows[0]["owned_book"]:
            raise HTTPException(404, "Textbook not found.")
        outline = [{k: row[k] for k in ("id", "chapter_number", "chapter_title", "chapter_name",
                    "topic_number", "name", "start_page", "status", "version")} for row in rows if row["id"]]
        progress = [{k: topic[k] for k in ("id", "has_lesson", "is_unlocked", "is_mastered", "study_progress",
                     "has_active_session", "focus_seconds")} for topic in _playable_topics(rows)]
        return {"outline": outline, "topics": progress}
    finally:
        await db.close()


@router.get("/play/topics/{child_id}")
async def get_play_topics(child_id: str, parent: dict = Depends(get_current_parent)):
    """Fetches all approved/ready topics for a child with calculated lock and mastery status."""
    db = await get_db()
    try:
        child = await verify_child_ownership(child_id, parent["id"], db)
        # Derive the chapter list and any pending lessons from the same snapshot
        # as progress, without two further round trips to the database.
        rows = await _study_rows(db, parent["id"], child_id)
        topics = _playable_topics(rows)
        existing_ids = {t["id"] for t in topics}
        groups = {}
        for row in rows:
            if row["id"]:
                groups.setdefault((row["textbook_id"], row["chapter_number"]), []).append(row)

        chapters, pending_lessons = [], []
        ordered = sorted(groups.items(), key=lambda item: (item[1][0]["book_created"] or "", item[0][1]))
        for (book, number), group in ordered:
            chapters.append({
                "textbook_id": book, "chapter_number": number,
                "chapter_title": max((r["chapter_title"] for r in group if r["chapter_title"]), default=None),
                "subject_tag": max((r["subject_tag"] for r in group if r["subject_tag"]), default=None),
            })
            latest = max(r["version"] for r in group)
            if any(r["status"] == "approved" and r["version"] < latest for r in group):
                continue
            for row in group:
                if (row["version"] == latest and row["status"] == "needs_review"
                        and row["has_lesson"] and row["id"] not in existing_ids):
                    pending = {k: row[k] for k in ("id", "name", "chapter_number", "chapter_title",
                               "topic_number", "subject_tag", "start_page", "end_page", "textbook_id",
                               "version", "textbook_title")}
                    pending_lessons.append(dict(pending, status="approved", is_pending_review=False, is_unlocked=True))
        return {"child": child, "topics": topics, "chapters": chapters, "pending_lessons": pending_lessons}
    finally:
        await db.close()

def _highlighted_words(scenes):
    highlighted = []
    for scene in scenes:
        if scene.get("highlighted_words"):
            highlighted.extend(scene["highlighted_words"])
            continue
        title = scene.get("title") or ""
        words = title.split()
        if words:
            highlighted.append({
                "word": words[-1],
                "key_point": f"Important concept from {title}",
                "scene_num": scene.get("scene_num", 1)
            })
    return highlighted


@router.post("/sessions/start-or-resume")
async def start_or_resume_session(
    req: SessionStartResumeRequest,
    parent: dict = Depends(get_current_parent)
):
    """
    Starts a fresh session (starts at scene 0) OR resumes a paused session.
    When resuming, returns all bullet points unlocked so far and the last_scene_index.
    """
    db = await get_db()
    try:
        await verify_child_ownership(req.child_id, parent["id"], db)

        cursor = await db.execute("""
            SELECT t.subject_tag, t.name, t.textbook_id, t.start_page, t.end_page, tb.grade,
                   lb.topic_id, lb.scenes_json, lb.revision_bullets_json, lb.mini_game_config
            FROM topics t
            JOIN textbooks tb ON t.textbook_id = tb.id
            LEFT JOIN lesson_bundles lb ON lb.topic_id = t.id
            WHERE t.id = ? AND tb.parent_id = ?
        """, (req.topic_id, parent["id"]))
        bundle_row = await cursor.fetchone()
        if not bundle_row:
            raise HTTPException(404, "Topic not found or does not belong to parent.")
        if not bundle_row["topic_id"]:
            raise HTTPException(404, "Lesson bundle not found for this topic.")

        scenes = json.loads(bundle_row["scenes_json"])
        await upgrade_legacy(db, bundle_row, scenes)
        all_bullets = json.loads(bundle_row["revision_bullets_json"])
        mini_game = json.loads(bundle_row["mini_game_config"])

        cursor = await db.execute("""
            SELECT id, question_data, correct_answer, hint_text, explanation_text, source_page
            FROM questions
            WHERE topic_id = ? AND question_type = 'in_video'
            ORDER BY created_at ASC
        """, (req.topic_id,))
        q_rows = await cursor.fetchall()
        in_video_questions = []
        for r in q_rows:
            q_data = json.loads(r["question_data"])
            in_video_questions.append({
                "id": r["id"],
                "scene_num": q_data.get("scene_num", 1),
                "question_text": q_data.get("question_text", ""),
                "options": q_data.get("options", []),
                "correct_answer": r["correct_answer"],
                "hint_text": r["hint_text"],
                "explanation_text": r["explanation_text"],
                "source_page": r["source_page"]
            })

        cursor = await db.execute("""
            SELECT * FROM sessions
            WHERE child_id = ? AND topic_id = ? AND status IN ('active', 'paused')
            ORDER BY started_at DESC LIMIT 1
        """, (req.child_id, req.topic_id))
        existing_sess = await cursor.fetchone()

        if existing_sess:
            sess_id = existing_sess["id"]
            last_idx = existing_sess["last_scene_index"]
            unlocked_count = existing_sess["unlocked_bullets_count"]
            is_resume = (last_idx > 0 or unlocked_count > 0 or existing_sess["status"] == "paused")

            await db.execute("UPDATE sessions SET status = 'active' WHERE id = ?", (sess_id,))
        else:
            sess_id = str(uuid.uuid4())
            last_idx = unlocked_count = 0
            is_resume = False
            await db.execute("""
                INSERT INTO sessions (id, child_id, topic_id, status, last_scene_index, unlocked_bullets_count, active_focus_seconds)
                VALUES (?, ?, ?, 'active', 0, 0, 0)
            """, (sess_id, req.child_id, req.topic_id))
        await db.commit()
        return {
            "session_id": sess_id,
            "child_id": req.child_id,
            "topic_id": req.topic_id,
            "subject_tag": bundle_row["subject_tag"],
            "topic_name": bundle_row["name"],
            "status": "active",
            "is_resume": is_resume,
            "last_scene_index": last_idx,
            "unlocked_bullets_count": unlocked_count,
            "unlocked_bullets": all_bullets[:unlocked_count],
            "lesson_bundle": {
                "scenes": scenes,
                "revision_bullets": all_bullets,
                "highlighted_words": _highlighted_words(scenes),
                "mini_game_config": mini_game
            },
            "in_video_questions": in_video_questions
        }
    finally:
        await db.close()


@router.get("/sessions/{id}/details")
async def get_session_details(id: str, parent: dict = Depends(get_current_parent)):
    """Fetches full lesson bundle, progress, and unlocked bullets for a session."""
    db = await get_db()
    try:
        cursor = await db.execute("""
            SELECT s.*, c.parent_id, c.name as child_name, c.mascot_name, t.subject_tag,
                   t.name, t.textbook_id, t.start_page, t.end_page, tb.grade
            FROM sessions s
            JOIN children c ON s.child_id = c.id
            JOIN topics t ON t.id = s.topic_id
            JOIN textbooks tb ON tb.id = t.textbook_id
            WHERE s.id = ?
        """, (id,))
        session = await cursor.fetchone()
        if not session or session["parent_id"] != parent["id"]:
            raise HTTPException(status_code=404, detail="Session not found")

        cursor = await db.execute("SELECT * FROM lesson_bundles WHERE topic_id = ?", (session["topic_id"],))
        bundle = await cursor.fetchone()
        scenes = json.loads(bundle["scenes_json"]) if bundle else []
        await upgrade_legacy(db, session, scenes)
        bullets = json.loads(bundle["revision_bullets_json"]) if bundle else []
        mini_game = json.loads(bundle["mini_game_config"]) if bundle else {}

        cursor = await db.execute("""
            SELECT id, question_data, correct_answer, hint_text, explanation_text, source_page
            FROM questions
            WHERE topic_id = ? AND question_type = 'in_video'
            ORDER BY created_at ASC
        """, (session["topic_id"],))
        q_rows = await cursor.fetchall()
        in_video_questions = []
        for r in q_rows:
            q_data = json.loads(r["question_data"])
            in_video_questions.append({
                "id": r["id"],
                "scene_num": q_data.get("scene_num", 1),
                "question_text": q_data.get("question_text", ""),
                "options": q_data.get("options", []),
                "correct_answer": r["correct_answer"],
                "hint_text": r["hint_text"],
                "explanation_text": r["explanation_text"],
                "source_page": r["source_page"]
            })

        unlocked_count = session["unlocked_bullets_count"]
        unlocked_bullets = bullets[:unlocked_count]
        is_resume = (session["last_scene_index"] > 0 or unlocked_count > 0 or session["status"] == "paused")

        return {
            "session_id": session["id"],
            "child_id": session["child_id"],
            "topic_id": session["topic_id"],
            "subject_tag": session["subject_tag"],
            "topic_name": session["name"],
            "status": session["status"],
            "is_resume": is_resume,
            "last_scene_index": session["last_scene_index"],
            "unlocked_bullets_count": unlocked_count,
            "unlocked_bullets": unlocked_bullets,
            "scenes": scenes,
            "revision_bullets": bullets,
            "highlighted_words": _highlighted_words(scenes),
            "in_video_questions": in_video_questions,
            "mini_game_config": mini_game
        }
    finally:
        await db.close()

@router.post("/sessions/{id}/tutor")
async def personal_tutor(id: str, turn: TutorTurn, parent: dict = Depends(get_current_parent)):
    """Coach a single activity without writing scores or advancing the session."""
    db = await get_db()
    try:
        cursor = await db.execute("""
            SELECT s.topic_id, t.name, t.start_page, t.end_page, t.textbook_id,
                   b.grade, c.grade AS learner_grade, lb.scenes_json,
                   (SELECT COUNT(*) FROM attempts a JOIN sessions h ON h.id = a.session_id
                    WHERE h.child_id = s.child_id AND h.topic_id = s.topic_id AND a.is_correct = 0) AS missed,
                   (SELECT COUNT(*) FROM attempts a JOIN sessions h ON h.id = a.session_id
                    WHERE h.child_id = s.child_id AND h.topic_id = s.topic_id AND a.is_correct = 1) AS correct
            FROM sessions s JOIN children c ON c.id = s.child_id
            JOIN topics t ON t.id = s.topic_id
            JOIN textbooks b ON b.id = t.textbook_id AND b.parent_id = c.parent_id
            JOIN lesson_bundles lb ON lb.topic_id = t.id
            WHERE s.id = ? AND c.parent_id = ? AND s.status IN ('active', 'paused')
        """, (id, parent["id"]))
        row = await cursor.fetchone()
        if not row:
            raise HTTPException(404, "Session not found")
        scenes = json.loads(row["scenes_json"])
        if turn.scene_index >= len(scenes):
            raise HTTPException(404, "Activity not found")
        await upgrade_legacy(db, row, scenes)
        task = scenes[turn.scene_index].get("activity")
        if not task or task.get("kind") != turn.kind or not task.get("items"):
            raise HTTPException(409, "This lesson has changed. Reopen it to refresh the activities.")
        grade = row["learner_grade"]
        history = dict(correct=row["correct"], missed=row["missed"])
    finally:
        await db.close()
    try:
        return await tutor_reply(task, turn, grade, history)
    except ValueError as exc:
        raise HTTPException(422, "Invalid activity step") from exc


@router.get("/sessions/{id}/quiz-questions")
async def get_quiz_questions(
    id: str,
    quiz_set: str = "quiz_a",
    parent: dict = Depends(get_current_parent)
):
    """Fetches the 10 multiple-choice questions for Quiz Set A or Set B."""
    db = await get_db()
    try:
        cursor = await db.execute("""
            SELECT s.*, c.parent_id FROM sessions s
            JOIN children c ON s.child_id = c.id
            WHERE s.id = ?
        """, (id,))
        session = await cursor.fetchone()
        if not session or session["parent_id"] != parent["id"]:
            raise HTTPException(status_code=404, detail="Session not found")

        cursor = await db.execute("""
            SELECT id, question_data, correct_answer, hint_text, explanation_text, source_page
            FROM questions
            WHERE topic_id = ? AND question_type = ?
            ORDER BY created_at ASC
        """, (session["topic_id"], quiz_set))
        rows = await cursor.fetchall()

        result = []
        for r in rows:
            q_data = json.loads(r["question_data"])
            result.append({
                "id": r["id"],
                "question_text": q_data.get("question_text", ""),
                "options": q_data.get("options", []),
                "correct_answer": r["correct_answer"],
                "hint_text": r["hint_text"],
                "explanation_text": r["explanation_text"],
                "source_page": r["source_page"]
            })
        return result
    finally:
        await db.close()

@router.post("/api/sessions/{id}/quiz-submit", response_model=QuizSubmitResponse)
async def submit_quiz(
    id: str,
    req: QuizSubmitRequest,
    parent: dict = Depends(get_current_parent)
):
    """
    Submits and grades Quiz Set A or Quiz Set B with the deterministic 7/10 Mastery Gate.
    """
    db = await get_db()
    try:
        cursor = await db.execute("""
            SELECT s.*, c.parent_id, c.id as child_id, c.total_stars,
                   t.name, t.textbook_id, t.start_page, t.end_page, tb.grade
            FROM sessions s
            JOIN children c ON s.child_id = c.id
            JOIN topics t ON t.id = s.topic_id
            JOIN textbooks tb ON tb.id = t.textbook_id
            WHERE s.id = ?
        """, (id,))
        session = await cursor.fetchone()
        if not session or session["parent_id"] != parent["id"]:
            raise HTTPException(status_code=404, detail="Session not found")

        # Load questions for this topic and quiz set
        cursor = await db.execute("""
            SELECT id, question_data, correct_answer, hint_text, explanation_text, source_page
            FROM questions
            WHERE topic_id = ? AND question_type = ?
        """, (session["topic_id"], req.quiz_set))
        q_rows = await cursor.fetchall()
        questions_map = {}
        for r in q_rows:
            q_data = json.loads(r["question_data"])
            questions_map[r["id"]] = {
                "question_text": q_data.get("question_text", ""),
                "options": q_data.get("options", []),
                "correct_answer": r["correct_answer"],
                "hint_text": r["hint_text"],
                "explanation_text": r["explanation_text"],
                "source_page": r["source_page"]
            }

        # Load revision bullets
        cursor = await db.execute("SELECT revision_bullets_json, scenes_json FROM lesson_bundles WHERE topic_id = ?", (session["topic_id"],))
        b_row = await cursor.fetchone()
        all_bullets = json.loads(b_row["revision_bullets_json"]) if b_row else []

        eval_result = evaluate_mastery_submission(
            quiz_set=req.quiz_set,
            answers=req.answers,
            questions_map=questions_map,
            all_revision_bullets=all_bullets
        )

        if b_row and eval_result["full_revision_module"]:
            scenes = json.loads(b_row["scenes_json"])
            await upgrade_legacy(db, session, scenes)
            eval_result["full_revision_module"]["practice"] = review_tasks(scenes, eval_result["corrections"])

        # Record quiz submission
        sub_id = str(uuid.uuid4())
        await db.execute("""
            INSERT INTO quiz_submissions (id, session_id, quiz_set, score_out_of_10, passed)
            VALUES (?, ?, ?, ?, ?)
        """, (sub_id, id, req.quiz_set, eval_result["score_out_of_10"], 1 if eval_result["passed"] else 0))

        if eval_result["passed"]:
            # Award mastery bonus stars
            await db.execute("""
                UPDATE children SET total_stars = total_stars + ? WHERE id = ?
            """, (eval_result["bonus_stars"], session["child_id"]))
            # Mark session completed
            now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
            await db.execute("""
                UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?
            """, (now_iso, id))
        elif req.quiz_set == "quiz_b":
            # Retest Set B failed -> Mark session completed (leaves topic unmastered)
            now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
            await db.execute("""
                UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?
            """, (now_iso, id))

        await db.commit()
        return QuizSubmitResponse(**eval_result)
    finally:
        await db.close()

@router.post("/sessions/{id}/update-scene")
async def update_session_scene(
    id: str,
    payload: Dict[str, Any],
    parent: dict = Depends(get_current_parent)
):
    """Saves the current scene playback position."""
    scene_index = payload.get("scene_index", 0)
    db = await get_db()
    try:
        await db.execute("""
            UPDATE sessions SET last_scene_index = ? WHERE id = ?
        """, (scene_index, id))
        await db.commit()
        return {"status": "ok", "last_scene_index": scene_index}
    finally:
        await db.close()

@router.post("/sessions/{id}/pause")
async def pause_session(
    id: str,
    payload: Dict[str, Any] = None,
    parent: dict = Depends(get_current_parent)
):
    """Explicitly pauses a session and preserves current scene position."""
    db = await get_db()
    scene_index = (payload or {}).get("scene_index")
    try:
        if scene_index is not None:
            await db.execute("""
                UPDATE sessions SET status = 'paused', last_scene_index = ? WHERE id = ?
            """, (scene_index, id))
        else:
            await db.execute("UPDATE sessions SET status = 'paused' WHERE id = ?", (id,))
        await db.commit()
        return {"status": "paused"}
    finally:
        await db.close()
