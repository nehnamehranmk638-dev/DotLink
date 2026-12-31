import io
import json
import uuid
from pathlib import Path

import pytest
from httpx import AsyncClient, ASGITransport

from app.db import get_db, init_db
from app.config import settings
from app.deps import create_access_token
from app.main import app
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject


@pytest.fixture
async def family():
    await init_db()
    db = await get_db()
    parent, learner = str(uuid.uuid4()), str(uuid.uuid4())
    await db.execute("INSERT INTO profiles (id,name,email,consent_given) VALUES (?, 'Parent', ?, 1)", (parent, parent + '@test.example'))
    await db.execute("INSERT INTO children (id,parent_id,name,age,grade,mascot_name) VALUES (?,?,'Child',9,4,'Luna')", (learner,parent))
    await db.commit()
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                               headers={"Authorization": "Bearer " + create_access_token({"sub": parent})}) as client:
            yield client, learner, db
    finally:
        await db.close()


def pdf(title):
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=800)
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica')})
    page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 12 Tf 50 700 Td ({title}) Tj 0 -20 Td (Read about animals, seasons, colours and the world around us.) Tj ET".encode())
    page[NameObject('/Contents')] = writer._add_object(stream)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


async def send(client, docs, book=None, subject="English"):
    fields = {"subject_tag": subject, "grade": 4, "chapters": json.dumps(
        [{"number": n, "title": title} for n, title, _ in docs])}
    if book:
        fields["textbook_id"] = book
    else:
        fields["title"] = "Stories"
    return await client.post("/curriculum/upload-chapters", data=fields,
                             files=[("files", (f"{n}.pdf", body, "application/pdf")) for n, _, body in docs])


@pytest.mark.asyncio
async def test_delete_topic_safeguards_rebuild_and_last_topic(family):
    client, learner, db = family
    upload = (await send(client, [(1, "Rain", pdf("Chapter 1: Rain"))])).json()
    book, first = upload["textbook_id"], upload["topics"][0]["id"]
    other = str(uuid.uuid4())
    await db.execute("""INSERT INTO topics
        (id,textbook_id,chapter_number,chapter_name,topic_number,name,subject_tag,start_page,end_page,status)
        VALUES (?,?,1,'Rain',2,'Storms','English',1,1,'generating')""", (other, book))
    await db.execute("INSERT INTO sessions (id,child_id,topic_id,status) VALUES (?,?,?,'paused')",
                     (str(uuid.uuid4()), learner, other))
    await db.commit()
    url = f"/textbooks/{book}/chapters/1/topics/"
    assert (await client.delete(url + other)).status_code == 409
    assert (await client.delete(url + first + "?last_topic=true")).status_code == 409
    await db.execute("UPDATE topics SET status='chunked' WHERE id=?", (other,))
    await db.commit()
    assert (await client.delete(url + other)).json() == {"deleted": other, "chapter_deleted": False}
    assert (await client.delete(url + other)).status_code == 409
    assert not await (await db.execute("SELECT id FROM sessions WHERE topic_id=?", (other,))).fetchone()
    assert (await client.get(f"/topics/{first}/source-pages")).status_code == 200
    rebuilt = await client.post(f"/textbooks/{book}/rebuild-topics?current_topic_id={first}")
    assert rebuilt.status_code == 200, rebuilt.text
    topics = (await client.get(f"/textbooks/{book}/topics")).json()
    assert len(topics) == 1 and topics[0]["name"] != "Storms"
    last = url + topics[0]["id"]
    assert (await client.delete(last)).status_code == 409
    assert (await client.delete(last + "?last_topic=true")).json()["chapter_deleted"]
    assert (await client.get(f"/textbooks/{book}/topics")).json() == []
    assert (await client.get("/textbooks")).json()[0]["id"] == book


@pytest.mark.asyncio
async def test_study_session_reuses_matching_details_and_analytics_reads(family):
    from app.services.analytics_engine import calculate_parent_analytics
    client, learner, db = family
    topic = (await send(client, [(1, "Rain", pdf("Chapter 1: Rain"))])).json()["topics"][0]["id"]
    await db.execute("INSERT INTO lesson_bundles (id,topic_id,scenes_json) VALUES (?,?,?)",
                     (str(uuid.uuid4()), topic, '[{"title":"Heavy rain"}]'))
    await db.commit()
    response = await client.post("/sessions/start-or-resume", json={"child_id": learner, "topic_id": topic})
    assert response.status_code == 200, response.text
    started = response.json()
    details = (await client.get(f"/sessions/{started['session_id']}/details")).json()
    bundle = started.pop("lesson_bundle")
    assert details == {**started, **bundle}
    assert details["highlighted_words"][0]["word"] == "rain"
    assert details["scenes"][0]["activity"]["origin"] == "source"
    stored = await (await db.execute("SELECT scenes_json FROM lesson_bundles WHERE topic_id=?", (topic,))).fetchone()
    assert "activity" not in stored["scenes_json"]
    statements = []
    await db.set_trace_callback(statements.append)
    analytics = await calculate_parent_analytics(learner, db)
    assert len(statements) == 4
    assert len(analytics["charts"]["accuracy"]["labels"]) == 7


@pytest.mark.asyncio
async def test_picker_reads_only_one_book_in_one_query_with_learner_progress(family, monkeypatch):
    from app.routers import play
    from unittest.mock import AsyncMock

    client, learner, db = family
    upload = (await send(client, [(1, "Rain", pdf("Chapter 1: Rain"))])).json()
    book = upload["textbook_id"]
    other = (await send(client, [(1, "Clouds", pdf("Clouds"))], subject="Science")).json()
    ids = [str(uuid.uuid4()) for _ in range(100)]
    await db.executemany("""INSERT INTO topics
        (id,textbook_id,chapter_number,chapter_name,topic_number,name,subject_tag,start_page,end_page,status)
        VALUES (?,?,2,'Snow',?,?,'English',2,2,'approved')""",
        [(topic, book, i, f"Activity {i}") for i, topic in enumerate(ids, 1)])
    await db.executemany("INSERT INTO lesson_bundles (id,topic_id,scenes_json) VALUES (?,?,?)",
                         [(str(uuid.uuid4()), topic, '[{},{},{},{}]') for topic in ids])
    session = str(uuid.uuid4())
    await db.executemany("""INSERT INTO sessions
        (id,child_id,topic_id,status,last_scene_index,active_focus_seconds) VALUES (?,?,?,?,?,?)""", [
        (session, learner, ids[0], "completed", 3, 60),
        (str(uuid.uuid4()), learner, ids[1], "completed", 0, 10),
        (str(uuid.uuid4()), learner, ids[1], "paused", 1, 20),
    ])
    await db.execute("""INSERT INTO quiz_submissions (id,session_id,quiz_set,score_out_of_10,passed)
                        VALUES (?,?,'A',10,1)""", (str(uuid.uuid4()), session))
    await db.commit()
    connection = await get_db()
    statements = []
    await connection.set_trace_callback(statements.append)
    with monkeypatch.context() as patch:
        patch.setattr(play, "get_db", AsyncMock(return_value=connection))
        response = await client.get(f"/play/topics/{learner}/textbooks/{book}")
    assert response.status_code == 200, response.text
    assert len(statements) == 1
    data = response.json()
    assert len(data["outline"]) == 101
    assert data["outline"][0]["status"] == "chunked"
    assert other["topics"][0]["id"] not in response.text
    assert [item["id"] for item in data["topics"]] == ids
    first, second, third = data["topics"][:3]
    assert first["is_mastered"] and first["study_progress"] == 100
    assert second["is_unlocked"] and second["has_active_session"]
    assert second["study_progress"] == 50 and second["focus_seconds"] == 30
    assert not third["is_unlocked"]


@pytest.mark.asyncio
async def test_picker_checks_ownership_and_consent_and_accepts_an_empty_book(family):
    client, learner, db = family
    parent = (await (await db.execute("SELECT parent_id FROM children WHERE id=?", (learner,))).fetchone())["parent_id"]
    other, child, book = [str(uuid.uuid4()) for _ in range(3)]
    await db.execute("INSERT INTO profiles (id,name,email) VALUES (?, 'Other', ?)", (other, other + '@test.example'))
    await db.execute("INSERT INTO children (id,parent_id,name,age,grade,mascot_name) VALUES (?,?,'Kid',9,4,'Luna')",
                     (child, other))
    await db.execute("""INSERT INTO textbooks (id,parent_id,grade,subject_tag,title,ncert_code)
                        VALUES (?,?,4,'Maths','Patterns','test')""", (book, parent))
    await db.commit()
    url = f"/play/topics/{learner}/textbooks/{book}"
    assert (await client.get(url)).json() == {"outline": [], "topics": []}
    foreign = f"/play/topics/{child}/textbooks/{book}"
    assert (await client.get(foreign)).status_code == 404
    headers = {"Authorization": "Bearer " + create_access_token({"sub": other})}
    assert (await client.get(foreign, headers=headers)).status_code == 404
    await db.execute("UPDATE profiles SET consent_given=0 WHERE id=?", (parent,))
    await db.commit()
    assert (await client.get(url)).status_code == 403


@pytest.mark.asyncio
async def test_library_reads_check_owner_and_consent_with_one_connection(family, monkeypatch):
    from app import deps
    from app.routers import curriculum
    from unittest.mock import AsyncMock

    client, _, db = family
    assert (await client.get("/textbooks")).json() == []
    book = (await send(client, [(1, "Rain", pdf("Chapter 1: Rain"))])).json()["textbook_id"]
    topics = f"/textbooks/{book}/topics"
    connect = AsyncMock(wraps=get_db)
    monkeypatch.setattr(curriculum, "get_db", connect)
    monkeypatch.setattr(deps, "get_db", connect)
    assert (await client.get("/textbooks")).json()[0]["id"] == book
    assert (await client.get(topics)).json()[0]["chapter_title"] == "Rain"
    assert connect.await_count == 2

    other = str(uuid.uuid4())
    headers = {"Authorization": "Bearer " + create_access_token({"sub": other})}
    assert (await client.get("/textbooks", headers=headers)).status_code == 401
    await db.execute("INSERT INTO profiles (id,name,email,consent_given) VALUES (?, 'Other', ?, 1)",
                     (other, other + '@test.example'))
    await db.commit()
    assert (await client.get(topics, headers=headers)).status_code == 404
    assert (await client.get("/textbooks", headers=headers)).json() == []
    await db.execute("UPDATE profiles SET consent_given=0 WHERE id=?", (other,))
    await db.commit()
    for path in ("/textbooks", topics):
        assert (await client.get(path, headers=headers)).status_code == 403


@pytest.mark.asyncio
async def test_delete_one_chapter_preserves_other_progress_and_allows_replacement(family):
    client, learner, db = family
    rain = (1, "Rain", pdf("Chapter 1: Rain"))
    data = (await send(client, [rain, (4, "Snow", pdf("Chapter 4: Snow"))])).json()
    book = data["textbook_id"]
    first, fourth = [t["id"] for t in data["topics"]]
    sessions = []
    for topic in (first, fourth):
        assert (await client.post(f"/topics/{topic}/generate?only_if_missing=true")).status_code == 200
        session = await client.post("/sessions/start-or-resume", json={"child_id": learner, "topic_id": topic})
        assert session.status_code == 200, session.text
        sessions.append(session.json()["session_id"])

    url = f"/textbooks/{book}/chapters/1?current_topic_id={first}"
    stranger = str(uuid.uuid4())
    await db.execute("INSERT INTO profiles (id,name,email,consent_given) VALUES (?, 'Other', ?, 1)",
                     (stranger, stranger + '@test.example'))
    await db.commit()
    denied = await client.delete(url, headers={"Authorization": "Bearer " + create_access_token({"sub": stranger})})
    assert denied.status_code == 404
    assert (await client.delete(url)).json() == {"deleted": 1}
    assert (await client.delete(url)).status_code == 404
    saved = (await client.get(f"/textbooks/{book}/topics")).json()
    assert [(t["id"], t["chapter_number"], t["start_page"]) for t in saved] == [(fourth, 4, 2)]
    assert (await client.get("/textbooks")).json()[0]["page_count"] == 1
    for table in ("sessions", "questions", "lesson_bundles", "agent_steps"):
        rows = await db.execute(f"SELECT DISTINCT topic_id FROM {table} WHERE topic_id IN (?, ?)", (first, fourth))
        assert [r["topic_id"] for r in await rows.fetchall()] == [fourth]
    resumed = await client.post("/sessions/start-or-resume", json={"child_id": learner, "topic_id": fourth})
    assert resumed.json()["session_id"] == sessions[1]
    replacement = await send(client, [rain], book)
    assert replacement.status_code == 200, replacement.text
    assert replacement.json()["topics"][0]["start_page"] == 3
    assert (await client.delete(url)).status_code == 409  # stale confirmation
    assert len((await client.get(f"/textbooks/{book}/topics")).json()) == 2


@pytest.mark.asyncio
async def test_delete_last_chapter_waits_for_generation_and_keeps_empty_book(family):
    client, _, db = family
    data = (await send(client, [(3, "Sky", pdf("Sky"))])).json()
    book, topic = data["textbook_id"], data["topics"][0]["id"]
    url = f"/textbooks/{book}/chapters/3?current_topic_id={topic}"
    await db.execute("UPDATE topics SET status='generating' WHERE id=?", (topic,))
    await db.commit()
    assert (await client.delete(url)).status_code == 409
    await db.execute("UPDATE topics SET status='chunked' WHERE id=?", (topic,))
    await db.commit()
    assert (await client.delete(url)).status_code == 200
    assert (await client.get(f"/textbooks/{book}/topics")).json() == []
    assert (await client.get("/textbooks")).json()[0]["id"] == book
    for table in ("chapter_files", "source_pages"):
        assert not await (await db.execute(f"SELECT 1 FROM {table} WHERE textbook_id=?", (book,))).fetchone()
    added = await send(client, [(3, "Sky", pdf("Sky"))], book)
    assert added.json()["topics"][0]["start_page"] == 1


@pytest.mark.asyncio
async def test_delete_from_full_pdf_keeps_chapter_numbers_after_rebuild(family):
    client, _, db = family
    writer = PdfWriter()
    for heading in ("Chapter 1: Rain", "Chapter 2: Snow", "Chapter 3: Sun"):
        writer.append(io.BytesIO(pdf(heading)))
    raw = io.BytesIO()
    writer.write(raw)
    upload = await client.post("/curriculum/upload-textbook", files={"file": ("book.pdf", raw.getvalue())},
                               data={"title": "Weather", "subject_tag": "English", "grade": 4})
    book = upload.json()["textbook_id"]
    first, second, third = [t["id"] for t in upload.json()["topics"]]
    assert (await client.delete(f"/textbooks/{book}/chapters/2?current_topic_id={second}")).status_code == 200
    assert (await client.get(f"/topics/{third}/source-pages")).json()[0]["page_number"] == 3
    assert (await send(client, [(8, "Wind", pdf("Wind"))], book)).status_code == 200
    rebuilt = await client.post(f"/textbooks/{book}/rebuild-topics?current_topic_id={first}")
    assert rebuilt.status_code == 200, rebuilt.text
    assert [ch["chapter_number"] for ch in rebuilt.json()["chapters"]] == [1, 3, 8]
    row = await (await db.execute("SELECT storage_path FROM textbooks WHERE id=?", (book,))).fetchone()
    assert (Path(settings.STORAGE_LOCAL_DIR) / row["storage_path"]).read_bytes() == raw.getvalue()


@pytest.mark.asyncio
async def test_delete_shared_page_chapter_excludes_its_text_on_rebuild(family, monkeypatch):
    from app.services.llm import llm_service

    client, _, _ = family
    plants = "Seeds need moisture to sprout."
    magnets = "Iron is attracted to magnets."

    async def outline(*args, **kwargs):
        return {"starts": [
            dict(block=1, chapter="Plant life", topic="Germination", summary=plants, evidence=plants),
            dict(block=2, chapter="Magnetism", topic="Magnetic materials", summary=magnets, evidence=magnets)
        ]}

    monkeypatch.setattr(settings, "GROQ_API_KEY", "offline-test")
    monkeypatch.setattr(llm_service, "structured_response", outline)
    result = await client.post("/curriculum/upload-textbook", files={"file": ("book.pdf", pdf(f"{plants} {magnets}"))},
                               data={"title": "Science", "subject_tag": "Science", "grade": 4})
    book = result.json()["textbook_id"]
    first, second = [t["id"] for t in result.json()["topics"]]
    assert (await client.delete(f"/textbooks/{book}/chapters/1?current_topic_id={first}")).status_code == 200
    rebuilt = await client.post(f"/textbooks/{book}/rebuild-topics?current_topic_id={second}")
    assert rebuilt.status_code == 200, rebuilt.text
    only, = rebuilt.json()["topics"]
    assert only["chapter_number"] == 2
    source = (await client.get(f"/topics/{only['id']}/source-pages")).json()
    assert magnets in source[0]["text"] and plants not in source[0]["text"]


@pytest.mark.asyncio
async def test_delete_textbook_is_owner_scoped_and_removes_only_its_material(family):
    client, learner, db = family
    upload = await client.post("/curriculum/upload-textbook", files={"file": ("book.pdf", pdf("Chapter 1: Rain"))},
                               data={"title": "Weather", "subject_tag": "English", "grade": 4})
    book = upload.json()["textbook_id"]
    first = upload.json()["topics"][0]["id"]
    assert (await send(client, [(2, "Snow", pdf("Snow"))], book)).status_code == 200
    other = (await send(client, [(1, "Ocean", pdf("Ocean"))])).json()["textbook_id"]
    row = await (await db.execute("SELECT storage_path FROM textbooks WHERE id = ?", (book,))).fetchone()
    path = Path(settings.STORAGE_LOCAL_DIR) / row["storage_path"]
    assert path.is_file()
    assert (await client.post(f"/topics/{first}/generate?only_if_missing=true")).status_code == 200
    session = await client.post("/sessions/start-or-resume", json={"child_id": learner, "topic_id": first})
    assert session.json()["session_id"]

    stranger = str(uuid.uuid4())
    await db.execute("INSERT INTO profiles (id,name,email,consent_given) VALUES (?, 'Other', ?, 1)",
                     (stranger, stranger + '@test.example'))
    await db.commit()
    url = f"/textbooks/{book}"
    denied = await client.delete(url, headers={"Authorization": "Bearer " + create_access_token({"sub": stranger})})
    assert denied.status_code == 404 and path.is_file()
    assert (await client.delete(url)).json() == {"deleted": book}
    assert not path.exists()
    assert (await client.delete(url)).status_code == 404
    assert [b["id"] for b in (await client.get("/textbooks")).json()] == [other]
    assert (await client.get(f"/textbooks/{other}/topics")).json()[0]["chapter_title"] == "Ocean"
    for table in ("chapter_files", "source_pages", "topics"):
        assert not await (await db.execute(f"SELECT 1 FROM {table} WHERE textbook_id = ?", (book,))).fetchone()
    for table in ("sessions", "questions", "agent_steps", "lesson_bundles"):
        assert not await (await db.execute(f"SELECT 1 FROM {table} WHERE topic_id = ?", (first,))).fetchone()
    assert (await client.get(f"/play/topics/{learner}")).json()["topics"] == []


@pytest.mark.asyncio
async def test_delete_waits_for_generation_and_keeps_shared_local_pdf(family):
    client, _, db = family
    book = (await send(client, [(1, "Clouds", pdf("Clouds"))])).json()["textbook_id"]
    parent = (await (await db.execute("SELECT parent_id FROM textbooks WHERE id=?", (book,))).fetchone())["parent_id"]
    relative = f"{parent}/shared.pdf"
    path = Path(settings.STORAGE_LOCAL_DIR) / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(pdf("Clouds"))
    await db.execute("UPDATE textbooks SET storage_path=? WHERE id=?", (relative, book))
    await db.execute("""INSERT INTO textbooks (id, parent_id, grade, subject_tag, title, ncert_code, storage_path)
        VALUES (?, ?, 4, 'Science', 'Shared', 'old', ?)""", (str(uuid.uuid4()), parent, relative))
    await db.execute("UPDATE topics SET status='generating' WHERE textbook_id=?", (book,))
    await db.commit()
    assert (await client.delete(f"/textbooks/{book}")).status_code == 409
    assert len((await client.get("/textbooks")).json()) == 2
    await db.execute("UPDATE topics SET status='chunked' WHERE textbook_id=?", (book,))
    await db.commit()
    assert (await client.delete(f"/textbooks/{book}")).status_code == 200
    assert path.is_file()


@pytest.mark.asyncio
async def test_delete_leaves_files_outside_app_storage_alone(family, tmp_path):
    client, _, db = family
    book = (await send(client, [(1, "Clouds", pdf("Clouds"))])).json()["textbook_id"]
    original = tmp_path / "original.pdf"
    original.write_bytes(pdf("Original"))
    await db.execute("UPDATE textbooks SET storage_path=? WHERE id=?", (str(original), book))
    await db.commit()
    assert (await client.delete(f"/textbooks/{book}")).status_code == 200
    assert original.is_file()


@pytest.mark.asyncio
async def test_preview_and_append_preserves_lesson_draft_and_progress(family):
    client, learner, db = family
    moon = pdf("Chapter 3: The Moon")
    info = await client.post("/curriculum/inspect-pdf", files={"file": ("three.pdf", moon)})
    assert info.json()["kind"] == "chapter" and info.json()["number"] == 3
    assert (await client.get("/textbooks")).json() == []
    result = await send(client, [(5, "Rain", pdf("Rain")), (3, "Moon", moon)])
    assert result.status_code == 200, result.text
    book = result.json()["textbook_id"]
    url = f"/textbooks/{book}/topics"
    before = (await client.get(url)).json()
    assert [t["chapter_number"] for t in before] == [3, 5]
    assert [t["start_page"] for t in before] == [1, 2]
    first = before[0]["id"]
    await client.post(f"/topics/{first}/generate?only_if_missing=true")
    session = (await client.post("/sessions/start-or-resume", json={"child_id": learner, "topic_id": first})).json()
    assert session["session_id"]
    assert (await send(client, [(1, "Rivers", pdf("Water"))], book)).status_code == 200
    after = (await client.get(url)).json()
    assert [t["chapter_number"] for t in after] == [1, 3, 5]
    assert [t["id"] for t in after[1:]] == [t["id"] for t in before]
    assert after[1]["status"] == "approved" and after[2]["status"] == "chunked"
    assert "Water" in (await client.get("/topics/" + after[0]["id"])).json()["source_text"]
    play = (await client.get(f"/play/topics/{learner}")).json()
    assert play["topics"][0]["active_session_id"] == session["session_id"]
    assert (await client.get("/textbooks")).json()[0]["page_count"] == 3
    assert (await (await db.execute("SELECT content FROM chapter_files WHERE textbook_id=? AND chapter_number=3", (book,))).fetchone())["content"] == moon


@pytest.mark.asyncio
async def test_duplicate_and_invalid_batches_leave_book_unchanged(family):
    client, _, _ = family
    original = pdf("Sunshine")
    book = (await send(client, [(2, "Sunshine", original)])).json()["textbook_id"]
    for doc in [(2, "Other", pdf("Other")), (3, " sunshine ", pdf("Different")), (3, "Hidden repeat", original)]:
        assert (await send(client, [(1, "Ocean", pdf("Ocean")), doc], book)).status_code == 409
    assert (await send(client, [(1, "Ocean", pdf("Ocean")), (3, "Broken", b"bad")], book)).status_code == 400
    assert (await send(client, [(3, "Third", pdf("Third"))], book, "Maths")).status_code == 400
    assert (await send(client, [(3, "Third", pdf("Third"))], "missing")).status_code == 404
    assert (await send(client, [(3, "Third", pdf("Third"))])).status_code == 409
    assert len((await client.get(f"/textbooks/{book}/topics")).json()) == 1
    assert (await client.get("/textbooks")).json()[0]["page_count"] == 1


@pytest.mark.asyncio
async def test_heading_free_chapter_can_have_multiple_ai_topics_but_one_parent_title(family, monkeypatch):
    from app.services.llm import llm_service

    client, _, _ = family
    monkeypatch.setattr(settings, "GROQ_API_KEY", "offline-test")

    async def suggest(messages, name, schema):
        if name == "suggest_upload":
            return {"kind": "chapter", "title": "Young birds", "number": 0}
        context = json.loads(messages[1]["content"])
        assert context["fixed_chapter"] == "Bird life"
        return {"starts": [
            {"block": 1, "chapter": "One", "topic": "Hatching", "summary": "Learn about hatching.", "evidence": "Young birds"},
            {"block": 11, "chapter": "Two", "topic": "Flight", "summary": "Learn about flight.", "evidence": "Older birds"}
        ]}

    monkeypatch.setattr(llm_service, "structured_response", suggest)
    body = pdf("Young birds hatch from eggs. " * 10 + "Older birds learn to fly. " * 10)
    hint = (await client.post("/curriculum/inspect-pdf", files={"file": ("birds.pdf", body)})).json()
    assert hint["kind"] == "chapter" and hint["title"] == "Young birds"
    result = (await send(client, [(4, "Bird life", body)])).json()
    assert result["outline_method"] == "ai"
    assert [(t["chapter_number"], t["chapter_title"], t["name"]) for t in result["topics"]] == [
        (4, "Bird life", "Hatching"), (4, "Bird life", "Flight")]


@pytest.mark.asyncio
async def test_append_to_full_book_and_rebuild_preserves_manual_boundaries(family):
    client, _, _ = family
    original = await client.post("/curriculum/upload-textbook", files={"file": ("original.pdf", pdf("Chapter 1: Trees"))},
                                 data={"title": "Nature", "subject_tag": "English", "grade": 4})
    book = original.json()["textbook_id"]
    result = await send(client, [(8, "Edited name", pdf("Chapter 2: A different label"))], book)
    assert result.status_code == 200, result.text
    current = original.json()["topics"][0]["id"]
    rebuilt = await client.post(f"/textbooks/{book}/rebuild-topics?current_topic_id={current}")
    assert rebuilt.status_code == 200, rebuilt.text
    chapters = rebuilt.json()["chapters"]
    assert [c["chapter_number"] for c in chapters] == [1, 8]
    assert chapters[1]["chapter_title"] == "Edited name"
