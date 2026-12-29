"""PostgreSQL support for DotLink's async, parameterized database calls."""
import asyncio
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row


def connect(url):
    # The session pooler keeps this search path for the lifetime of the connection.
    options = conninfo_to_dict(url)
    if options.get("port") == "6543":
        raise ValueError("Use the Supabase session pooler on port 5432.")
    if options.get("host") not in ("127.0.0.1", "::1", "localhost"):
        if options.get("sslmode") not in ("verify-ca", "verify-full"):
            options["sslmode"] = "require"
    options.setdefault("connect_timeout", "12")
    connection = psycopg.connect(
        **options, row_factory=dict_row, cursor_factory=psycopg.ClientCursor, prepare_threshold=None,
    )
    try:
        connection.execute("SET search_path TO dotlink")
        connection.execute("SET TIME ZONE 'UTC'")
        connection.commit()
        return connection
    except Exception:
        connection.close()
        raise


def initialize(url):
    schema = (Path(__file__).resolve().parents[1] / "sql" / "schema.sql").read_text(encoding="utf-8")
    with connect(url) as connection:
        connection.execute("SELECT pg_advisory_xact_lock(hashtext('dotlink.schema'))")
        connection.execute(schema)


class Result:
    """Psycopg buffers completed query results on the client."""
    def __init__(self, cursor):
        self.cursor = cursor
        self.rowcount = cursor.rowcount

    async def fetchone(self):
        return self.cursor.fetchone()

    async def fetchall(self):
        return self.cursor.fetchall()


class PostgresDatabase:
    # Run libpq in worker threads for both Windows Proactor and Linux event loops.
    def __init__(self, connection):
        self.connection = connection

    async def execute(self, query, params=()):
        cursor = await asyncio.to_thread(self.connection.execute, query.replace("?", "%s"), params)
        return Result(cursor)

    async def executemany(self, query, params):
        with self.connection.cursor() as cursor:
            await asyncio.to_thread(cursor.executemany, query.replace("?", "%s"), params)

    async def commit(self):
        await asyncio.to_thread(self.connection.commit)

    async def rollback(self):
        await asyncio.to_thread(self.connection.rollback)

    async def close(self):
        await asyncio.to_thread(self.connection.close)
