"""PostgreSQL support for DotLink's async, parameterized database calls."""
import asyncio
import time
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool


def _options(url):
    # The session pooler keeps this search path for the lifetime of the connection.
    options = conninfo_to_dict(url)
    if options.get("port") == "6543":
        raise ValueError("Use the Supabase session pooler on port 5432.")
    if options.get("host") not in ("127.0.0.1", "::1", "localhost"):
        if options.get("sslmode") not in ("verify-ca", "verify-full"):
            options["sslmode"] = "require"
    options.setdefault("connect_timeout", "12")
    return dict(options, row_factory=dict_row, cursor_factory=psycopg.ClientCursor, prepare_threshold=None)


def _configure(connection):
    connection.execute("SET search_path TO dotlink")
    connection.execute("SET TIME ZONE 'UTC'")
    connection.commit()
    connection.last_used = time.monotonic()


def connect(url):
    connection = psycopg.connect(**_options(url))
    try:
        _configure(connection)
        return connection
    except Exception:
        connection.close()
        raise


def initialize(url):
    schema = (Path(__file__).resolve().parents[1] / "sql" / "schema.sql").read_text(encoding="utf-8")
    with connect(url) as connection:
        connection.execute("SELECT pg_advisory_xact_lock(hashtext('dotlink.schema'))")
        connection.execute(schema)


def _check(connection):
    if connection.closed or time.monotonic() - connection.last_used > 30:
        ConnectionPool.check_connection(connection)


class DatabasePool:
    """Bound PostgreSQL sessions and keep waiting clients off the worker threads."""
    def __init__(self, url):
        self.pool = ConnectionPool(kwargs=_options(url), min_size=1, max_size=6, open=False,
                                   configure=_configure, check=_check, max_idle=120, timeout=15)
        self.slots = asyncio.Semaphore(self.pool.max_size)

    async def acquire(self):
        await asyncio.wait_for(self.slots.acquire(), timeout=15)
        checkout = asyncio.create_task(asyncio.to_thread(self.pool.getconn))
        try:
            connection = await asyncio.shield(checkout)
        except asyncio.CancelledError:
            # A worker thread may finish checking out a connection after cancellation.
            try:
                self.pool.putconn(await checkout)
            finally:
                self.slots.release()
            raise
        except Exception:
            self.slots.release()
            raise
        return PostgresDatabase(connection, self)

    async def release(self, connection):
        def give_back():
            try:
                if not connection.closed:
                    connection.rollback()
                    connection.last_used = time.monotonic()
            except psycopg.Error:
                connection.close()
            finally:
                self.pool.putconn(connection)
        try:
            await asyncio.to_thread(give_back)
        finally:
            self.slots.release()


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
    def __init__(self, connection, owner=None):
        self.connection = connection
        self.owner = owner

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
        connection, self.connection = self.connection, None
        if connection is None:
            return
        if self.owner:
            await asyncio.shield(self.owner.release(connection))
        else:
            await asyncio.to_thread(connection.close)
