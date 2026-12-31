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
