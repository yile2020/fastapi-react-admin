import asyncio
import contextlib
import os
import time

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Literal

import socketio

from alembic.config import Config as AlembicConfig
from fastapi import Depends, FastAPI
from fastapi_pagination import add_pagination
from prometheus_client import make_asgi_app
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection
from starlette.middleware.authentication import AuthenticationMiddleware
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
from starlette.staticfiles import StaticFiles
from starlette_context.middleware import ContextMiddleware
from starlette_context.plugins import RequestIdPlugin

from backend import __version__
from backend.common.build_info import build_info
from backend.common.cache.pubsub import cache_pubsub_manager
from backend.common.exception.exception_handler import register_exception
from backend.common.lifespan import lifespan_manager
from backend.common.log import log, set_custom_logfile, setup_logging
from backend.common.observability.otel import init_otel
from backend.common.response.response_code import StandardResponseCode
from backend.common.socketio.server import presence_heartbeat, sweep_presence_keys
from backend.core.conf import settings
from backend.core.path_conf import PUBLIC_UPLOAD_DIR, STATIC_DIR, UPLOAD_DIR
from backend.database.db import async_db_session, async_engine, create_tables, dispose_database
from backend.database.redis import redis_client
from backend.middleware.access_middleware import AccessMiddleware
from backend.middleware.i18n_middleware import I18nMiddleware
from backend.middleware.jwt_auth_middleware import JwtAuthMiddleware
from backend.middleware.opera_log_middleware import OperaLogMiddleware
from backend.middleware.state_middleware import StateMiddleware
from backend.plugin.hooks import init_plugin_otel_hooks, register_plugin_hooks
from backend.plugin.router import build_final_router
from backend.utils.demo_mode import demo_site
from backend.utils.limiter import sweep_limiter_keys
from backend.utils.openapi import ensure_unique_route_names, simplify_operation_ids
from backend.utils.serializers import MsgSpecJSONResponse
from backend.utils.snowflake import snowflake
from backend.utils.trace_id import OtelTraceIdPlugin


async def _verify_production_database() -> None:
    """prod 启动前对数据库做两项检查，任一不过就拒绝启动

    **1. 迁移版本必须在 head。**

    prod 下**不建表**（见下面 `register_init` 里的分支）。`create_tables()`
    走的是 `metadata.create_all`，它只建不改：模型加了一列，已存在的表不会跟着变，
    表现是运行时一片 `Invalid column name`。更麻烦的是它会让「忘了跑迁移」
    伪装成「服务正常启动」，直到某个接口碰到那一列才炸。
    改成校验之后，同一个场景变成启动即失败 —— 硬纪律 9 说的「失败必须是可见状态」。

    **2. 不能有账号还在用种子密码。**

    `fba init` 收尾会强制改密，但那条路绕得开：直接拿 `backend/sql/**` 灌库、
    或者从测试环境 dump 一份过来，都不经过 init。这里按 hash 字面量比对兜底，
    无论库是怎么来的都拦得住（种子 hash 是固定盐，三个方言里同一个常量）。

    ⚠️ 只查 `SEEDED_PASSWORD_HASHES`（admin/test），**不查**
    `SEEDED_DEMO_PASSWORD_HASHES`（公开演示用的 8 个组织架构账号）——后者的密码
    设计上永远是 123456，查了就是拿自己的这条检查把自己的公开演示功能锁死。
    实测踩过：两份混在一起时，同步演示账号进库、下次重启 api 就直接崩溃重启。

    :return:
    """
    from alembic.script import ScriptDirectory
    from sqlalchemy import inspect, select, text

    from backend.app.admin.model import User
    from backend.app.admin.utils.password_security import SEEDED_PASSWORD_HASHES
    from backend.core.path_conf import BASE_PATH

    problems: list[str] = []

    async with async_db_session() as db:
        conn = await db.connection()
        has_version_table = await conn.run_sync(lambda c: inspect(c).has_table('alembic_version'))
        if not has_version_table:
            problems.append(
                '数据库里没有 alembic_version 表 —— 这个库是 create_all 建的但没 stamp。'
                '跑 `fba init`（会自动 stamp head），或对已有库 `alembic stamp <当前版本>` 后 `alembic upgrade head`'
            )
        else:
            stamped = {row[0] for row in (await conn.execute(text('SELECT version_num FROM alembic_version')))}
            config = AlembicConfig(str(BASE_PATH / 'alembic.ini'))
            config.set_main_option('script_location', str(BASE_PATH / 'alembic'))
            heads = set(ScriptDirectory.from_config(config).get_heads())
            if stamped != heads:
                problems.append(
                    f'数据库迁移版本 {sorted(stamped) or "（空）"} 不等于 head {sorted(heads)}'
                    ' —— 先跑 `alembic upgrade head`'
                )

        seeded = (
            (
                await db.execute(
                    select(User.username).where(User.password.in_(SEEDED_PASSWORD_HASHES), User.deleted == 0)
                )
            )
            .scalars()
            .all()
        )
        if seeded:
            problems.append(f'这些账号仍在使用种子数据里的默认密码（123456）：{sorted(seeded)} —— 改掉之后再启动')

    if problems:
        lines = '\n'.join(f'  {i}. {p}' for i, p in enumerate(problems, 1))
        raise RuntimeError(f'\n\n🔴 ENVIRONMENT=prod，数据库检查未通过，拒绝启动：\n{lines}\n')


async def dev_schema_action(conn: AsyncConnection) -> Literal['create_all', 'up_to_date', 'behind', 'unknown']:
    """开发环境启动时该不该 `create_all`（#492）

    🔴 **库里已经有 `alembic_version` 就不再 `create_all`。** `git pull` 之后只要 `pnpm dev` 先起来，
    `create_all` 就把新迁移要建的表抢先建好了；接着 `pnpm db:upgrade` 在那条迁移的 `create_table` 上
    `DuplicateTable`，库永远卡在旧版本，同一条链上后面的加列迁移也跟着上不去 —— 表现是某些接口 500，
    看不出和「先起了服务」有关。表从此只由迁移建；落后了就打一条醒目的日志，让人先 `pnpm db:upgrade`。

    没有 `alembic_version` 的库（刚 `CREATE DATABASE` 的空库）照旧 `create_all`，保留「起来就有表」的便利。

    `unknown`：库里记的版本本地迁移脚本里没有 —— 别的分支把它升过去了，库比代码**新**。这时说「落后、先升级」
    方向是反的（升级会报找不到 revision），要切回那个分支，或用新代码 downgrade（#502 评审）。
    """
    from alembic.script import ScriptDirectory
    from sqlalchemy import inspect

    from backend.core.path_conf import BASE_PATH

    if not await conn.run_sync(lambda c: inspect(c).has_table('alembic_version')):
        return 'create_all'
    stamped = {row[0] for row in await conn.execute(text('SELECT version_num FROM alembic_version'))}
    config = AlembicConfig(str(BASE_PATH / 'alembic.ini'))
    config.set_main_option('script_location', str(BASE_PATH / 'alembic'))
    script = ScriptDirectory.from_config(config)
    known = {rev.revision for rev in script.walk_revisions()}
    if stamped - known:
        return 'unknown'
    return 'up_to_date' if stamped == set(script.get_heads()) else 'behind'


async def _prepare_dev_database() -> None:
    async with async_engine.connect() as conn:
        action = await dev_schema_action(conn)
    if action == 'create_all':
        await create_tables()
    elif action == 'behind':
        log.error(
            '🔴 数据库迁移落后于代码 —— 先跑 `pnpm db:upgrade`。'
            '开发环境在已有 alembic_version 的库上不再自动建表（会让迁移撞「表已存在」，#492）'
        )
    elif action == 'unknown':
        log.error(
            '🔴 数据库的迁移版本比代码新（本地迁移脚本里找不到库里记的那个版本，像是另一个分支升过）—— '
            '切回升级它的那个分支，或在那个分支上 `alembic downgrade` 到这里有的版本'
        )


@lifespan_manager.register
@asynccontextmanager
async def register_init(app: FastAPI) -> AsyncGenerator[None, None]:
    """
    启动初始化

    :param app: FastAPI 应用实例
    :return:
    """
    # Alembic 导入入口加载模型时临时关闭外发，只有 API 真正启动时才报告配置。
    _log_otlp_config()

    # 🔴 prod **不建表**，生产环境唯一合法的建表途径是 alembic —— 见 _verify_production_database 的说明。
    # 开发环境只在库里还没有 alembic_version 时 create_all（见 dev_schema_action）
    if settings.ENVIRONMENT == 'prod':
        await _verify_production_database()
    else:
        await _prepare_dev_database()

    # 初始化 redis
    await redis_client.init()

    # 初始化 snowflake 节点
    if settings.SNOWFLAKE_ENABLED or settings.DATABASE_PK_MODE == 'snowflake':
        await snowflake.init()

    # 创建操作日志任务
    opera_log_task = asyncio.create_task(OperaLogMiddleware.consumer())

    # 启动缓存 Pub/Sub 监听器
    cache_pubsub_manager.start_listener()

    # 在线状态：升级前留下的无 TTL key 补上 TTL，本进程的连接靠心跳续期（#401）
    await sweep_presence_keys()
    # 限流桶：升级前留下的无 TTL zset 补上 TTL（#401）
    await sweep_limiter_keys()
    presence_task = asyncio.create_task(presence_heartbeat())

    try:
        yield
    finally:
        presence_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await presence_task

        # 停止缓存 Pub/Sub 监听器
        await cache_pubsub_manager.stop_listener()

        # 停操作日志消费者：先排空再退出。🔴 不要改回直接 cancel() —— 那会丢掉消费者手里
        # 还没写的那一批，每次发版 / 重启都丢（见 common/queue.py: batch_consume）
        await OperaLogMiddleware.stop_consumer(opera_log_task)

        # 释放 snowflake 节点
        if settings.SNOWFLAKE_ENABLED or settings.DATABASE_PK_MODE == 'snowflake':
            await snowflake.shutdown()

        # 关闭 redis 连接
        await redis_client.aclose()

        # 释放数据库连接池
        await dispose_database()


def register_app() -> FastAPI:
    """注册 FastAPI 应用"""

    app = FastAPI(
        title=settings.FASTAPI_TITLE,
        version=__version__,
        description=settings.FASTAPI_DESCRIPTION,
        docs_url=settings.FASTAPI_DOCS_URL,
        redoc_url=settings.FASTAPI_REDOC_URL,
        openapi_url=settings.FASTAPI_OPENAPI_URL,
        default_response_class=MsgSpecJSONResponse,
        lifespan=lifespan_manager.build(),
    )

    # 注册组件
    register_logger()
    register_socket_app(app)
    register_health(app)
    register_static_file(app)
    register_middleware(app)
    register_router(app)
    register_page(app)
    register_exception(app)

    # 注册插件钩子
    register_plugin_hooks(app)

    register_metrics(app)

    return app


def register_logger() -> None:
    """注册日志"""
    setup_logging()
    set_custom_logfile()


#: 健康检查里每项依赖的超时（秒）。三项并发，所以总耗时 ≈ 最大的那个，要小于监控方探针的超时
_DB_TIMEOUT = 5
_REDIS_TIMEOUT = 3


async def _check_database() -> str | None:
    """通了返回 None，不通返回异常**类型名** —— 不给 message，连接错误的 message 里有主机、端口和用户名"""
    try:
        async with asyncio.timeout(_DB_TIMEOUT), async_db_session() as db:
            await db.execute(text('SELECT 1'))
    except Exception as e:
        return type(e).__name__
    return None


async def _check_redis() -> str | None:
    try:
        async with asyncio.timeout(_REDIS_TIMEOUT):
            await redis_client.ping()
    except Exception as e:
        return type(e).__name__
    return None


async def _check_heartbeats() -> dict[str, dict[str, object]]:
    """调度器（beat）/ worker / 长任务 worker 的心跳（`core/conf.py` 的 `*_HEARTBEAT_REDIS_KEY`）

    `worker_long`（#400）是消费长任务队列的那个 worker 自己在循环上写的，不靠 beat 派发，
    所以调度器停了它照样判得出来，不跟着报 `unknown`。

    `ok` 阈值内 · `stale` 超过阈值（停在那一刻）· `missing` 从没写过（调度那一行没种上 / Redis 被清过）·
    `unknown` 判断不了：心跳读不到，或者调度器不在 —— 调度器不派发，worker 就收不到心跳任务，
    它停没停看不出来，报成 `stale` 是冤枉它
    """
    max_age = settings.HEARTBEAT_MAX_AGE_SECONDS
    try:
        async with asyncio.timeout(_REDIS_TIMEOUT):
            raws = await redis_client.mget(
                settings.SCHEDULER_HEARTBEAT_REDIS_KEY,
                settings.WORKER_HEARTBEAT_REDIS_KEY,
                settings.LONG_WORKER_HEARTBEAT_REDIS_KEY,
            )
        now = time.time()
        ages = [None if raw is None else max(0, round(now - float(raw))) for raw in raws]
    except Exception as e:
        unknown = {'status': 'unknown', 'last_seen_seconds': None, 'error': type(e).__name__}
        return {'scheduler': dict(unknown), 'worker': dict(unknown), 'worker_long': dict(unknown)}

    scheduler, worker, worker_long = (
        {
            'status': 'missing' if age is None else 'ok' if age <= max_age else 'stale',
            'last_seen_seconds': age,
        }
        for age in ages
    )
    if scheduler['status'] != 'ok' and worker['status'] != 'ok':
        worker['status'] = 'unknown'
    return {'scheduler': scheduler, 'worker': worker, 'worker_long': worker_long}


def _dependency(err: str | None) -> dict[str, object]:
    return {'status': 'ok'} if err is None else {'status': 'error', 'error': err}


def register_health(app: FastAPI) -> None:
    """注册健康检查端点

    🔴 **路径必须在 `FASTAPI_API_V1_PATH` 之外。** `OperaLogMiddleware` 和
    `AccessMiddleware` 都按 `path.startswith(settings.FASTAPI_API_V1_PATH)` 决定
    要不要记录 —— 挂进 /api/v1 的话，每 15 秒一次的探针会把 sys_opera_log 刷爆。

    另外两条豁免是「不做什么」换来的：直接注册在 app 上（不走 `build_final_router`）
    就不带 `DependsJwtAuth` / `demo_site`；不加 `Depends(RateLimiter(...))` 就不受限流。
    两者都是 per-route 依赖，不挂就没有。

    两条各管一件事，**不要互相合并**：

    | 端点 | 看什么 | 谁在用 |
    |---|---|---|
    | ready | DB + Redis | compose 里 api 的 healthcheck（web / beat 都等它）· `prod.sh up` 的部署后探活 |
    | status | 全部服务（含调度器 / worker 心跳） | 外部监控，经 web 的 nginx 探 `/api/health/status` |

    原来还有一条只答「进程在不在」的 `/health/live`，唯一的调用方是镜像里的 HEALTHCHECK，
    而 compose 给每个服务都另配了 healthcheck、把它盖掉了 —— 实际没人用，#147 删了。
    将来上 K8s / Swarm 这类会按健康检查自动重启容器的编排时，再加回一条**不碰任何依赖**的存活探针：
    拿 ready 顶替的话，数据库抖一下就会把所有副本一起重启。

    ⚠️ ready / status 经 web 的 nginx 不鉴权地开着（`apps/web/nginx.conf`）——
    响应里只放状态、检查项名、异常类型名，**不放异常 message**。

    :param app: FastAPI 应用实例
    :return:
    """

    @app.get('/health/ready', include_in_schema=False)
    async def readiness() -> JSONResponse:
        """就绪探针 —— 探 DB + Redis，决定能不能进流量"""
        db_err, redis_err = await asyncio.gather(_check_database(), _check_redis())
        checks = {
            'database': 'ok' if db_err is None else f'error: {db_err}',
            'redis': 'ok' if redis_err is None else f'error: {redis_err}',
        }

        ready = all(v == 'ok' for v in checks.values())
        # 🔴 不能用 ResponseModel 那层信封 —— 它永远是 HTTP 200，
        # 而探针只看状态码，会把「DB 挂了」读成健康。
        # 这正是硬纪律 9 说的「请求失败必须是可见状态，不是缺失状态」。
        return JSONResponse(
            {'status': 'ready' if ready else 'degraded', 'checks': checks},
            status_code=200 if ready else 503,
        )

    @app.get('/health/status', include_in_schema=False)
    async def status() -> JSONResponse:
        """各服务的状态一页看全：api · database · redis · scheduler · worker · worker_long，全部 ok 才 200

        worker / 调度器挂了网页照常能开、ready 照常 200，只有后台任务悄悄停 —— 这里是唯一看得出来的地方。

        🔴 **心跳不能并进 `/health/ready`。** compose 里 api 的 healthcheck 用的就是 ready，
        并进去的话 worker 一挂 api 也被判不健康，web / beat 又 `depends_on` api 健康，连成一串。

        🔴 **只列自己运维的组件。** 邮件、对象存储、OAuth2、AI 服务商这类外部对接坏了不能让这条 503 ——
        那是对方的事，报进来就是天天误报，监控方很快就会把它静音。

        字段顺序是契约的一部分：监控方会按 `{"status":"ok","services"` 这类关键字匹配。
        🔴 **新字段只能追加在最后**（`version` / `commit` 就是这么加的，#378），插到前面会让监控静默失配。

        `version` / `commit` 只是顺带报出来，**不参与 200 / 503 判定**：提交号没带进镜像时是 `null`，
        不能因此把健康检查判红。这条不鉴权，能放什么见 `common/build_info.py`。
        """
        # 三项并发，各自带超时：最慢的 DB 那项 5 秒封顶，不会叠加成 5 + 3 + 3
        db_err, redis_err, heartbeats = await asyncio.gather(_check_database(), _check_redis(), _check_heartbeats())
        services: dict[str, dict[str, object]] = {
            # 这个请求能被回答，api 就是在的；api 不在时 nginx 替它回 503
            'api': {'status': 'ok'},
            'database': _dependency(db_err),
            'redis': _dependency(redis_err),
            **heartbeats,
        }
        ok = all(s['status'] == 'ok' for s in services.values())
        return JSONResponse(
            {
                'status': 'ok' if ok else 'degraded',
                'services': services,
                'heartbeat_max_age_seconds': settings.HEARTBEAT_MAX_AGE_SECONDS,
                **build_info(),
            },
            status_code=200 if ok else 503,
        )


def register_static_file(app: FastAPI) -> None:
    """
    注册静态资源服务

    :param app: FastAPI 应用实例
    :return:
    """
    # 上传目录只保证存在，**不挂成静态资源**。
    #
    # 原来这里有 `app.mount('/static/upload', StaticFiles(...))`，是个**无鉴权**入口：
    # 知道文件名的任何人（不需要登录）都能读走上传物，随机后缀只是「不好猜」而不是访问控制。
    # 现在读文件统一走 `GET /api/v1/sys/files/{pk}/download`（带 JWT）。
    #
    # ⚠️ 光删这条 mount 是**不够**的：UPLOAD_DIR 原来在 STATIC_DIR 里面，
    # 下面那条 `/static` 挂载会把它连带公开（实测删了还是 200）。
    # 所以 UPLOAD_DIR 已经搬到 BASE_PATH / 'upload'，见 core/path_conf.py。
    if not os.path.exists(UPLOAD_DIR):
        os.makedirs(UPLOAD_DIR)

    # 公开上传目录 —— 富文本正文里的内联图、头像走这里，**不鉴权**。
    #
    # 为什么必须有一条无鉴权的读取路径：正文存的是 HTML，里面是 `<img src="…">`。
    # 裸 `<img src>` 带不上 Authorization 头（access token 走 HTTPBearer，
    # cookie 里只有 refresh token），所以走 `/{pk}/download` 只会拿到 401；
    # 而 blob URL 活不过一次刷新，存进 NVARCHAR(MAX) 就是死链。
    #
    # 和当初撤掉的 `/static/upload` 的区别在于**范围**：那条 mount 把整个
    # 上传目录（含别人的文档）公开了；这里只认 `sys_file.is_public` 的记录，
    # 只有显式 `?public=true` 且分类为图片的上传物才进得来。
    #
    # 原来是 `StaticFiles` 直接挂 `PUBLIC_UPLOAD_DIR`；有了多存储之后公开件可能在 S3 上，
    # 改成路由按 key 反查文件记录再去它自己的存储取（`app/admin/api/uploads.py`），URL 形状不变
    if not os.path.exists(PUBLIC_UPLOAD_DIR):
        os.makedirs(PUBLIC_UPLOAD_DIR)
    from backend.app.admin.api.uploads import router as uploads_router

    app.include_router(uploads_router)

    # 固有静态资源
    if settings.FASTAPI_STATIC_FILES:
        app.mount('/static', StaticFiles(directory=STATIC_DIR), name='static')


def register_middleware(app: FastAPI) -> None:
    """
    注册中间件（执行顺序从下往上）

    :param app: FastAPI 应用实例
    :return:
    """
    # Opera log
    app.add_middleware(OperaLogMiddleware)

    # State
    app.add_middleware(StateMiddleware)

    # JWT auth
    app.add_middleware(
        AuthenticationMiddleware,
        backend=JwtAuthMiddleware(),
        on_error=JwtAuthMiddleware.auth_exception_handler,
    )

    # I18n
    app.add_middleware(I18nMiddleware)

    # Access log
    app.add_middleware(AccessMiddleware)

    # ContextVar
    # prod 过去从 span 取 ID，不校验上游 X-Request-ID。关掉外发也不能让非 UUID 请求变成 400。
    if settings.GRAFANA_OTLP_ENABLE:
        request_id = OtelTraceIdPlugin()
    else:
        request_id = RequestIdPlugin(force_new_uuid=True)
        request_id.key = settings.TRACE_ID_REQUEST_HEADER_KEY
    app.add_middleware(
        ContextMiddleware,
        plugins=[request_id],
        default_error_response=MsgSpecJSONResponse(
            content={'code': StandardResponseCode.HTTP_400, 'msg': 'BAD_REQUEST', 'data': None},
            status_code=StandardResponseCode.HTTP_400,
        ),
    )

    # CORS
    # https://github.com/fastapi-practices/fastapi-best-architecture/pull/789/changes
    # https://github.com/open-telemetry/opentelemetry-python-contrib/issues/4031
    if settings.MIDDLEWARE_CORS:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.CORS_ALLOWED_ORIGINS,
            allow_credentials=True,
            allow_methods=['*'],
            allow_headers=['*'],
            expose_headers=settings.CORS_EXPOSE_HEADERS,
        )


def register_router(app: FastAPI) -> None:
    """
    注册路由

    :param app: FastAPI 应用实例
    :return:
    """
    dependencies = [Depends(demo_site)] if settings.DEMO_MODE else None

    # API
    router = build_final_router()
    app.include_router(router, dependencies=dependencies)

    # Extra
    ensure_unique_route_names(app)
    simplify_operation_ids(app)


def register_page(app: FastAPI) -> None:
    """
    注册分页查询功能

    :param app: FastAPI 应用实例
    :return:
    """
    add_pagination(app)


def register_socket_app(app: FastAPI) -> None:
    """
    注册 Socket.IO 应用

    :param app: FastAPI 应用实例
    :return:
    """
    from backend.common.socketio.server import sio

    socket_app = socketio.ASGIApp(
        socketio_server=sio,
        other_asgi_app=app,
        # 切勿删除此配置：https://github.com/pyropy/fastapi-socketio/issues/51
        socketio_path='/ws/socket.io',
    )
    app.mount('/ws', socket_app)


def register_metrics(app: FastAPI) -> None:
    """
    注册指标

    :param app: FastAPI 应用实例
    :return:
    """
    if settings.GRAFANA_METRICS_ENABLE:
        app.mount(settings.GRAFANA_METRICS_PATH, make_asgi_app())

    if settings.GRAFANA_OTLP_ENABLE:
        init_otel(app)
        init_plugin_otel_hooks(app)


def _log_otlp_config() -> None:
    if settings.GRAFANA_OTLP_ENABLE:
        log.info('OTLP 日志、链路和指标外发已启用，接收端由 GRAFANA_OTLP_GRPC_ENDPOINT 指定。')
    elif settings.ENVIRONMENT == 'prod' and settings.GRAFANA_OTLP_ENABLE is None:
        log.warning(
            'OTLP 默认不外发。沿用旧版 fba_alloy:4317 的部署请设 GRAFANA_OTLP_ENABLE=true，'
            '自定义接收端请设 GRAFANA_OTLP_GRPC_ENDPOINT。无需外发请设 GRAFANA_OTLP_ENABLE=false。'
        )
    elif settings.ENVIRONMENT == 'prod' and not settings.GRAFANA_METRICS_ENABLE:
        log.info('GRAFANA_METRICS_ENABLE=false 已关闭 /metrics 和 OTLP。仅开启外发请设 GRAFANA_OTLP_ENABLE=true。')
