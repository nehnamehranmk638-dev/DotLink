"""The activity planner runs without provider credentials or a live database."""
from copy import deepcopy

import pytest

from app.agents.activity_planner import plan_activities, review_tasks, upgrade_legacy
from app.agents.lesson_revision_agent import AGENT_2_TOOLS


def make_plan(text, grade=5, name="New topic", proposal=None):
    scenes = [{"scene_num": i + 1} for i in range(4)]
    if proposal:
        scenes[0]["activity"] = deepcopy(proposal)
    plan_activities(scenes, {12: text}, grade, name)
    return [s["activity"] for s in scenes if s.get("activity")]


@pytest.mark.parametrize("grade,text", [
    (2, "A little crab dug in the sand. The tide swept over its home. The crab found shelter under a rock."),
    (6, "पौधे जल और प्रकाश की सहायता से भोजन बनाते हैं। जड़ें मिट्टी से पानी लेती हैं। पत्तियाँ हरी होती हैं।"),
    (9, "先把种子放进泥土。浇水后小苗开始生长。叶片慢慢展开。"),
    (12, "Trade routes connected distant port cities. Merchants exchanged cloth for spices. Inscriptions record these voyages."),
])
def test_offline_tasks_use_only_supplied_material(grade, text):
    activities = make_plan(text, grade)
    assert len({a["kind"] for a in activities}) >= 2
    for task in activities:
        assert task["version"] == 1 and task["origin"] == "source"
        assert all(i["page"] == 12 and i["quote"] in text for i in task["items"])
        if task["kind"] == "order":
            offsets = [text.index(i["text"]) for i in task["items"]]
            assert offsets == sorted(offsets)


def test_source_quantities_drive_widgets_and_do_not_confuse_dates():
    task = make_plan("Compare these fractions of the same cake, 2/5 and 3/8.")[0]
    assert task["kind"] == "fractions" and "2/5 covers more than 3/8" in task["why"]
    task = make_plan("Write the expanded form of 70,205.")[0]
    assert task["kind"] == "place" and "70000 + 200 + 5" in task["why"]
    for text in ("The event took place on 2/5/1920 and ended on 3/8/1921.",
                 "These fractions are equivalent, 2/4 and 1/2.", "Invalid fractions 2/0 and 7/3."):
        assert not {"place", "fractions"} & {a["kind"] for a in make_plan(text)}


def test_ai_plan_is_checked_against_its_own_page_and_falls_back_per_step():
    a = "A magnet attracts iron."
    b = "Wood is not attracted by a magnet."
    model = dict(kind="match", prompt="Match each material to its behaviour near a magnet.",
                 hint="Think about which one moves.", why="The iron moves towards the magnet.",
                 extension=dict(question="What if you swap their positions?", answer="Iron is still attracted."),
                 items=[dict(text="iron", link="Moves", page=12, quote=a),
                        dict(text="Wood", link="Stays still", page=12, quote=b)])
    tasks = make_plan(a+" "+b, proposal=model)
    assert tasks[0]["origin"] == "model" and tasks[0]["extension"] == model["extension"]
    assert tasks[1]["origin"] == "source"
    for invalid in (dict(page=13), dict(quote="Wrong page!"), dict(link="Moves"), dict(text="Steel"), dict(quote=None)):
        broken = deepcopy(model)
        broken["items"][1].update(invalid)
        assert make_plan(a+" "+b, proposal=broken)[0]["origin"] == "source"
    assert make_plan(a+" "+b, proposal={**model, "kind": "script"})[0]["origin"] == "source"


def test_model_contract_and_grade_control():
    schema = AGENT_2_TOOLS[-1]["function"]["parameters"]["$defs"]
    assert "activity" in schema["AnimatedScene"]["required"]
    assert "quote" in schema["AnimatedScene"]["properties"]["activity"]["properties"]["items"]["items"]["required"]
    assert "evidence_quote" in schema["InVideoQuestion"]["properties"]
    lines = " ".join(f"Plant {word} produces lovely fruit." for word in ["apple","pear","orange","plum","lime","banana"])
    assert len(make_plan(lines, grade=2)[0]["items"]) < len(make_plan(lines, grade=10)[0]["items"])
    assert make_plan("") == []


def test_diagram_is_optional_and_requires_supported_labels_and_symbols():
    text = "Rain falls on the soil. The seed takes in water."
    task = dict(kind="order", prompt="What happens first?", hint="Follow the water.",
                why="Rain brings water to the soil.",
                items=[dict(page=12, quote=text, text=t) for t in ["Rain", "seed"]],
                diagram=[dict(label="Rain", caption="Rain reaches the soil.", symbol="water", evidence=1),
                         dict(label="seed", caption="The seed absorbs water.", symbol="plant", evidence=2)])
    assert make_plan(text, proposal=task)[0]["diagram"] == task["diagram"]
    for edit in [dict(evidence=0), dict(evidence=9), dict(symbol="unknown"), dict(label="cactus")]:
        draft = deepcopy(task)
        draft["diagram"][0].update(edit)
        result = make_plan(text, proposal=draft)[0]
        assert "diagram" not in result and result["kind"] == "order"


def test_review_targets_the_page_and_vocabulary_of_a_missed_question():
    scenes = [{}, {}, {}, {}]
    pages = {
        6: "A root absorbs water. A leaf captures light. Leaves are usually green.",
        7: "A stamen produces pollen. A petal attracts insects. The flower is part of the plant.",
    }
    plan_activities(scenes, pages, 4, "Flowers")
    missed = [{"question_text": "What produces pollen?", "correct_answer": "stamen", "source_page": 7}]
    review = review_tasks(scenes, missed)
    assert len(review) == 1
    assert any(item["page"] == 7 and "pollen" in item["quote"] for item in review[0]["items"])
    assert not review_tasks(scenes, [{**missed[0], "source_page": 99}])


@pytest.mark.asyncio
async def test_wrapped_place_value_example_and_saved_passage_are_repaired(monkeypatch):
    pages = {
        3: ("Every digit has a place. In 36,254 the digit 3\n"
            "is in the ten-thousands place, so its value is 30,000.\n"
            "2. Write 71,046 in expanded form.\n3. What is the value of the digit 8 in 38,215?"),
        4: "Write in ascending order: 15,200; 9,870; 15,020; 21,005.",
        5: "Round 3,847 to the nearest 100.",
    }
    async def snapshot(db, topic):
        return pages

    monkeypatch.setattr("app.agents.activity_planner.get_topic_pages", snapshot)
    scenes = [dict(source_page=p, scene_num=i, activity_version=1,
                   activity=dict(kind="build", origin="source")) for i, p in enumerate([3, 3, 4, 5], 1)]
    await upgrade_legacy(None, dict(topic_id="old", grade=4, name="Big Numbers"), scenes)
    value, build, order, rounding = [s["activity"] for s in scenes]
    assert [s["scene_num"] for s in scenes] == [1, 2, 3, 4]
    assert value["kind"] == "value" and value["digits"] == "36254" and value["power"] == 4
    assert value["items"][0]["text"] == "30,000"
    assert value["items"][0]["quote"].startswith("In 36,254 the digit 3 is in")
    assert "thousands" in value["items"][1]["link"]
    assert build["kind"] == "place" and build["items"][0]["text"] == "71,046"
    assert [i["text"] for i in order["items"]] == ["9,870", "15,020", "15,200", "21,005"]
    assert rounding["kind"] == "round" and rounding["items"][0]["text"] == "3,800"
    assert "tens digit is 4" in rounding["why"]


def test_number_exercises_check_ambiguity_and_round_half_up():
    tasks = make_plan("What is the value of the digit 8 in 38,215?")
    assert tasks[0]["items"][0]["text"] == "8,000"
    assert make_plan("Round 9,950 to the nearest 100.")[0]["items"][0]["text"] == "10,000"
    assert make_plan("Round 6,540 to the nearest 1,000.")[0]["items"][0]["text"] == "7,000"
    for source in ("What is the value of the digit 3 in 33,051?", "In 45,810 the digit 3 is missing.",
                   "is in the ten-thousands place, so its value is 30,000."):
        assert all(t["kind"] not in {"value", "build"} for t in make_plan(source))
