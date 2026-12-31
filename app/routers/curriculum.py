import json
import asyncio
import uuid
import traceback
from typing import List, Optional, Dict, Any
from fastapi import APIRouter, Depends, HTTPException, status, UploadFile, File, Form, BackgroundTasks
from app.db import get_db, lock_for_update
from app.deps import (authenticated_parent_id, get_current_parent, require_parent_consent,
                      verify_topic_ownership, verify_textbook_ownership)
from app.models.schemas import (
    TopicOut,
    TextbookOut,
    LessonBundleOut,
    QuestionOut,
    QuestionPatch,
    LessonBundlePatch,
    AgentStepOut,
    SourcePageOut
)
from app.agents.ncert_agent import run_ncert_fetch_and_chunk
from app.agents.chunking_agent import plan_saved_textbook, plan_textbook, run_textbook_chunking_agent
from app.services.pdf_ncert import (ingest_uploaded_textbook, extract_pdf_pages, read_scanned_pages, local_pdf_for_deletion,
                                    validate_selectable_text, extract_metadata_from_pages)
from app.agents.lesson_revision_agent import run_lesson_and_revision_agent
from app.agents.quiz_agent import run_quiz_agent
from app.agents.loop import log_agent_step
from app.config import settings
from app.agents.topic_source import get_topic_pages
from app.agents.tools import count_words

router = APIRouter(tags=["curriculum"])

_generation_slots = asyncio.Semaphore(settings.GENERATION_CONCURRENCY)

async def background_generate_lesson_and_quizzes(topic_id: str, previous_status: str):
    async with _generation_slots:
        await _generate_lesson_and_quizzes(topic_id, previous_status)

async def _generate_lesson_and_quizzes(topic_id: str, previous_status: str):
    """Background task executing Agent 2 and Agent 3 concurrently for minimal latency."""
    db = await get_db()
    run_id = str(uuid.uuid4())
    new_bundle = False
    try:
        existing = await db.execute("SELECT id FROM lesson_bundles WHERE topic_id = ?", (topic_id,))
        new_bundle = await existing.fetchone() is None
        # Independent model calls overlap; the connection serializes short DB writes.
        results = await asyncio.gather(run_lesson_and_revision_agent(topic_id, run_id, db),
                                       run_quiz_agent(topic_id, run_id, db), return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException):
                raise result

        # Check the combined lesson and mastery questions after the independent calls finish.
        question_cursor = await db.execute("SELECT id, question_type, question_data FROM questions WHERE topic_id = ?", (topic_id,))
        question_rows = await question_cursor.fetchall()
        lesson_stems = {json.loads(row["question_data"])["question_text"].casefold() for row in question_rows if row["question_type"] == "in_video"}
        duplicates = [row["id"] for row in question_rows if row["question_type"] != "in_video" and json.loads(row["question_data"])["question_text"].casefold() in lesson_stems]
        if duplicates:
            attempts_cursor = await db.execute("SELECT COUNT(*) as n FROM agent_steps WHERE run_id = ? AND tool_name = 'submit_quiz_sets'", (run_id,))
            used = (await attempts_cursor.fetchone())["n"]
            remaining = settings.QUESTION_RETRY_CAP + 1 - used
            if (settings.GROQ_API_KEY or settings.GEMINI_API_KEY) and remaining > 0:
                await run_quiz_agent(topic_id, run_id, db, excluded_questions=lesson_stems, max_retries=remaining - 1)
            else:
                await db.executemany("UPDATE questions SET flagged = 1, flag_reason = 'Duplicate of a lesson question; flag_for_parent' WHERE id = ?", [(qid,) for qid in duplicates])

        # Generated topic passes validation and is immediately live/playable
        await db.execute("UPDATE topics SET status = 'approved' WHERE id = ?", (topic_id,))
        await db.commit()
    except Exception as e:
        # On failure: restore previous status and log error
        await db.rollback()
        if new_bundle:
            # The lesson agent can commit before the quiz fails. A partial first
            # attempt must not appear playable or block the next prepare request.
            await db.execute("DELETE FROM lesson_bundles WHERE topic_id = ?", (topic_id,))
        err_msg = f"Generation failed: {str(e)}\n{traceback.format_exc()}"
        await log_agent_step(db, run_id, topic_id, "generation_runner", 99, "generation_job", {}, err_msg, commit=False)
        await db.execute("UPDATE topics SET status = ? WHERE id = ?", (previous_status, topic_id))
        await db.commit()
    finally:
        await db.close()

@router.post("/curriculum/upload-textbook")
async def upload_and_chunk_textbook(
    file: UploadFile = File(...),
    grade: Optional[int] = Form(None, ge=1, le=12),
    subject_tag: str = Form(...),
    title: Optional[str] = Form(None),
    parent: dict = Depends(get_current_parent)
):
    """
    Parent directly uploads a digital textbook PDF.
    Extracts text per-page, validates selectable text, stores PDF,
    and invokes Agent 1 for intelligent hierarchical chunking (Chapters -> Sub-Topics).
    """
    if not file or not file.filename:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A digital textbook PDF file is required."
        )

    pdf_bytes = await file.read()
    if len(pdf_bytes) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The uploaded PDF file is empty."
        )

    db = await get_db()
    try:
        pages = await asyncio.to_thread(extract_pdf_pages, pdf_bytes)
        await read_scanned_pages(pdf_bytes, pages)
        validate_selectable_text(pages)
        meta = extract_metadata_from_pages(pages, filename=file.filename)

        if grade is None:
            if meta.get("detected_grade"):
                grade = meta["detected_grade"]
            else:
                c_cur = await db.execute("SELECT grade FROM children WHERE parent_id = ? ORDER BY created_at ASC LIMIT 1", (parent["id"],))
                c_row = await c_cur.fetchone()
                grade = c_row["grade"] if c_row else 4

        if not subject_tag or subject_tag.lower() in ("general", "ncert"):
            if meta.get("detected_subject"):
                subject_tag = meta["detected_subject"]

        clean_title = (title or "").strip()
        is_fallback_title = False
        if not clean_title:
            if meta.get("detected_title"):
                clean_title = meta["detected_title"]
            else:
                base_name = file.filename.rsplit(".", 1)[0]
                clean_title = base_name.replace("_", " ").replace("-", " ").title()
                if not clean_title:
                    clean_title = f"{subject_tag} Grade {grade}"
                is_fallback_title = True

        prepared = await plan_textbook(pages, clean_title, subject_tag, grade)
        textbook_id, page_count, pages = await ingest_uploaded_textbook(
            parent_id=parent["id"],
            grade=grade,
            subject_tag=subject_tag,
            title=clean_title,
            filename=file.filename,
            pdf_bytes=pdf_bytes,
            db=db,
            pre_extracted_pages=pages
        )

        result = await run_textbook_chunking_agent(
            textbook_id=textbook_id,
            grade=grade,
            subject_tag=subject_tag,
            db=db,
            is_fallback_title=is_fallback_title,
            prepared=prepared,
        )
        return result
    except ValueError as ve:
        err_str = str(ve)
        if "no_selectable_text" in err_str:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="no_selectable_text: Too little readable text was found. Try a clearer scan or a searchable PDF."
            )
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=err_str)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Upload & Chunking error: {str(e)}"
        )
    finally:
        await db.close()

@router.post("/ncert/fetch-and-chunk")
async def fetch_and_chunk_ncert(
    grade: int = Form(...),
    subject: str = Form(...),
    chapter_num: int = Form(1),
    file: Optional[UploadFile] = File(None),
    parent: dict = Depends(get_current_parent)
):
    pdf_bytes = None
    if file:
        pdf_bytes = await file.read()

    try:
        result = await run_ncert_fetch_and_chunk(
            parent_id=parent["id"],
            grade=grade,
            subject=subject,
            chapter_num=chapter_num,
            uploaded_pdf_bytes=pdf_bytes
        )
        return result
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"NCERT Fetch & Chunk error: {str(e)}"
        )

@router.get("/textbooks", response_model=List[TextbookOut])
async def list_textbooks(parent_id: str = Depends(authenticated_parent_id)):
    db = await get_db()
    try:
        # Keep the profile row even for an empty library. Check consent and
        # load the parent's books in one database round trip.
        cursor = await db.execute("""
            SELECT p.consent_given, b.* FROM profiles p
            LEFT JOIN textbooks b ON b.parent_id = p.id AND p.consent_given = 1
            WHERE p.id = ? ORDER BY b.created_at DESC
        """, (parent_id,))
        rows = await cursor.fetchall()
        require_parent_consent(rows[0] if rows else None)
        return [
            TextbookOut(
                id=r["id"],
                parent_id=r["parent_id"],
                grade=r["grade"],
                subject_tag=r["subject_tag"],
                title=r["title"],
                ncert_code=r["ncert_code"],
                storage_path=r["storage_path"],
                page_count=r["page_count"],
                created_at=str(r["created_at"])
            )
            for r in rows if r["id"] is not None
        ]
    finally:
        await db.close()

@router.delete("/textbooks/{id}")
async def delete_textbook(id: str, parent: dict = Depends(get_current_parent)):
    db = await get_db()
    try:
        await lock_for_update(db, "SELECT id FROM textbooks WHERE id = ? AND parent_id = ?", (id, parent["id"]))
        book = await verify_textbook_ownership(id, parent["id"], db)
        await lock_for_update(db, "SELECT id FROM topics WHERE textbook_id = ? ORDER BY id", (id,))
        running = await db.execute("SELECT 1 FROM topics WHERE textbook_id = ? AND status = 'generating' LIMIT 1", (id,))
        if await running.fetchone():
            raise HTTPException(409, "A lesson is being prepared. Try deleting this textbook when it finishes.")

        pdf = await local_pdf_for_deletion(db, book)
        # Foreign keys cascade to PDF blobs, topics, lessons and learner activity.
        await db.execute("DELETE FROM textbooks WHERE id = ? AND parent_id = ?", (id, parent["id"]))
        await db.commit()
    finally:
        await db.close()

    # Never remove a local file before the database commit succeeds.
    if pdf:
        try:
            await asyncio.to_thread(pdf.unlink, missing_ok=True)
        except OSError:
            return {"deleted": id, "warning": "The textbook was deleted, but its local PDF could not be removed."}
    return {"deleted": id}


@router.delete("/textbooks/{id}/chapters/{chapter_number}")
async def delete_chapter(id: str, chapter_number: int, current_topic_id: str,
                         parent: dict = Depends(get_current_parent)):
    """Delete all versions of the selected chapter, keeping the book and its other chapters."""
    return await _delete_material(id, chapter_number, current_topic_id, parent, whole_chapter=True)


@router.delete("/textbooks/{id}/chapters/{chapter_number}/topics/{topic_id}")
async def delete_topic(id: str, chapter_number: int, topic_id: str, last_topic: bool = False,
                       parent: dict = Depends(get_current_parent)):
    return await _delete_material(id, chapter_number, topic_id, parent, last_topic=last_topic)


async def _delete_material(id, chapter_number, current_topic_id, parent, *, whole_chapter=False, last_topic=False):
    db = await get_db()
    try:
        await lock_for_update(db, "SELECT id FROM textbooks WHERE id = ? AND parent_id = ?", (id, parent["id"]))
        await verify_textbook_ownership(id, parent["id"], db)
        chapter = (id, chapter_number)
        await lock_for_update(db, "SELECT id FROM topics WHERE textbook_id = ? AND chapter_number = ? ORDER BY id",
                              chapter)
        rows = await db.execute("""SELECT id, status, topic_number, name FROM topics
                                   WHERE textbook_id = ? AND chapter_number = ?""", chapter)
        topics = await rows.fetchall()
        if not topics:
            raise HTTPException(404, "Chapter not found. Reload this book.")
        # A parent may have replaced this chapter with another under the same number.
        selected = next((t for t in topics if t["id"] == current_topic_id), None)
        if not selected:
            raise HTTPException(409, "This chapter has changed. Reload the book before deleting it.")
        if not whole_chapter:
            # Regeneration keeps the same numbered topics in successive versions.
            # Never delete an unrelated replacement that reused a number.
            matches = [t for t in topics if t["topic_number"] == selected["topic_number"]]
            if any(t["name"] != selected["name"] for t in matches) or last_topic != (len(matches) == len(topics)):
                raise HTTPException(409, "The topic list has changed. Reload this book before deleting.")
            if any(t["status"] == "generating" for t in matches):
                raise HTTPException(409, "This lesson is being prepared. Try again when it finishes.")
            if not last_topic:
                await db.execute("""DELETE FROM topics WHERE textbook_id = ? AND chapter_number = ?
                                    AND topic_number = ?""", (*chapter, selected["topic_number"]))
                # Rebuild only from the remaining topics' saved fragments.
                # Keep original PDF pages intact, including shared pages.
                await db.execute("UPDATE textbooks SET preserve_chapters = 1 WHERE id = ?", (id,))
                await db.commit()
                return {"deleted": current_topic_id, "chapter_deleted": False}
        if any(t["status"] == "generating" for t in topics):
            raise HTTPException(409, "A lesson is being prepared in this chapter. Try again when it finishes.")

        # Remove only the selected PDF's pages or the selected topics' ranges.
        # Adjacent chapters may share a page in a full textbook.
        await db.execute("""
            DELETE FROM source_pages WHERE textbook_id = ?
            AND (EXISTS (SELECT 1 FROM chapter_files f WHERE f.textbook_id = source_pages.textbook_id
                         AND f.chapter_number = ? AND source_pages.page_number BETWEEN f.start_page AND f.end_page)
              OR EXISTS (SELECT 1 FROM topics t WHERE t.textbook_id = source_pages.textbook_id
                         AND t.chapter_number = ? AND source_pages.page_number BETWEEN t.start_page AND t.end_page))
            AND NOT EXISTS (SELECT 1 FROM topics t WHERE t.textbook_id = source_pages.textbook_id
                            AND t.chapter_number != ? AND source_pages.page_number BETWEEN t.start_page AND t.end_page)
        """, (id, chapter_number, chapter_number, chapter_number))
        removed = await db.execute("DELETE FROM chapter_files WHERE textbook_id = ? AND chapter_number = ?", chapter)
        if not removed.rowcount:
            # Keep the original multi-chapter PDF intact. Future rebuilds must use
            # the surviving chapters' saved text instead of rediscovering chapters.
            await db.execute("UPDATE textbooks SET preserve_chapters = 1 WHERE id = ?", (id,))
        await db.execute("DELETE FROM topics WHERE textbook_id = ? AND chapter_number = ?", chapter)
        await db.execute("""DELETE FROM source_pages WHERE textbook_id = ?
            AND NOT EXISTS (SELECT 1 FROM topics WHERE textbook_id = ?)""", (id, id))
        await db.execute("""UPDATE textbooks SET page_count =
            (SELECT COUNT(*) FROM source_pages WHERE textbook_id = ?) WHERE id = ?""", (id, id))
        await db.commit()
        if not whole_chapter:
            return {"deleted": current_topic_id, "chapter_deleted": True}
        return {"deleted": chapter_number}
    finally:
        await db.close()


async def _check_unused_draft(db, textbook_id, current_topic_id):
    cursor = await db.execute("""
        SELECT t.id, t.status, t.flagged,
               EXISTS(SELECT 1 FROM lesson_bundles WHERE topic_id=t.id)
               OR EXISTS(SELECT 1 FROM questions WHERE topic_id=t.id)
               OR EXISTS(SELECT 1 FROM sessions WHERE topic_id=t.id) AS used
        FROM topics t WHERE t.textbook_id = ?
    """, (textbook_id,))
    topics = await cursor.fetchall()
    if not any(t["id"] == current_topic_id for t in topics):
        raise HTTPException(409, "The topic list has changed. Reload this book.")
    if any(t["status"] != "chunked" or t["used"] for t in topics):
        raise HTTPException(409, "This book already has lesson activity. Upload a fresh copy to rebuild topics.")
    return topics


@router.post("/textbooks/{id}/rebuild-topics")
async def rebuild_topics(id: str, current_topic_id: str, parent: dict = Depends(get_current_parent)):
    """Re-read a saved upload only while its outline is still an unused draft."""
    db = await get_db()
    try:
        book = await verify_textbook_ownership(id, parent["id"], db)
        original = await _check_unused_draft(db, id, current_topic_id)
        prepared = await plan_saved_textbook(db, id, book["title"], book["subject_tag"], book["grade"])
        # Inference can take time. Recheck under the write lock before replacing drafts.
        await lock_for_update(db, "SELECT id FROM textbooks WHERE id = ?", (id,))
        latest = await verify_textbook_ownership(id, parent["id"], db)
        if latest["page_count"] != book["page_count"]:
            raise HTTPException(409, "Chapters changed. Reload this book before rebuilding.")
        await lock_for_update(db, "SELECT id FROM topics WHERE textbook_id = ? ORDER BY id", (id,))
        topics = await _check_unused_draft(db, id, current_topic_id)
        if {t["id"] for t in topics} != {t["id"] for t in original}:
            raise HTTPException(409, "Chapters changed. Reload this book before rebuilding.")
        return await run_textbook_chunking_agent(
            id, book["grade"], book["subject_tag"], db,
            is_fallback_title=any(t["flagged"] for t in topics), prepared=prepared,
        )
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    finally:
        await db.close()


@router.get("/textbooks/{id}/topics", response_model=List[TopicOut])
async def list_topics_for_textbook(id: str, parent_id: str = Depends(authenticated_parent_id)):
    db = await get_db()
    try:
        cursor = await db.execute("""
            SELECT p.consent_given, b.id AS owned_book, t.* FROM profiles p
            LEFT JOIN textbooks b ON b.parent_id = p.id AND b.id = ? AND p.consent_given = 1
            LEFT JOIN topics t ON t.textbook_id = b.id
            WHERE p.id = ?
            ORDER BY t.chapter_number ASC, t.topic_number ASC, t.start_page ASC
        """, (id, parent_id))
        rows = await cursor.fetchall()
        require_parent_consent(rows[0] if rows else None)
        if rows[0]["owned_book"] is None:
            raise HTTPException(404, "Textbook not found or does not belong to the current parent")
        return [
            TopicOut(
                id=r["id"],
                textbook_id=r["textbook_id"],
                chapter_number=r["chapter_number"] if "chapter_number" in r.keys() else 1,
                chapter_title=r["chapter_title"] if "chapter_title" in r.keys() and r["chapter_title"] else r["chapter_name"],
                chapter_name=r["chapter_name"],
                topic_number=r["topic_number"] if "topic_number" in r.keys() else 1,
                name=r["name"],
                description=r["description"] if "description" in r.keys() else None,
                subject_tag=r["subject_tag"],
                start_page=r["start_page"],
                end_page=r["end_page"],
                status=r["status"],
                version=r["version"],
                flagged=bool(r["flagged"]) if "flagged" in r.keys() else False,
                flag_reason=r["flag_reason"] if "flag_reason" in r.keys() else None,
                created_at=str(r["created_at"])
            )
            for r in rows if r["id"] is not None
        ]
    finally:
        await db.close()

@router.get("/topics/{id}", response_model=TopicOut)
async def get_topic(id: str, parent: dict = Depends(get_current_parent)):
    db = await get_db()
    try:
        topic = await verify_topic_ownership(id, parent["id"], db)
        source_text = "\n\n".join((await get_topic_pages(db, topic)).values())
        return TopicOut(
            id=topic["id"],
            textbook_id=topic["textbook_id"],
            chapter_number=topic["chapter_number"] if "chapter_number" in topic.keys() else 1,
            chapter_title=topic["chapter_title"] if "chapter_title" in topic.keys() and topic["chapter_title"] else topic["chapter_name"],
            chapter_name=topic["chapter_name"],
            topic_number=topic["topic_number"] if "topic_number" in topic.keys() else 1,
            name=topic["name"],
            description=topic["description"] if "description" in topic.keys() else None,
            subject_tag=topic["subject_tag"],
            start_page=topic["start_page"],
            end_page=topic["end_page"],
            status=topic["status"],
            version=topic["version"], word_count=count_words(source_text), source_text=source_text,
            flagged=bool(topic["flagged"]) if "flagged" in topic.keys() else False,
            flag_reason=topic["flag_reason"] if "flag_reason" in topic.keys() else None,
            created_at=str(topic["created_at"])
        )
    finally:
        await db.close()

@router.post("/topics/{id}/generate")
async def trigger_generation(
    id: str,
    background_tasks: BackgroundTasks,
    parent: dict = Depends(get_current_parent),
    only_if_missing: bool = False,
):
    db = await get_db()
    try:
        if only_if_missing:
            # Two learners may start the same unprepared topic at once.
            await lock_for_update(db, "SELECT id FROM topics WHERE id = ?", (id,))
        topic = await verify_topic_ownership(id, parent["id"], db)
        prev_status = topic["status"]
        if prev_status == "generating":
            return {"message": "Generation already running", "topic_id": id, "status": "generating"}
        if only_if_missing:
            # A stale picker must never trigger a replacement chapter.
            bundle = await db.execute("SELECT id FROM lesson_bundles WHERE topic_id = ?", (id,))
            if await bundle.fetchone():
                return {"message": "Lesson already prepared", "topic_id": id, "status": "ready"}
        elif prev_status == "approved":
            in_progress = await db.execute("SELECT id FROM topics WHERE textbook_id = ? AND chapter_number = ? AND status = 'generating'", (topic["textbook_id"], topic["chapter_number"]))
            if await in_progress.fetchone():
                raise HTTPException(status_code=409, detail="A replacement version is already generating")
            textbook_cursor = await db.execute("SELECT grade FROM textbooks WHERE id = ?", (topic["textbook_id"],))
            grade = (await textbook_cursor.fetchone())["grade"]
            rerun = await run_textbook_chunking_agent(topic["textbook_id"], grade, topic["subject_tag"], db,
                                                     chapter_number=topic["chapter_number"])
            for replacement in rerun["topics"]:
                await db.execute("UPDATE topics SET status = 'generating' WHERE id = ?", (replacement["id"],))
                background_tasks.add_task(background_generate_lesson_and_quizzes, replacement["id"], "needs_review")
            await db.commit()
            return {"message": "Chapter regeneration started; approved version remains live", "topic_id": rerun["topics"][0]["id"],
                    "topic_ids": [replacement["id"] for replacement in rerun["topics"]], "status": "generating"}

        # Mark as generating
        updated = await db.execute("UPDATE topics SET status = 'generating' WHERE id = ? AND status = ?", (id, prev_status))
        if not updated.rowcount:
            raise HTTPException(409, "The topic list has changed. Reload this book.")
        await db.commit()

        background_tasks.add_task(background_generate_lesson_and_quizzes, id, prev_status)
        return {"message": "Generation started in background", "topic_id": id, "status": "generating"}
    finally:
        await db.close()

@router.get("/topics/{id}/agent-steps", response_model=List[AgentStepOut])
async def get_agent_steps(id: str, parent: dict = Depends(get_current_parent)):
    db = await get_db()
    try:
        await verify_topic_ownership(id, parent["id"], db)
        cursor = await db.execute("""
            SELECT * FROM agent_steps WHERE topic_id = ? ORDER BY created_at ASC, step_num ASC
        """, (id,))
        rows = await cursor.fetchall()

        if not rows:
            # Check if there are textbook-level chunking steps associated with other topics of the same textbook
            top_cur = await db.execute("SELECT textbook_id FROM topics WHERE id = ?", (id,))
            top_row = await top_cur.fetchone()
            if top_row:
                tb_id = top_row["textbook_id"]
                cursor = await db.execute("""
                    SELECT s.* FROM agent_steps s
                    JOIN topics t ON s.topic_id = t.id
                    WHERE t.textbook_id = ?
                    ORDER BY s.created_at ASC, s.step_num ASC
                """, (tb_id,))
                rows = await cursor.fetchall()

        result = []
        for r in rows:
            args_val = json.loads(r["args_json"]) if isinstance(r["args_json"], str) else r["args_json"]
            result.append(AgentStepOut(
                id=r["id"],
                run_id=r["run_id"],
                topic_id=r["topic_id"] or id,
                agent_name=r["agent_name"],
                step_num=r["step_num"],
                tool_name=r["tool_name"],
                args_json=args_val or {},
                result_summary=r["result_summary"] or "",
                created_at=str(r["created_at"])
            ))
        return result
    finally:
        await db.close()

@router.get("/topics/{id}/lesson-bundle")
async def get_lesson_bundle(id: str, parent: dict = Depends(get_current_parent)):
    db = await get_db()
    try:
        await verify_topic_ownership(id, parent["id"], db)
        cursor = await db.execute("SELECT * FROM lesson_bundles WHERE topic_id = ?", (id,))
        row = await cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Lesson bundle not generated yet")
        return {
            "id": row["id"],
            "topic_id": row["topic_id"],
            "scenes_json": json.loads(row["scenes_json"]),
            "revision_bullets_json": json.loads(row["revision_bullets_json"]),
            "mini_game_config": json.loads(row["mini_game_config"]),
            "status": row["status"]
        }
    finally:
        await db.close()

@router.patch("/topics/{id}/lesson-bundle")
async def update_lesson_bundle(
    id: str,
    patch: LessonBundlePatch,
    parent: dict = Depends(get_current_parent)
):
    db = await get_db()
    try:
        await verify_topic_ownership(id, parent["id"], db)
        cursor = await db.execute("SELECT * FROM lesson_bundles WHERE topic_id = ?", (id,))
        row = await cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Lesson bundle not found")

        scenes = json.dumps(patch.scenes_json) if patch.scenes_json is not None else row["scenes_json"]
        bullets = json.dumps(patch.revision_bullets_json) if patch.revision_bullets_json is not None else row["revision_bullets_json"]
        mini_game = json.dumps(patch.mini_game_config) if patch.mini_game_config is not None else row["mini_game_config"]

        await db.execute("""
            UPDATE lesson_bundles
            SET scenes_json = ?, revision_bullets_json = ?, mini_game_config = ?
            WHERE topic_id = ?
        """, (scenes, bullets, mini_game, id))
        await db.commit()
        return {"message": "Lesson bundle updated"}
    finally:
        await db.close()

@router.get("/topics/{id}/questions")
async def get_topic_questions(id: str, parent: dict = Depends(get_current_parent)):
    db = await get_db()
    try:
        await verify_topic_ownership(id, parent["id"], db)
        cursor = await db.execute("""
            SELECT * FROM questions WHERE topic_id = ? ORDER BY question_type ASC, created_at ASC
        """, (id,))
        rows = await cursor.fetchall()
        result = []
        for r in rows:
            q_data = json.loads(r["question_data"]) if isinstance(r["question_data"], str) else r["question_data"]
            result.append({
                "id": r["id"],
                "topic_id": r["topic_id"],
                "question_type": r["question_type"],
                "question_data": q_data,
                "correct_answer": r["correct_answer"],
                "hint_text": r["hint_text"],
                "explanation_text": r["explanation_text"],
                "source_page": r["source_page"],
                "status": r["status"],
                "flagged": bool(r["flagged"]),
                "flag_reason": r["flag_reason"]
            })
        return result
    finally:
        await db.close()

@router.patch("/questions/{id}")
async def patch_question(
    id: str,
    patch: QuestionPatch,
    parent: dict = Depends(get_current_parent)
):
    db = await get_db()
    try:
        cursor = await db.execute("""
            SELECT q.*, t.textbook_id FROM questions q
            JOIN topics t ON q.topic_id = t.id
            JOIN textbooks tb ON t.textbook_id = tb.id
            WHERE q.id = ? AND tb.parent_id = ?
        """, (id, parent["id"]))
        row = await cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Question not found")

        q_data = json.loads(row["question_data"])
        if patch.question_text is not None:
            q_data["question_text"] = patch.question_text
        if patch.options is not None:
            q_data["options"] = patch.options
        
        corr_ans = patch.correct_answer if patch.correct_answer is not None else row["correct_answer"]
        hint = patch.hint_text if patch.hint_text is not None else row["hint_text"]
        expl = patch.explanation_text if patch.explanation_text is not None else row["explanation_text"]
        src_page = patch.source_page if patch.source_page is not None else row["source_page"]

        # If edited, clear the flagged state
        await db.execute("""
            UPDATE questions
            SET question_data = ?, correct_answer = ?, hint_text = ?, explanation_text = ?, source_page = ?, flagged = 0, flag_reason = NULL
            WHERE id = ?
        """, (json.dumps(q_data), corr_ans, hint, expl, src_page, id))
        await db.commit()
        return {"message": "Question updated successfully"}
    finally:
        await db.close()

@router.delete("/questions/{id}")
async def delete_question(id: str, parent: dict = Depends(get_current_parent)):
    db = await get_db()
    try:
        cursor = await db.execute("""
            SELECT q.*, t.textbook_id FROM questions q
            JOIN topics t ON q.topic_id = t.id
            JOIN textbooks tb ON t.textbook_id = tb.id
            WHERE q.id = ? AND tb.parent_id = ?
        """, (id, parent["id"]))
        row = await cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Question not found")

        await db.execute("DELETE FROM questions WHERE id = ?", (id,))
        await db.commit()
        return {"message": "Question deleted"}
    finally:
        await db.close()

@router.get("/topics/{id}/source-pages", response_model=List[SourcePageOut])
async def get_topic_source_pages(id: str, parent: dict = Depends(get_current_parent)):
    """Parent-only endpoint for source text popovers during review."""
    db = await get_db()
    try:
        topic = await verify_topic_ownership(id, parent["id"], db)
        cursor = await db.execute("""
            SELECT * FROM source_pages
            WHERE textbook_id = ? AND page_number BETWEEN ? AND ?
            ORDER BY page_number ASC
        """, (topic["textbook_id"], topic["start_page"], topic["end_page"]))
        rows = await cursor.fetchall()
        topic_pages = await get_topic_pages(db, topic)
        return [
            SourcePageOut(
                id=r["id"],
                textbook_id=r["textbook_id"],
                topic_id=r["topic_id"],
                page_number=r["page_number"],
                text=topic_pages.get(r["page_number"], r["text"])
            )
            for r in rows
        ]
    finally:
        await db.close()

@router.post("/topics/{id}/approve")
async def approve_topic(id: str, parent: dict = Depends(get_current_parent)):
    """
    Approves the topic so it appears on the Student Dashboard.
    Strictly enforces that Set A and Set B each have exactly 10 questions.
    """
    db = await get_db()
    try:
        await verify_topic_ownership(id, parent["id"], db)

        # Count Set A questions
        cursor_a = await db.execute(
            "SELECT COUNT(*) as count FROM questions WHERE topic_id = ? AND question_type = 'quiz_a'",
            (id,)
        )
        count_a = (await cursor_a.fetchone())["count"]

        # Count Set B questions
        cursor_b = await db.execute(
            "SELECT COUNT(*) as count FROM questions WHERE topic_id = ? AND question_type = 'quiz_b'",
            (id,)
        )
        count_b = (await cursor_b.fetchone())["count"]

        if count_a != 10 or count_b != 10:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Cannot approve topic: Quiz Set A has {count_a}/10 questions, and Quiz Set B has {count_b}/10 questions. "
                    "Each set must contain exactly 10 questions. Please edit questions instead of deleting, or regenerate the lesson."
                )
            )

        # Update topic status to 'approved'
        await db.execute("UPDATE topics SET status = 'approved' WHERE id = ?", (id,))
        await db.commit()
        return {"message": "Topic approved successfully", "topic_id": id, "status": "approved"}
    finally:
        await db.close()
