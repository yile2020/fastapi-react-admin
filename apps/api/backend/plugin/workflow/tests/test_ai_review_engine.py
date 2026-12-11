"""预审交给外部审核引擎（#517）：Webhook 触发 + MCP 读写。

全部走真实 HTTP：发起走审批接口，引擎经 MCP 网关（`/api/v1/mcp`）用一份**真实发出来的** M2M 凭据调工具，
结论读库断言。每条安全边界一条测试（变异记录在 `plugin/workflow/AGENTS.md`「外部审核引擎」）：

- 引擎凭据是服务身份：只看得到两个专用工具、别的工具调不了、带 X-Acting-User 直接 400
- 用户（含超管、含经 MCP 代表超管的凭据）看不到、调不了这两个工具
- 只能读 / 写「请求了外部审核、还在等、没过期」的那一单
- 结论过 #512 的白名单；改不了审批状态；自动同意照走 `ai_approve_service` 的闸，且放闸数据按 `external:` 前缀的名字算
- 超时 = LLM 超时同一个状态；没配好 = 当场失败；默认（llm）行为不变
"""

import asyncio
import json

from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest

from sqlalchemy import delete, select, text, update
from starlette.testclient import TestClient

from backend.app.task.celery import celery_app
from backend.common.i18n import i18n
from backend.core.conf import settings
from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url
from backend.plugin.mcp.core.ports import ServicePrincipal
from backend.plugin.mcp.hooks import MCP_PATH
from backend.plugin.mcp.model import AiToolInvocation
from backend.plugin.open.model import OpenApp, OpenWebhook, OpenWebhookAttempt, OpenWebhookDelivery
from backend.plugin.open.model.webhook import OpenEvent
from backend.plugin.open.service import event_service
from backend.plugin.workflow.model import WfAiReview
from backend.plugin.workflow.service import ai_approve_service, review_engine_service
from backend.plugin.workflow.service.timeout_service import handle_timeouts
from backend.plugin.workflow.tests.conftest import key, ok
from backend.plugin.workflow.tests.test_ai_approve import _define, _flow
from backend.plugin.workflow.tests.test_ai_review import Login, Uid, _review, _start
from backend.plugin.workflow.tests.test_ops import _detail
from backend.plugin.workflow.tests.test_timeouts import _no_push  # ruff: ignore[unused-import] —— autouse fixture
from backend.utils.timezone import timezone

_URL = MCP_PATH.removeprefix(settings.FASTAPI_API_V1_PATH)
_MGMT = '/ai/mcp-clients'
_ENGINE = 'pytest-engine'
_HUMAN = 'pytest-human'
_TOOLS = {'wf_review_request_get', 'wf_review_submit'}
_OPEN = 'PYTEST_ENG517'


def _db(fn: Any) -> Any:
    async def go() -> Any:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with create_database_async_session(engine)() as s:
                return await fn(s)
        finally:
            await engine.dispose()

    return asyncio.run(go())


def _rows(instance_id: str) -> list[dict[str, Any]]:
    async def q(s: Any) -> list[dict[str, Any]]:
        res = await s.execute(
            text(
                'SELECT id, status, verdict, reasons, error, model, prompt_tokens FROM wf_ai_review '
                'WHERE instance_id = :i ORDER BY id'
            ),
            {'i': int(instance_id)},
        )
        return [dict(r._mapping) for r in res]

    return _db(q)


def _events(instance_id: str) -> list[dict[str, Any]]:
    async def q(s: Any) -> list[dict[str, Any]]:
        rows = await s.scalars(
            select(OpenEvent.payload).where(
                OpenEvent.type == review_engine_service.EVENT, OpenEvent.aggregate_id == int(instance_id)
            )
        )
        return [json.loads(p) for p in rows]

    return _db(q)


def _purge() -> None:
    async def go(s: Any) -> None:
        await s.execute(delete(OpenApp).where(OpenApp.mcp_client_id.in_([_ENGINE, _HUMAN])))
        await s.execute(
            delete(AiToolInvocation).where(AiToolInvocation.channel.in_([f'mcp:{_ENGINE}', f'mcp:{_HUMAN}']))
        )
        hooks = select(OpenWebhook.id).where(OpenWebhook.name == _OPEN)
        deliveries = select(OpenWebhookDelivery.id).where(OpenWebhookDelivery.webhook_id.in_(hooks))
        await s.execute(delete(OpenWebhookAttempt).where(OpenWebhookAttempt.delivery_id.in_(deliveries)))
        await s.execute(delete(OpenWebhookDelivery).where(OpenWebhookDelivery.webhook_id.in_(hooks)))
        await s.execute(delete(OpenWebhook).where(OpenWebhook.name == _OPEN))
        await s.execute(delete(OpenApp).where(OpenApp.code == _OPEN))
        await s.commit()

    _db(go)


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    out: list[int] = []
    monkeypatch.setattr(celery_app, 'send_task', lambda name, args: out.append(args[0]))
    return out


@pytest.fixture
def creds(
    client: TestClient, token_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> Iterator[dict[str, str]]:
    """两份真实发出来的凭据：一份被配置点名成审核引擎（不代表任何人：可代表的用户留空、不勾超管），
    一份是普通的、权限开到最大（可代表任何人含超管、可写）。

    🔴 配置要先点名、再发引擎那份：「可代表的用户」留空只对点名了的服务身份放行"""
    monkeypatch.setattr(settings, 'MCP_ENABLED', True)
    monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT', _ENGINE)
    _purge()
    tokens = {}
    bodies = {
        _ENGINE: {'act_as': []},
        _HUMAN: {'act_as': ['*'], 'allow_superuser': True, 'allow_write': True},
    }
    for cid, cfg in bodies.items():
        body = {'name': cid, 'client_id': cid, **cfg}
        tokens[cid] = ok(client.post(_MGMT, headers=token_headers, json=body))['mcp_token']
    try:
        yield tokens
    finally:
        _purge()


@pytest.fixture
def engine_conf(monkeypatch: pytest.MonkeyPatch, creds: dict[str, str]) -> dict[str, str]:
    """配置这一半齐了（选 external、点名凭据、网关开着），还**没有**端点订阅"""
    monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE', 'external')
    monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT', _ENGINE)
    monkeypatch.setattr(settings, 'OPEN_SECRET_KEY', 'a' * 64)
    monkeypatch.setattr(settings, 'OPEN_WEBHOOK_ALLOW_PRIVATE_NETWORK', True)

    async def _kick() -> None:  # ruff: ignore[unused-async]  —— 不连 broker
        return None

    monkeypatch.setattr(event_service, 'kick', _kick)
    return creds


def _subscribe(client: TestClient, token_headers: dict[str, str], scopes: list[str]) -> None:
    """能力开放里登记一个应用 + 一个订阅了预审请求事件的端点（引擎那边收通知的地方）"""
    app = ok(client.post('/open-apps', headers=token_headers, json={'code': _OPEN, 'name': _OPEN, 'scopes': scopes}))
    body = {
        'app_id': str(app['id']),
        'name': _OPEN,
        'url': 'https://hooks.example.test/engine',
        'events': [review_engine_service.EVENT],
    }
    ok(client.post('/open-webhooks', headers=token_headers, json=body))


@pytest.fixture
def external(client: TestClient, token_headers: dict[str, str], engine_conf: dict[str, str]) -> dict[str, str]:
    _subscribe(client, token_headers, ['workflow:read'])
    return engine_conf


@pytest.fixture
def gate(monkeypatch: pytest.MonkeyPatch) -> dict[str, tuple[int, int]]:
    """放闸数据按模型名给（同 `test_ai_approve.py` 的 `data`，但分模型）：没登记的模型 = 没有数据"""
    by_model: dict[str, tuple[int, int]] = {}

    async def fake(_db: Any, *, code: str, model: str | None) -> tuple[int, int]:  # ruff: ignore[unused-async]
        return by_model.get(model or '', (0, 0))

    monkeypatch.setattr(ai_approve_service, 'pass_record', fake)
    return by_model


def _rpc(client: TestClient, token: str, method: str, params: dict | None = None, user: str | None = None) -> Any:
    headers = {'Accept': 'application/json, text/event-stream', 'Authorization': f'Bearer {token}'}
    if user is not None:
        headers['X-Acting-User'] = user
    return client.post(
        _URL, headers=headers, json={'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or {}}
    )


def _tools(client: TestClient, token: str, user: str | None = None) -> set[str]:
    resp = _rpc(client, token, 'tools/list', user=user)
    assert resp.status_code == 200, resp.text
    return {t['name'] for t in resp.json()['result']['tools']}


def _call(client: TestClient, token: str, name: str, args: dict, user: str | None = None) -> tuple[bool, str]:
    """→ (是否出错, 文本)"""
    resp = _rpc(client, token, 'tools/call', {'name': name, 'arguments': args}, user=user)
    assert resp.status_code == 200, resp.text
    result = resp.json()['result']
    return bool(result.get('isError')), result['content'][0]['text']


def _waiting(client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, code: str) -> tuple[str, str]:
    """发起一张开了预审的单 → (实例 ID, 预审 ID)，预审在等外部引擎"""
    _define(client, token_headers, code, _flow(uid))
    pk = _start(client, login, code)
    rows = _rows(pk)
    assert [r['status'] for r in rows] == ['waiting'], rows
    return pk, str(rows[0]['id'])


# ── 触发 ───────────────────────────────────────────────────────────────────────


def test_default_engine_is_still_the_llm(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int]
) -> None:
    """不配就是 #517 之前的样子：插一行 pending、派 Celery，不发 Webhook 事件"""
    assert settings.WORKFLOW_AI_REVIEW_ENGINE == 'llm'
    _define(client, token_headers, 'PYTEST_ENG_DEFAULT', _flow(uid))
    pk = _start(client, login, 'PYTEST_ENG_DEFAULT')
    assert [r['status'] for r in _rows(pk)] == ['pending']
    assert len(sent) == 1
    assert _events(pk) == []


def test_external_request_is_a_waiting_row_and_a_thin_webhook_event(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], external: Any
) -> None:
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_EVENT')
    assert sent == [], '外部引擎不派 Celery'
    events = _events(pk)
    assert len(events) == 1, events
    # 🔴 只有定位信息、都是字符串：表单内容（「出差」「5000」）不进 Webhook
    assert events[0]['data'] == {'review_id': rid, 'instance_id': pk}, events[0]
    assert '出差' not in json.dumps(events[0], ensure_ascii=False)
    # 对外（含旧客户端）就是「预审中」
    assert _review(client, login('zhaolei'), pk)['status'] == 'pending'


@pytest.mark.parametrize('broken', ['no_client_named', 'workflow_domain_off', 'open_plugin_disabled'])
def test_external_without_a_configured_engine_fails_at_once(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    monkeypatch: pytest.MonkeyPatch,
    broken: str,
) -> None:
    """选了 external，但引擎接不上（每个参数只差一样）：当场失败、说清楚原因，不让每一单都等满超时"""
    from backend.database.redis import redis_client

    monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE', 'external')
    monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT', _ENGINE)
    monkeypatch.setattr(settings, 'MCP_ENABLED', True)
    if broken == 'no_client_named':
        monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT', '')
    elif broken == 'workflow_domain_off':  # 两个工具不会出现在引擎的清单里
        monkeypatch.setattr(settings, 'MCP_TOOL_DOMAINS', [d for d in settings.MCP_TOOL_DOMAINS if d != 'workflow'])
    else:  # 插件管理里停用了能力开放：Webhook 发不出去
        real_mget = redis_client.mget

        async def mget(keys: list[str]) -> list[Any]:
            infos = await real_mget(keys)
            return [
                json.dumps({'plugin': {'enable': '0'}}) if k.endswith(':open') else info
                for k, info in zip(keys, infos, strict=True)
            ]

        monkeypatch.setattr(redis_client, 'mget', mget)
    _define(client, token_headers, 'PYTEST_ENG_UNSET', _flow(uid))
    pk = _start(client, login, 'PYTEST_ENG_UNSET')
    rows = _rows(pk)
    assert [(r['status'], r['error']) for r in rows] == [('failed', 'workflow.ai_review.engine_unavailable')]
    assert _events(pk) == [] and sent == []
    r = _review(client, login('zhaolei'), pk)
    assert r['status'] == 'failed' and r['error'] == i18n.t('workflow.ai_review.engine_unavailable'), r


def test_external_with_nobody_listening_fails_at_once(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    engine_conf: dict[str, str],
) -> None:
    """配置都齐了，但事件没有一个端点收（能力开放里没订阅）：当场失败、说清楚原因 ——
    不然等满超时才显示「模型太久没有返回」，查的人会去查一个从没被叫过的引擎"""
    _define(client, token_headers, 'PYTEST_ENG_DEAF', _flow(uid))
    pk = _start(client, login, 'PYTEST_ENG_DEAF')
    assert [(r['status'], r['error']) for r in _rows(pk)] == [('failed', 'workflow.ai_review.engine_unavailable')]
    assert sent == []


# ── 身份 ───────────────────────────────────────────────────────────────────────


def test_engine_identity_sees_only_its_two_tools(client: TestClient, external: dict[str, str]) -> None:
    assert _tools(client, external[_ENGINE]) == _TOOLS
    # 别的工具硬调也不行 —— 包括不要求权限码的那种（system_whoami 对「有菜单的人」都可见）
    for name, args in (('system_whoami', {}), ('dept_list', {}), ('wf_todo_list', {})):
        is_error, text_ = _call(client, external[_ENGINE], name, args)
        assert is_error and '不存在或你没有调用它的权限' in text_, (name, text_)


def test_engine_credential_never_acts_as_a_user(client: TestClient, external: dict[str, str]) -> None:
    """点名成审核引擎的那份不代表任何人：带了 X-Acting-User 直接 400"""
    resp = _rpc(client, external[_ENGINE], 'tools/list', user='admin')
    assert resp.status_code == 400, resp.text
    assert '服务身份' in resp.json()['error']


@pytest.mark.parametrize(
    ('column', 'value'),
    [('mcp_allow_superuser', True), ('mcp_act_as', '["*"]'), ('mcp_act_as', '["admin"]')],
    ids=['allow_superuser', 'act_as_star', 'act_as_admin'],
)
def test_engine_credential_with_acting_reach_is_refused(
    client: TestClient, external: dict[str, str], column: str, value: Any
) -> None:
    """🔴 引擎凭据上带着「可代表的人 / 可代表超管」就不认：配置里的点名一清空或换掉，
    它就成了一份能代表这些人的普通凭据（评审复现：点名清掉之后能以 admin 身份调 11 个工具）"""

    async def widen(s: Any) -> None:
        await s.execute(text(f'UPDATE open_app SET {column} = :v WHERE mcp_client_id = :c'), {'v': value, 'c': _ENGINE})
        await s.commit()

    _db(widen)
    resp = _rpc(client, external[_ENGINE], 'tools/list')
    assert resp.status_code == 403, resp.text
    assert '审核引擎' in resp.json()['error']


def test_engine_credential_cannot_be_saved_with_acting_reach(
    client: TestClient, token_headers: dict[str, str], external: dict[str, str]
) -> None:
    """保存时就拦（连超管也不行）：存得进去的话，网关那道 403 要等对方调的时候才看得到"""
    pk = next(i['id'] for i in ok(client.get(_MGMT, headers=token_headers))['items'] if i['client_id'] == _ENGINE)
    for cfg in ({'act_as': ['admin']}, {'act_as': [], 'allow_superuser': True}):
        body = {'name': _ENGINE, **cfg}
        resp = client.put(f'{_MGMT}/{pk}', headers=token_headers, json=body)
        assert resp.json()['code'] != 200, (cfg, resp.text)
    assert _tools(client, external[_ENGINE]) == _TOOLS, '没存进去，引擎照常'


def test_users_never_see_or_call_engine_tools(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], external: dict[str, str]
) -> None:
    """另一份凭据代表超管：超管什么工具都看得到，唯独这两个没有；硬调也被拒、单子还在等"""
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_HUMAN')
    human = external[_HUMAN]
    visible = _tools(client, human, user='admin')
    assert 'dept_list' in visible, '先断言超管确实能看到别的工具'
    assert not (visible & _TOOLS), visible
    for name, args in (
        ('wf_review_request_get', {'review_id': rid}),
        ('wf_review_submit', {'review_id': rid, 'verdict': 'pass'}),
    ):
        is_error, text_ = _call(client, human, name, args, user='admin')
        assert is_error and '不存在或你没有调用它的权限' in text_, (name, text_)
    assert _rows(pk)[0]['status'] == 'waiting'


def test_service_principal_has_no_data_scope_and_no_permissions() -> None:
    """服务身份落进那些现成的闸时都是 fail-closed：数据范围是空（不是「看全部」）、任何权限码都没有"""
    from backend.app.admin.model import Dept
    from backend.common.security.permission import filter_data_permission_for_user
    from backend.common.security.rbac import user_can_write, user_has_perm

    p = ServicePrincipal(service='workflow.review_engine', client_id=_ENGINE)
    assert str(filter_data_permission_for_user(p, Dept).compile(compile_kwargs={'literal_binds': True})) in {
        'false',
        '0 = 1',
        '1 != 1',
    }
    assert not user_has_perm(p, None) and not user_has_perm(p, 'sys:dept:list') and not user_can_write(p)


def test_service_tools_cannot_declare_perm_or_mutating() -> None:
    from backend.plugin.mcp.core.registry import ai_tool

    async def preview() -> str:  # ruff: ignore[unused-async]
        return ''

    for kwargs in ({'perm': 'sys:dept:list'}, {'mutating': True, 'preview': preview}):
        with pytest.raises(TypeError, match='服务专用工具'):

            @ai_tool(name='pytest_service_x', description='x', domain='workflow', service='s', **kwargs)
            async def _x() -> None: ...


# ── 读 ─────────────────────────────────────────────────────────────────────────


def test_engine_reads_the_waiting_review(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], external: dict[str, str]
) -> None:
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_READ')
    is_error, text_ = _call(client, external[_ENGINE], 'wf_review_request_get', {'review_id': rid})
    assert not is_error, text_
    body = json.loads(text_)
    assert body['review_id'] == rid and body['instance_id'] == pk
    assert body['points'] == '事由要写清楚具体原因'
    assert {f['id']: f['value'] for f in body['fields']} == {'f': '出差', 'f_secret': '5000'}


def test_engine_reads_nothing_but_a_waiting_review(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    external: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """不存在 / LLM 在审的 / 已经有结论的 / 不是数字的 ID：一律同一句话，什么都读不到"""
    token = external[_ENGINE]
    _pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_SCOPE')

    # LLM 在审的（pending）：换回 llm 发一张
    monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE', 'llm')
    llm_pk = _start(client, login, 'PYTEST_ENG_SCOPE')
    llm_rid = str(_rows(llm_pk)[0]['id'])
    monkeypatch.setattr(settings, 'WORKFLOW_AI_REVIEW_ENGINE', 'external')

    # 已经有结论的
    assert not _call(client, token, 'wf_review_submit', {'review_id': rid, 'verdict': 'attention'})[0]

    for bad in (rid, llm_rid, '1', 'abc', '²', '9' * 19, '9' * 30):
        is_error, text_ = _call(client, token, 'wf_review_request_get', {'review_id': bad})
        assert is_error and '不在等待外部审核结论' in text_, (bad, text_)
        assert '出差' not in text_


def test_overdue_review_is_failed_exactly_like_a_model_timeout(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], external: dict[str, str]
) -> None:
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_TIMEOUT')
    later = timezone.now() + timedelta(minutes=settings.WORKFLOW_AI_REVIEW_ENGINE_TIMEOUT_MINUTES + 1)

    async def scan(s: Any) -> dict[str, int]:
        engine = s.bind
        return await handle_timeouts(lambda: create_database_async_session(engine)(), now=later)

    assert _db(scan)['ai_review_expired'] >= 1
    row = _rows(pk)[0]
    # 和 LLM 超时（`_error_of(TimeoutError)`）一字不差
    assert (row['status'], row['error']) == ('failed', 'workflow.ai_review.model_timeout'), row
    r = _review(client, login('zhaolei'), pk)
    assert r['status'] == 'failed' and r['error'] == i18n.t('workflow.ai_review.model_timeout'), r

    # 过期的单引擎再回结论也不收
    is_error, text_ = _call(client, external[_ENGINE], 'wf_review_submit', {'review_id': rid, 'verdict': 'pass'})
    assert is_error and '不在等待外部审核结论' in text_
    assert _rows(pk)[0]['status'] == 'failed'

    # 和 LLM 失败一样能重试：新的一行又在等引擎、又发一条事件
    ok(client.post(f'/sys/workflow/instances/{pk}/ai-review/retry', headers=login('zhaolei')))
    assert [r['status'] for r in _rows(pk)] == ['failed', 'waiting']
    assert len(_events(pk)) == 2


def test_overdue_before_the_scan_already_reads_as_failed(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], external: dict[str, str]
) -> None:
    """扫描 5 分钟一次：过了截止时间还没扫到的，界面已经是失败、引擎也读不到了"""
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_LATE')

    async def age(s: Any) -> None:
        old = timezone.now() - timedelta(minutes=settings.WORKFLOW_AI_REVIEW_ENGINE_TIMEOUT_MINUTES + 1)
        # 🔴 走 Core（列类型 `TimeZone` 处理绑定），不能用 text()：SQL Server 上 pyodbc 会丢掉偏移、按 +00:00 存，
        # 「31 分钟前」变成八小时之后（tests 分册「测试里用 text() 写带时区的时间」）
        await s.execute(update(WfAiReview).where(WfAiReview.id == int(rid)).values(created_time=old))
        await s.commit()

    _db(age)
    r = _review(client, login('zhaolei'), pk)
    assert r['status'] == 'failed' and r['error'] == i18n.t('workflow.ai_review.model_timeout'), r
    is_error, _ = _call(client, external[_ENGINE], 'wf_review_request_get', {'review_id': rid})
    assert is_error


# ── 写 ─────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    'args',
    [
        {'verdict': 'approve'},  # 不在三个值里
        {'verdict': 'pass', 'reasons': [{'field_id': None, 'text': ''}]},  # 空理由
        {'verdict': 'pass', 'reasons': [{'field_id': None, 'text': '理由'}] * 11},  # 超过 10 条
    ],
)
def test_engine_outcome_goes_through_the_whitelist(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    external: dict[str, str],
    gate: dict[str, tuple[int, int]],
    args: dict[str, Any],
) -> None:
    """不合格的结论 = 这次预审作废（同 LLM 输出不合格）。🔴 尤其不能被拿去自动同意（放闸数据给足了）"""
    gate['external:yuxi'] = (40, 40)
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_BAD')
    is_error, _ = _call(client, external[_ENGINE], 'wf_review_submit', {'review_id': rid, 'engine': 'yuxi', **args})
    assert not is_error
    row = _rows(pk)[0]
    assert (row['status'], row['error'], row['verdict']) == ('failed', 'workflow.ai_review.bad_output', None), row
    assert _detail(client, token_headers, pk)['instance']['status'] == 'running'
    assert not [r for r in _detail(client, token_headers, pk)['records'] if r['action'] == 'ai_approve']


def test_engine_outcome_is_advice_and_lands_once(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    external: dict[str, str],
    gate: dict[str, tuple[int, int]],
) -> None:
    """建议驳回：只写 wf_ai_review，单子照常在审批人手上。只收一次，第二次连「改主意」也不行"""
    gate['external:yuxi'] = (40, 40)
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_ONCE')
    token = external[_ENGINE]
    reasons = [{'field_id': 'f', 'text': '事由太笼统'}, {'field_id': 'nope', 'text': '编的字段'}]
    is_error, text_ = _call(
        client,
        token,
        'wf_review_submit',
        {'review_id': rid, 'verdict': 'reject', 'reasons': reasons, 'engine': 'yuxi', 'prompt_tokens': 7},
    )
    assert not is_error, text_
    row = _rows(pk)[0]
    assert (row['status'], row['verdict'], row['model'], row['prompt_tokens']) == ('done', 'reject', 'external:yuxi', 7)
    # 编的字段降级成整体意见（同 LLM）
    assert [r['field_id'] for r in json.loads(row['reasons'])] == ['f', None]
    d = _detail(client, token_headers, pk)
    assert d['instance']['status'] == 'running'
    assert not [r for r in d['records'] if r['action'] in {'ai_approve', 'reject'}]

    is_error, text_ = _call(client, token, 'wf_review_submit', {'review_id': rid, 'verdict': 'pass', 'engine': 'yuxi'})
    assert is_error and '不在等待外部审核结论' in text_
    assert _rows(pk)[0]['verdict'] == 'reject'


def test_engine_cannot_answer_after_the_instance_is_decided(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    external: dict[str, str],
    gate: dict[str, tuple[int, int]],
) -> None:
    """单子已经有了结论（这里是发起人撤回），引擎既读不到、也交不了。
    🔴 不然引擎收到 `workflow.instance.*` 事件、看了人的决定再交一个「对上了」的结论，
    自己那份放闸数据（`external:<名字>` 的准确率）就能刷满，之后的「建议通过」就真的替人同意了"""
    gate['external:yuxi'] = (40, 40)
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_DECIDED')
    ok(
        client.post(
            f'/sys/workflow/instances/{pk}/actions',
            headers=login('sunqiang'),
            json={'action': 'withdraw', 'key': key(), 'opinion': '不要了'},
        )
    )
    token = external[_ENGINE]
    is_error, text_ = _call(client, token, 'wf_review_request_get', {'review_id': rid})
    assert is_error and '不在等待外部审核结论' in text_ and '出差' not in text_, text_
    is_error, text_ = _call(client, token, 'wf_review_submit', {'review_id': rid, 'verdict': 'pass', 'engine': 'yuxi'})
    assert is_error and '不在等待外部审核结论' in text_, text_
    assert _rows(pk)[0]['status'] == 'waiting'
    assert _detail(client, token_headers, pk)['instance']['status'] == 'withdrawn'


def test_engine_pass_auto_approves_only_through_the_gate(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    external: dict[str, str],
    gate: dict[str, tuple[int, int]],
) -> None:
    """「建议通过」走 `maybe_approve` 的全部闸。放闸数据按 `external:<名字>` 算 ——
    🔴 引擎报一个攒够了数据的 LLM 模型名，拿不到那个模型的放闸资格"""
    token = external[_ENGINE]
    gate['fake-model'] = (40, 40)  # 某个 LLM 的数据够了
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_PASS')
    is_error, text_ = _call(
        client, token, 'wf_review_submit', {'review_id': rid, 'verdict': 'pass', 'engine': 'fake-model'}
    )
    assert not is_error, text_
    assert json.loads(text_)['auto_approve'] == 'gate', text_
    assert _rows(pk)[0]['model'] == 'external:fake-model'
    assert not [r for r in _detail(client, token_headers, pk)['records'] if r['action'] == 'ai_approve']

    # 引擎自己的数据够了：照常自动同意（由 ai_approve_service 做，记成 AI 自动同意）
    gate['external:yuxi'] = (40, 40)
    pk2, rid2 = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_PASS')
    is_error, text_ = _call(client, token, 'wf_review_submit', {'review_id': rid2, 'verdict': 'pass', 'engine': 'yuxi'})
    assert not is_error and json.loads(text_)['auto_approve'] == 'approved', text_
    rec = [r for r in _detail(client, token_headers, pk2)['records'] if r['action'] == 'ai_approve']
    assert len(rec) == 1 and rec[0]['actor_name'] == 'external:yuxi', rec


def test_engine_calls_are_audited_under_its_channel(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], external: dict[str, str]
) -> None:
    _pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_AUDIT')
    _call(client, external[_ENGINE], 'wf_review_request_get', {'review_id': rid})

    async def q(s: Any) -> list[tuple[int, str | None]]:
        rows = await s.execute(
            select(AiToolInvocation.user_id, AiToolInvocation.channel).where(
                AiToolInvocation.tool_name == 'wf_review_request_get'
            )
        )
        return list(rows.all())

    assert (0, f'mcp:{_ENGINE}') in _db(q)


def test_waiting_row_is_untouched_by_the_llm_task(sent: list[int]) -> None:
    """Celery 里的 LLM 任务只认 pending：一行 waiting 被误派到 worker 也不会被模型审一遍"""

    async def go(s: Any) -> str:
        from backend.plugin.workflow.service.ai_review_service import run_review

        row = WfAiReview(instance_id=1, status='waiting', points_version='x')
        s.add(row)
        await s.commit()
        try:
            return await run_review(lambda: create_database_async_session(s.bind)(), row.id)
        finally:
            await s.execute(delete(WfAiReview).where(WfAiReview.id == row.id))
            await s.commit()

    assert _db(go) == 'skip'


def test_two_verdicts_racing_land_only_once(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], external: dict[str, str]
) -> None:
    """两次回调同时到（引擎重试 / 两个 worker）：读的那道都过了，落库那一下还要按 waiting 抢，后到的什么都不改"""
    pk, rid = _waiting(client, token_headers, login, uid, 'PYTEST_ENG_RACE')

    async def go() -> list[Any]:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            return await asyncio.gather(
                *(
                    review_engine_service.submit(engine, rid, verdict=v, reasons=[], engine=v)
                    for v in ('attention', 'reject')
                ),
                return_exceptions=True,
            )
        finally:
            await engine.dispose()

    results = asyncio.run(go())
    done = [r for r in results if isinstance(r, dict)]
    lost = [r for r in results if isinstance(r, review_engine_service.ReviewNotWaitingError)]
    assert len(done) == 1 and len(lost) == 1, results
    row = _rows(pk)[0]
    assert row['verdict'] == done[0]['verdict'] and row['model'] == f'external:{done[0]["verdict"]}', (row, done)
