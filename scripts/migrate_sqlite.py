"""Import a DotLink SQLite snapshot into DATABASE_URL with one PostgreSQL transaction."""
import argparse
from collections import Counter
from contextlib import closing
from pathlib import Path
import sqlite3
import sys

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import postgres
from app.config import settings


TABLES = (
    "profiles", "children", "textbooks", "topics", "source_pages", "lesson_bundles",
    "questions", "agent_steps", "sessions", "attempts", "quiz_submissions", "idle_events",
)


def _copy_rows(target, table, rows, keys=("id",)):
    """Replaying the same import is safe. A conflicting ID aborts the whole import."""
    if not rows:
        return
    columns = tuple(rows[0])
    names = sql.SQL(", ").join(map(sql.Identifier, columns))
    relation = sql.Identifier("dotlink", table)
    insert = sql.SQL("INSERT INTO {} ({}) VALUES ({}) ON CONFLICT ({}) DO NOTHING").format(
        relation, names, sql.SQL(", ").join([sql.Placeholder()] * len(columns)),
        sql.SQL(", ").join(map(sql.Identifier, keys)),
    )
    with psycopg.Cursor(target) as cursor:
        cursor.executemany(insert, [
            [Jsonb(value) if isinstance(value, dict) else value for value in row.values()] for row in rows
        ])
        if cursor.rowcount == len(rows):
            return
    expected = {tuple(row[key] for key in keys): row for row in rows}
    for saved in target.execute(sql.SQL("SELECT {} FROM {}").format(names, relation)):
        key = tuple(saved[k] for k in keys)
        if key in expected and expected.pop(key) != saved:
            raise ValueError(f"Conflicting data in {table}. Import rolled back.")
    if expected:
        raise ValueError(f"Missing rows in {table}. Import rolled back.")


def _pdf_path(root, path):
    # Old installations stored either a full filename or a path relative to local_storage.
    file = Path(path)
    for candidate in (root / file, root / file.name):
        if candidate.resolve().is_relative_to(root) and candidate.is_file() and candidate.suffix.lower() == ".pdf":
            return candidate
    return None


def migrate(database, storage, url):
    if not url:
        raise ValueError("Set DATABASE_URL to the destination PostgreSQL session URI.")
    root = Path(storage).resolve()
    source_uri = Path(database).resolve(strict=True).as_uri() + "?mode=ro"
    totals = Counter()
    with closing(sqlite3.connect(source_uri, uri=True)) as source:
        source.row_factory = sqlite3.Row
        source.execute("BEGIN")
        if source.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("SQLite integrity check failed.")
        postgres.initialize(url)
        with postgres.connect(url) as target:
            target.execute("SELECT pg_advisory_xact_lock(hashtext('dotlink.import'))")
            imported = {}
            recovery = []
            for table in TABLES:
                # The destination defines required relationships, including those
                # absent from older SQLite databases.
                references = target.execute("""
                    SELECT k.column_name, c.table_name AS parent, k.is_nullable
                    FROM (
                        SELECT u.*, cols.is_nullable FROM information_schema.key_column_usage u
                        JOIN information_schema.columns cols USING (table_schema,table_name,column_name)
                    ) k
                    JOIN information_schema.constraint_column_usage c
                      ON c.constraint_schema=k.constraint_schema AND c.constraint_name=k.constraint_name
                    WHERE k.table_schema='dotlink' AND k.table_name=%s AND c.table_name<>k.table_name
                """, (table,)).fetchall()
                rows = []
                for record in source.execute(f"SELECT * FROM {table}"):
                    row = dict(record)
                    missing = [ref for ref in references if row.get(ref["column_name"]) is not None
                               and row[ref["column_name"]] not in imported[ref["parent"]]]
                    if missing:
                        recovery.append(dict(source_table=table, source_id=row["id"], original_row=row.copy()))
                        if any(ref["is_nullable"] == "NO" for ref in missing):
                            totals["recovery_only"] += 1
                            continue
                        for ref in missing:
                            row[ref["column_name"]] = None
                    rows.append(row)
                _copy_rows(target, table, rows)
                imported[table] = {row["id"] for row in rows}
                totals["active_rows"] += len(rows)
            _copy_rows(target, "migration_recovery", recovery, ("source_table", "source_id"))
            totals["recovery_copies"] = len(recovery)
            if source.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chapter_files'").fetchone():
                for chapter in source.execute("SELECT * FROM chapter_files"):
                    if chapter["textbook_id"] in imported["textbooks"]:
                        _copy_rows(target, "chapter_files", [dict(chapter)], ("textbook_id", "chapter_number"))
                        totals["pdfs"] += 1
            for book in source.execute("SELECT id,storage_path FROM textbooks WHERE storage_path IS NOT NULL"):
                if book["id"] not in imported["textbooks"]:
                    continue
                path = _pdf_path(root, book["storage_path"])
                if not path:
                    totals["missing_pdfs"] += 1
                    continue
                _copy_rows(target, "textbook_files", [
                    dict(textbook_id=book["id"], content=path.read_bytes())
                ], ("textbook_id",))
                totals["pdfs"] += 1
    return dict(totals)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("--storage", type=Path)
    args = parser.parse_args()
    try:
        print(migrate(args.database, args.storage or args.database.parent / "local_storage", settings.DATABASE_URL))
    except psycopg.Error as exc:
        sys.exit(f"PostgreSQL import failed ({type(exc).__name__}). Check the destination and conflicting records.")
