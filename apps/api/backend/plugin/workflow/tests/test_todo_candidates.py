"""同一批业务待办逐单判断发起人，但不逐人重复读取同一范围的角色成员。"""

import asyncio

from collections.abc import Callable
from typing import Any

from sqlalchemy import Engine, event, select
from starlette.testclient import TestClient

from backend.app.admin.model import Role
from backend.app.admin.model.m2m import user_role
from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url
from backend.plugin.workflow.engine import assignee
from backend.plugin.workflow.tests.conftest import ok
from backend.plugin.workflow.tests.test_ops import FORM, Login, Uid, _act, _start
from backend.plugin.workflow.tests.test_review_fixes import _model, _publish, _sql
from backend.plugin.workflow.tests.test_studio import BUYER, _human
from backend.tests.utils.data_change import engine


def test_role_candidates_across_initiators(
    client: TestClient, token_headers: dict, login: Login, uid: Uid, record_property: Callable[[str, str], None]
) -> None:
    buyer = login(BUYER)
    with engine().connect() as conn:
        rid = conn.scalar(
            select(Role.id)
            .join(user_role, Role.id == user_role.c.role_id)
            .where(user_role.c.user_id == int(uid(BUYER)), Role.status == 1, Role.deleted == 0)
        )
    assert rid
    code = 'PYTEST_TODO_ROLE'
    node = _human('work', None, assignee={'kind': 'role', 'role_ids': [str(rid)]})
    _publish(client, token_headers, code, FORM, _model(node))
    people = ['sunqiang', 'zhoumin', 'zhaolei', 'chenjing', 'liuyang', 'lina', 'zhangwei', 'admin']

    def read(endpoint: str) -> dict:
        return ok(client.get('/sys/workflow/inbox/' + endpoint, headers=buyer))

    def measure(endpoint: str) -> tuple[dict, int]:
        read(endpoint)
        statements = 0

        def count(*_args: Any) -> None:
            nonlocal statements
            statements += 1

        event.listen(Engine, 'before_cursor_execute', count)
        try:
            data = read(endpoint)
        finally:
            event.remove(Engine, 'before_cursor_execute', count)
        return data, statements

    costs = {}
    listing = 'todo?page=1&size=1&keyword=分组'
    for n in (1, 2, 4, 8):
        ids = [_start(client, login, code, people[i % n], {'f': '分组'}) for i in range(8)]
        page, list_cost = measure(listing)
        counts, count_cost = measure('counts')
        assert page['total'] == page['total_pages'] == counts['todo'] == 8
        assert len(page['items']) == 1 and page['items'][0]['id'] in ids
        costs[n] = (list_cost, count_cost)
        if n == 8:
            try:
                _sql('UPDATE sys_role SET status=0 WHERE id=:rid', rid=rid)
                assert read(listing)['total'] == read('counts')['todo'] == 0
            finally:
                _sql('UPDATE sys_role SET status=1 WHERE id=:rid', rid=rid)
            assert read(listing)['total'] == read('counts')['todo'] == 8
        for pk in ids:
            ok(_act(client, token_headers, pk, 'terminate', opinion='清理本组待办'))
    record_property('hot_queries', str(costs))
    assert len(set(costs.values())) == 1, costs


def test_role_candidates_keep_scope_and_exclude_each_initiator(uid: Uid) -> None:
    buyer, other, admin = (int(uid(name)) for name in (BUYER, 'sunqiang', 'admin'))

    async def run() -> None:
        db_engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with create_database_async_session(db_engine)() as db:
                role = await db.scalar(select(user_role.c.role_id).where(user_role.c.user_id == buyer))
                dept = await assignee.user_dept(db, buyer)
                elsewhere = await assignee.user_dept(db, other)
                assert role and dept and elsewhere and dept != elsewhere
                candidates = assignee.RoleCandidates()

                async def members(actor: int, department: int | None, scope: str) -> set[int]:
                    rows = await assignee.resolve(
                        db,
                        {'kind': 'role', 'role_ids': [str(role)], 'scope': scope},
                        initiator_id=actor,
                        initiator_dept_id=department,
                        form_data={},
                        selected={},
                        node_id='work',
                        candidates=candidates,
                    )
                    return {user for user, _ in rows}

                assert buyer not in await members(buyer, dept, 'none')
                assert buyer in await members(other, elsewhere, 'none')
                assert buyer in await members(other, dept, 'initiator_dept')
                assert buyer not in await members(buyer, dept, 'initiator_dept')
                assert buyer not in await members(other, elsewhere, 'initiator_dept')
                assert buyer in await members(other, dept, 'initiator_dept_tree')
                assert not await members(other, None, 'initiator_dept_tree')
                assert admin not in dict(await assignee.superusers(db, initiator_id=admin, candidates=candidates))
                assert admin in dict(await assignee.superusers(db, initiator_id=other, candidates=candidates))
        finally:
            await db_engine.dispose()

    asyncio.run(run())
