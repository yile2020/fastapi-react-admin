"""发布版本的元信息和退回规则必须与本实例使用的表单、流程一致。"""

import pytest

from starlette.testclient import TestClient

from backend.plugin.workflow.tests.conftest import ok
from backend.plugin.workflow.tests.test_concurrency import _state
from backend.plugin.workflow.tests.test_ops import FORM, Login, Uid, _act, _detail, _start
from backend.plugin.workflow.tests.test_review_fixes import _approval, _model, _publish, _sql
from backend.plugin.workflow.tests.test_studio import BASE, BUYER, OWNER, _button, _human, _send

DEFS = f'{BASE}/definitions'
V1 = {'name': '访客登记', 'description': '登记说明', 'category': '访客', 'sort': 0, 'icon': 'visit'}
V2 = {'name': '采购申请', 'description': '采购说明', 'category': '采购', 'sort': 81, 'icon': 'buy'}
COST = {'fields': [{'id': 'amount', 'label': '金额', 'type': 'amount', 'required': True}]}


def _metadata(row: dict) -> dict:
    return {k: row[k] for k in V1}


def _entry(client: TestClient, headers: dict, code: str, meta: dict) -> dict:
    rows = ok(client.get(f'{BASE}/startable', headers=headers))
    assert [r['sort'] for r in rows] == sorted(r['sort'] for r in rows)
    assert _metadata(next(r for r in rows if r['code'] == code)) == meta
    data = ok(client.get(f'{BASE}/startable/{code}', headers=headers))
    assert _metadata(data['definition']) == meta
    return data


def _check_instance(client: TestClient, actor: dict, pk: str, name: str, status: str) -> None:
    row = _detail(client, actor, pk)['instance']
    assert row['definition_name'] == name and name in row['title'] and row['status'] == status


def test_drafts_are_private_until_publish(client: TestClient, login: Login, uid: Uid, token_headers: dict) -> None:
    owner, buyer = login(OWNER), login(BUYER)
    code = 'PYTEST_PUBLISH'
    pk = ok(client.post(DEFS, headers=token_headers, json={'code': code, **V1, 'form': FORM, 'model': _model(None)}))[
        'id'
    ]
    url = f'{DEFS}/{pk}'
    v1 = ok(client.post(url + '/publish', headers=token_headers))['version']
    first = _start(client, login, code)
    _check_instance(client, owner, first, V1['name'], 'approved')
    rule = {'kind': 'user', 'user_ids': [uid(BUYER)]}
    flow = _model({
        'id': 'cc',
        'type': 'cc',
        'targets': [{'kind': 'user', 'user_ids': [uid('zhoumin')]}],
        'next': _approval('work', rule),
    })
    for patch in ({'name': '未发布', 'description': '草稿'}, {**V2, 'model': flow, 'form': COST}):
        ok(client.put(url, headers=token_headers, json=patch))
        draft = ok(client.get(url, headers=token_headers))
        assert all(draft[k] == v for k, v in patch.items())
        data = _entry(client, owner, code, V1)
        assert data['version_id'] == v1['id'] and data['form'] == FORM and data['model'] == _model(None)
        ok(client.put(f'{BASE}/drafts/{code}', headers=owner, json={'form': {'f': 'a'}}))
        assert (
            next(d for d in ok(client.get(f'{BASE}/drafts', headers=owner)) if d['code'] == code)['name'] == V1['name']
        )
        _check_instance(client, owner, _start(client, login, code), V1['name'], 'approved')
    v2 = ok(client.post(url + '/publish', headers=token_headers))['version']
    assert v2['version_no'] == 2 and _entry(client, owner, code, V2)['form'] == COST
    running = _start(client, login, code, form={'amount': '5000'})
    _check_instance(client, owner, running, V2['name'], 'running')
    v3 = {'name': '新版', 'category': None, 'description': None, 'icon': None, 'sort': 0}
    ok(client.put(url, headers=token_headers, json=v3))
    assert ok(client.post(url + '/publish', headers=token_headers))['version']['version_no'] == 3
    _entry(client, owner, code, v3)
    _check_instance(client, owner, first, V1['name'], 'approved')
    _check_instance(client, owner, running, V2['name'], 'running')
    for path, actor in [
        ('inbox/initiated', owner),
        ('inbox/todo', buyer),
        ('inbox/cc', login('zhoumin')),
        ('monitor', token_headers),
    ]:
        rows = ok(client.get(f'{BASE}/{path}', headers=actor, params={'keyword': V2['name']}))['items']
        assert next(row for row in rows if row['id'] == running)['definition_name'] == V2['name']
    ok(_act(client, buyer, running, 'approve'))
    rows = ok(client.get(f'{BASE}/inbox/done', headers=buyer))['items']
    assert next(row for row in rows if row['id'] == running)['definition_name'] == V2['name']
    _check_instance(client, owner, _start(client, login, code, form={'amount': '15'}), v3['name'], 'running')
    history = ok(client.get(url + '/versions', headers=token_headers))
    assert [_metadata(v) for v in history] == [v3, V2, V1]


def test_rename_only_and_failed_publish(client: TestClient, login: Login, token_headers: dict) -> None:
    code = 'PYTEST_RENAME'
    owner = login(OWNER)
    pk = ok(client.post(DEFS, headers=token_headers, json={'code': code, **V1, 'form': FORM, 'model': _model(None)}))[
        'id'
    ]
    url = f'{DEFS}/{pk}'
    ok(client.post(url + '/publish', headers=token_headers))
    ok(client.put(url, headers=token_headers, json={'name': '只改名'}))
    result = ok(client.post(url + '/publish', headers=token_headers))
    assert result['new_version'] and result['version']['version_no'] == 2
    for enabled in (False, True):
        ok(client.put(url + '/status', headers=token_headers, json={'enabled': enabled}))
        rows = ok(client.get(f'{BASE}/startable', headers=owner))
        assert any(r['code'] == code for r in rows) is enabled
    assert not ok(client.post(url + '/publish', headers=token_headers))['new_version']
    ok(client.put(url, headers=token_headers, json={**V2, 'model': {'root': {}}}))
    assert not ok(client.post(url + '/publish', headers=token_headers))['published']
    data = _entry(client, owner, code, {**V1, 'name': '只改名'})
    assert (
        data['version_id'] == result['version']['id']
        and len(ok(client.get(url + '/versions', headers=token_headers))) == 2
    )


def _split(uid: Uid, *, custom: bool = False) -> dict:
    rule = {'kind': 'user', 'user_ids': [uid(BUYER)]}

    def gate(nid: str, nxt: dict | None = None) -> dict:
        return _approval(nid, rule, nxt=nxt)

    def cond(nid: str, high: dict, low: dict, nxt: dict) -> dict:
        return {
            'id': nid,
            'type': 'condition',
            'branches': [
                {
                    'id': nid + 'High',
                    'name': '高',
                    'when': {'var': 'amount', 'op': 'gte', 'value': 5000},
                    'child': high,
                },
                {'id': nid + 'Low', 'name': '低', 'default': True, 'child': low},
            ],
            'next': nxt,
        }

    final = gate('final')
    if custom:
        final = _human(
            'final', uid(BUYER), businessActions=[_button('done'), _button('redo', 'return', targetNodeId='common')]
        )
    nested = cond('inside', gate('inner'), gate('unused'), gate('joined'))
    return {
        **_model(gate('common', cond('outside', gate('director', nested), gate('lead', gate('second')), final))),
        'trigger': 'manual',
    }


@pytest.mark.parametrize('amount', ['3200', '6800'])
def test_after_merge_cannot_return_to_branch(
    client: TestClient, login: Login, uid: Uid, token_headers: dict, amount: str
) -> None:
    code = 'PYTEST_JOIN_' + amount
    _publish(client, token_headers, code, COST, _split(uid))
    buyer = login(BUYER)
    pk = _start(client, login, code, form={'amount': amount})
    path = ['common', 'lead', 'second'] if amount == '3200' else ['common', 'director', 'inner', 'joined']
    for nid in path:
        assert _detail(client, buyer, pk)['instance']['current_node_id'] == nid
        ok(_act(client, buyer, pk, 'approve'))
    d = _detail(client, buyer, pk)
    assert d['instance']['current_node_id'] == 'final'
    before = _state(int(pk))
    for target in ('director', 'lead', 'inner', 'joined', 'second', 'unused'):
        for resume in (False, True):
            response = _act(client, buyer, pk, 'send_back', opinion='重办', target_node_id=target, resume=resume)
            assert response.status_code == 409
    assert [x['node_id'] for x in d['send_back_targets']] == ['start', 'common']
    after = _state(int(pk))
    assert after.pop('rejected') == ['send_back'] * 12
    assert before.pop('rejected') == [] and after == before
    ok(_act(client, buyer, pk, 'send_back', opinion='重办', target_node_id='common'))
    assert _detail(client, buyer, pk)['instance']['current_node_id'] == 'common'


def _targets(client: TestClient, buyer: dict, pk: str) -> list[str]:
    return [x['node_id'] for x in _detail(client, buyer, pk)['send_back_targets']]


def test_nested_predecessors_and_current_round(client: TestClient, login: Login, uid: Uid, token_headers: dict) -> None:
    code = 'PYTEST_NESTED'
    buyer = login(BUYER)
    _publish(client, token_headers, code, COST, _split(uid))
    pk = _start(client, login, code, form={'amount': '6800'})
    for _ in range(2):
        ok(_act(client, buyer, pk, 'approve'))
    # 在内层分支可以退到外层同一分支的前驱。
    assert _targets(client, buyer, pk) == ['start', 'common', 'director']
    ok(_act(client, buyer, pk, 'send_back', opinion='重新检查', target_node_id='director'))
    for _ in range(2):
        ok(_act(client, buyer, pk, 'approve'))
    assert _detail(client, buyer, pk)['instance']['current_node_id'] == 'joined'
    assert _targets(client, buyer, pk) == ['start', 'common', 'director']
    assert _act(client, buyer, pk, 'send_back', opinion='重办', target_node_id='inner').status_code == 409
    ok(_act(client, buyer, pk, 'approve'))
    ok(_act(client, buyer, pk, 'send_back', opinion='改金额', target_node_id='start'))
    ok(_act(client, login(OWNER), pk, 'approve', form={'amount': '3200'}))
    for _ in range(2):
        ok(_act(client, buyer, pk, 'approve'))
    assert _targets(client, buyer, pk) == ['start', 'common', 'lead']
    ok(_act(client, buyer, pk, 'send_back', opinion='重办', target_node_id='lead'))
    for _ in range(2):
        ok(_act(client, buyer, pk, 'approve'))
    assert _targets(client, buyer, pk) == ['start', 'common']
    # 直达跳过了公共节点。尽管上轮走过，本轮不再有它。
    ok(_act(client, buyer, pk, 'send_back', opinion='仅补材料', target_node_id='start', resume=True))
    ok(_act(client, login(OWNER), pk, 'approve'))
    assert _detail(client, buyer, pk)['instance']['current_node_id'] == 'final'
    assert _targets(client, buyer, pk) == ['start']
    assert _act(client, buyer, pk, 'send_back', opinion='重办', target_node_id='common').status_code == 409


def test_custom_and_standard_targets_share_predecessors(
    client: TestClient, login: Login, uid: Uid, token_headers: dict
) -> None:
    from backend.plugin.workflow.engine.flow import validate_publish

    buyer = login(BUYER)
    for target in ('lead', 'inner', 'joined', 'final'):
        model = _split(uid, custom=True)
        model['root']['next']['next']['next']['businessActions'][1]['targetNodeId'] = target
        assert any(i['code'] == 'BUSINESS_RETURN' and i['nodeId'] == 'final' for i in validate_publish(COST, model))
    for skip in (False, True):
        code = 'PYTEST_CUSTOM_SKIP_' + str(int(skip))
        model = _split(uid, custom=True)
        if skip:
            model['root']['next'].update(assignee={'kind': 'user', 'user_ids': [uid(OWNER)]}, onEmpty='skip')
        _publish(client, token_headers, code, COST, model)
        pk = _start(client, login, code, form={'amount': '3200'})
        for _ in range(2 if skip else 3):
            ok(_act(client, buyer, pk, 'approve'))
        d = _detail(client, buyer, pk)
        assert not d['send_back_targets']
        assert [b['id'] for b in d['business_actions']] == (['done'] if skip else ['done', 'redo'])
        assert _act(client, buyer, pk, 'send_back', target_node_id='common', opinion='x').status_code == 409
        if skip:
            assert _send(client, buyer, pk, 'redo').status_code == 409
            assert _detail(client, buyer, pk)['my_task_id'] == d['my_task_id']
        else:
            ok(_send(client, buyer, pk, 'redo'))
            assert _detail(client, buyer, pk)['instance']['current_node_id'] == 'common'


def test_legacy_rule_is_frozen_on_publication(client: TestClient, login: Login, uid: Uid, token_headers: dict) -> None:
    code = 'PYTEST_LEGACY_JOIN'
    buyer = login(BUYER)
    _publish(client, token_headers, code, COST, _split(uid))
    entry = ok(client.get(f'{BASE}/startable/{code}', headers=buyer))
    # 只改测试版本的规则标记，模拟已迁移的旧版本，不依赖客户端提交的 schemaVersion。
    _sql('UPDATE wf_definition_version SET return_policy=1 WHERE id=:pk', pk=int(entry['version_id']))
    url = f'{DEFS}/{entry["definition"]["id"]}'
    assert not ok(client.post(url + '/publish', headers=token_headers))['new_version']
    old = _start(client, login, code, form={'amount': '3200'})
    ok(client.put(url, headers=token_headers, json={'name': '新规则'}))
    assert ok(client.post(url + '/publish', headers=token_headers))['version']['return_policy'] == 2
    new = _start(client, login, code, form={'amount': '3200'})
    for pk in (old, new):
        for _ in range(3):
            ok(_act(client, buyer, pk, 'approve'))
    assert _targets(client, buyer, old) == ['start', 'common', 'lead', 'second']
    assert _targets(client, buyer, new) == ['start', 'common']
    ok(_act(client, buyer, old, 'send_back', target_node_id='lead', opinion='重办'))
    assert _detail(client, buyer, old)['instance']['current_node_id'] == 'lead'
    assert _act(client, buyer, new, 'send_back', target_node_id='lead', opinion='重办').status_code == 409


def test_publication_rolls_back_and_competing_publishers_share_one_version(
    client: TestClient, login: Login, uid: Uid, token_headers: dict
) -> None:
    from sqlalchemy.ext.asyncio import AsyncSession

    from backend.plugin.workflow.service import definition_service
    from backend.plugin.workflow.tests.test_concurrency import _race

    code = 'PYTEST_PUBLISH_RACE'
    admin_id = int(uid('admin'))
    pk = ok(client.post(DEFS, headers=token_headers, json={'code': code, **V1, 'form': FORM, 'model': _model(None)}))[
        'id'
    ]
    url = f'{DEFS}/{pk}'
    ok(client.post(url + '/publish', headers=token_headers))
    ok(client.put(url, headers=token_headers, json={'icon': None}))

    async def publish(db: AsyncSession, *, abort: bool = False) -> bool:
        async with db.begin():
            version, _, created = await definition_service.publish(db, int(pk), admin_id)
            assert version and version.version_no == 2
            await db.flush()
            if abort:
                raise RuntimeError('abort after flush')
            return created

    async def abort_publish(db: AsyncSession) -> bool:
        return await publish(db, abort=True)

    (error,) = _race(abort_publish)
    assert isinstance(error, RuntimeError) and str(error) == 'abort after flush'
    assert len(ok(client.get(url + '/versions', headers=token_headers))) == 1
    _entry(client, login(OWNER), code, V1)
    results = _race(publish, publish)
    assert results.count(True) == results.count(False) == 1, results
    _entry(client, login(OWNER), code, {**V1, 'icon': None})
    assert len(ok(client.get(url + '/versions', headers=token_headers))) == 2
