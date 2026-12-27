"""#565 授权、条件写、事务回滚和个人偏好隔离。"""

import asyncio
import re

from pathlib import Path

import pytest

from sqlalchemy import delete, insert, select, update
from sqlalchemy.dialects import mssql
from sqlalchemy.schema import CreateTable

from backend.app.admin.model import DashboardDefault, UserPreference
from backend.app.admin.schema.dashboard_default import CARD_GROUPS
from backend.app.admin.service import dashboard_default_service
from backend.app.admin.tests.role_graph import PASSWORD, RoleGraph
from backend.common.exception import errors
from backend.database.db import create_database_async_engine, get_database_url

DRAFT = '/sys/dashboard/draft'
DEFAULT = '/sys/dashboard/default'
PUBLISH = '/sys/dashboard/publish'
PREF = '/sys/users/me/preferences/'


def snapshot(width='half'):
    return {
        'v': 1,
        'quickLinks': ['/workflow/inbox'],
        'cards': [
            {'id': key, 'group': group, 'width': width, 'visible': key != 'todo'} for key, group in CARD_GROUPS.items()
        ],
    }


def test_registry_matches_frontend():
    root = next(p for p in Path(__file__).resolve().parents if (p / 'pnpm-workspace.yaml').exists())
    registry = (root / 'packages/platform/src/pages/dashboard/cards/registry.ts').read_text(encoding='utf-8')
    assert dict(re.findall(r"id: '([^']+)',\s*group: '([^']+)'", registry)) == CARD_GROUPS


def test_sqlserver_singleton_ddl():
    ddl = str(CreateTable(DashboardDefault.__table__).compile(dialect=mssql.dialect()))
    assert 'IDENTITY' not in ddl
    assert ddl.count('NVARCHAR(max)') == 2
    assert 'DATETIMEOFFSET' in ddl


@pytest.fixture
def clean_layout():
    # 用独立引擎保存、恢复共享测试库原先那一行。
    async def swap(rows):
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with engine.begin() as conn:
                old = (await conn.execute(select(DashboardDefault.__table__))).mappings().all()
                await conn.execute(delete(DashboardDefault))
                for row in rows:
                    await conn.execute(insert(DashboardDefault.__table__).values(dict(row)))
                return old
        finally:
            await engine.dispose()

    previous = asyncio.run(swap([]))
    yield
    asyncio.run(swap(previous))


@pytest.fixture
def actors(client):
    graph = RoleGraph()
    asyncio.run(graph.build())

    async def setup(conn):
        await graph.grant(conn, 'operator', ['sys:dashboard:edit'])
        await graph.grant(conn, 'high_menu', ['sys:dashboard:publish'])
        await graph.add_user(conn, 'publisher', ['high_menu'])

    async def clear(conn):
        await conn.execute(delete(UserPreference).where(UserPreference.user_id.in_(graph.user.values())))

    def login(name):
        res = client.post('/auth/login/swagger', params={'username': graph.username(name), 'password': PASSWORD})
        assert res.status_code == 200, res.text
        return {'Authorization': 'Bearer ' + res.json()['access_token']}

    try:
        asyncio.run(graph.run_in_db(setup))
        yield login('operator'), login('publisher'), login('mate'), login('outsider')
    finally:
        asyncio.run(graph.run_in_db(clear))
        asyncio.run(graph.teardown())


@pytest.mark.usefixtures('clean_layout')
def test_permissions_and_personal_reset(client, actors):
    editor, publisher, a, b = actors
    body = {'revision': 0, 'layout': snapshot()}
    assert client.get(DRAFT, headers=a).status_code == 403
    assert client.put(DRAFT, json=body, headers=a).status_code == 403
    assert client.put(DRAFT, json=body, headers=publisher).status_code == 403
    assert client.get(DRAFT, headers=editor).json()['data']['revision'] == 0
    assert client.put(DRAFT, json=body, headers=editor).status_code == 200
    assert client.get(DRAFT, headers=publisher).json()['data']['layout'] == snapshot()
    for actor in [a, editor]:
        assert client.post(PUBLISH, headers=actor, json={'revision': 1}).status_code == 403
    assert client.get(DEFAULT, headers=a).json()['data'] == {'version': 0, 'layout': None}
    legacy = {'v': 1, 'cards': [{'id': 'gone'}, {'id': 'unread', 'visible': False, 'width': 'full'}]}
    for key, value in [('dashboard.layout', legacy), ('theme.density', 'compact')]:
        assert client.put(PREF + key, headers=b, json={'value': value}).status_code == 200
    released = client.post(PUBLISH, headers=publisher, json={'revision': 1}).json()['data']
    assert released['published_time'] and released['published_by'] and released['version'] == 1
    visible = client.get(DEFAULT, headers=a).json()['data']
    assert visible['version'] == 1
    assert visible['layout']['quickLinks'] == []
    assert [card['id'] for card in visible['layout']['cards']] == ['quick-links', 'unread', 'notices']
    assert client.get(DRAFT, headers=editor).json()['data']['layout'] == snapshot()
    assert client.get(PREF + 'dashboard.layout', headers=a).json()['data']['value'] is None
    assert client.delete('/sys/dashboard/personal', headers=a).status_code == 200
    assert client.get(PREF + 'dashboard.layout', headers=b).json()['data']['value'] == legacy
    assert client.delete('/sys/dashboard/personal', headers=b).json()['data']['version'] == 1
    assert client.get(PREF + 'dashboard.layout', headers=b).json()['data']['value'] is None
    assert client.get(PREF + 'theme.density', headers=b).json()['data']['value'] == 'compact'


@pytest.mark.usefixtures('clean_layout')
def test_compare_and_swap_and_rollback(client, token_headers, monkeypatch):
    def save(revision, layout):
        return client.put(DRAFT, headers=token_headers, json={'revision': revision, 'layout': layout})

    def publish(revision):
        return client.post(PUBLISH, headers=token_headers, json={'revision': revision})

    def current():
        return client.get(DEFAULT, headers=token_headers).json()['data']

    assert save(0, snapshot()).status_code == 200
    assert save(0, snapshot('full')).status_code == 409
    assert publish(1).json()['data']['revision'] == 2
    assert publish(1).status_code == 409
    assert save(1, snapshot('third')).status_code == 409
    assert save(2, snapshot('full')).status_code == 200
    assert publish(2).status_code == 409
    v1 = {'version': 1, 'layout': snapshot()}
    assert current() == v1

    for patch in [{'id': 'unknown'}, {'id': 'initiated'}, {'group': 'system'}, {'width': 'wide'}, {'visible': 1}]:
        invalid = snapshot()
        invalid['cards'][0].update(patch)
        assert save(3, invalid).status_code == 422
    assert current() == v1

    async def fail_after_update(db):
        assert await db.scalar(select(DashboardDefault.version)) == 2
        raise errors.RequestError(msg='rollback probe')

    with monkeypatch.context() as scoped:
        scoped.setattr(dashboard_default_service, 'draft', fail_after_update)
        assert publish(3).status_code == 400
    assert current() == v1
    assert publish(3).json()['data']['version'] == 2
    assert current() == {'version': 2, 'layout': snapshot('full')}

    async def corrupt(conn):
        await conn.execute(update(DashboardDefault).values(draft='{"cards":[]}'))

    asyncio.run(RoleGraph().run_in_db(corrupt))
    assert publish(4).status_code == 400
    assert current() == {'version': 2, 'layout': snapshot('full')}
