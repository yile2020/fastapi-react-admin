"""beat 的同步引擎也要设 MySQL 会话时区（#527 只给异步引擎和 alembic 加了）

beat 读调度、写 `last_run_at` 走 `sync_db.py` 的同步引擎。MySQL 的 `DATETIME` 不存偏移，会话时区和应用时区不一致时，
数据库自己生成的时间（`now()`）读回来差 8 小时 —— 和 `database/db.py: register_mysql_session_time_zone` 同一个坑。
本机没有 MySQL：测「建连时会不会执行 `SET time_zone`」，用假的 DBAPI 连接触发 connect 事件，不真连。
"""

from collections.abc import Generator
from typing import Any

import pytest

from backend.app.task import sync_db


class _Cursor:
    def __init__(self, sink: list[str]) -> None:
        self.sink = sink

    def execute(self, sql: str) -> None:
        self.sink.append(sql)

    def close(self) -> None:
        pass


class _Conn:
    def __init__(self) -> None:
        self.executed: list[str] = []

    def cursor(self) -> _Cursor:
        return _Cursor(self.executed)


@pytest.fixture
def fresh_engine(monkeypatch: pytest.MonkeyPatch) -> Generator[None, None, None]:
    monkeypatch.setattr(sync_db, '_engine', None)
    monkeypatch.setattr(sync_db, '_factory', None)
    yield
    if sync_db._engine is not None:
        sync_db._engine.dispose()


def _connect_once() -> list[str]:
    """只跑我们挂的那几个 connect 监听（方言自己的会去读真连接的属性，假连接给不了）"""
    conn = _Conn()
    for listener in sync_db._engine.pool.dispatch.connect:  # type: ignore[union-attr]  # connect 是连接池事件
        if listener.__module__.startswith('backend.'):
            listener(conn, None)
    return conn.executed


@pytest.mark.usefixtures('fresh_engine')
def test_the_beat_engine_sets_the_mysql_session_time_zone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sync_db, 'get_result_backend', lambda: 'db+mysql+pymysql://u:p@127.0.0.1:3306/fba')
    sync_db._ensure()
    executed: Any = _connect_once()
    assert any(sql.startswith('SET time_zone') for sql in executed), executed


@pytest.mark.usefixtures('fresh_engine')
def test_other_dialects_are_left_alone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sync_db, 'get_result_backend', lambda: 'db+postgresql+psycopg://u:p@127.0.0.1:5432/fba')
    sync_db._ensure()
    assert _connect_once() == []
