import json
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.agents.activity_planner import plan_activities
from app.agents.personal_tutor import TutorTurn, tutor_reply
from app.config import settings
from app.db import get_db, init_db
from app.deps import create_access_token
from app.main import app
from app.services.llm import llm_service


def lesson(line):
    scenes = [{}]
    plan_activities(scenes, {1: line}, 4, "Numbers")
    return scenes[0]


@pytest.mark.asyncio
@pytest.mark.parametrize("line,kind,pos,answer", [
    ("Compare the fractions 2/5 and 3/8.", "fractions", 0, "8"),
    ("Write the expanded form of 70,205.", "place", 1, "1,000"),
    ("Round 2,761 to the nearest 100.", "round", 0, "Yes"),
    ("What is the value of 7 in 2,761?", "value", 0, "100"),
])
async def test_offline_tutor_uses_actual_numbers_and_changes_strategy(line, kind, pos, answer):
    task = lesson(line)["activity"]
    assert task["kind"] == kind
    turn = TutorTurn(scene_index=0, kind=kind, reason="mistake", misses=1, selected=1, position=pos)
    history = {"missed": 0, "correct": 0}
    result = await tutor_reply(task, turn, 4, history)
    assert result["mode"] == "local" and result["move"] == "practice"
    assert result["choices"][result["correct"]] == answer
    retry = turn.model_copy(update={"practice": "missed", "tried": ["practice"]})
    result = await tutor_reply(task, retry, 4, history)
    assert result["move"] == "picture"
    if kind == "place":
        assert result["frame"] == pos


def tool(name, **args):
    return {"tool_calls": [{"id": "tool1", "type": "function",
                            "function": {"name": name, "arguments": json.dumps(args)}}]}


@pytest.mark.asyncio
async def test_same_passage_adapts_to_topic_history_and_excludes_previous_help():
    line = "Roots absorb water from the soil. Leaves use light to make food."
    task = lesson(line)["activity"]
    turn = TutorTurn(scene_index=0, kind=task["kind"], reason="ask")
    steady = await tutor_reply(task, turn, 8, {"missed": 0, "correct": 3})
    guided = await tutor_reply(task, turn, 8, {"missed": 3, "correct": 1})
    assert steady["move"] == "strategy"
    assert guided["move"] == "practice"
    assert guided["choices"][guided["correct"]] in line
    turn.tried = ["practice", "strategy", "picture"]
    clue = await tutor_reply(task, turn, 8, {"missed": 3, "correct": 1})
    assert clue["move"] == "clue" and clue["quote"] in line


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["match", "sort", "order", "build", "evidence"])
async def test_help_uses_the_selected_card_or_the_next_piece(kind):
    pairs = [("Seeds", "Begin"), ("Plants", "Grow"), ("Flowers", "Bloom")]
    items = [dict(text=t, link=link, quote=t + " are part of the life cycle.", page=3) for t, link in pairs]
    task = dict(kind=kind, hint="Look for the next part.", items=items)
    turn = TutorTurn(scene_index=0, kind=kind, reason="mistake", position=1, selected=2, misses=1)
    reply = await tutor_reply(task, turn, 4, {"missed": 0, "correct": 0})
    assert reply["move"] == "practice"
    expected = items[0] if kind == "evidence" else items[1]
    assert reply["feedback"] == expected["quote"]


@pytest.mark.asyncio
async def test_model_observes_learner_work_and_can_only_choose_supported_moves(monkeypatch):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test")
    task = lesson("Compare the fractions 2/5 and 3/8.")["activity"]
    turn = TutorTurn(scene_index=0, kind="fractions", reason="mistake", misses=1, selected=1)
    calls = []

    async def chat(weight, messages, tools, **kwargs):
        calls.append([t["function"]["name"] for t in tools])
        if len(calls) == 1:
            return tool("inspect_work")
        assert messages[-1]["role"] == "tool"
        assert json.loads(messages[-1]["content"])["choice"] == "3/8"
        return tool("teach", move="clue", focus="fractions", message="Untrusted text")

    monkeypatch.setattr(llm_service, "chat_with_tools", chat)
    result = await tutor_reply(task, turn, 4, {"missed": 1, "correct": 2})
    assert result["mode"] == "agent" and result["focus"] == "fractions"
    assert result["quote"] == task["items"][0]["quote"]
    assert "Untrusted" not in str(result)
    assert len(calls) == 2 and calls[-1] == ["teach"]

    async def bad(*args, **kwargs):
        return tool("change_score")

    monkeypatch.setattr(llm_service, "chat_with_tools", bad)
    result = await tutor_reply(task, turn, 4, {"missed": 0, "correct": 0})
    assert result["mode"] == "local" and result["move"] == "practice"


@pytest.mark.asyncio
async def test_tutor_validates_ownership_and_never_changes_session():
    await init_db()
    parent, stranger, child, book, topic, session = [str(uuid4()) for _ in range(6)]
    db = await get_db()
    try:
        for key in [parent, stranger]:
            await db.execute("INSERT INTO profiles(id,name,email) VALUES (?, 'Test', ?)", (key, key + "@example.test"))
        await db.execute("INSERT INTO children(id,parent_id,name,age,grade,mascot_name) VALUES (?,?,'Kid',9,4,'Owl')",
                         (child, parent))
        await db.execute("INSERT INTO textbooks(id,parent_id,grade,subject_tag,title,ncert_code) VALUES (?,?,4,'Math','Book','Test')",
                         (book, parent))
        await db.execute("""INSERT INTO topics(id,textbook_id,chapter_name,name,subject_tag,start_page,end_page)
                          VALUES (?,?,'Fractions','Compare','Math',1,1)""", (topic, book))
        scene = lesson("Compare the fractions 2/5 and 3/8.")
        await db.execute("INSERT INTO lesson_bundles(id,topic_id,scenes_json) VALUES (?,?,?)",
                         (str(uuid4()), topic, json.dumps([scene])))
        await db.execute("INSERT INTO sessions(id,child_id,topic_id) VALUES (?,?,?)", (session, child, topic))
        await db.commit()
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            async def post(user, **fields):
                return await client.post(f"/sessions/{session}/tutor",
                    headers={"Authorization": "Bearer " + create_access_token({"sub": user})},
                    json={"scene_index": 0, "kind": "fractions", "reason": "ask", **fields})
            assert (await post(stranger)).status_code == 404
            assert (await post(parent, scene_index=8)).status_code == 404
            assert (await post(parent, kind="predict")).status_code == 409
            assert (await post(parent, selected=7)).status_code == 422
            assert (await post(parent, prompt="Injected text")).status_code == 422
            assert (await post(parent)).json()["move"] == "practice"
        row = await (await db.execute("SELECT * FROM sessions WHERE id=?", (session,))).fetchone()
        assert row["last_scene_index"] == 0 and row["unlocked_bullets_count"] == 0
        assert row["status"] == "active"
    finally:
        await db.close()
