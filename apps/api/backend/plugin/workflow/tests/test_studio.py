"""通用流程：真实 HTTP 身份、实例快照、待办能力与数据库断言。"""

import json

from typing import Any

import pytest

from starlette.testclient import TestClient

from backend.plugin.workflow.engine.flow import validate_publish
from backend.plugin.workflow.engine.form import FormDataError, validate_form_data
from backend.plugin.workflow.tests.conftest import key, ok
from backend.plugin.workflow.tests.test_attachments import _upload, isolated_upload_dir  # ruff:ignore[unused-import]
from backend.plugin.workflow.tests.test_concurrency import _state
from backend.plugin.workflow.tests.test_ops import Login, Uid, _act, _caps, _detail, _start
from backend.plugin.workflow.tests.test_review_fixes import _approval, _model, _publish

BASE = '/sys/workflow'
OWNER = 'sunqiang'
BUYER = 'wangfang'


def _button(name: str, target: str = 'next', **props: Any) -> dict[str, Any]:
    return {
        'id': name,
        'name': name,
        'target': target,
        'opinion': 'optional',
        'style': 'primary',
        'validate': target == 'next',
        'businessStatus': name,
        **props,
    }


def _human(nid: str, who: str | None, nxt: dict | None = None, **props: Any) -> dict:
    rule = {'kind': 'user', 'user_ids': [who]} if who else {'kind': 'initiator'}
    return {
        **_approval(nid, rule, nxt=nxt),
        'taskKind': 'handle',
        'actions': [],
        'businessActions': [_button('done')],
        **props,
    }


def _send(client: TestClient, actor: dict, pk: str, name: str, **params: Any) -> Any:
    task = _detail(client, actor, pk)['my_task_id']
    assert task
    return _act(client, actor, pk, 'custom', action_id=name, task_id=task, **params)


def _purchase(uid: Uid) -> tuple[dict, dict]:
    threshold = {'var': 'amount', 'op': 'gte', 'value': 5000}
    form = {
        'fields': [
            {'id': 'amount', 'type': 'amount', 'label': '金额', 'min': 0, 'max': 7000, 'precision': 2, 'width': 1},
            {
                'id': 'quote',
                'type': 'attachment',
                'label': '报价单',
                'widget': 'image',
                'visibleWhen': threshold,
                'required': True,
            },
            {'id': 'order', 'type': 'text', 'label': '单号'},
            {'id': 'private', 'type': 'text', 'label': '内部', 'required': True, 'defaultValue': 'not-for-others'},
        ]
    }
    confirm = _human(
        'check',
        None,
        {'id': 'finish', 'name': '归档', 'type': 'data', 'businessStatus': 'archived', 'next': None},
        taskKind='confirm',
        businessActions=[_button('accept'), _button('redo', 'return', targetNodeId='buy', opinion='required')],
    )
    buy = _human(
        'buy',
        uid(BUYER),
        confirm,
        fieldPerms={'order': 'editable', 'private': 'hidden'},
        requiredFields=['order'],
        businessActions=[
            _button('ordered'),
            _button('more', 'return', targetNodeId='start'),
            _button('cancel', 'cancel'),
        ],
    )
    model = _model({
        'id': 'cost',
        'type': 'condition',
        'branches': [
            {
                'id': 'big',
                'name': '大额',
                'when': threshold,
                'child': _approval('director', {'kind': 'user', 'user_ids': [uid('zhoumin')]}),
            },
            {
                'id': 'small',
                'name': '其他',
                'default': True,
                'child': _approval('lead', {'kind': 'user', 'user_ids': [uid('zhaolei')]}),
            },
        ],
        'next': buy,
    })
    model['root'].update(requiredFields=['amount'], fieldPerms={'order': 'readonly', 'private': 'hidden'})
    return form, model


def _submit(client: TestClient, actor: dict, code: str, **form: Any) -> Any:
    return client.post(f'{BASE}/instances', headers=actor, json={'code': code, 'form': form, 'key': key()})


@pytest.mark.usefixtures('isolated_upload_dir')
def test_purchase_thresholds_and_button_authority(
    client: TestClient, login: Login, uid: Uid, token_headers: dict
) -> None:
    form, model = _purchase(uid)
    owner, buyer = login(OWNER), login(BUYER)
    code = 'PYTEST_BUY'
    _publish(client, token_headers, code, form, model)
    start = ok(client.get(f'{BASE}/startable/{code}', headers=owner))
    assert 'not-for-others' not in json.dumps(start)
    assert start['form']['fields'][0]['required']
    assert _submit(client, owner, code).json()['data'].keys() == {'amount'}
    for bad in (
        {'amount': '-1'},
        {'amount': '7001'},
        {'amount': '1.234'},
        {'amount': '6800'},
        {'amount': 1, 'order': 'fake'},
    ):
        assert _submit(client, owner, code, **bad).status_code == 400
    image = str(_upload(client, owner, 'quote.png')['id'])
    assert _submit(client, buyer, code, amount=5000, quote=[image]).status_code == 400
    fake = ok(client.post(f'{BASE}/files', headers=owner, files={'file': ('fake.png', key().encode(), 'image/png')}))
    assert _submit(client, owner, code, amount=5000, quote=[str(fake['id'])]).status_code == 400
    for amount, high in [('3200', False), ('4999.99', False), ('5000', True), ('6800', True)]:
        data = {'amount': amount, 'quote': [image] if high else [{'invalid': True}]}
        steps = ok(client.post(f'{BASE}/startable/{code}/preview', headers=owner, json={'form': data}))['steps']
        reviewer = login('zhoumin' if high else 'zhaolei')
        assert [s['node_id'] for s in steps] == ['director' if high else 'lead', 'buy', 'check']
        pk = ok(_submit(client, owner, code, **data))['instance_id']
        assert ('quote' in _state(int(pk))['form']) is high
        ok(_act(client, reviewer, pk, 'approve', form=None))
        d = _detail(client, buyer, pk)
        assert d['my_task_id'] and not _caps(d)
        assert [b['id'] for b in d['business_actions']] == ['ordered', 'more', 'cancel']
        assert 'not-for-others' not in json.dumps(d)
        assert next(f for f in d['form_schema']['fields'] if f['id'] == 'order')['required']
        assert not _detail(client, owner, pk)['business_actions']
        if amount == '3200':
            _reject_forgery(client, buyer, owner, pk, d['my_task_id'])
        if amount == '4999.99':
            for patch in ({}, {'order': 'forged'}, None):
                assert _send(client, buyer, pk, 'cancel', form=patch).status_code == 409
                assert _detail(client, buyer, pk)['my_task_id'] == d['my_task_id']
            state = _state(int(pk))
            assert state['form'] == {'amount': amount} and state['rejected'] == ['custom'] * 3
            ok(_send(client, buyer, pk, 'cancel'))
            final = _detail(client, owner, pk)
            assert final['instance']['status'] == 'terminated' and final['business_status'] == 'cancel'
            continue
        if amount == '6800':
            ok(_send(client, buyer, pk, 'more'))
            assert _detail(client, owner, pk)['instance']['current_node_id'] == 'start'
            ok(_act(client, owner, pk, 'approve', form={'amount': '3200'}))
            assert 'quote' not in _state(int(pk))['form']
            assert image not in json.dumps(_detail(client, owner, pk)['files'])
            ok(_act(client, login('zhaolei'), pk, 'approve'))
        ok(_send(client, buyer, pk, 'ordered', form={'order': 'PO-1'}))
        check = _detail(client, owner, pk)
        assert check['business_status'] == 'ordered' and check['field_perms']['order'] == 'readonly'
        assert _send(client, owner, pk, 'redo', opinion='  ').status_code == 409
        assert _send(client, owner, pk, 'accept', form={'order': 'forged'}).status_code == 409
        ok(_send(client, owner, pk, 'redo', opinion='补正'))
        assert _act(client, buyer, pk, 'custom', action_id='ordered', task_id=d['my_task_id']).status_code == 409
        ok(_send(client, buyer, pk, 'ordered', form={'order': 'PO-2'}))
        ok(_send(client, owner, pk, 'accept'))
        final = _detail(client, owner, pk)
        assert final['instance']['status'] == 'approved' and final['business_status'] == 'archived'
        assert final['form_data']['order'] == 'PO-2' and not final['business_actions']
        assert final['node_state']['finish'] == 'done'
        assert [r['detail']['action_id'] for r in final['records'] if r['action'] == 'custom'][-4:] == [
            'ordered',
            'redo',
            'ordered',
            'accept',
        ]


def _reject_forgery(client: TestClient, buyer: dict, owner: dict, pk: str, task: str) -> None:
    state = _state(int(pk))
    args = {'action_id': 'ordered', 'task_id': task, 'form': {'order': 'PO-0'}}
    assert _act(client, owner, pk, 'custom', **args).status_code == 409
    old = ['approve', 'reject', 'send_back', 'add_sign', 'transfer', 'cc']
    for action in old:
        assert _act(client, buyer, pk, action, form=args['form']).status_code == 409
    forged = [
        {'target': 'next'},
        {'business_status': 'done'},
        {'target_node_id': 'start'},
        {'target_user_ids': []},
        {'sign_mode': 'before'},
        {'selected': {}},
        {'resume': False},
        {'action_id': 'made_up'},
        {'task_id': None},
        {'form': {'amount': 66}},
        {'form': {'private': 'x'}},
        {'validate': False},
    ]
    for bad in forged:
        assert _act(client, buyer, pk, 'custom', **{**args, **bad}).status_code == 409, bad
    assert _send(client, buyer, pk, 'ordered').status_code == 400
    after = _state(int(pk))
    assert len(after.pop('rejected')) == len(old) + len(forged) + 2
    assert state.pop('rejected') == [] and after == state


def test_registration_and_private_reference(client: TestClient, login: Login, uid: Uid, token_headers: dict) -> None:
    owner, buyer = login(OWNER), login(BUYER)
    register = 'PYTEST_REGISTER'
    _publish(
        client,
        token_headers,
        register,
        {
            'fields': [
                {'type': 'time', 'id': 'hour', 'label': '预约', 'required': True},
                {'type': 'phone', 'id': 'tel', 'label': '电话', 'required': True},
            ]
        },
        _model(None),
    )
    assert _submit(client, owner, register, hour='24:00', tel='123').status_code == 400
    ids = [ok(_submit(client, owner, register, hour='09:30', tel='+12025550123'))['instance_id'] for _ in range(2)]
    st = _state(int(ids[0]))
    assert st['status'] == 'approved' and not st['tasks']
    for actor in (buyer, token_headers):
        for params in ({'ids': ','.join(ids)}, {'keyword': register}, {'ids': '²'}):
            assert ok(client.get(f'{BASE}/directory/records', headers=actor, params=params)) == []
    assert {
        x['id'] for x in ok(client.get(f'{BASE}/directory/records', headers=owner, params={'ids': ','.join(ids)}))
    } == set(ids)
    form = {
        'fields': [
            {'id': 'ref', 'label': '来源', 'type': 'relation', 'source': 'my_approved', 'required': True},
            {'id': 'note', 'label': '备注', 'type': 'text'},
            {'id': 'optional', 'label': '可清空', 'type': 'text'},
        ]
    }
    second = _human('second', uid(BUYER), fieldPerms={'note': 'editable', 'ref': 'editable', 'optional': 'editable'})
    first = _human('first', None, second, taskKind='fill', fieldPerms={'ref': 'editable'})
    code = 'PYTEST_REFER'
    _publish(client, token_headers, code, form, _model(first))
    for bad in (ids[0], int(ids[0]), '0', '1', {'id': ids[0]}):
        assert _submit(client, buyer, code, ref=bad).status_code == 400
    pk = ok(_submit(client, owner, code, ref=ids[0], optional='clear'))['instance_id']
    assert _submit(client, owner, code, ref=pk).status_code == 400
    ok(_send(client, owner, pk, 'done', form={'ref': ids[1]}))
    assert _detail(client, owner, pk)['form_data']['ref'] == ids[1]
    for actor in (buyer, token_headers):
        data = _detail(client, actor, pk)
        assert 'ref' not in data['form_data'] and all(v not in json.dumps(data) for v in ids)
    rows = ok(client.get(f'{BASE}/inbox/todo', headers=buyer))['items']
    assert any(row['id'] == pk for row in rows) and all(v not in json.dumps(rows) for v in ids)
    assert _send(client, buyer, pk, 'done', form={'ref': None}).status_code == 409
    assert _state(int(pk))['form'] == {'ref': ids[1], 'optional': 'clear'}
    ok(_send(client, buyer, pk, 'done', form={'note': 'ok', 'optional': None}))
    assert _state(int(pk))['form'] == {'ref': ids[1], 'note': 'ok'}
    assert all(v not in json.dumps(_detail(client, buyer, pk)) for v in ids)


def test_rework_and_versioned_actions(client: TestClient, login: Login, uid: Uid, token_headers: dict) -> None:
    form = {
        'fields': [
            {'id': 'report', 'label': '发现', 'type': 'text', 'required': True},
            {'id': 'fix', 'label': '整改', 'type': 'text'},
        ]
    }
    review = _human(
        'inspect',
        uid('zhoumin'),
        taskKind='confirm',
        businessActions=[
            _button('closed', opinion='none'),
            _button('again', 'return', targetNodeId='repair', opinion='required'),
        ],
    )
    repair = _human('repair', uid(BUYER), review, fieldPerms={'fix': 'editable'}, requiredFields=['fix'])
    model = _model(repair)
    model['root'].update(fieldPerms={'fix': 'readonly'})
    owner, buyer, checker = login(OWNER), login(BUYER), login('zhoumin')
    code = 'PYTEST_REPAIR'
    url = f'{BASE}/definitions'
    payload = {'code': code, 'name': code, 'model': model, 'form': form}
    assert client.post(url, headers=owner, json=payload).status_code == 403
    definition = ok(client.post(url, headers=token_headers, json=payload))['id']
    url += f'/{definition}'
    assert ok(client.get(url, headers=token_headers))['model'] == model
    assert ok(client.post(url + '/publish', headers=token_headers))['published']
    pk = ok(_submit(client, owner, code, report='fault'))['instance_id']
    ok(client.put(url, headers=token_headers, json={'model': _model(None)}))
    assert ok(client.post(url + '/publish', headers=token_headers))['version']['version_no'] == 2
    other = ok(_submit(client, owner, code, report='other'))['instance_id']
    assert _state(int(other))['status'] == 'approved'
    first = _detail(client, buyer, pk)
    assert first['business_actions'] == repair['businessActions']
    args = {'task_id': first['my_task_id'], 'action_id': 'done', 'key': key(), 'form': {'fix': 'v1'}}
    assert not ok(_act(client, buyer, pk, 'custom', **args))['replayed']
    assert ok(_act(client, buyer, pk, 'custom', **args))['replayed']
    assert _act(client, buyer, pk, 'custom', **{**args, 'action_id': 'fake'}).status_code == 409
    assert _act(client, buyer, pk, 'custom', **args, target='next').status_code == 409
    ok(_send(client, checker, pk, 'again', opinion='redo'))
    assert _detail(client, buyer, pk)['business_status'] == 'again'
    assert _act(client, buyer, pk, 'custom', **{**args, 'key': key()}).status_code == 409
    ok(_send(client, buyer, pk, 'done', form={'fix': 'v2'}))
    assert _send(client, checker, pk, 'closed', opinion='bad').status_code == 409
    ok(_send(client, checker, pk, 'closed'))
    final = _detail(client, owner, pk)
    assert final['business_status'] == 'closed' and final['instance']['status'] == 'approved'
    assert final['form_data'] == {'report': 'fault', 'fix': 'v2'}
    assert [t['decision'] for t in final['tasks']] == ['approve', 'send_back', 'approve', 'approve']
    assert len({t['batch'] for t in final['tasks']}) == 4


def test_custom_task_race(client: TestClient, login: Login, uid: Uid, token_headers: dict) -> None:
    from concurrent.futures import ThreadPoolExecutor

    code = 'PYTEST_RACE_BUTTON'
    form = {'fields': [{'id': 'f', 'type': 'text', 'label': '记录'}]}
    button = _human(
        'log', uid(BUYER), fieldPerms={'f': 'editable'}, businessActions=[_button('done'), _button('reject', 'reject')]
    )
    _publish(client, token_headers, code, form, _model(button))
    actor = login(BUYER)
    for same in (True, False):
        pk = _start(client, login, code)
        req = {
            'task_id': _detail(client, actor, pk)['my_task_id'],
            'key': key(),
            'action_id': 'done',
            'form': {'f': 'win'},
        }
        other = req if same else {'task_id': req['task_id'], 'key': key(), 'action_id': 'reject'}
        with ThreadPoolExecutor(max_workers=2) as pool:
            attempts = [pool.submit(_act, client, actor, pk, 'custom', **body) for body in (req, other)]
            responses = [a.result() for a in attempts]
        state = _state(int(pk))
        assert state['ok'].count('custom') == 1
        if same:
            assert sorted(ok(r)['replayed'] for r in responses) == [False, True]
            assert state['rejected'] == []
        else:
            assert sorted(r.status_code for r in responses) == [200, 409]
            assert state['rejected'] == ['custom']
        expected = ('approved', 'win') if responses[0].status_code == 200 else ('rejected', 'x')
        assert (state['status'], state['form']['f']) == expected


@pytest.mark.parametrize(
    'props',
    [
        {'businessActions': []},
        {'mode': 'all'},
        {'timeout': {'hours': 1, 'action': 'approve'}},
        {'aiApprove': {'enabled': True}},
        {'requiredFields': ['missing']},
        {'requiredFields': ['f'], 'fieldPerms': {'f': 'readonly'}},
        {'businessActions': [_button('done', validate=False)]},
        {'businessActions': [_button('done', validate='false')]},
        {'businessActions': [_button('done', script='no')]},
        {'businessActions': [_button('done'), _button('done')]},
        {'businessActions': [_button('done', targetNodeId='future')]},
        {'businessActions': [_button('done'), _button('back', 'return', targetNodeId='now')]},
        {'businessActions': [_button('done'), _button('back', 'return', targetNodeId='future')]},
        {'businessActions': [_button('stop', 'cancel')]},
    ],
)
def test_invalid_buttons_are_located(props: dict) -> None:
    model = _model(_human('now', None, _human('future', None), **props))
    issues = validate_publish({'fields': [{'id': 'f', 'type': 'text', 'label': 'x'}]}, model)
    assert any(i.get('nodeId') == 'now' and i['level'] == 'ERROR' for i in issues), issues


@pytest.mark.parametrize(
    'field',
    [
        {'type': 'number', 'min': 2, 'max': 1},
        {'type': 'amount', 'defaultValue': '1.123'},
        {'type': 'number', 'precision': '1'},
        {'type': 'number', 'min': True},
        {'type': 'text', 'width': True},
        {'type': 'time', 'defaultValue': '8:15'},
        {'type': 'date', 'defaultValue': 20260101},
        {'type': 'daterange', 'defaultValue': ['20260101', '2026-03-02']},
        {'type': 'phone', 'defaultValue': '123'},
        {'type': 'relation', 'source': 'other'},
        {'type': 'relation'},
        {'type': 'text', 'widget': 'image'},
        {'type': 'text', 'visibleWhen': {'all': []}},
        {'type': 'text', 'visibleWhen': {'var': 'f', 'op': 'empty'}},
        {'type': 'select', 'options': [{'value': 'ok', 'label': 'ok'}], 'defaultValue': 'bad'},
    ],
)
def test_invalid_properties_are_located(field: dict) -> None:
    issues = validate_publish({'fields': [{'id': 'f', 'label': 'x', **field}]}, _model(None))
    assert any(i.get('fieldId') == 'f' and i['level'] == 'ERROR' for i in issues), issues


def test_data_operation_and_numeric_guards() -> None:
    node = {'type': 'data', 'name': 'status', 'id': 's', 'businessStatus': 'received'}
    for forbidden in ({'next': 's'}, {'sql': 'x'}, {'url': 'x'}, {'businessStatus': ' '}):
        assert any(i['level'] == 'ERROR' for i in validate_publish({}, _model({**node, **forbidden})))
    assert any(i['level'] == 'ERROR' for i in validate_publish({}, {**_model(node), 'trigger': 'webhook'}))
    schema = {
        'fields': [
            {'id': 'n', 'type': 'number', 'label': 'n', 'precision': 1, 'min': 0, 'max': 10},
            {
                'id': 'm',
                'type': 'amount',
                'label': 'm',
                'visibleWhen': {'var': 'n', 'op': 'gt', 'value': 1},
                'defaultValue': '2.00',
            },
        ]
    }
    for v in (-1, 10.01, 1.25, False, '1', float('inf')):
        with pytest.raises(FormDataError):
            validate_form_data(schema, {'n': v})
    assert validate_form_data(schema, {'n': 0, 'm': 'bogus'}) == {'n': 0}
    assert validate_form_data(schema, {'n': 2}) == {'n': 2}
    assert validate_form_data(schema, {'n': 10, 'm': '0.30'}) == {'n': 10, 'm': '0.30'}


def test_role_loss_revokes_buttons(client: TestClient, login: Login, uid: Uid, token_headers: dict) -> None:
    from sqlalchemy import select

    from backend.app.admin.model import Role
    from backend.app.admin.model.m2m import user_role
    from backend.plugin.workflow.tests.test_review_fixes import _sql
    from backend.tests.utils.data_change import engine

    buyer = login(BUYER)
    with engine().connect() as conn:
        rid = conn.scalar(
            select(Role.id)
            .join(user_role, Role.id == user_role.c.role_id)
            .where(user_role.c.user_id == int(uid(BUYER)), Role.status == 1, Role.deleted == 0)
        )
    assert rid
    node = _human('work', None, assignee={'kind': 'role', 'role_ids': [str(rid)]})
    code = 'PYTEST_ROLE_CHECK'
    _publish(client, token_headers, code, {'fields': [{'id': 'f', 'label': '事由', 'type': 'text'}]}, _model(node))
    # 跨部门的发起人。角色普通审批保留快照，管理员明确改派不再依赖原角色。
    form = {'fields': [{'id': 'f', 'label': '事由', 'type': 'text'}]}
    _publish(client, token_headers, 'PYTEST_SNAPSHOT', form, _model(_approval('plain', node['assignee'])))
    marker = '资格对照'
    ordinary = _start(client, login, 'PYTEST_SNAPSHOT', form={'f': marker})
    assigned = _start(client, login, code, form={'f': marker})
    original = _detail(client, buyer, assigned)['my_task_id']
    ok(_act(client, token_headers, assigned, 'reassign', task_id=original, target_user_ids=[uid('zhoumin')]))
    moved = _detail(client, login('zhoumin'), assigned)['my_task_id']
    ok(_act(client, token_headers, assigned, 'reassign', task_id=moved, target_user_ids=[uid(BUYER)]))
    pk = ok(
        client.post(
            f'{BASE}/instances',
            headers=login(OWNER),
            json={'code': code, 'form': {'f': marker + '加急'}, 'key': key(), 'urgent': True},
        )
    )['instance_id']

    def check(*, eligible: bool) -> int:
        expected = {ordinary, assigned} | ({pk} if eligible else set())
        for sort in ({}, {'sort': 'attention'}):
            ids = set()
            for page in range(1, len(expected) + 1):
                params = {'keyword': marker, 'page': page, 'size': 1, **sort}
                data = ok(client.get(f'{BASE}/inbox/todo', headers=buyer, params=params))
                assert data['total'] == data['total_pages'] == len(expected)
                if sort:
                    assert (data['urgent_total'], data['returned_total']) == (int(eligible), 0)
                (row,) = data['items']
                assert marker in row['summary']
                ids.add(row['id'])
            assert ids == expected
        urgent = ok(client.get(f'{BASE}/inbox/todo', headers=buyer, params={'keyword': marker + '加急'}))
        assert urgent['total'] == int(eligible)
        return ok(client.get(f'{BASE}/inbox/counts', headers=buyer))['todo']

    total = check(eligible=True)
    task = _detail(client, buyer, pk)['my_task_id']
    assert task
    try:
        _sql('UPDATE sys_role SET status=0 WHERE id=:rid', rid=rid)
        assert client.get(f'{BASE}/instances/{pk}', headers=buyer).status_code == 404
        assert _act(client, buyer, pk, 'custom', task_id=task, action_id='done').status_code == 409
        assert _state(int(pk))['status'] == 'running'
        assert check(eligible=False) == total - 1
        assert _detail(client, buyer, assigned)['my_task_id']
        assert _detail(client, buyer, ordinary)['my_task_id']
    finally:
        _sql('UPDATE sys_role SET status=1 WHERE id=:rid', rid=rid)
    assert check(eligible=True) == total
    ok(_send(client, buyer, pk, 'done'))
    assert _state(int(pk))['status'] == 'approved'


def test_directory_and_required_timeout(
    client: TestClient, login: Login, uid: Uid, token_headers: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    from backend.plugin.workflow.service import runtime_service
    from backend.plugin.workflow.tests.test_timeouts import _noop, _run

    monkeypatch.setattr(runtime_service, 'workflow_todo_changed', _noop)
    monkeypatch.setattr(runtime_service, 'notification_new', _noop)
    code = 'PYTEST_DIRECTORY_REQUIRED'
    owner = login(OWNER)
    dept = ok(client.get(f'{BASE}/directory/depts', headers=owner))[0]['id']
    form = {
        'fields': [
            {'id': 'person', 'type': 'user', 'label': '人员'},
            {'id': 'department', 'type': 'dept', 'label': '部门'},
            {'id': 'note', 'type': 'text', 'label': '说明'},
        ]
    }
    first = _approval('verify', {'kind': 'user', 'user_ids': [uid(BUYER)]}, perms={'note': 'editable'})
    first.update(requiredFields=['note'], timeout={'hours': 1, 'action': 'approve'})
    model = _model(first)
    model['root']['fieldPerms'] = {'note': 'hidden'}
    _publish(client, token_headers, code, form, model)
    for bad in ({'person': '0'}, {'department': '0'}, {'person': int(uid(OWNER))}):
        assert _submit(client, owner, code, **bad).status_code == 400
    pk = ok(_submit(client, owner, code, person=uid(OWNER), department=dept))['instance_id']
    assert _run(2)['remind'] >= 1
    assert _state(int(pk))['status'] == 'running'
    ok(_act(client, login(BUYER), pk, 'approve', form={'note': 'ok'}))
    assert 'note' not in _detail(client, owner, pk)['form_data']


def test_preview_and_invalid_picks_never_create_work(
    client: TestClient, login: Login, uid: Uid, token_headers: dict
) -> None:
    from sqlalchemy import func, select

    from backend.plugin.notification.model import Notification, NotificationDelivery
    from backend.plugin.workflow.model import WfActionRecord, WfInstance, WfTask
    from backend.tests.utils.data_change import engine

    def counts() -> list[int | None]:
        with engine().connect() as conn:
            return [
                conn.scalar(select(func.count()).select_from(table))
                for table in (WfInstance, WfTask, WfActionRecord, Notification, NotificationDelivery)
            ]

    code = 'PYTEST_PICK_WORK'
    owner = login(OWNER)
    node = _human('work', None, assignee={'kind': 'select_on_start'}, onEmpty='skip')
    _publish(client, token_headers, code, {'fields': [{'id': 'f', 'type': 'text', 'label': '记录'}]}, _model(node))
    before = counts()
    for user in (uid(OWNER), '0', uid(BUYER)):
        valid = user == uid(BUYER)
        body = {'form': {'f': 'test'}, 'selected': {'work': [user]}}
        steps = ok(client.post(f'{BASE}/startable/{code}/preview', headers=owner, json=body))['steps']
        assert steps[0]['outcome'] == ('ok' if valid else 'pick')
        assert counts() == before
        res = client.post(f'{BASE}/instances', headers=owner, json={**body, 'code': code, 'key': key()})
        if valid:
            pk = ok(res)['instance_id']
            assert _state(int(pk))['status'] == 'running'
            ok(_send(client, login(BUYER), pk, 'done'))
        else:
            assert res.status_code == 400
            assert counts() == before
