"""#515：MCP 凭据并入能力开放的应用 —— 外部系统只登记一次，两种接入分别开通、分别启停。

全部走真实 HTTP（管理接口 → 测试库 → 网关 / 开放接口）。要守的都是「身份串了不报错」的那一类：

- 只开开放接口的应用，拿 AK / SK 当 Bearer 调不了 MCP；只开 MCP 的应用，AK 调不了开放接口
- 应用上停 MCP、停应用、应用过期、撤销 MCP、换令牌 —— 令牌都**即刻**失效（网关每个请求现查）
- 迁移搬过来的凭据（只有哈希、没有 SK）照样能过网关，审计 channel 还是原来的 `mcp:<标识>`
- 「发的人够不够格」那道闸（#314 / #372）也管应用本身的编辑 / 删除：超管开的 MCP，非超管借「改应用」停不掉、删不掉
- 列表 / 详情两种权限码任一即可（`RequestAnyPermission`）
"""

import asyncio
import json
import os
import uuid

from collections.abc import Iterator
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from sqlalchemy import delete, select
from starlette.testclient import TestClient

from backend.common.exception import errors
from backend.common.security import permission as permission_module
from backend.common.security import rbac as rbac_module
from backend.common.security.permission import RequestAnyPermission
from backend.common.security.rbac import rbac_verify
from backend.core.conf import settings
from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url
from backend.plugin.mcp.gateway.tokens import hash_token, issue_token
from backend.plugin.mcp.hooks import MCP_PATH
from backend.plugin.mcp.model import AiToolInvocation
from backend.plugin.mcp.schema.mcp_client import EnableOpenAppMcpParam, UpdateAiMcpClientParam, UpdateOpenAppMcpParam
from backend.plugin.mcp.service.mcp_client_service import legacy_mcp_client_service, mcp_access_service
from backend.plugin.open.model import OpenApiLog, OpenApp
from backend.plugin.open.schema.app import CreateOpenAppParam, UpdateOpenAppParam
from backend.plugin.open.service.app_service import open_app_service
from backend.plugin.open.tests.conftest import sdk
from backend.utils.timezone import timezone

_URL = MCP_PATH.removeprefix(settings.FASTAPI_API_V1_PATH)
_APPS = '/open-apps'
_OPEN_BASE = 'http://testserver/api/open/v1'
_PREFIX = 'PYTEST515_'


def _run_db(fn: Any) -> Any:
    async def _main() -> Any:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with create_database_async_session(engine)() as db:
                result = await fn(db)
                await db.commit()
                return result
        finally:
            await engine.dispose()

    return asyncio.run(_main())


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(settings, 'MCP_ENABLED', True)
    monkeypatch.setattr(settings, 'OPEN_SECRET_KEY', os.urandom(32).hex())
    yield

    async def _purge(db: Any) -> None:
        ids = list((await db.execute(select(OpenApp.id).where(OpenApp.code.like(f'{_PREFIX}%')))).scalars())
        if ids:
            await db.execute(delete(OpenApiLog).where(OpenApiLog.app_id.in_(ids)))
        await db.execute(delete(OpenApp).where(OpenApp.code.like(f'{_PREFIX}%')))
        await db.execute(delete(AiToolInvocation).where(AiToolInvocation.channel.like('mcp:pytest515%')))

    _run_db(_purge)


def _suffix() -> str:
    return uuid.uuid4().hex[:8].upper()


def _create_app(client: TestClient, headers: dict[str, str], **cfg: Any) -> dict[str, Any]:
    body = {'code': f'{_PREFIX}{_suffix()}', 'name': '测试系统', 'scopes': ['dept:read'], **cfg}
    response = client.post(_APPS, headers=headers, json=body)
    assert response.json()['code'] == 200, response.text
    return {**response.json()['data'], 'code': body['code']}


def _enable_mcp(client: TestClient, headers: dict[str, str], pk: Any, **cfg: Any) -> dict[str, Any]:
    body = {'client_id': f'pytest515-{uuid.uuid4().hex[:8]}', 'act_as': ['test'], **cfg}
    response = client.post(f'{_APPS}/{pk}/mcp', headers=headers, json=body)
    assert response.json()['code'] == 200, response.text
    return response.json()['data']


def _rpc(client: TestClient, token: str, *, user: str = 'test', method: str = 'tools/list') -> Any:
    headers = {
        'Accept': 'application/json, text/event-stream',
        'Authorization': f'Bearer {token}',
        'X-Acting-User': user,
    }
    return client.post(_URL, headers=headers, json={'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': {}})


def _signed(client: TestClient, access_key: str, secret_key: str, path: str = '/depts') -> Any:
    url = f'{_OPEN_BASE}{path}'
    headers = sdk.sign_headers('GET', url, b'', access_key=access_key, secret_key=secret_key)
    return client.get(url, headers=headers)


def _put_app(client: TestClient, headers: dict[str, str], pk: Any, **cfg: Any) -> Any:
    body = {'name': '测试系统', 'scopes': ['dept:read'], **cfg}
    return client.put(f'{_APPS}/{pk}', headers=headers, json=body).json()


class TestTwoIdentitiesDoNotMix:
    def test_open_api_only_app_cannot_reach_mcp_with_its_keys(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        app = _create_app(client, token_headers)
        # 先断言「开放接口本身是通的」：否则下面的 401 可能只是因为应用压根不能用
        assert _signed(client, app['access_key'], app['secret_key']).json()['code'] == 200
        for credential in (app['access_key'], app['secret_key']):
            assert _rpc(client, credential).status_code == 401

    def test_mcp_only_app_cannot_reach_the_open_api(self, client: TestClient, token_headers: dict[str, str]) -> None:
        app = _create_app(client, token_headers, open_api_enabled=False, scopes=[])
        assert app['secret_key'] is None, '只开 MCP 的应用不发 SK'
        issued = _enable_mcp(client, token_headers, app['id'])
        assert _rpc(client, issued['mcp_token']).status_code == 200
        # 拿 MCP 令牌当 SK 签：开放接口当「AK 无效」拒（不加新错误码，1.0 兼容约定）
        response = _signed(client, app['access_key'], issued['mcp_token'])
        assert response.status_code == 401
        assert response.json()['msg'] == 'accessKey 无效'

    def test_closing_the_open_api_keeps_mcp_and_vice_versa(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        app = _create_app(client, token_headers)
        issued = _enable_mcp(client, token_headers, app['id'])
        assert _signed(client, app['access_key'], app['secret_key']).json()['code'] == 200
        assert _rpc(client, issued['mcp_token']).status_code == 200

        # 关开放接口：签名请求被拒，MCP 不受影响
        assert _put_app(client, token_headers, app['id'], open_api_enabled=False)['code'] == 200
        assert _signed(client, app['access_key'], app['secret_key']).status_code == 401
        assert _rpc(client, issued['mcp_token']).status_code == 200

        # 重新开：原来那把 SK 照样能用（关的时候没清密钥），不另发
        reopened = _put_app(client, token_headers, app['id'], open_api_enabled=True)
        assert reopened['code'] == 200 and reopened['data'] is None
        assert _signed(client, app['access_key'], app['secret_key']).json()['code'] == 200

        # 停 MCP：令牌失效，开放接口不受影响
        mcp_off = {'act_as': ['test'], 'enabled': False}
        assert client.put(f'{_APPS}/{app["id"]}/mcp', headers=token_headers, json=mcp_off).json()['code'] == 200
        assert _rpc(client, issued['mcp_token']).status_code == 401
        assert _signed(client, app['access_key'], app['secret_key']).json()['code'] == 200

    def test_old_clients_saving_without_the_flag_keep_it(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        """旧桌面端的应用表单不认 `open_api_enabled`：它保存时不带这个字段，不能被当成「关掉」"""
        # 两个方向都要验：只验「关着的还关着」的话，把「不传」当成「关」照样是绿的（变异检验抓到的）
        for enabled in (True, False):
            app = _create_app(client, token_headers, open_api_enabled=enabled, scopes=['dept:read'] if enabled else [])
            assert _put_app(client, token_headers, app['id'], name='改个名')['code'] == 200
            detail = client.get(f'{_APPS}/{app["id"]}', headers=token_headers).json()['data']
            assert detail['open_api_enabled'] is enabled
            if enabled:
                assert _signed(client, app['access_key'], app['secret_key']).json()['code'] == 200

    def test_turning_the_open_api_on_issues_a_secret_once(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        app = _create_app(client, token_headers, open_api_enabled=False, scopes=[])
        # 开放接口要勾接口；没勾就开是 400，不能存一个什么都调不了的配置
        assert _put_app(client, token_headers, app['id'], open_api_enabled=True, scopes=[])['code'] == 400
        issued = _put_app(client, token_headers, app['id'], open_api_enabled=True)['data']
        assert issued['secret_key'] and issued['access_key'] == app['access_key']
        assert _signed(client, app['access_key'], issued['secret_key']).json()['code'] == 200


class TestTokenDiesImmediately:
    @pytest.fixture
    def app(self, client: TestClient, token_headers: dict[str, str]) -> dict[str, Any]:
        app = _create_app(client, token_headers)
        issued = _enable_mcp(client, token_headers, app['id'])
        assert _rpc(client, issued['mcp_token']).status_code == 200
        return {**app, 'token': issued['mcp_token']}

    def test_disabling_mcp(self, client: TestClient, token_headers: dict[str, str], app: dict[str, Any]) -> None:
        body = {'act_as': ['test'], 'enabled': False}
        assert client.put(f'{_APPS}/{app["id"]}/mcp', headers=token_headers, json=body).json()['code'] == 200
        assert _rpc(client, app['token']).status_code == 401
        body['enabled'] = True
        client.put(f'{_APPS}/{app["id"]}/mcp', headers=token_headers, json=body)
        assert _rpc(client, app['token']).status_code == 200, '重新启用，同一把令牌恢复'

    def test_disabling_the_app(self, client: TestClient, token_headers: dict[str, str], app: dict[str, Any]) -> None:
        assert _put_app(client, token_headers, app['id'], status=0)['code'] == 200
        assert _rpc(client, app['token']).status_code == 401

    def test_app_expiry(self, client: TestClient, token_headers: dict[str, str], app: dict[str, Any]) -> None:
        past = (timezone.now() - timedelta(minutes=1)).isoformat()
        assert _put_app(client, token_headers, app['id'], expire_time=past)['code'] == 200
        assert _rpc(client, app['token']).status_code == 401

    def test_revoking_mcp(self, client: TestClient, token_headers: dict[str, str], app: dict[str, Any]) -> None:
        assert client.delete(f'{_APPS}/{app["id"]}/mcp', headers=token_headers).json()['code'] == 200
        assert _rpc(client, app['token']).status_code == 401
        # 撤销的是 MCP，不是应用：开放接口照常
        assert _signed(client, app['access_key'], app['secret_key']).json()['code'] == 200

    def test_deleting_the_app(self, client: TestClient, token_headers: dict[str, str], app: dict[str, Any]) -> None:
        assert client.delete(f'{_APPS}/{app["id"]}', headers=token_headers).json()['code'] == 200
        assert _rpc(client, app['token']).status_code == 401

    def test_rotating(self, client: TestClient, token_headers: dict[str, str], app: dict[str, Any]) -> None:
        new = client.post(f'{_APPS}/{app["id"]}/mcp/token', headers=token_headers).json()['data']['mcp_token']
        assert _rpc(client, app['token']).status_code == 401
        assert _rpc(client, new).status_code == 200


class TestLegacyEndpoints:
    """旧的「MCP 凭据」接口（deprecated，旧桌面端还在调）读写都落到应用上"""

    def test_lists_apps_with_mcp_in_the_old_shape(self, client: TestClient, token_headers: dict[str, str]) -> None:
        app = _create_app(client, token_headers)
        issued = _enable_mcp(client, token_headers, app['id'], act_as=['test', 'lina'])
        rows = client.get('/mcp/clients', headers=token_headers, params={'size': 200}).json()['data']['items']
        row = next(r for r in rows if r['client_id'] == issued['client_id'])
        assert row['id'] == app['id'] and row['act_as'] == ['test', 'lina'] and row['status'] == 1
        assert issued['mcp_token'] not in json.dumps(rows)

    def test_deleting_keeps_the_open_api(self, client: TestClient, token_headers: dict[str, str]) -> None:
        """旧页面上「删凭据」的人只想删 MCP：应用还开着开放接口时只撤销 MCP，别把对方的 AK/SK 一起删了"""
        app = _create_app(client, token_headers)
        token = _enable_mcp(client, token_headers, app['id'])['mcp_token']
        assert client.delete(f'/mcp/clients/{app["id"]}', headers=token_headers).json()['code'] == 200
        assert _rpc(client, token).status_code == 401
        assert _signed(client, app['access_key'], app['secret_key']).json()['code'] == 200

    def test_create_makes_an_mcp_only_app(self, client: TestClient, token_headers: dict[str, str]) -> None:
        client_id = f'pytest515-{uuid.uuid4().hex[:8]}'
        body = {'client_id': client_id, 'name': '旧页面建的', 'act_as': ['test']}
        issued = client.post('/mcp/clients', headers=token_headers, json=body).json()['data']
        assert _rpc(client, issued['mcp_token']).status_code == 200
        detail = client.get(f'{_APPS}/{issued["id"]}', headers=token_headers).json()['data']
        assert (detail['open_api_enabled'], detail['mcp_client_id']) == (False, client_id)
        assert detail['code'] == client_id.upper().replace('-', '_')
        # 只接 MCP 的应用：旧接口删除 = 删应用（不留一个空壳）
        assert client.delete(f'/mcp/clients/{issued["id"]}', headers=token_headers).json()['code'] == 200
        assert client.get(f'{_APPS}/{issued["id"]}', headers=token_headers).json()['code'] == 404

    @staticmethod
    def _old_client_saves(client: TestClient, headers: dict[str, str], pk: Any, **changes: Any) -> dict[str, Any]:
        """旧桌面端的保存：先 GET 旧形状，原样带回（只改 `changes`）。→ 保存之后应用的详情"""
        old = client.get(f'/mcp/clients/{pk}', headers=headers).json()['data']
        body = {k: old[k] for k in ('name', 'act_as', 'allow_superuser', 'allow_write', 'tools', 'rate_per_minute')}
        body |= {'status': old['status'], 'remark': old['remark'], **changes}
        resp = client.put(f'/mcp/clients/{pk}', headers=headers, json=body)
        assert resp.json()['code'] == 200, resp.text
        return client.get(f'{_APPS}/{pk}', headers=headers).json()['data']

    def test_editing_a_remark_on_a_disabled_app_keeps_mcp_on(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        """🔴 旧接口的 `status` = 应用启用 **且** MCP 启用。应用停用时它读到 0，原样带回不能被当成「停用 MCP」：
        否则只是改个备注，MCP 就被永久关掉 —— 之后把应用重新启用，令牌照样 401"""
        app = _create_app(client, token_headers)
        token = _enable_mcp(client, token_headers, app['id'])['mcp_token']
        assert _put_app(client, token_headers, app['id'], status=0)['code'] == 200
        detail = self._old_client_saves(client, token_headers, app['id'], remark='旧桌面端改的备注')
        assert (detail['remark'], detail['mcp_enabled']) == ('旧桌面端改的备注', True)
        assert _put_app(client, token_headers, app['id'], status=1)['code'] == 200
        assert _rpc(client, token).status_code == 200, '应用重新启用后 MCP 照常能用'

    def test_old_status_toggle_still_switches_mcp(self, client: TestClient, token_headers: dict[str, str]) -> None:
        """真改了 `status`（和旧接口显示的不一样）照旧落到 MCP 开关上"""
        app = _create_app(client, token_headers)
        token = _enable_mcp(client, token_headers, app['id'])['mcp_token']
        assert self._old_client_saves(client, token_headers, app['id'], status=0)['mcp_enabled'] is False
        assert _rpc(client, token).status_code == 401
        assert self._old_client_saves(client, token_headers, app['id'], status=1)['mcp_enabled'] is True
        assert _rpc(client, token).status_code == 200

    def test_a_high_rate_limit_round_trips_through_the_old_shape(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        """应用的限流上限是 100000，旧形状原来卡在 10000：旧客户端打开这种应用、原样保存就是 422"""
        app = _create_app(client, token_headers)
        _enable_mcp(client, token_headers, app['id'])
        assert _put_app(client, token_headers, app['id'], rate_per_minute=50000)['code'] == 200
        detail = self._old_client_saves(client, token_headers, app['id'], remark='x')
        assert detail['rate_per_minute'] == 50000


class TestActAs:
    def test_whitelist_still_holds(self, client: TestClient, token_headers: dict[str, str]) -> None:
        app = _create_app(client, token_headers)
        token = _enable_mcp(client, token_headers, app['id'], act_as=['test'])['mcp_token']
        assert _rpc(client, token, user='test').status_code == 200
        assert _rpc(client, token, user='lina').status_code == 403
        assert _rpc(client, token, user='admin').status_code == 403, '默认不能代表超管'


class TestMigratedCredential:
    """迁移 `ba000000mcpintoopen` 搬过来的形状：只有令牌哈希、没有 SK、开放接口关着。

    迁移本身（真的从 `ai_mcp_client` 搬）在测试库上 up → down → up 实测过，见 `plugin/mcp/AGENTS.md`；
    这里钉住「这个形状网关认」，以后改网关时不会悄悄只认「从新接口开通」的应用
    """

    def test_token_and_channel_survive(self, client: TestClient) -> None:
        token, digest, hint = issue_token()
        client_id = f'pytest515-{uuid.uuid4().hex[:8]}'

        async def _insert(db: Any) -> None:  # ruff: ignore[unused-async]
            db.add(
                OpenApp(
                    name='迁移来的系统',
                    code=f'{_PREFIX}{_suffix()}',
                    access_key=f'fra_ak_{uuid.uuid4().hex}',
                    secret_cipher='',
                    secret_hint='',
                    scopes='[]',
                    open_api_enabled=False,
                    mcp_enabled=True,
                    mcp_client_id=client_id,
                    mcp_token_sha256=digest,
                    mcp_token_hint=hint,
                    mcp_act_as=json.dumps(['test']),
                )
            )

        _run_db(_insert)
        assert hash_token(token) == digest
        assert _rpc(client, token).status_code == 200
        call = {'name': 'system_health_check', 'arguments': {}}
        headers = {
            'Accept': 'application/json, text/event-stream',
            'Authorization': f'Bearer {token}',
            'X-Acting-User': 'test',
        }
        body = {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': call}
        assert client.post(_URL, headers=headers, json=body).status_code == 200

        async def _channels(db: Any) -> set[str]:
            rows = await db.execute(
                select(AiToolInvocation.channel).where(AiToolInvocation.channel == f'mcp:{client_id}')
            )
            return set(rows.scalars())

        assert _run_db(_channels) == {f'mcp:{client_id}'}, '审计 channel 还是 mcp:<原标识>'


def _operator(*, superuser: bool, perms: list[str] | None = None) -> Any:
    perms = perms or ['open:app:edit', 'open:app:del', 'mcp:client:edit']
    menus = [SimpleNamespace(id=i, perms=p, status=1) for i, p in enumerate(perms)]
    role = SimpleNamespace(status=1, menus=menus, is_filter_scopes=False, scopes=[])
    return SimpleNamespace(id=1, dept_id=None, is_superuser=superuser, is_staff=True, roles=[role])


class TestEditingTheAppIsGuardedToo:
    """🔴 #515 新开的口子：应用的启停 / 失效时间两种接入共用，「改应用」也能让一份 MCP 凭据失效。

    超管开的 MCP（可代表超管 / `*`），非超管不能借编辑、删除应用把它停掉、改掉 —— 同 #372「旧值也要判」
    """

    def _superuser_app(self, client: TestClient, headers: dict[str, str]) -> dict[str, Any]:
        app = _create_app(client, headers)
        _enable_mcp(client, headers, app['id'], act_as=['*'], allow_superuser=True)
        return app

    def test_non_superuser_cannot_edit_or_delete(self, client: TestClient, token_headers: dict[str, str]) -> None:
        app = self._superuser_app(client, token_headers)
        pk = int(app['id'])

        async def _try(db: Any) -> tuple[bool, bool]:
            refused = []
            for action in (
                lambda: open_app_service.update(
                    db=db,
                    pk=pk,
                    obj=UpdateOpenAppParam(name='改掉', scopes=['dept:read'], status=0),
                    operator=_operator(superuser=False),
                ),
                lambda: open_app_service.delete(db=db, pk=pk, operator=_operator(superuser=False)),
            ):
                try:
                    await action()
                    refused.append(False)
                except errors.ForbiddenError:
                    refused.append(True)
            await db.rollback()
            return refused[0], refused[1]

        assert _run_db(_try) == (True, True)

    def test_every_mcp_side_action_is_guarded_and_client_id_stays(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        """#545 按 client_id 认审批的 AI 审核引擎凭据，要求它 `allow_superuser`：这种凭据非超管一样都动不了，
        不管走应用上的新接口、旧接口，还是手上有 `open:app:*` 的那条路；超管改完 client_id 原样不变
        """
        app = self._superuser_app(client, token_headers)
        pk = int(app['id'])
        client_id = client.get(f'{_APPS}/{pk}', headers=token_headers).json()['data']['mcp_client_id']
        op = _operator(superuser=False, perms=['open:app:edit', 'open:app:del', 'mcp:client:edit', 'mcp:client:del'])
        mcp_cfg = {'act_as': ['test'], 'allow_superuser': False}

        async def _try(db: Any) -> list[str]:
            allowed = []
            for name, action in (
                (
                    'update',
                    lambda: mcp_access_service.update(db=db, pk=pk, obj=UpdateOpenAppMcpParam(**mcp_cfg), operator=op),
                ),
                ('rotate', lambda: mcp_access_service.rotate(db=db, pk=pk, operator=op)),
                ('revoke', lambda: mcp_access_service.revoke(db=db, pk=pk, operator=op)),
                (
                    'legacy update',
                    lambda: legacy_mcp_client_service.update(
                        db=db, pk=pk, obj=UpdateAiMcpClientParam(name='测试系统', **mcp_cfg), operator=op
                    ),
                ),
                ('legacy rotate', lambda: legacy_mcp_client_service.rotate(db=db, pk=pk, operator=op)),
                ('legacy delete', lambda: legacy_mcp_client_service.delete(db=db, pk=pk, operator=op)),
            ):
                try:
                    await action()
                    allowed.append(name)
                except errors.ForbiddenError:
                    pass
            await db.rollback()
            return allowed

        assert _run_db(_try) == []
        # 非超管也开不出这种凭据（抢注 client_id 也拿不到 allow_superuser）
        other = int(_create_app(client, token_headers)['id'])

        async def _enable(db: Any) -> None:
            with pytest.raises(errors.ForbiddenError):
                obj = EnableOpenAppMcpParam(act_as=['*'], allow_superuser=True)
                await mcp_access_service.enable(db=db, pk=other, obj=obj, operator=op)
            await db.rollback()

        _run_db(_enable)
        # 超管改配置、换令牌：client_id 不变
        assert _put_app(client, token_headers, pk, name='改名')['code'] == 200
        assert client.post(f'{_APPS}/{pk}/mcp/token', headers=token_headers).json()['code'] == 200
        detail = client.get(f'{_APPS}/{pk}', headers=token_headers).json()['data']
        assert (detail['mcp_client_id'], detail['mcp_allow_superuser']) == (client_id, True)

    def test_superuser_can_and_plain_mcp_does_not_block(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        plain = _create_app(client, token_headers)
        _enable_mcp(client, token_headers, plain['id'], act_as=['test'])

        async def _edit(db: Any) -> None:
            await open_app_service.update(
                db=db,
                pk=int(plain['id']),
                obj=UpdateOpenAppParam(name='改掉', scopes=['dept:read']),
                operator=_operator(superuser=False),
            )
            await db.rollback()

        _run_db(_edit)  # 不抛：普通的 MCP 配置，范围内的非超管照常能改应用


class TestMcpAdminsOnlyTouchMcpOnlyApps:
    """🔴 新建 / 编辑 / 删除应用的路由是「`open:app:*` 或 `mcp:client:*` 任一」：管 MCP 的人要能登记只接 MCP 的系统
    （原来在「MCP 凭据」页就能做）。但开放接口拿的是全量数据 —— 只有 `mcp:client:*` 的人不能借合并后的页面
    发 AK/SK、改 scope、删开放接口应用
    """

    _MCP_ONLY = ['mcp:client:add', 'mcp:client:edit', 'mcp:client:del']

    def _run(self, scenario: Any) -> Any:
        async def _go(db: Any) -> Any:
            try:
                return await scenario(db, _operator(superuser=False, perms=self._MCP_ONLY))
            finally:
                await db.rollback()

        return _run_db(_go)

    def test_create(self) -> None:
        async def scenario(db: Any, op: Any) -> None:
            with pytest.raises(errors.ForbiddenError):
                obj = CreateOpenAppParam(code=f'{_PREFIX}{_suffix()}', name='x', scopes=['dept:read'])
                await open_app_service.create(db=db, obj=obj, operator=op)
            obj = CreateOpenAppParam(code=f'{_PREFIX}{_suffix()}', name='x', open_api_enabled=False)
            issued = await open_app_service.create(db=db, obj=obj, operator=op)
            assert issued.secret_key is None

        self._run(scenario)

    def test_create_without_open_api_cannot_set_scope_or_ip_whitelist(self) -> None:
        """🔴 和 `update` 同一道闸：只接 MCP 的应用上 scope 也决定它的 Webhook 能订哪些事件（`workflow.instance.*`）。
        新建时不拦的话，管 MCP 的人建一个「开放接口关着、scope 填满」的应用就绕开了编辑那一道（评审翻出来的）"""

        async def scenario(db: Any, op: Any) -> None:
            for cfg in ({'scopes': ['workflow:read']}, {'ip_whitelist': ['10.0.0.1']}):
                obj = CreateOpenAppParam(code=f'{_PREFIX}{_suffix()}', name='x', open_api_enabled=False, **cfg)
                with pytest.raises(errors.ForbiddenError):
                    await open_app_service.create(db=db, obj=obj, operator=op)

        self._run(scenario)

    def test_edit_and_delete(self, client: TestClient, token_headers: dict[str, str]) -> None:
        open_app = int(_create_app(client, token_headers)['id'])
        mcp_only = int(_create_app(client, token_headers, open_api_enabled=False, scopes=[])['id'])

        async def scenario(db: Any, op: Any) -> None:
            rename = UpdateOpenAppParam(name='改名', scopes=['dept:read'])
            with pytest.raises(errors.ForbiddenError):
                await open_app_service.update(db=db, pk=open_app, obj=rename, operator=op)
            with pytest.raises(errors.ForbiddenError):
                await open_app_service.delete(db=db, pk=open_app, operator=op)
            # 只接 MCP 的应用照常能改，但不能顺手把开放接口打开（那等于发一把 SK）
            await open_app_service.update(db=db, pk=mcp_only, obj=UpdateOpenAppParam(name='改名'), operator=op)
            turn_on = UpdateOpenAppParam(name='改名', scopes=['dept:read'], open_api_enabled=True)
            with pytest.raises(errors.ForbiddenError):
                await open_app_service.update(db=db, pk=mcp_only, obj=turn_on, operator=op)
            assert await open_app_service.delete(db=db, pk=mcp_only, operator=op) == 1

        self._run(scenario)

    def test_scope_and_ip_whitelist_stay_with_the_open_api_side(
        self, client: TestClient, token_headers: dict[str, str]
    ) -> None:
        """只接 MCP 的应用上，scope 还决定它的 Webhook 能订哪些事件；IP 白名单是开放接口的。
        管 MCP 的人改不动（评审补的）
        """
        mcp_only = int(_create_app(client, token_headers, open_api_enabled=False, scopes=[])['id'])

        async def scenario(db: Any, op: Any) -> None:
            for obj in (
                UpdateOpenAppParam(name='x', scopes=['dept:read']),
                UpdateOpenAppParam(name='x', ip_whitelist=['10.0.0.1']),
            ):
                with pytest.raises(errors.ForbiddenError):
                    await open_app_service.update(db=db, pk=mcp_only, obj=obj, operator=op)
            # 原样带回不算改
            await open_app_service.update(db=db, pk=mcp_only, obj=UpdateOpenAppParam(name='x'), operator=op)

        self._run(scenario)

    def test_legacy_endpoints_follow_the_same_split(self, client: TestClient, token_headers: dict[str, str]) -> None:
        """旧接口只凭 `mcp:client:*`：发过 SK 的应用（开放接口眼下关着也算）它删不掉，
        也改不了共用的名称 / 限流（评审补的）
        """
        app = _create_app(client, token_headers)
        _enable_mcp(client, token_headers, app['id'], act_as=['test'])
        assert _put_app(client, token_headers, app['id'], open_api_enabled=False)['code'] == 200
        pk = int(app['id'])

        async def scenario(db: Any, op: Any) -> None:
            base = {'name': '测试系统', 'act_as': ['test'], 'rate_per_minute': None, 'remark': None}
            with pytest.raises(errors.ForbiddenError):
                obj = UpdateAiMcpClientParam(**{**base, 'rate_per_minute': 1})
                await legacy_mcp_client_service.update(db=db, pk=pk, obj=obj, operator=op)
            # 共用的那几项原样带回、只改 MCP 自己的：照常能改
            obj = UpdateAiMcpClientParam(**{**base, 'allow_write': True})
            await legacy_mcp_client_service.update(db=db, pk=pk, obj=obj, operator=op)
            # 删 = 只撤销 MCP，应用和它的 SK 都还在
            assert await legacy_mcp_client_service.delete(db=db, pk=pk, operator=op) == 1
            await db.flush()
            row = await db.get(OpenApp, pk)
            assert row is not None and row.deleted == 0 and row.secret_cipher and row.mcp_token_sha256 is None

        self._run(scenario)


class TestListNeedsEitherCode:
    """`RequestAnyPermission`：把用户**有**的那个码交给 `rbac_verify`，判据不另写一份"""

    @staticmethod
    def _decide(monkeypatch: pytest.MonkeyPatch, perms: str | None) -> bool:
        holder: dict[str, Any] = {}

        class FakeCtx:
            @property
            def permission(self) -> str | None:
                return holder.get('permission')

            @permission.setter
            def permission(self, value: str) -> None:
                holder['permission'] = value

        fake = FakeCtx()
        monkeypatch.setattr(permission_module, 'ctx', fake)
        monkeypatch.setattr(rbac_module, 'ctx', fake)
        menus = [SimpleNamespace(id=1, perms=perms, status=1)]
        user = SimpleNamespace(is_superuser=False, is_staff=True, roles=[SimpleNamespace(status=1, menus=menus)])
        request = SimpleNamespace(
            url=SimpleNamespace(path='/api/v1/open-apps'),
            method='GET',
            auth=SimpleNamespace(scopes=['authenticated']),
            user=user,
        )

        async def _go() -> bool:
            await RequestAnyPermission('open:app:list', 'mcp:client:list')(request)  # type: ignore[arg-type]
            try:
                await rbac_verify(request)  # type: ignore[arg-type]
            except errors.AuthorizationError:
                return False
            return True

        return asyncio.run(_go())

    @pytest.mark.parametrize(
        ('perms', 'allowed'),
        [
            ('open:app:list', True),
            ('mcp:client:list,ai:mcp:list', True),
            ('sys:dept:list', False),
            ('mcp:client:add', False),
        ],
        ids=['open-only', 'mcp-only', 'neither', 'other-mcp-code'],
    )
    def test_either_code_is_enough(self, monkeypatch: pytest.MonkeyPatch, perms: str, allowed: bool) -> None:  # ruff: ignore[boolean-type-hint-positional-argument]
        assert self._decide(monkeypatch, perms) is allowed
