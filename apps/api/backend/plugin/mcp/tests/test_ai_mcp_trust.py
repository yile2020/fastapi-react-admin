"""MCP 网关的人工确认与身份边界（#314）。

两条单看都要非默认配置，叠在一起就是「外部系统以超管身份直接写」：

- `AI_CONFIRM_MUTATING_TOOLS = false` 原来同时放开了 MCP：替别人发起的写操作不经本人确认直接执行。
  #514 连开关带网页对话一起删了：写操作现在一律要本人确认，`user_present` 不再免掉任何东西
- 凭据管理只校验「用户名存在」，不校验发放者自己够不够格：非超管能发 `allow_superuser` / `act_as=["*"]` 的凭据，
  也能给超管发的凭据换令牌、拿到明文

会话一律回滚（建 / 换的凭据和部门都不落库）。
"""

import asyncio
import json
import uuid

from types import SimpleNamespace
from typing import Any

import pytest

from sqlalchemy import select

from backend.app.admin.model import Dept
from backend.common.exception import errors
from backend.core.conf import settings
from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url
from backend.database.redis import RedisCli
from backend.plugin.mcp.core import dispatcher as dispatcher_module
from backend.plugin.mcp.core.dispatcher import tool_dispatcher
from backend.plugin.mcp.core.ports import RunContext, ToolCallRequest
from backend.plugin.mcp.core.registry import load_builtin_tools
from backend.plugin.mcp.schema.mcp_client import (
    CreateAiMcpClientParam,
    EnableOpenAppMcpParam,
    UpdateAiMcpClientParam,
    UpdateOpenAppMcpParam,
)
from backend.plugin.mcp.service.mcp_client_service import legacy_mcp_client_service as ai_mcp_client_service
from backend.plugin.mcp.service.mcp_client_service import mcp_access_service
from backend.plugin.open.model import OpenApp
from backend.plugin.open.schema.app import CreateOpenAppParam, UpdateOpenAppParam
from backend.plugin.open.service.app_service import open_app_service


async def _noop_audit(*_args: Any, **_kwargs: Any) -> None:  # ruff: ignore[unused-async]
    return


def _user(*, superuser: bool, fail_closed_scope: bool = False) -> Any:
    """`fail_closed_scope=True`：角色开了数据范围过滤却一条范围都没配 —— 谁都看不见"""
    perms = ['sys:dept:add', 'mcp:client:add', 'mcp:client:edit']
    menus = [SimpleNamespace(id=i, perms=p, status=1) for i, p in enumerate(perms)]
    role = SimpleNamespace(status=1, menus=menus, is_filter_scopes=fail_closed_scope, scopes=[])
    return SimpleNamespace(id=1, dept_id=None, is_superuser=superuser, is_staff=True, roles=[role])


def _run(monkeypatch: pytest.MonkeyPatch, scenario: Any) -> Any:
    """新事件循环 + 新 Redis + 新测试库引擎；会话不提交，结束回滚（同 `test_ai_write_tools.py`）"""

    async def _main() -> Any:
        redis = RedisCli()
        monkeypatch.setattr(dispatcher_module, 'redis_client', redis)
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with create_database_async_session(engine)() as db:
                try:
                    return await scenario(db)
                finally:
                    await db.rollback()
        finally:
            await engine.dispose()
            await redis.aclose()

    return asyncio.run(_main())


class TestWritesAlwaysNeedConfirmation:
    _CODE = 'MCP_TRUST_PYTEST'

    @pytest.fixture(autouse=True)
    def _setup(self, monkeypatch: pytest.MonkeyPatch) -> None:
        load_builtin_tools()
        monkeypatch.setattr(tool_dispatcher, '_audit', _noop_audit)

    def _create_dept(self, monkeypatch: pytest.MonkeyPatch, *, user_present: bool) -> tuple[str, bool]:
        async def scenario(db: Any) -> tuple[str, bool]:
            ctx = RunContext(user=_user(superuser=True), conversation_id=1, db=db, provider=None)
            ctx.user_present = user_present
            call = ToolCallRequest(
                call_id=uuid.uuid4().hex, name='dept_create', arguments={'name': '确认开关测试', 'code': self._CODE}
            )
            outcome = await tool_dispatcher.dispatch(call, ctx)
            await db.flush()
            created = (await db.execute(select(Dept.id).where(Dept.code == self._CODE))).first() is not None
            return outcome.kind, created

        return _run(monkeypatch, scenario)

    @pytest.mark.parametrize('user_present', [False, True], ids=['acting-for-someone', 'flag-set'])
    def test_write_only_stages_a_confirmation(
        self,
        monkeypatch: pytest.MonkeyPatch,
        user_present: bool,  # ruff: ignore[boolean-type-hint-positional-argument]
    ) -> None:
        """🔴 #514：免确认的开关和「本人在场」的网页对话一起删了 —— `user_present` 置上也只预演、发令牌，库里没建出来"""
        assert self._create_dept(monkeypatch, user_present=user_present) == ('confirm_required', False)

    def test_new_entries_are_fail_closed(self) -> None:
        """`RunContext` 默认 `user_present=False`：第三方插件构造它时不设也不会放开什么"""
        assert RunContext(user=None, conversation_id=1, db=None, provider=None).user_present is False  # type: ignore[arg-type]


class TestOnlyGrantWhatYouHave:
    @staticmethod
    def _param(cls: type, **cfg: Any) -> Any:
        return cls(**{
            'client_id': f'pytest-trust-{uuid.uuid4().hex[:8]}',
            'name': '测试系统',
            'act_as': ['test'],
            **cfg,
        })

    @pytest.mark.parametrize(
        'cfg',
        [{'allow_superuser': True}, {'act_as': ['*']}],
        ids=['allow_superuser', 'act_as_star'],
    )
    def test_non_superuser_cannot_create_or_update_to_superuser_reach(
        self, monkeypatch: pytest.MonkeyPatch, cfg: dict[str, Any]
    ) -> None:
        async def scenario(db: Any) -> None:
            operator = _user(superuser=False)
            with pytest.raises(errors.ForbiddenError):
                await ai_mcp_client_service.create(
                    db=db, obj=self._param(CreateAiMcpClientParam, **cfg), operator=operator
                )
            # 超管先发一份普通的，非超管改不成上面那样
            admin = _user(superuser=True)
            issued = await ai_mcp_client_service.create(db=db, obj=self._param(CreateAiMcpClientParam), operator=admin)
            with pytest.raises(errors.ForbiddenError):
                await ai_mcp_client_service.update(
                    db=db, pk=issued.id, obj=self._param(UpdateAiMcpClientParam, **cfg), operator=operator
                )

        _run(monkeypatch, scenario)

    def test_non_superuser_cannot_downgrade_a_superuser_credential(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """🔴 #372：update 只按新值判的话，把超管发的凭据「改小」照样能过 —— 不提权，但那条集成被改坏了"""

        async def scenario(db: Any) -> None:
            obj = self._param(CreateAiMcpClientParam, allow_superuser=True, act_as=['*'])
            issued = await ai_mcp_client_service.create(db=db, obj=obj, operator=_user(superuser=True))
            downgrade = self._param(UpdateAiMcpClientParam, act_as=['admin'], allow_superuser=False)
            with pytest.raises(errors.ForbiddenError):
                await ai_mcp_client_service.update(db=db, pk=issued.id, obj=downgrade, operator=_user(superuser=False))
            row = await db.get(OpenApp, issued.id)
            assert json.loads(row.mcp_act_as) == ['*']
            assert row.mcp_allow_superuser
            # 普通的那份非超管照常能改
            plain = await ai_mcp_client_service.create(
                db=db, obj=self._param(CreateAiMcpClientParam), operator=_user(superuser=True)
            )
            await ai_mcp_client_service.update(
                db=db,
                pk=plain.id,
                obj=self._param(UpdateAiMcpClientParam, act_as=['admin']),
                operator=_user(superuser=False),
            )
            assert json.loads((await db.get(OpenApp, plain.id)).mcp_act_as) == ['admin']

        _run(monkeypatch, scenario)

    def test_superuser_can(self, monkeypatch: pytest.MonkeyPatch) -> None:
        async def scenario(db: Any) -> None:
            obj = self._param(CreateAiMcpClientParam, allow_superuser=True, act_as=['*'])
            issued = await ai_mcp_client_service.create(db=db, obj=obj, operator=_user(superuser=True))
            assert issued.mcp_token

        _run(monkeypatch, scenario)

    def test_named_users_must_be_in_the_operators_scope(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """看不见的人不能被他发凭据代表；报错和「不存在」同一句，不当探针"""

        async def scenario(db: Any) -> tuple[str, str]:
            blind = _user(superuser=False, fail_closed_scope=True)
            messages = []
            for act_as in (['admin'], ['no-such-user-pytest']):
                with pytest.raises(errors.RequestError) as e:
                    await ai_mcp_client_service.create(
                        db=db, obj=self._param(CreateAiMcpClientParam, act_as=act_as), operator=blind
                    )
                messages.append(e.value.msg.split('：')[0])
            # 范围不受限的非超管照常能发
            await ai_mcp_client_service.create(
                db=db, obj=self._param(CreateAiMcpClientParam, act_as=['admin']), operator=_user(superuser=False)
            )
            return messages[0], messages[1]

        in_scope_missing, nonexistent = _run(monkeypatch, scenario)
        assert in_scope_missing == nonexistent

    def test_non_superuser_cannot_delete_a_superuser_credential(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """改不了就也删不掉：删了外部系统那条集成当场 401"""

        async def scenario(db: Any) -> None:
            obj = self._param(CreateAiMcpClientParam, allow_superuser=True, act_as=['admin'])
            issued = await ai_mcp_client_service.create(db=db, obj=obj, operator=_user(superuser=True))
            with pytest.raises(errors.ForbiddenError):
                await ai_mcp_client_service.delete(db=db, pk=issued.id, operator=_user(superuser=False))
            assert (await db.get(OpenApp, issued.id)).deleted == 0

        _run(monkeypatch, scenario)

    def test_non_superuser_cannot_rotate_a_superuser_credential(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """换令牌 = 拿到一把能代表超管的明文令牌"""

        async def scenario(db: Any) -> None:
            obj = self._param(CreateAiMcpClientParam, allow_superuser=True, act_as=['admin'])
            issued = await ai_mcp_client_service.create(db=db, obj=obj, operator=_user(superuser=True))
            before = (await db.get(OpenApp, issued.id)).mcp_token_sha256
            with pytest.raises(errors.ForbiddenError):
                await ai_mcp_client_service.rotate(db=db, pk=issued.id, operator=_user(superuser=False))
            assert (await db.get(OpenApp, issued.id)).mcp_token_sha256 == before
            # 普通的那份照常能换
            plain = await ai_mcp_client_service.create(
                db=db, obj=self._param(CreateAiMcpClientParam), operator=_user(superuser=True)
            )
            assert (await ai_mcp_client_service.rotate(db=db, pk=plain.id, operator=_user(superuser=False))).mcp_token
            assert json.loads((await db.get(OpenApp, plain.id)).mcp_act_as) == ['test']

        _run(monkeypatch, scenario)


class TestReviewEngineCredentialIsSuperuserOnly:
    """🔴 #517 的审核引擎凭据（配置 `WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT` 点名的那份）读得到每一张等预审的单。
    原来借「允许代表超管」这个勾当「只有超管能管它」用 —— 点名一换，它就成了一份能代表超管的普通凭据。
    现在它不带任何代表人的配置，「只有超管能管」由 service 层按点名的标识直接判"""

    @pytest.fixture(autouse=True)
    def _engine(self, monkeypatch: pytest.MonkeyPatch) -> str:
        self.cid = f'pytest-engine-{uuid.uuid4().hex[:8]}'
        monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT', self.cid)
        return self.cid

    def _create(self, **cfg: Any) -> CreateAiMcpClientParam:
        return CreateAiMcpClientParam(**{'client_id': self.cid, 'name': '审核引擎', 'act_as': [], **cfg})

    def test_superuser_issues_it_without_acting_reach(self, monkeypatch: pytest.MonkeyPatch) -> None:
        async def scenario(db: Any) -> None:
            issued = await ai_mcp_client_service.create(db=db, obj=self._create(), operator=_user(superuser=True))
            row = await db.get(OpenApp, issued.id)
            assert json.loads(row.mcp_act_as) == [] and not row.mcp_allow_superuser

        _run(monkeypatch, scenario)

    @pytest.mark.parametrize('cfg', [{'act_as': ['admin']}, {'allow_superuser': True}], ids=['act_as', 'superuser'])
    def test_it_cannot_carry_acting_reach(self, monkeypatch: pytest.MonkeyPatch, cfg: dict[str, Any]) -> None:
        async def scenario(db: Any) -> None:
            with pytest.raises(errors.RequestError):
                await ai_mcp_client_service.create(db=db, obj=self._create(**cfg), operator=_user(superuser=True))

        _run(monkeypatch, scenario)

    def test_ordinary_credentials_still_need_someone_to_act_as(self, monkeypatch: pytest.MonkeyPatch) -> None:
        async def scenario(db: Any) -> None:
            obj = CreateAiMcpClientParam(client_id=f'pytest-plain-{uuid.uuid4().hex[:8]}', name='普通', act_as=[])
            with pytest.raises(errors.RequestError):
                await ai_mcp_client_service.create(db=db, obj=obj, operator=_user(superuser=True))

        _run(monkeypatch, scenario)

    def test_non_superuser_cannot_issue_it(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """点名了一个还不存在的标识，有 `mcp:client:add` 的非超管不能抢先建一份（旧接口 / 应用上开通两条路）"""

        async def scenario(db: Any) -> None:
            operator = _user(superuser=False)
            with pytest.raises(errors.ForbiddenError):
                await ai_mcp_client_service.create(db=db, obj=self._create(), operator=operator)
            app = await open_app_service.create(
                db=db,
                obj=CreateOpenAppParam(
                    code=f'PYTEST_ENG_{uuid.uuid4().hex[:6].upper()}', name='x', open_api_enabled=False
                ),
                operator=operator,
            )
            with pytest.raises(errors.ForbiddenError):
                await mcp_access_service.enable(
                    db=db, pk=app.id, obj=EnableOpenAppMcpParam(client_id=self.cid, act_as=[]), operator=operator
                )

        _run(monkeypatch, scenario)

    def test_non_superuser_cannot_touch_it(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """改 / 停 / 换令牌 / 撤销 / 删 —— 旧接口、应用上的 MCP、应用本身三条路都不行"""

        async def scenario(db: Any) -> None:
            issued = await ai_mcp_client_service.create(db=db, obj=self._create(), operator=_user(superuser=True))
            pk, operator = issued.id, _user(superuser=False)
            before = (await db.get(OpenApp, pk)).mcp_token_sha256
            attempts = [
                ai_mcp_client_service.update(
                    db=db, pk=pk, obj=UpdateAiMcpClientParam(name='审核引擎', act_as=[], remark='改'), operator=operator
                ),
                ai_mcp_client_service.rotate(db=db, pk=pk, operator=operator),
                ai_mcp_client_service.delete(db=db, pk=pk, operator=operator),
                mcp_access_service.update(
                    db=db, pk=pk, obj=UpdateOpenAppMcpParam(act_as=[], enabled=False), operator=operator
                ),
                mcp_access_service.rotate(db=db, pk=pk, operator=operator),
                mcp_access_service.revoke(db=db, pk=pk, operator=operator),
                open_app_service.update(db=db, pk=pk, obj=UpdateOpenAppParam(name='改', status=0), operator=operator),
                open_app_service.delete(db=db, pk=pk, operator=operator),
            ]
            for attempt in attempts:
                with pytest.raises(errors.ForbiddenError):
                    await attempt
            row = await db.get(OpenApp, pk)
            assert (row.deleted, row.status, row.mcp_enabled, row.mcp_token_sha256) == (0, 1, True, before)

        _run(monkeypatch, scenario)
