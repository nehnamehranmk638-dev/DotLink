import asyncio
import json
import re
import uuid
from typing import Dict, Any, List, Optional
from app.models.schemas import (
    CurriculumHierarchySubmission,
    ChapterChunk,
    SubTopicChunk
)
from app.agents.loop import log_agent_step
from app.agents.semantic_outline import infer_chapters
from app.agents.tools import split_sections, count_words
from app.agents.topic_source import get_topic_pages
from app.services.pdf_ncert import find_running_headers_and_footers, is_toc_page_text, restore_heading_spacing


_PRINT_MARK = re.compile(
    r"(?:^|\s)\S*\.indd(?:\s|$)|^reprint(?:ed)?\s+(?:19|20)\d\d\b|"
    r"^\d{1,2}[-/]\w{2,9}[-/]\d{2,4}\s+\d{1,2}:\d\d:\d\d\b", re.I
)

def _lesson_pages(pages, running):
    """Strip navigation at page edges without dropping numbers from tables or examples."""
    result = []
    in_answers = False
    for page in pages:
        if is_toc_page_text(page["text"]):
            continue
        lines = [line for line in page["text"].strip().splitlines() if not _PRINT_MARK.search(line.strip())]
        cleaned = []
        for index, line in enumerate(lines):
            norm = " ".join(line.lower().split())
            if index < 3 or index >= len(lines) - 3:
                if re.fullmatch(r"\d+\s+.{1,60}\b(?:grade|class)\s+\d+", norm):
                    continue
                if norm == "back to contents" or re.fullmatch(r"page\s+\d+(?:\s+of\s+\d+)?", norm):
                    continue
                if norm == str(page["page_number"]) and (not cleaned or index == len(lines) - 1):
                    continue
                if norm in running and ("|" in norm or re.search(r"\b(?:grade|class)\s+\d+", norm)):
                    continue
            cleaned.append(line)
        text = "\n".join(cleaned).strip()
        text = re.sub(r"(?im)^note\s+to\s+the\s+teacher\b", "Note to the teacher", text)
        if re.match(r"^(?:answer keys?|answers to exercises|solutions to exercises|glossary)\s*:?\s*(?:\n|$)", text, re.I):
            in_answers = True
        if in_answers:
            if not re.match(r"^(?:chapter|unit|lesson|theme|part)\s*\d+", text, re.I):
                continue
            in_answers = False
        if text:
            result.append({"page_number": page["page_number"], "text": text})
    return result


def extract_curriculum_structure(
    pages_rows: List[Dict[str, Any]],
    textbook_title: str,
    subject_tag: str
) -> CurriculumHierarchySubmission:
    """
    Pass 1: Entire document scan to discover all chapter/unit boundaries.
    Handles explicit chapter headers ('Chapter 1: ...', 'Unit 1: ...', '1. Together We Can'),
    multi-line headings ('Unit 1: My Land\\n1. Together We Can'), ToC listings, and running header filtering.
    Pass 2: Content-aware pedagogical section chunking per chapter.
    """
    running_headers = find_running_headers_and_footers(pages_rows)
    content_pages = _lesson_pages(pages_rows, running_headers)
    outline, _ = _structure(content_pages, running_headers, textbook_title, subject_tag)
    return outline


def _structure(content_pages, running_headers, textbook_title, subject_tag):
    if not content_pages:
        raise ValueError("No lesson text found outside the contents pages.")

    chap_re = re.compile(r'^(?:Chapter|Unit|Lesson|Theme|Part)\s*(\d+)(?:[:\s\.\-–—]+([^\n\r]+))?$', re.IGNORECASE)
    num_title_re = re.compile(r'^(\d+)[\.\s\-–—]+([A-Z][A-Za-z0-9\s,\-–—\']{2,60})$')
    label_counts = [
        sum(bool(chap_re.match(line.strip())) for line in page["text"].splitlines())
        for page in content_pages
    ]
    has_chapter_labels = any(label_counts)
    compact_headers = {"".join(h.split()).casefold() for h in running_headers}

    detected_chapters = []

    for page_index, p in enumerate(content_pages):
        p_num = p['page_number']
        raw_lines = [l.strip() for l in p['text'].splitlines() if l.strip()]
        clean_lines = []
        for l in raw_lines:
            norm = re.sub(r'\s+', ' ', l).strip().lower()
            if norm in running_headers and not chap_re.match(l):
                continue
            if re.match(r'^(?:page\s*)?\d+$', l, re.IGNORECASE):
                continue
            clean_lines.append(l)

        # Inspect top lines of page for chapter boundaries
        chap_match = None
        for idx, line in enumerate(clean_lines[:6]):
            m = chap_re.match(line)
            nm = num_title_re.match(line)
            if m:
                c_num = int(m.group(1))
                c_title = m.group(2).strip() if m.group(2) else ""
                # Check next lines for story title or sub-title
                for next_line in clean_lines[idx+1:idx+4]:
                    sm = num_title_re.match(next_line)
                    if sm and (not c_title or line.lower().startswith("unit")):
                        story_title = sm.group(2).strip()
                        c_title = story_title or c_title
                        break
                    elif not c_title and len(next_line.split()) <= 8 and not re.match(r'^(?:let us|activity|exercise|problem)\b', next_line, re.IGNORECASE):
                        c_title = next_line
                        break
                chap_match = (c_num, c_title or f"Chapter {c_num}")
                break
            elif nm and (not has_chapter_labels or "".join(nm.group(2).split()).casefold() in compact_headers):
                c_num = int(nm.group(1))
                c_title = nm.group(2).strip()
                # Check if this could be a chapter start
                expected_num = (detected_chapters[-1]['chapter_number'] + 1) if detected_chapters else 1
                if c_num == expected_num and idx == 0:
                    if not re.match(r'^(?:let us|activity|exercise|problem|worked example|try this)\b', c_title, re.IGNORECASE):
                        chap_match = (c_num, c_title)
                        break

        if chap_match:
            c_num, c_title = chap_match
            c_title = re.sub(r'^(?:Chapter|Unit|Lesson|Theme|Part)\s*[\d\.\-:]+\s*', '', c_title, flags=re.IGNORECASE).strip()
            c_title = re.sub(r'^\d+\.?\s*', '', c_title).strip()
            c_title = re.sub(r'[:\s#*_\-]+$', '', c_title).strip()
            if c_num < 1:
                continue
            if len(c_title) < 2:
                c_title = f"Chapter {c_num}"

            if detected_chapters and detected_chapters[-1]['chapter_number'] == c_num and detected_chapters[-1]['chapter_title'].lower() == c_title.lower():
                # Repeated header on subsequent page of the same chapter
                pass
            else:
                if detected_chapters:
                    detected_chapters[-1]['end_page'] = content_pages[page_index - 1]['page_number']
                detected_chapters.append({
                    'chapter_number': c_num,
                    'chapter_title': c_title,
                    'start_page': p_num,
                    'end_page': p_num,
                    'topics': []
                })

    # If no chapters detected, treat entire content as single chapter
    if not detected_chapters:
        start_p = content_pages[0]['page_number']
        end_p = content_pages[-1]['page_number']
        detected_chapters = [{
            'chapter_number': 1,
            'chapter_title': textbook_title,
            'start_page': start_p,
            'end_page': end_p,
            'topics': []
        }]

    # Adjust end page of the last chapter
    detected_chapters[-1]['end_page'] = content_pages[-1]['page_number']

    # Pass 2: Partition each chapter into sub-topics using content-aware split_sections
    for c in detected_chapters:
        c_pages = [p for p in content_pages if c['start_page'] <= p['page_number'] <= c['end_page']]
        c['chapter_title'] = restore_heading_spacing(c['chapter_title'], c_pages)
        section_topics = split_sections(c_pages, chapter_title=c['chapter_title'], chapter_number=c['chapter_number'])
        c['topics'] = section_topics

    final_chapters = []
    for c in detected_chapters:
        sub_topics = [SubTopicChunk(**t) for t in c['topics']]
        final_chapters.append(ChapterChunk(
            chapter_number=c['chapter_number'],
            chapter_title=c['chapter_title'],
            start_page=c['start_page'],
            end_page=c['end_page'],
            topics=sub_topics
        ))

    # When chapters share a page, the page-based outline cannot separate them.
    reliable = has_chapter_labels and max(label_counts) == 1 and sum(label_counts) == len(final_chapters)
    return CurriculumHierarchySubmission(subject_tag=subject_tag, chapters=final_chapters), reliable


async def plan_textbook(pages, title, subject, grade, *, fixed_number=None):
    running = find_running_headers_and_footers(pages)
    content = _lesson_pages(pages, running)
    if fixed_number is not None:
        if not content:
            raise ValueError("No readable chapter content found.")
        title = restore_heading_spacing(title, content)
        parts = await asyncio.to_thread(split_sections, content, chapter_title=title, chapter_number=fixed_number)
        chapter = ChapterChunk(chapter_number=fixed_number, chapter_title=title,
                               start_page=content[0]["page_number"], end_page=content[-1]["page_number"],
                               topics=parts)
        baseline = CurriculumHierarchySubmission(subject_tag=subject, chapters=[chapter])
        if len(parts) == 1 and chapter.topics[0].word_count <= 90:
            chapter.topics[0].name = title
            return baseline, "structure"
        labelled = True
    else:
        baseline, labelled = await asyncio.to_thread(_structure, content, running, title, subject)
    # Plain numbered exercises are weak evidence of a chapter. In the absence of
    # explicit labels allow the model to see the entire sequence, including page 1.
    numbers = [ch.chapter_number for ch in baseline.chapters]
    if numbers != sorted(set(numbers)):
        labelled = False
        for index, chapter in enumerate(baseline.chapters, 1):
            chapter.chapter_number = index
    sections = baseline.chapters if labelled else [None]
    slots = asyncio.Semaphore(2)

    async def analyze(section):
        if section and len(section.topics) > 1 and all(t.numbered_section for t in section.topics):
            return [section], "structure"
        source = content
        if section:
            source = [p for p in content if section.start_page <= p["page_number"] <= section.end_page]
        async with slots:
            inferred = await infer_chapters(
                source, subject, grade,
                fixed_chapter=section.chapter_title if section else "",
                first_number=section.chapter_number if section else 1,
            )
        if inferred:
            return inferred, "ai"
        fallback = [section] if section else baseline.chapters
        for ch in fallback:
            for topic in ch.topics:
                topic.decision_trace = "AI unavailable or unverified. " + topic.decision_trace
        return fallback, "fallback"

    results = await asyncio.gather(*(analyze(section) for section in sections))
    chapters = [chapter for group, _ in results for chapter in group]
    methods = {method for _, method in results}
    method = next(m for m in ("fallback", "ai", "structure") if m in methods)
    return CurriculumHierarchySubmission(subject_tag=subject, chapters=chapters), method


async def _saved_chapter(db, textbook_id, chapter_number, subject):
    """Regeneration must keep the exact same boundaries, even across model changes."""
    cursor = await db.execute("""
        SELECT * FROM topics WHERE textbook_id = ? AND chapter_number = ?
        AND version = (SELECT MAX(version) FROM topics WHERE textbook_id = ?
                       AND chapter_number = ? AND status = 'approved')
        ORDER BY topic_number
    """, (textbook_id, chapter_number, textbook_id, chapter_number))
    rows = await cursor.fetchall()
    if not rows:
        raise ValueError("Chapter not found in saved topics")
    topics = []
    for row in rows:
        pages = await get_topic_pages(db, row)
        text = "\n".join(pages.values())
        topics.append(SubTopicChunk(
            topic_number=row["topic_number"], name=row["name"], summary=row["description"] or row["name"],
            start_page=row["start_page"], end_page=row["end_page"], text=text, word_count=count_words(text),
            source_pages=[{"page_number": n, "text": value} for n, value in pages.items()],
            decision_trace="Reused the saved chapter outline for regeneration.",
        ))
    chapter = ChapterChunk(
        chapter_number=chapter_number, chapter_title=rows[0]["chapter_title"] or rows[0]["chapter_name"],
        start_page=topics[0].start_page, end_page=topics[-1].end_page, topics=topics
    )
    return CurriculumHierarchySubmission(subject_tag=subject, chapters=[chapter])


async def _remaining_chapter_plans(db, textbook_id, pages, subject, grade):
    """Rebuild edited books from surviving topic fragments, even on shared pages."""
    cursor = await db.execute("""
        SELECT t.chapter_number, t.chapter_title, t.chapter_name, t.start_page, t.end_page, s.args_json
        FROM topics t LEFT JOIN agent_steps s ON s.topic_id = t.id AND s.tool_name = 'topic_source'
        WHERE t.textbook_id = ? ORDER BY t.chapter_number, t.topic_number
    """, (textbook_id,))
    chapters = {}
    for row in await cursor.fetchall():
        title = row["chapter_title"] or row["chapter_name"]
        _, fragments = chapters.setdefault(row["chapter_number"], (title, {}))
        if row["args_json"]:
            for p in json.loads(row["args_json"])["pages"]:
                fragments.setdefault(p["page_number"], []).append(p["text"])
        else:
            # Legacy uploads only stored page ranges, without topic snapshots.
            for p in pages:
                if row["start_page"] <= p["page_number"] <= row["end_page"]:
                    fragments.setdefault(p["page_number"], [p["text"]])
    plans = []
    for number, (title, fragments) in chapters.items():
        source = [{"page_number": n, "text": "\n".join(text)} for n, text in sorted(fragments.items())]
        plans.append(await plan_textbook(source, title, subject, grade, fixed_number=number))
    return plans


async def plan_saved_textbook(db, textbook_id, title, subject, grade):
    cursor = await db.execute("""
        SELECT page_number, text FROM source_pages WHERE textbook_id = ? ORDER BY page_number
    """, (textbook_id,))
    pages = await cursor.fetchall()
    book = await db.execute("SELECT preserve_chapters FROM textbooks WHERE id = ?", (textbook_id,))
    # A rebuild must respect the parent's chapter boundaries, even if PDFs
    # were added out of order or after a complete textbook.
    if (await book.fetchone())["preserve_chapters"]:
        plans = await _remaining_chapter_plans(db, textbook_id, pages, subject, grade)
        segments = []
    else:
        files = await db.execute("""SELECT chapter_number, chapter_title, start_page, end_page
            FROM chapter_files WHERE textbook_id = ? ORDER BY start_page""", (textbook_id,))
        segments = await files.fetchall()
        plans = []
        original = [p for p in pages if not segments or p["page_number"] < segments[0]["start_page"]]
        if original:
            plans.append(await plan_textbook(original, title, subject, grade))
    for part in segments:
        source = [p for p in pages if part["start_page"] <= p["page_number"] <= part["end_page"]]
        plans.append(await plan_textbook(source, part["chapter_title"], subject, grade,
                                         fixed_number=part["chapter_number"]))
    if not plans:
        raise ValueError("No chapters remain. Add a chapter to this textbook first.")
    return combine_plans(plans, subject)


def combine_plans(plans, subject):
    chapters = sorted([ch for outline, _ in plans for ch in outline.chapters], key=lambda ch: ch.chapter_number)
    if len({ch.chapter_number for ch in chapters}) != len(chapters):
        raise ValueError("Two chapters have the same number. The current book is unchanged.")
    methods = {method for _, method in plans}
    method = next(m for m in ("fallback", "ai", "structure") if m in methods)
    return CurriculumHierarchySubmission(subject_tag=subject, chapters=chapters), method

async def run_textbook_chunking_agent(
    textbook_id: str,
    grade: int,
    subject_tag: str,
    db,
    chapter_number: Optional[int] = None,
    is_fallback_title: bool = False,
    prepared=None,
    append=False,
) -> Dict[str, Any]:
    """
    Executes Agent 1 (Textbook Chunking Agent):
    Analyzes textbook pages and organizes into:
    - Level 1: Chapters (Chapter Number, Chapter Title, Start Page, End Page)
    - Level 2: Sub-Topics under each Chapter (Topic Number, Title, Summary, Start Page, End Page)
    Derive the outline directly from the stored text on each page.
    """
    run_id = str(uuid.uuid4())

    # Fetch textbook title
    tb_cursor = await db.execute("SELECT title FROM textbooks WHERE id = ?", (textbook_id,))
    tb_row = await tb_cursor.fetchone()
    textbook_title = tb_row["title"] if tb_row else f"{subject_tag} Grade {grade}"

    if chapter_number is not None:
        hierarchy_result = await _saved_chapter(db, textbook_id, chapter_number, subject_tag)
        method = "saved"
    else:
        hierarchy_result, method = prepared or await plan_saved_textbook(db, textbook_id, textbook_title, subject_tag, grade)

    # Log trace decision lines and boundary rules for each chapter in plain words
    step_ctr = 1
    for chapter in hierarchy_result.chapters:
        num_topics = len(chapter.topics)
        boundary_rules = [t.decision_trace for t in chapter.topics]
        await log_agent_step(
            db, run_id, None, "chunking_agent", step_ctr, "split_sections",
            {
                "chapter_number": chapter.chapter_number,
                "chapter_title": chapter.chapter_title,
                "topics_count": num_topics,
                "boundary_rules": boundary_rules,
                "sub_topics": [{"topic_number": t.topic_number, "name": t.name, "rule": t.decision_trace} for t in chapter.topics]
            },
            f"Chapter {chapter.chapter_number} ('{chapter.chapter_title}') partitioned into {num_topics} sub-topics. Boundary rules: {'; '.join(dict.fromkeys(boundary_rules))}",
            commit=False,
        )
        step_ctr += 1

    # Existing data preservation:
    # Do not delete approved content. If chapter already generated with old split, keep as-is until parent re-runs.
    # New output from a re-run shows as a new version needing parent approval, old approved version stays live.
    cursor_app = await db.execute("SELECT id FROM topics WHERE textbook_id = ? AND status = 'approved'", (textbook_id,))
    approved_rows = await cursor_app.fetchall()
    has_approved = len(approved_rows) > 0

    cursor_v = await db.execute("SELECT MAX(version) as max_v FROM topics WHERE textbook_id = ?", (textbook_id,))
    v_row = await cursor_v.fetchone()
    current_max_v = (v_row["max_v"] or 1) if v_row else 1

    if append:
        # New chapter IDs start at version 1. Never rewrite sibling topics.
        topic_version = 1
        initial_status = 'chunked'
    elif has_approved:
        # Keep existing approved content untouched! Delete only unapproved drafts of this textbook.
        await db.execute("DELETE FROM topics WHERE textbook_id = ? AND status != 'approved' AND (? IS NULL OR chapter_number = ?)", (textbook_id, chapter_number, chapter_number))
        topic_version = current_max_v + 1
        initial_status = 'needs_review'
    else:
        # Clean unapproved draft topics for this textbook
        await db.execute("DELETE FROM topics WHERE textbook_id = ? AND (? IS NULL OR chapter_number = ?)", (textbook_id, chapter_number, chapter_number))
        topic_version = 1
        initial_status = 'chunked'

    flag_val = 1 if is_fallback_title else 0
    flag_reason_val = 'Title could not be extracted from content — used filename, please verify' if is_fallback_title else None

    # Persist topics hierarchically to topics table
    created_topics = []
    topic_rows, snapshots = [], []
    for chapter in hierarchy_result.chapters:
        for topic_item in chapter.topics:
            top_id = str(uuid.uuid4())
            topic_rows.append((
                top_id, textbook_id, chapter.chapter_number, chapter.chapter_title, chapter.chapter_title,
                topic_item.topic_number, topic_item.name, topic_item.summary, hierarchy_result.subject_tag,
                topic_item.start_page, topic_item.end_page, initial_status, topic_version, flag_val, flag_reason_val
            ))

            # Snapshot exact topic fragments in existing JSON; approved source links stay untouched.
            snapshot = {"pages": topic_item.source_pages, "text": topic_item.text, "word_count": topic_item.word_count}
            snapshots.append((str(uuid.uuid4()), run_id, top_id, step_ctr, json.dumps(snapshot),
                              topic_item.decision_trace[:500]))

            created_topics.append({
                "id": top_id,
                "textbook_id": textbook_id,
                "chapter_number": chapter.chapter_number,
                "chapter_title": chapter.chapter_title,
                "chapter_name": chapter.chapter_title,
                "topic_number": topic_item.topic_number,
                "name": topic_item.name,
                "description": topic_item.summary,
                "subject_tag": hierarchy_result.subject_tag,
                "start_page": topic_item.start_page,
                "end_page": topic_item.end_page,
                "status": initial_status,
                "version": topic_version, "word_count": topic_item.word_count, "text": topic_item.text,
                "flagged": bool(flag_val),
                "flag_reason": flag_reason_val
            })

    # Link Agent 1 step logs to the first created topic
    if created_topics:
        await db.executemany("""
            INSERT INTO topics (id, textbook_id, chapter_number, chapter_title, chapter_name,
                topic_number, name, description, subject_tag, start_page, end_page, status, version, flagged, flag_reason)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, topic_rows)
        await db.executemany("""
            INSERT INTO agent_steps (id, run_id, topic_id, agent_name, step_num, tool_name, args_json, result_summary)
            VALUES (?, ?, ?, 'chunking_agent', ?, 'topic_source', ?, ?)
        """, snapshots)
        first_topic_id = created_topics[0]["id"]
        await db.execute("""
            UPDATE agent_steps SET topic_id = ?
            WHERE run_id = ? AND topic_id IS NULL
        """, (first_topic_id, run_id))
    await db.commit()

    return {
        "textbook_id": textbook_id,
        "outline_method": method,
        "title": textbook_title,
        "subject_tag": hierarchy_result.subject_tag,
        "chapters": [c.model_dump() for c in hierarchy_result.chapters],
        "topics": created_topics
    }
