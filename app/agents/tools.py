import re
import math
from typing import Dict, Any, List, Optional
from rapidfuzz import fuzz
from app.config import settings

def count_syllables(word: str) -> int:
    word = word.lower().strip(".,!?:;\"'")
    if not word:
        return 1
    # Count vowel groups
    count = len(re.findall(r'[aeiouy]+', word))
    if word.endswith('e') and not word.endswith('le') and len(word) > 2:
        count -= 1
    return max(1, count)

def check_reading_level(text: str, target_grade: int) -> Dict[str, Any]:
    """
    Deterministic Flesch-Kincaid readability calculation.
    Ensures sentence length and vocabulary match the child's grade level.
    """
    sentences = [s.strip() for s in re.split(r'[.!?]+', text) if s.strip()]
    if not sentences:
        return {"grade_level": target_grade, "suitable": True, "details": "Empty text"}

    words = [w for w in re.findall(r'\b\w+\b', text) if w]
    num_words = len(words)
    num_sentences = len(sentences)
    if num_words == 0:
        return {"grade_level": target_grade, "suitable": True, "details": "No words"}

    total_syllables = sum(count_syllables(w) for w in words)
    
    # Flesch-Kincaid Grade Level formula
    asl = num_words / max(1, num_sentences)
    asw = total_syllables / max(1, num_words)
    fk_grade = round(0.39 * asl + 11.8 * asw - 15.59, 1)
    fk_grade = max(1.0, min(12.0, fk_grade))

    diff = abs(fk_grade - target_grade)
    suitable = diff <= 2.5
    return {
        "calculated_grade": fk_grade,
        "target_grade": target_grade,
        "suitable": suitable,
        "avg_sentence_length": round(asl, 1),
        "avg_syllables_per_word": round(asw, 2),
        "feedback": "Matches grade level" if suitable else f"Complexity is grade {fk_grade}, target is {target_grade}"
    }

def calculator(a: float, op: str, b: float) -> Dict[str, Any]:
    """Verifies math and numerical arithmetic strictly."""
    op = op.strip()
    try:
        if op in ("+", "add"):
            res = a + b
        elif op in ("-", "sub", "subtract"):
            res = a - b
        elif op in ("*", "x", "mul", "multiply"):
            res = a * b
        elif op in ("/", "div", "divide"):
            if b == 0:
                return {"error": "Division by zero", "success": False}
            res = a / b
        elif op in ("^", "**", "pow", "power"):
            res = a ** b
        elif op in ("%", "mod", "modulo"):
            res = a % b
        else:
            return {"error": f"Unsupported operator '{op}'", "success": False}
        return {"result": round(res, 4), "success": True}
    except Exception as e:
        return {"error": str(e), "success": False}

def check_grounding(question_text: str, page_text: str) -> Dict[str, Any]:
    """
    Rapidfuzz token_set_ratio match of question against NCERT source page text.
    """
    if not question_text or not page_text:
        return {"grounded": False, "score": 0.0, "threshold": settings.GROUNDING_FUZZY_THRESHOLD}

    score = fuzz.token_set_ratio(question_text, page_text)
    is_grounded = score >= settings.GROUNDING_FUZZY_THRESHOLD
    return {
        "grounded": is_grounded,
        "score": round(score, 1),
        "threshold": settings.GROUNDING_FUZZY_THRESHOLD
    }

def count_words(text: str) -> int:
    """Counts words using word boundary regex."""
    if not text:
        return 0
    return len(re.findall(r'\b\w+\b', text))

def clean_child_friendly_title(raw_title: str) -> str:
    """Produces a clean child-friendly title taken from the book's heading."""
    if not raw_title:
        return "Topic Overview"
    title = raw_title.strip()
    # Remove leading chapter/topic markers like 'Chapter 1: ', 'Topic 1.1 - ', 'Unit 3: '
    title = re.sub(r'^(?:Chapter|Unit|Lesson|Topic|Section)\s*[\d\.\-:]+\s*', '', title, flags=re.IGNORECASE).strip()
    title = re.sub(r'^\d+\.\d+\s*[-:]?\s*', '', title).strip()
    title = re.sub(r'^[#*_\-\s]+', '', title).strip()
    title = re.sub(r'[:\s#*_\-]+$', '', title).strip()
    return title if title else "Topic Overview"

PEDAGOGICAL_MARKER_PATTERNS = [
    r'^(?:let us|let\'s)\s+(?:recite|sing|read|listen|think|speak|talk|learn|write|do|play|explore|solve)\b',
    r'^(?:think and (?:answer|write|discuss))\b',
    r'^(?:say (?:it )?aloud|word (?:power|fun|building)|fun (?:time|with words))\b',
    r'^(?:worked example|example|sample problem)\b',
    r'^(?:activity\s*\d*|try this|try these|do this)\b',
    r'^(?:exercise\s*[\d\.]*|practice time|check your progress|questions)\b',
    r'^(?:picture reading|reading comprehension)\b',
]
PEDAGOGICAL_MARKER_RE = re.compile('|'.join(PEDAGOGICAL_MARKER_PATTERNS), re.IGNORECASE)

def is_pedagogical_marker(line: str) -> bool:
    """Detects pedagogical activity and section markers across NCERT language and STEM."""
    clean = line.strip()
    return bool(PEDAGOGICAL_MARKER_RE.search(clean))

def is_example_or_worked_problem(line: str) -> bool:
    """Detects start of an example, activity or worked problem that must never be split."""
    return bool(re.search(r'^(?:Worked Example|Example|Problem|Try This|Try These|Activity|Let us Solve)\b', line.strip(), re.IGNORECASE))

def is_heading_line(line: str) -> bool:
    """Detects whether a line represents a heading or sub-heading."""
    clean = line.strip()
    if not clean or len(clean) > 75 or clean.endswith('.') or not usable_topic_name(clean):
        return False
    # Explicit heading patterns
    if re.search(r'^(?:Chapter|Unit|Lesson|Topic|Section)\s*\d+', clean, re.IGNORECASE):
        return True
    if re.search(r'^\d+\.\d+\s+[A-Za-z]', clean):
        return True
    if re.search(r'^[A-Z][A-Za-z0-9\s,\-\'"]{2,55}:$', clean):
        return True
    if clean.startswith('#'):
        return True
    # Clean standalone title-case lines
    words = clean.split()
    if 2 <= len(words) <= 9 and all(w[0].isupper() or w.lower() in {'a', 'an', 'the', 'of', 'and', 'in', 'with', 'to', 'for'} for w in words) and not clean.endswith('?'):
        if re.search(r'^(page \d+|\d+|table of contents|contents|index|syllabus)$', clean, re.IGNORECASE):
            return False
        return True
    return False

_SECTION_NUMBER = re.compile(
    r"^(?:(?:topic|section)\s+\d+(?:\.\d+)?|(?P<chapter>\d+)\.\d+)"
    r"(?:\s*[.:\-–—]\s*|\s+)(?P<title>\S.*)$", re.I
)
_SUPPORT_HEADING = re.compile(
    r"^(?:worked examples?|examples?|key points?|try it|practice|exercises?|questions?|"
    r"answers?|solutions?|summary|review|steps?|materials required|note to the teacher|"
    r"back to contents|chapter|unit|lesson)\b", re.I
)

def usable_topic_name(title):
    """Reject typesetting debris, empty labels and fragments made only of connectors."""
    if re.search(r"\b(?:indd|reprint\s+\d{4})\b|\d{1,2}:\d{2}:\d{2}", title, re.I):
        return False
    words = re.findall(r"[^\W\d_]+", title.casefold())
    return any(w not in {"of", "a", "an", "the", "to", "with", "for", "and", "in", "or"} for w in words)


_ACTIVITY_GOALS = {
    "reading": re.compile(r"^(?:let us|let['’]s) (?:read|recite|sing|speak|talk|think|listen)\b", re.I),
    "language": re.compile(r"^(?:(?:let us|let['’]s) learn|word (?:power|fun|building))\b", re.I),
    "practice": re.compile(r"^(?:let us|let['’]s) (?:write|do|play)\b", re.I),
}


def activity_goal(line):
    return next((goal for goal, pattern in _ACTIVITY_GOALS.items() if pattern.match(line)), None)


def _activity_sections(blocks, chapter_title):
    """Keep connected prompts together. An activity label alone is not a lesson."""
    groups = []
    for block in blocks:
        goal = activity_goal(block["heading"]) if block["kind"] == "activity" else None
        if not groups or (goal and groups[-1]["goal"] and goal != groups[-1]["goal"]):
            groups.append({"goal": goal, "paragraphs": [], "words": 0, "kind": "activity"})
        group = groups[-1]
        group["goal"] = goal or group["goal"]
        group["paragraphs"].extend(block["paragraphs"])
        group["words"] += block["words"]

    # A few lines of practice belong with their neighbours. Keep the stronger
    # goal as the title and preserve every fragment in its original order.
    while len(groups) > 1:
        index = min(range(len(groups)), key=lambda i: groups[i]["words"])
        if groups[index]["words"] >= 65:
            break
        left = max(0, index - 1)
        a, b = groups[left:left + 2]
        a["goal"] = max((a, b), key=lambda g: g["words"])["goal"]
        a["paragraphs"].extend(b["paragraphs"])
        a["words"] += b["words"]
        del groups[left + 1]
    if len(groups) < 2:
        return []
    for group in groups:
        text = " ".join(p["text"] for p in group["paragraphs"]).casefold()
        if group["goal"] == "reading":
            name = f"Reading and Discussing {chapter_title}" if "speak" in text or "discuss" in text else f"Understanding {chapter_title}"
        elif group["goal"] == "language":
            if "preposition" in text:
                name = "Vocabulary and Prepositions"
            elif re.search(r"\b(vocabulary|words?|grammar|spelling)\b", text):
                name = "Vocabulary and Word Practice"
            else:
                name = f"Key Ideas in {chapter_title}"
        else:
            if "write" in text:
                name = "Writing and Creative Activities" if re.search(r"\b(create|project|draw|make)\b", text) else "Writing Practice"
            else:
                name = "Practical Activities"
        group.update(heading=name, rule="Grouped related activities around one learning goal")
    return groups


def _section_title(line, chapter_number):
    """Recognise numbered lessons without treating decimals in problems as titles."""
    if len(line) > 100 or line.endswith((".", "!")):
        return None
    match = _SECTION_NUMBER.fullmatch(line)
    if not match:
        return None
    name = match["title"].strip(" :")
    if len(name) < 2 or not usable_topic_name(name):
        return None
    if match["chapter"] and (
        int(match["chapter"]) != chapter_number or name[0].islower() or re.search(r"[=+<>]", name)
    ):
        return None
    return name


def _section_blocks(blocks, chapter_title):
    """Prefer the book's outline. Only infer unnumbered sections with supporting text."""
    numbered = [i for i, block in enumerate(blocks) if block["kind"] == "section"]
    if len(numbered) >= 2:
        starts = numbered
    else:
        starts = []
        for i, block in enumerate(blocks):
            name = block["heading"]
            if (block["kind"] == "heading" and name.casefold() != chapter_title.casefold()
                  and not _SUPPORT_HEADING.match(name) and block["words"] >= 25):
                starts.append(i)
        if len(starts) < 2:
            return _activity_sections(blocks, chapter_title)

    # Repeated headers on continuation pages and empty headings are not new lessons.
    sections = []
    first_start = None
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else len(blocks)
        block = blocks[start]
        paragraphs = [p for b in blocks[start:end] for p in b["paragraphs"]]
        words = sum(p["words"] for p in paragraphs)
        empty = words <= count_words(paragraphs[0]["text"].splitlines()[0])
        if empty and not sections:
            continue
        if first_start is None:
            first_start = start
        if sections and (empty or sections[-1]["heading"].casefold() == block["heading"].casefold()):
            sections[-1]["paragraphs"].extend(paragraphs)
            sections[-1]["words"] += words
        else:
            sections.append({**block, "paragraphs": paragraphs, "words": words})
    if len(sections) < 2:
        return []
    # Keep chapter introductions with the first lesson, even on a separate page.
    intro = [p for b in blocks[:first_start] for p in b["paragraphs"]]
    sections[0]["paragraphs"] = intro + sections[0]["paragraphs"]
    sections[0]["words"] += sum(p["words"] for p in intro)
    return sections


def _prose_fragments(text):
    """Create safe break points in a dense page that has no paragraph breaks."""
    if count_words(text) <= settings.TOPIC_MAX_WORDS:
        return [text]
    pieces = []
    start = 0
    previous = 0
    words = 0
    for boundary in re.finditer(r"(?<=[.!?।])\s+", text):
        words += count_words(text[previous:boundary.start()])
        previous = boundary.end()
        if words >= settings.TOPIC_MIN_WORDS // 4:
            pieces.append(text[start:boundary.start()])
            start = boundary.end()
            words = 0
    if start < len(text):
        pieces.append(text[start:])
    return pieces


def _partition_blocks(blocks):
    """Choose book-order boundaries globally, without a too-small tail."""
    n = len(blocks)
    best = {n: (0, [])}
    for start in range(n - 1, -1, -1):
        words = 0
        for end in range(start + 1, n + 1):
            words += blocks[end - 1]["words"]
            if words > settings.TOPIC_MAX_WORDS:
                break
            if words >= settings.TOPIC_MIN_WORDS and end in best:
                score = (words - settings.TOPIC_TARGET_WORDS) ** 2 + best[end][0]
                if start not in best or score < best[start][0]:
                    best[start] = (score, [blocks[start:end]] + best[end][1])
    if 0 in best:
        return best[0][1]

    # Sparse pages and indivisible examples can make the minimum impossible.
    # Keep the source intact, allowing a short part instead of rejecting the upload.
    groups = []
    words = 0
    for block in blocks:
        if not groups or words + block["words"] > settings.TOPIC_MAX_WORDS:
            groups.append([])
            words = 0
        groups[-1].append(block)
        words += block["words"]
    return groups


def split_sections(pages, chapter_title="", chapter_number=1):
    """Partition whole chapters and atomic book headings; retain exact page fragments."""
    if not pages:
        return []
    title = clean_child_friendly_title(chapter_title) if chapter_title else "Chapter Overview"
    total = sum(count_words(p["text"]) for p in pages)

    # 1. First parse pages into blocks respecting worked examples, headings, and pedagogical markers
    raw_blocks = []
    current_heading = title
    current_paragraphs = []
    current_rule = "chapter_start"
    kind = "intro"
    example = False

    def flush_block():
        nonlocal current_paragraphs, current_heading, current_rule
        if current_paragraphs:
            words = sum(count_words(p["text"]) for p in current_paragraphs)
            raw_blocks.append({
                "heading": current_heading,
                "kind": kind,
                "paragraphs": current_paragraphs,
                "words": words,
                "rule": current_rule
            })
            current_paragraphs = []

    for page in pages:
        lines = []
        def flush_paragraph():
            nonlocal lines, example
            if lines:
                text = "\n".join(lines)
                fragment = {"page_number": page["page_number"], "text": text}
                if example and current_paragraphs and current_paragraphs[-1].get("example"):
                    current_paragraphs[-1]["fragments"].append(fragment)
                    current_paragraphs[-1]["text"] += "\n\n" + text
                    current_paragraphs[-1]["words"] = count_words(current_paragraphs[-1]["text"])
                else:
                    for part in _prose_fragments(text):
                        piece = {"page_number": page["page_number"], "text": part}
                        current_paragraphs.append({
                            **piece,
                            "fragments": [piece],
                            "example": False,
                            "words": count_words(part)
                        })
                lines = []

        # Some PDFs extract a floating activity banner *after* its exercise.
        # Start at the prompt, retaining the banner and the original text order.
        page_lines = page["text"].splitlines()
        prompts = {}
        prompt = None
        for index, raw in enumerate(page_lines):
            label = raw.strip()
            if re.match(r"^A[.)]\s+", label):
                prompt = index
            elif activity_goal(label):
                if prompt is not None and index > prompt and not page_lines[index - 1].strip().startswith("Let us"):
                    prompts[prompt] = label
                prompt = None
        for index, raw in enumerate(page_lines):
            line = raw.strip()
            section_title = _section_title(line, chapter_number)
            if not line:
                flush_paragraph()
            elif index in prompts:
                flush_paragraph()
                flush_block()
                current_heading = prompts[index]
                current_rule = "Activity prompt before its printed heading"
                kind = "activity"
                example = False
                lines.append(line)
            elif section_title:
                flush_paragraph()
                flush_block()
                current_heading = section_title
                current_rule = f"Section heading: '{line}'"
                kind = "section"
                example = False
                lines.append(line)
            elif is_example_or_worked_problem(line):
                flush_paragraph()
                example = False
                # A new example starts a new atomic item
                current_paragraphs.append({
                    "page_number": page["page_number"],
                    "text": line,
                    "fragments": [{"page_number": page["page_number"], "text": line}],
                    "example": True,
                    "words": count_words(line)
                })
                example = True
            elif is_pedagogical_marker(line):
                flush_paragraph()
                flush_block()
                current_heading = clean_child_friendly_title(line)
                current_rule = f"pedagogical_marker: '{line}'"
                kind = "activity"
                example = False
                lines.append(line)
            elif is_heading_line(line):
                flush_paragraph()
                flush_block()
                current_heading = clean_child_friendly_title(line)
                current_rule = f"heading: '{line}'"
                kind = "heading"
                example = False
                lines.append(line)
            else:
                lines.append(line)
        flush_paragraph()
    flush_block()

    sections = _section_blocks(raw_blocks, title)
    short = total <= settings.TOPIC_MAX_WORDS
    if not sections and short:
        groups = [[{"heading": title, "paragraphs": [
            {"fragments": [dict(p)], "text": p["text"], "words": count_words(p["text"])} for p in pages
        ]}]]
    else:
        normalized = []
        for block in sections or raw_blocks:
            if block["words"] <= settings.TOPIC_MAX_WORDS:
                normalized.append(block)
                continue
            parts = _partition_blocks(block["paragraphs"])
            for i, part in enumerate(parts, 1):
                suffix = f", part {i}/{len(parts)}" if len(parts) > 1 else ""
                normalized.append({
                    "heading": block["heading"] + suffix,
                    "kind": block["kind"],
                    "paragraphs": part,
                    "words": sum(p["words"] for p in part),
                    "rule": block["rule"] + suffix
                })
        groups = [[block] for block in normalized] if sections else _partition_blocks(normalized)

    topics = []
    for i, group in enumerate(groups):
        fragments = [f for b in group for p in b["paragraphs"] for f in p["fragments"]]
        page_text = {}
        for f in fragments:
            page_text.setdefault(f["page_number"], []).append(f["text"])
        source = [{"page_number": num, "text": "\n\n".join(texts)} for num, texts in page_text.items()]
        text = "\n\n".join(p["text"] for p in source)
        best_block = max(group, key=lambda block: sum(p["words"] for p in block["paragraphs"]))
        topic_heading = best_block["heading"]
        if short and not sections:
            rule_trace = "Chapter is short, kept as one topic"
        elif total > settings.SMALL_CHAPTER_MAX_WORDS and len(pages) > settings.SMALL_CHAPTER_MAX_PAGES:
            rule_trace = f"Chapter is long, split into {len(groups)} topics"
        else:
            rule_trace = best_block["rule"]

        topics.append({
            "topic_number": i + 1,
            "chapter_number": chapter_number,
            "chapter_title": title,
            "name": topic_heading,
            "numbered_section": best_block.get("kind") == "section",
            "start_page": source[0]["page_number"],
            "end_page": source[-1]["page_number"],
            "text": text,
            "word_count": count_words(text),
            "source_pages": source,
            "summary": f"Explore {topic_heading} with examples and practice.",
            "decision_trace": rule_trace
        })
    return topics
