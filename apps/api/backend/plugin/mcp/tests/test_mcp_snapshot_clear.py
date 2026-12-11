"""#521：权限码改名之后清一次用户快照（`hooks.clear_stale_user_snapshots`）。

快照 `fba:user:<id>` 缓存着角色 → 菜单 → 权限码，迁移碰不到 Redis。只在库里已经迁移过时清、清完记标记；
库还没迁移时既不清也不记 —— 先记了标记，迁移之后重建的旧快照就没人清了（评审）。
"""

import asyncio

import pytest
import sqlalchemy as sa

from backend.core.conf import settings
from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url
from backend.database.redis import RedisCli
from backend.plugin.mcp import hooks

_PROBE = f'{settings.JWT_USER_REDIS_PREFIX}:999000999'


def _run(monkeypatch: pytest.MonkeyPatch, *, migrated: bool) -> tuple[int, bool, bool]:
    async def go() -> tuple[int, bool, bool]:
        redis = RedisCli()
        engine = create_database_async_engine(get_database_url(unittest=True))
        monkeypatch.setattr(hooks, 'redis_client', redis)
        monkeypatch.setattr(hooks, 'async_db_session', create_database_async_session(engine))
        if not migrated:
            monkeypatch.setattr(hooks, '_MIGRATED', sa.text('SELECT 0'))
        try:
            await redis.delete(hooks.PERM_RENAME_MARKER)
            await redis.set(_PROBE, '{}', ex=60)
            cleared = await hooks.clear_stale_user_snapshots()
            return cleared, bool(await redis.exists(_PROBE)), bool(await redis.get(hooks.PERM_RENAME_MARKER))
        finally:
            await redis.delete(_PROBE, hooks.PERM_RENAME_MARKER)
            await redis.aclose()
            await engine.dispose()

    return asyncio.run(go())


def test_clears_snapshots_once_the_menus_are_migrated(monkeypatch: pytest.MonkeyPatch) -> None:
    cleared, probe_left, marked = _run(monkeypatch, migrated=True)
    assert cleared >= 1 and not probe_left, '迁移过了，旧快照要清掉'
    assert marked, '清完要记标记，以后的启动不再清'


def test_does_nothing_before_the_migration_ran(monkeypatch: pytest.MonkeyPatch) -> None:
    cleared, probe_left, marked = _run(monkeypatch, migrated=False)
    assert (cleared, probe_left, marked) == (0, True, False)


def test_only_snapshots_go_not_other_keys_under_the_same_prefix(monkeypatch: pytest.MonkeyPatch) -> None:
    """🔴 `fba:user:*` 底下不只是快照：登录锁 `fba:user:lock:*`、设密凭据 `fba:user:password_set_grant:*` /
    `…_claim:*` 也在这个前缀下。按前缀全删会把锁定中的账号解锁、把刚发出去的设密链接作废。
    只删 `JWT_USER_REDIS_PREFIX:<纯数字>`"""
    from backend.app.admin.utils import password_set_grant

    snapshot = f'{settings.JWT_USER_REDIS_PREFIX}:999000998'
    others = [
        f'{settings.USER_LOCK_REDIS_PREFIX}:999000998',
        f'{password_set_grant._PREFIX}:probe-999000998',
        f'{password_set_grant._CLAIM_PREFIX}:probe-999000998',
    ]

    async def go() -> tuple[bool, list[bool]]:
        redis = RedisCli()
        engine = create_database_async_engine(get_database_url(unittest=True))
        monkeypatch.setattr(hooks, 'redis_client', redis)
        monkeypatch.setattr(hooks, 'async_db_session', create_database_async_session(engine))
        try:
            await redis.delete(hooks.PERM_RENAME_MARKER)
            for key in (snapshot, *others):
                await redis.set(key, '1', ex=60)
            await hooks.clear_stale_user_snapshots()
            return bool(await redis.exists(snapshot)), [bool(await redis.exists(k)) for k in others]
        finally:
            await redis.delete(snapshot, *others, hooks.PERM_RENAME_MARKER)
            await redis.aclose()
            await engine.dispose()

    snapshot_left, others_left = asyncio.run(go())
    assert not snapshot_left, '用户快照要清掉'
    assert others_left == [True, True, True], f'锁 / 设密凭据 / 占位不该被清：{dict(zip(others, others_left))}'
