"""网关按用户名找人必须**大小写精确**（委托 JWT 的 `sub` 和 M2M 的 `X-Acting-User` 共用 `_resolve_user`）。

MySQL / SQL Server 的默认排序规则大小写不敏感：`WHERE username = 'ZhangSan'` 会命中 `zhangsan`。
委托令牌里签的是 `ZhangSan`、`act_as` 白名单里写的也是 `ZhangSan`，库里却是另一个人 `zhangsan` ——
不比一次原值，就是代表了一个没被点名的人。PG 区分大小写测不出来，所以这里直接顶掉查询结果，测那道比较
"""

import asyncio

from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest

from backend.app.admin.crud.crud_user import user_dao
from backend.plugin.mcp.gateway import auth


def _resolve(monkeypatch: pytest.MonkeyPatch, *, asked: str, stored: str) -> Any:
    @asynccontextmanager
    async def fake_session() -> Any:
        yield None

    async def fake_get_by_username(db: Any, username: str) -> Any:  # ruff: ignore[unused-async]
        # 模拟大小写不敏感的排序规则：忽略大小写命中
        return SimpleNamespace(id=1, username=stored) if username.lower() == stored.lower() else None

    async def fake_get_jwt_user(pk: int) -> Any:  # ruff: ignore[unused-async]
        return SimpleNamespace(id=pk, username=stored, is_superuser=False)

    monkeypatch.setattr(auth, 'async_db_session', fake_session)
    monkeypatch.setattr(user_dao, 'get_by_username', fake_get_by_username)
    monkeypatch.setattr(auth, 'get_jwt_user', fake_get_jwt_user)
    return asyncio.run(auth._resolve_user(asked))


def test_case_insensitive_match_is_not_the_same_user(monkeypatch: pytest.MonkeyPatch) -> None:
    assert _resolve(monkeypatch, asked='ZhangSan', stored='zhangsan') is None


def test_exact_match_still_resolves(monkeypatch: pytest.MonkeyPatch) -> None:
    user = _resolve(monkeypatch, asked='zhangsan', stored='zhangsan')
    assert user is not None and user.username == 'zhangsan'
