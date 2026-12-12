"""issue #226：第三方账号第一次登录的自动建号

原来的行为：陌生的 GitHub / Google 账号一律自动建成 `is_staff=True` 的系统用户，并挂上
`select(Role)...first()` 拿到的「第一个启用角色」（没有 ORDER BY）。任何人走一遍第三方登录就进来了。

现在：
- `OAUTH2_AUTO_REGISTER` 默认关，陌生账号直接 403，**不建号**
- 开着时必须配 `OAUTH2_AUTO_REGISTER_ROLE`，新用户挂的就是那个编码的角色，找不到就拒绝
- 绑定还在、用户被逻辑删除时是 403，不是 `sys_user.avatar` 上的 AttributeError → 500

直接调 service：回调要打桩第三方授权依赖（apps/api 分册「OAuth2 回调本身没有路由级的回归测试」），
而这几条要钉的都发生在开会话之前。每条测试自己开引擎、全程回滚，不在共享库里留东西。
"""

import asyncio
import uuid

from collections.abc import Awaitable, Callable
from typing import Any

import pytest

from sqlalchemy import func, select

from backend.app.admin.crud.crud_user import user_dao
from backend.app.admin.model import Role, User
from backend.app.admin.schema.user import AddOAuth2UserParam
from backend.common.exception import errors
from backend.core.conf import settings
from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url
from backend.plugin.oauth2.enums import UserSocialType
from backend.plugin.oauth2.model import UserSocial
from backend.plugin.oauth2.service.oauth2_service import oauth2_service


def _in_rolled_back_session(body: Callable[[Any], Awaitable[Any]]) -> Any:
    """在测试库上开一个会话跑 `body`，结束时整体回滚

    每次新建引擎：模块级的会话工厂绑在别的事件循环上（同 test_user_cache_invalidation 的 `_redis_exists`）
    """

    async def _run() -> Any:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with create_database_async_session(engine)() as db:
                try:
                    return await body(db)
                finally:
                    await db.rollback()
        finally:
            await engine.dispose()

    return asyncio.run(_run())


async def _login_as_stranger(db: Any, sid: str) -> Any:
    # 自动注册的拒绝发生在开会话之前，request / response / background_tasks 都走不到
    return await oauth2_service.login(
        db=db,
        request=None,  # type: ignore[arg-type]
        response=None,  # type: ignore[arg-type]
        background_tasks=None,  # type: ignore[arg-type]
        sid=sid,
        source=UserSocialType.github,
        username=f'gh_{sid[:8]}',
        nickname='stranger',
        email=None,
    )


def test_stranger_is_rejected_and_no_user_is_created_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER', False)
    sid = uuid.uuid4().hex

    async def body(db: Any) -> int:
        # 🔴 角色要配成一个**真实存在**的：留空的话「角色未配置」那道检查也抛同一种异常，
        # 去掉自动注册开关这条照样绿（第一版就是这样，变异检验抓出来的）
        role_code = await db.scalar(select(Role.code).where(Role.status == 1, Role.deleted == 0).limit(1))
        assert role_code, '先断言「有」：测试库里要有启用的角色'
        monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER_ROLE', role_code)
        before = await db.scalar(select(func.count()).select_from(User))
        with pytest.raises(errors.AuthorizationError):
            await _login_as_stranger(db, sid)
        after = await db.scalar(select(func.count()).select_from(User))
        socials = await db.scalar(select(func.count()).select_from(UserSocial).where(UserSocial.sid == sid))
        assert socials == 0
        return after - before

    assert _in_rolled_back_session(body) == 0, '自动注册关着时不该建出用户'


def test_auto_register_without_a_role_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER', True)
    monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER_ROLE', '')
    sid = uuid.uuid4().hex

    async def body(db: Any) -> None:
        before = await db.scalar(select(func.count()).select_from(User))
        with pytest.raises(errors.AuthorizationError):
            await _login_as_stranger(db, sid)
        assert await db.scalar(select(func.count()).select_from(User)) == before

    _in_rolled_back_session(body)


def test_auto_registered_user_gets_exactly_the_configured_role() -> None:
    """角色按编码取，不是「第一个」：挑一个**不是**按主键排第一的启用角色，证明不是碰巧对上"""

    async def body(db: Any) -> None:
        roles = (
            (await db.execute(select(Role).where(Role.status == 1, Role.deleted == 0).order_by(Role.id)))
            .scalars()
            .all()
        )
        assert len(roles) >= 2, '先断言「有」：测试库里至少要有两个启用角色，否则证明不了「不是第一个」'
        target = roles[-1]

        user = await user_dao.add_by_oauth2(
            db,
            AddOAuth2UserParam(username=f'gh_{uuid.uuid4().hex[:8]}', password=None, nickname='x', email=None),
            role_code=target.code,
        )
        await db.flush()
        joined = await user_dao.get_join(db, user_id=user.id)
        assert [r.code for r in joined.roles] == [target.code]

    _in_rolled_back_session(body)


def test_unknown_role_code_is_rejected_without_creating_a_user() -> None:
    async def body(db: Any) -> None:
        before = await db.scalar(select(func.count()).select_from(User))
        with pytest.raises(errors.AuthorizationError):
            await user_dao.add_by_oauth2(
                db,
                AddOAuth2UserParam(username=f'gh_{uuid.uuid4().hex[:8]}', password=None, nickname='x', email=None),
                role_code='NO_SUCH_ROLE',
            )
        assert await db.scalar(select(func.count()).select_from(User)) == before

    _in_rolled_back_session(body)


def test_binding_to_a_deleted_user_is_403_not_500() -> None:
    sid = uuid.uuid4().hex

    async def body(db: Any) -> None:
        # 指向一个不存在的用户 ID，等价于「绑定还在、用户被逻辑删除了」（user_dao.get 过滤 deleted=0）
        db.add(UserSocial(sid=sid, source=UserSocialType.github.value, user_id=1))
        await db.flush()
        with pytest.raises(errors.AuthorizationError):
            await _login_as_stranger(db, sid)

    _in_rolled_back_session(body)


class _RegisteredError(Exception):
    """建号之后的第一步（查锁定状态）抛它：后面开会话要真请求 / Redis"""


def test_auto_register_without_a_nickname_falls_back_to_the_username(monkeypatch: pytest.MonkeyPatch) -> None:
    """#498：没填 profile name 的 GitHub 账号 `name` 是 None，原来原样写进非空的 `sys_user.nickname` → 500"""
    from backend.plugin.oauth2.service import oauth2_service as oauth2_service_module

    monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER', True)
    sid = uuid.uuid4().hex

    async def stop_here(user_id: int, _status: int) -> None:  # ruff:ignore[unused-async]
        raise _RegisteredError(user_id)

    monkeypatch.setattr(oauth2_service_module.password_security_service, 'peek_lock_reason', stop_here)

    async def body(db: Any) -> None:
        role_code = await db.scalar(select(Role.code).where(Role.status == 1, Role.deleted == 0).limit(1))
        assert role_code, '先断言「有」：测试库里要有启用的角色'
        monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER_ROLE', role_code)
        with pytest.raises(_RegisteredError) as registered:
            await oauth2_service.login(
                db=db,
                request=None,  # type: ignore[arg-type]
                response=None,  # type: ignore[arg-type]
                background_tasks=None,  # type: ignore[arg-type]
                sid=sid,
                source=UserSocialType.github,
                username=f'gh_{sid[:8]}',
                nickname=None,
                email=None,
            )
        username, nickname = (
            await db.execute(select(User.username, User.nickname).where(User.id == registered.value.args[0]))
        ).one()
        assert nickname == username

    _in_rolled_back_session(body)


# ─── 评审补的：第三方给的资料超出本地列的形状（OIDC #528 之后的复查）────────────────────


def _stop_at_lock_check(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.plugin.oauth2.service import oauth2_service as oauth2_service_module

    async def stop_here(user_id: int, _status: int) -> None:  # ruff:ignore[unused-async]
        raise _RegisteredError(user_id)

    monkeypatch.setattr(oauth2_service_module.password_security_service, 'peek_lock_reason', stop_here)


@pytest.mark.parametrize(
    ('username', 'nickname', 'avatar'),
    [
        # 企业 IdP 的 preferred_username / name 不受 GitHub 那种 39 字符的限制；sys_user 两列都是 64
        ('u' * 80, 'n', None),
        ('u', 'n' * 80, None),
        # 相对地址的 picture：原来进 `AddOAuth2UserParam.avatar: HttpUrl` → ValidationError → API 域名上的 422
        ('u', 'n', '/avatars/u.png'),
        ('u', 'n', 'javascript:alert(1)'),
        # 合法 URL 但超过 sys_user.avatar 的 256
        ('u', 'n', 'https://cdn.test/' + 'a' * 300 + '.png'),
    ],
)
def test_oversized_or_malformed_profile_still_registers(
    monkeypatch: pytest.MonkeyPatch, username: str, nickname: str, avatar: str | None
) -> None:
    monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER', True)
    _stop_at_lock_check(monkeypatch)
    sid = uuid.uuid4().hex
    username = f'{sid[:6]}{username}'

    async def body(db: Any) -> None:
        role_code = await db.scalar(select(Role.code).where(Role.status == 1, Role.deleted == 0).limit(1))
        assert role_code, '先断言「有」：测试库里要有启用的角色'
        monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER_ROLE', role_code)
        with pytest.raises(_RegisteredError) as registered:
            await oauth2_service.login(
                db=db,
                request=None,  # type: ignore[arg-type]
                response=None,  # type: ignore[arg-type]
                background_tasks=None,  # type: ignore[arg-type]
                sid=sid,
                source=UserSocialType.oidc,
                username=username,
                nickname=nickname,
                email=None,
                avatar=avatar,
            )
        got = (
            await db.execute(
                select(User.username, User.nickname, User.avatar).where(User.id == registered.value.args[0])
            )
        ).one()
        assert got.username.startswith(username[:20])
        assert len(got.username) <= 64
        assert len(got.nickname) <= 64
        assert got.avatar is None

    _in_rolled_back_session(body)


def test_a_long_username_that_is_taken_still_gets_a_suffixed_candidate_within_64(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """截断之后撞上已有用户名：带 `_xxxxx` 后缀的候选也要放得进 64"""
    monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER', True)
    _stop_at_lock_check(monkeypatch)
    sid = uuid.uuid4().hex
    username = sid + 'u' * 60

    async def body(db: Any) -> None:
        role_code = await db.scalar(select(Role.code).where(Role.status == 1, Role.deleted == 0).limit(1))
        monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER_ROLE', role_code)
        await user_dao.add_by_oauth2(
            db, AddOAuth2UserParam(username=username[:64], password=None, nickname='x', email=None), role_code=role_code
        )
        await db.flush()
        with pytest.raises(_RegisteredError) as registered:
            await oauth2_service.login(
                db=db,
                request=None,  # type: ignore[arg-type]
                response=None,  # type: ignore[arg-type]
                background_tasks=None,  # type: ignore[arg-type]
                sid=sid,
                source=UserSocialType.oidc,
                username=username,
                nickname='x',
                email=None,
            )
        got = await db.scalar(select(User.username).where(User.id == registered.value.args[0]))
        assert got != username[:64]
        assert got.startswith(sid)
        assert len(got) <= 64

    _in_rolled_back_session(body)


def test_a_malformed_avatar_is_not_written_into_an_existing_user(monkeypatch: pytest.MonkeyPatch) -> None:
    """已绑定、还没头像的用户登录时会从第三方同步头像：原来原样写进去，相对地址 / 超长都照收"""
    from backend.plugin.oauth2.crud.crud_user_social import user_social_dao
    from backend.plugin.oauth2.schema.user_social import CreateUserSocialParam

    _stop_at_lock_check(monkeypatch)
    sid = uuid.uuid4().hex

    async def body(db: Any) -> None:
        user = await user_dao.add_by_oauth2(
            db,
            AddOAuth2UserParam(username=f'oidc_{sid[:8]}', password=None, nickname='x', email=None),
            role_code=await db.scalar(select(Role.code).where(Role.status == 1, Role.deleted == 0).limit(1)),
        )
        await db.flush()
        user_id = user.id  # 下面 expire_all 之后再读 user.id 是一次隐式 IO（MissingGreenlet）
        await user_social_dao.create(
            db, CreateUserSocialParam(sid=sid, source=UserSocialType.oidc.value, user_id=user_id)
        )
        await db.flush()
        for bad in ('/avatars/x.png', 'https://cdn.test/' + 'a' * 300):
            with pytest.raises(_RegisteredError):
                await oauth2_service.login(
                    db=db,
                    request=None,  # type: ignore[arg-type]
                    response=None,  # type: ignore[arg-type]
                    background_tasks=None,  # type: ignore[arg-type]
                    sid=sid,
                    source=UserSocialType.oidc,
                    avatar=bad,
                )
            await db.flush()
            db.expire_all()
            assert await db.scalar(select(User.avatar).where(User.id == user_id)) is None, bad

        # 对照组：合法的绝对地址照样同步（不然上面的断言可能只是「什么都不写」）
        with pytest.raises(_RegisteredError):
            await oauth2_service.login(
                db=db,
                request=None,  # type: ignore[arg-type]
                response=None,  # type: ignore[arg-type]
                background_tasks=None,  # type: ignore[arg-type]
                sid=sid,
                source=UserSocialType.oidc,
                avatar='https://cdn.test/x.png',
            )
        await db.flush()
        db.expire_all()
        assert await db.scalar(select(User.avatar).where(User.id == user_id)) == 'https://cdn.test/x.png'

    _in_rolled_back_session(body)
