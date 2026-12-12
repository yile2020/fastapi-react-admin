"""插件钩子：把 MCP 网关挂到主应用上。

🔴 MCP 的会话管理器有自己的生命周期（`manager.run()`），而 **mount 进来的子应用的
lifespan 不会被执行** —— 漏了的表现是第一个请求就 `Task group is not initialized`。
所以由这里的 `lifespan` 在主应用启动时显式拉起。

网关始终挂上（`/api/v1/mcp`，旧路径 `/api/v1/ai/mcp` 并存到 2.0），开关 `MCP_ENABLED` 在每个请求上判
（关着就是 404）：改配置不用重启进程也能
关掉，测试里也能直接打开。
"""

import re

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import sqlalchemy as sa

from fastapi import FastAPI
from starlette.routing import Route

from backend.common.log import log
from backend.core.conf import LEGACY_MCP_KEYS_USED, settings
from backend.database.db import async_db_session
from backend.database.redis import redis_client

MCP_PATH = f'{settings.FASTAPI_API_V1_PATH}/mcp'
# 1.2 及以前的路径（#521）：已经有外部系统接在上面，新旧并存，2.0 删
LEGACY_MCP_PATH = f'{settings.FASTAPI_API_V1_PATH}/ai/mcp'


def setup(app: FastAPI) -> None:
    from backend.plugin.mcp.gateway.server import build_asgi_app, build_session_manager

    manager = build_session_manager()
    app.state.ai_mcp_manager = manager
    endpoint = build_asgi_app(manager)
    for path in (MCP_PATH, LEGACY_MCP_PATH):
        # ⚠️ 用精确路径的 Route，不用 `app.mount`：mount 只认 `path/…`，不带斜杠的
        # `path` 会被 307 重定向，而 MCP 客户端多数直接 POST 配置的 URL、不跟重定向。
        # Route 的 endpoint 不是函数时按原生 ASGI 应用调用
        app.router.routes.append(Route(path, endpoint=endpoint, methods=['GET', 'POST', 'DELETE']))
        # 外部系统的 Bearer 是我们自己的 M2M 凭据，不是 JWT。不放行的话 JWT 中间件会先把它当
        # 一个坏 JWT 拒掉（401「token 无效」），请求根本到不了网关的鉴权
        pattern = re.compile(rf'^{re.escape(path)}$')
        if not any(p.pattern == pattern.pattern for p in settings.TOKEN_REQUEST_PATH_EXCLUDE_PATTERN):
            settings.TOKEN_REQUEST_PATH_EXCLUDE_PATTERN.append(pattern)
    if LEGACY_MCP_KEYS_USED:
        log.warning(
            f'MCP 配置用的还是旧键名 {sorted(LEGACY_MCP_KEYS_USED)}，这一版照常生效、2.0 删；'
            '换成 MCP_*（对照表见 plugin/mcp/plugin.toml）'
        )


#: 清一次用户快照的标记。#521 权限码改名（`ai:mcp:*` → `mcp:client:*`）之后清过一次；#515 把「MCP 凭据」页并进
#: 「应用管理」（按钮换了上级、角色补授了页面）又要清一次 —— 换个标记名，已经清过 #521 那次的库也会再清一次
PERM_RENAME_MARKER = 'fba:mcp:menu_snapshot_515'
# 库里的菜单迁移（`ax000000mcpmenu` 改码 + `ba000000mcpintoopen` 挪按钮）跑过没有
_MIGRATED = sa.text(
    "SELECT COUNT(*) FROM sys_menu WHERE name = 'QueryAiMcpClient' AND perms LIKE 'mcp:client:list%' "
    "AND parent_id IN (SELECT id FROM sys_menu WHERE name = 'OpenApp')"
)


async def clear_stale_user_snapshots() -> int:
    """🔴 迁移改了 `sys_menu.perms`，但每个登录用户的快照（`fba:user:<id>`，含角色 → 菜单 → 权限码）还是旧的，
    要等 `TOKEN_EXPIRE_SECONDS`（默认 30 分钟）才过期 —— 升级后这段时间里 MCP 凭据 / 调用日志页全是 403，
    而代码、库、种子都是对的。迁移碰不到 Redis，所以在启动时清一次：只清快照（不影响登录态，token 在 `fba:token:*`），
    清完记个标记，以后的启动不再清。多副本同时启动各清一遍也无害（快照下次请求重建）

    :return: 清掉了几个
    """
    if await redis_client.get(PERM_RENAME_MARKER):
        return 0
    # 库还没迁移（开发时先起了服务、后跑 `db:upgrade`）：现在的快照和库是一致的，不清也不记标记 ——
    # 先记了标记，迁移之后重建出来的旧快照就没人清了（评审）
    async with async_db_session() as db:
        migrated = await db.scalar(_MIGRATED)
    if not migrated:
        return 0
    cleared = 0
    prefix = f'{settings.JWT_USER_REDIS_PREFIX}:'
    async for key in redis_client.scan_iter(match=f'{prefix}*', count=500):
        # 🔴 只删 `<前缀>:<用户 ID>`：同一个前缀下还有登录锁（`fba:user:lock:*`）和设密凭据
        # （`fba:user:password_set_grant:*` / `…_claim:*`），按前缀全删会把锁定中的账号解锁、把发出去的设密链接作废
        name = key.decode() if isinstance(key, bytes) else key
        if not name.removeprefix(prefix).isdigit():
            continue
        cleared += await redis_client.delete(key)
    await redis_client.set(PERM_RENAME_MARKER, '1')
    if cleared:
        log.info(f'MCP 菜单迁移（#521 / #515）：清掉 {cleared} 个旧的用户快照')
    return cleared


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    from backend.plugin.mcp.gateway.auth import delegation_issuer_problems

    for problem in delegation_issuer_problems():
        log.error(f'MCP_DELEGATION_ISSUERS 配置有误：{problem}')
    try:
        await clear_stale_user_snapshots()
    except Exception as e:  # Redis 抖一下不能让整个应用起不来：最坏是那 30 分钟的 403
        log.warning(f'清理旧的用户快照失败（最多 {settings.TOKEN_EXPIRE_SECONDS} 秒后自己过期）：{e}')
    manager = getattr(app.state, 'ai_mcp_manager', None)
    if manager is None:
        yield
        return
    async with manager.run():
        yield
