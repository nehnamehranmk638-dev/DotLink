import io
import json
from unittest.mock import AsyncMock

import pytest
from PIL import Image

from app.agents import semantic_outline
from app.agents.chunking_agent import plan_textbook
from app.config import settings
from app.services.llm import llm_service
from app.services.pdf_ncert import extract_pdf_pages, read_scanned_pages


def boundary(block, chapter, topic, evidence):
    return dict(block=block, chapter=chapter, topic=topic, summary=evidence, evidence=evidence)


@pytest.fixture
def provider(monkeypatch):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test-only")
    mock = AsyncMock()
    monkeypatch.setattr(llm_service, "structured_response", mock)
    return mock


@pytest.mark.asyncio
async def test_heading_free_book_spans_windows_without_losing_shared_page_text(provider, monkeypatch):
    monkeypatch.setattr(semantic_outline, "MAX_BLOCKS", 2)
    lines = ["Seeds need moisture to sprout.", "The roots absorb water.",
             "A stem supports the leaves.", "Iron is attracted to magnets.",
             "A needle can act as a compass.", "It turns towards magnetic north."]
    pages = [{"page_number": 1, "text": " ".join(lines[:2])},
             {"page_number": 2, "text": " ".join(lines[2:])}]
    provider.side_effect = [
        {"starts": [boundary(1, "Plant life", "Germination", lines[0]),
                    boundary(2, "", "Water transport", lines[1])]},
        {"starts": [boundary(4, "Magnetism", "Magnetic materials", lines[3])]},
        {"starts": []},
    ]
    outline, method = await plan_textbook(pages, "Reading", "Natural Sciences", 5)
    assert method == "ai"
    plants, magnets = outline.chapters
    assert [plants.chapter_title, magnets.chapter_title] == ["Plant life", "Magnetism"]
    assert plants.topics[1].source_pages == [
        {"page_number": 1, "text": lines[1]}, {"page_number": 2, "text": lines[2]}
    ]
    assert magnets.topics[0].topic_number == 1
    assert magnets.topics[0].text.splitlines() == lines[3:]
    context = json.loads(provider.call_args_list[1].args[0][1]["content"])
    assert context["subject"] == "Natural Sciences" and context["grade"] == 5
    assert context["previous_topic"] == "Water transport"


@pytest.mark.asyncio
async def test_mixed_book_only_uses_ai_in_ambiguous_chapter(provider):
    pages = [
        {"page_number": 1, "text": "Chapter 1: Trade\n1.1 Imports\nGoods coming in.\n1.2 Exports\nGoods going out."},
        {"page_number": 2, "text": "Chapter 2: Scarcity\nResources are limited. Choices have costs."},
    ]
    provider.return_value = {"starts": [boundary(1, "New title", "Resource limits", "Chapter 2: Scarcity"),
                                        boundary(2, "", "Choice", "Choices have costs.")]}
    outline, method = await plan_textbook(pages, "Trade", "Economics", 11)
    assert method == "ai"
    provider.assert_awaited_once()
    assert [c.chapter_title for c in outline.chapters] == ["Trade", "Scarcity"]
    assert [t.name for c in outline.chapters for t in c.topics] == ["Imports", "Exports", "Resource limits", "Choice"]


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", [
    [], [boundary(2, "Space", "Stars", "Stars shine.")],
    [boundary(1, "Space", "Stars", "Invented evidence.")],
    [boundary(1, "Space", "Stars", "Stars shine."), boundary(99, "", "Planet", "Invalid start.")],
    [boundary(1, "Space", "Stars", "Stars shine.")] * 2,
])
async def test_invalid_outline_retries_and_falls_back_to_whole_source(provider, bad):
    pages = [{"page_number": 1, "text": "Stars shine. Earth orbits the sun."}]
    provider.return_value = {"starts": bad}
    outline, method = await plan_textbook(pages, "The sky", "Astronomy", 3)
    assert method == "fallback" and provider.await_count == 2
    assert outline.chapters[0].topics[0].source_pages == pages


@pytest.mark.asyncio
async def test_short_single_concept_preserves_language(provider):
    text = "चंद्रमा पृथ्वी का उपग्रह है। यह पृथ्वी के चारों ओर घूमता है।"
    provider.return_value = {"starts": [boundary(1, "हमारा आकाश", "चंद्रमा", "चंद्रमा पृथ्वी का उपग्रह है।")]}
    outline, method = await plan_textbook([{"page_number": 1, "text": text}], "आकाश", "विज्ञान", 2)
    assert method == "ai"
    topic, = outline.chapters[0].topics
    assert topic.name == "चंद्रमा" and " ".join(topic.text.split()) == text


@pytest.mark.asyncio
async def test_grade_guides_size_when_ai_returns_one_large_topic(provider):
    sentence = "We compare objects using their length and their weight."
    pages = [{"page_number": 1, "text": " ".join([sentence] * 110)}]
    provider.return_value = {"starts": [boundary(1, "Measurement", "Comparisons", sentence)]}
    early, _ = await plan_textbook(pages, "Measures", "Maths", 1)
    senior, _ = await plan_textbook(pages, "Measures", "Maths", 12)
    assert len(early.chapters[0].topics) == 2
    assert len(senior.chapters[0].topics) == 1
    assert sum(t.text.count(sentence) for t in early.chapters[0].topics) == 110


@pytest.mark.asyncio
async def test_provider_timeout_keeps_the_textbook_usable(provider):
    provider.side_effect = TimeoutError()
    pages = [{"page_number": 1, "text": "The Moon orbits Earth. An orbit is a path through space."}]
    outline, method = await plan_textbook(pages, "The Moon", "Astronomy", 3)
    assert method == "fallback"
    assert outline.chapters[0].topics[0].source_pages == pages


@pytest.mark.asyncio
@pytest.mark.parametrize("number", [1, None])
async def test_activity_chapter_groups_goals_and_keeps_shared_page_content_separate(provider, number):
    pages = [
        "1  Wind y  Days\n" + "A poem about gusts and breezes. " * 16 + "\nLet us Recite\nUnit 1: Weather",
        "2 Reader Grade 4\nLet us Think\n" + "Explain what happens to a kite. " * 8,
        "3\nWindy Days\nLet us Speak\nDiscuss the breeze.\nNote\nto the\nTeacher\n"
        "Read slowly.\nA. Find the matching words.\nLet us Learn\n" + "Use the words in a sentence. " * 18,
        "4 Reader Grade 4\n" + "Practise the new vocabulary. " * 10,
        "5\nWindy Days\n" + "Fill each space with a preposition. " * 10,
        "6 Reader Grade 4\nA. Write about flying a kite.\n" + "Describe the shapes and colours. " * 15 + "\nLet us Write",
        "7\nWindy Days\nLet us Do\nMaterials required:\n" + "Make a kite using paper. " * 12,
        "8 Reader Grade 4\nFold and decorate it.",
    ]
    source = [{"page_number": n, "text": f"{text}\nChapter 1.indd   {n} 13-Mar-25 11:58:56 AM\nReprint 2026-27"}
              for n, text in enumerate(pages, 1)]
    provider.side_effect = TimeoutError()
    result, method = await plan_textbook(source, "WindY Days" if number else "Reader", "English", 4, fixed_number=number)
    assert method == "fallback"
    chapter, = result.chapters
    assert chapter.chapter_title == "Windy Days"
    reading, words, writing = chapter.topics
    assert [(t.start_page, t.end_page) for t in chapter.topics] == [(1, 3), (3, 5), (6, 8)]
    assert "Discuss the breeze" in reading.text and "matching words" not in reading.text
    assert "matching words" in words.text and "Write about" not in words.text
    assert "Write about" in writing.text and "Fold and decorate" in writing.text
    assert all(".indd" not in t.text and "Reprint" not in t.text for t in chapter.topics)


@pytest.mark.asyncio
async def test_ai_cannot_turn_each_activity_into_a_micro_lesson(provider):
    prompts = ["Let us Read", "Let us Speak", "Let us Think", "Let us Write"]
    pages = [{"page_number": i, "text": prompt + "\n" + " ".join(["word"] * 30) + "."}
             for i, prompt in enumerate(prompts, 1)]
    provider.return_value = {"starts": [boundary(i, "", f"Discussion {i}", prompt)
                                        for i, prompt in enumerate(prompts, 1)]}
    result, method = await plan_textbook(pages, "Windy Days", "English", 4, fixed_number=1)
    provider.assert_awaited_once()
    assert method == "fallback"
    assert len(result.chapters[0].topics) == 1
    assert all(prompt in result.chapters[0].topics[0].text for prompt in prompts)


@pytest.mark.asyncio
async def test_scanned_page_is_transcribed_before_planning(provider, monkeypatch):
    scan = io.BytesIO()
    Image.new("RGB", (180, 240), "white").save(scan, format="PDF")
    text = "Chapter 2: Coasts\n2.1 Tides\nSea levels rise and fall.\n2.2 Waves\nWaves erode cliffs."
    transcribe = AsyncMock(return_value=text)
    monkeypatch.setattr(llm_service, "transcribe_page", transcribe)
    pages = extract_pdf_pages(scan.getvalue())
    await read_scanned_pages(scan.getvalue(), pages)
    transcribe.assert_awaited_once()
    outline, method = await plan_textbook(pages, "Landforms", "Geography", 8)
    assert method == "structure"
    assert [t.name for t in outline.chapters[0].topics] == ["Tides", "Waves"]
    provider.assert_not_awaited()
