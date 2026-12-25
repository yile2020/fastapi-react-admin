"""AI 工具改菜单时守的规则，和 `/sys/menus` 接口是同一份（`menu_service` 的 `check_*`）：
决定权限码的字段（`perms` / `status` / `parent_id`）只有超管能改。

HTTP 那一侧在 `app/admin/tests/security/test_permission_definition_rules.py`。每条都跑预演和已确认的执行两遍。
数据规则、数据范围没有对应的 AI 工具。
"""

import asyncio

from collections.abc import Iterator
from typing import Any

import pytest

from sqlalchemy import select

from backend.app.admin.crud.crud_user import user_dao
from backend.app.admin.model import Menu
from backend.app.admin.schema.user import GetUserInfoWithRelationDetail
from backend.app.admin.tests.role_graph import EXTRA_PERM, RoleGraph
from backend.common.enums import MenuType
from backend.common.i18n import i18n
from backend.plugin.mcp.core.registry import load_builtin_tools
from backend.plugin.mcp.tests.test_ai_write_tools import (  # ruff: ignore[unused-import] —— _patch_audit 是 autouse fixture
    _ctx,
    _dispatch,
    _patch_audit,
    _run,
)

MENU_KEY = 'error.menu.permission_fields_superuser_only'


@pytest.fixture(autouse=True)
def _tools() -> None:
    load_builtin_tools()


@pytest.fixture
def graph() -> Iterator[RoleGraph]:
    g = RoleGraph()

    async def extend(conn: Any) -> None:
        await g.grant(conn, 'operator', ('sys:menu:add', 'sys:menu:edit'))
        await g.add_menu(conn, 'on', type=MenuType.directory, role='operator')
        await g.add_menu(conn, 'btnOff', type=MenuType.button, parent='on', perms=EXTRA_PERM, status=0, role='operator')

    asyncio.run(g.build())
    try:
        asyncio.run(g.run_in_db(extend))
        yield g
    finally:
        asyncio.run(g.teardown())


def _calls(g: RoleGraph) -> dict[str, tuple[str, dict[str, Any]]]:
    new = {'title': g.role_name('new'), 'name': f'RG{g.run}New', 'parent_id': str(g.own_menu['on'])}
    return {
        'create-button': ('menu_create', {**new, 'type': 'button', 'perms': EXTRA_PERM}),
        'create-page': ('menu_create', {**new, 'type': 'menu', 'path': '/rg/new', 'perms': EXTRA_PERM}),
        'enable': ('menu_set_status', {'menu_id': str(g.own_menu['btnOff']), 'enabled': True}),
        'disable': ('menu_set_status', {'menu_id': str(g.own_menu['on']), 'enabled': False}),
        'create-plain': ('menu_create', {**new, 'type': 'directory', 'path': '/rg/new'}),
    }


async def _menus(db: Any, g: RoleGraph) -> set[tuple[Any, ...]]:
    stmt = select(Menu.title, Menu.perms, Menu.status, Menu.parent_id).where(Menu.title.like(f'RG{g.run}%'))
    return {tuple(row) for row in (await db.execute(stmt)).all()}


def _call(monkeypatch: pytest.MonkeyPatch, g: RoleGraph, user: str, call: str, *, pre_approved: bool) -> Any:
    async def scenario(db: Any) -> Any:
        snapshot = GetUserInfoWithRelationDetail.model_validate(await user_dao.get_join(db, user_id=g.user[user]))
        before = await _menus(db, g)
        tool, args = _calls(g)[call]
        outcome = await _dispatch(_ctx(snapshot, db), tool, pre_approved=pre_approved, **args)
        await db.flush()
        return outcome, before, await _menus(db, g)

    return _run(monkeypatch, scenario)


@pytest.mark.parametrize('pre_approved', [False, True], ids=['preview', 'execute'])
@pytest.mark.parametrize('call', ['create-button', 'create-page', 'enable', 'disable'])
def test_tools_leave_permission_fields_to_a_superuser(
    monkeypatch: pytest.MonkeyPatch, graph: RoleGraph, call: str, *, pre_approved: bool
) -> None:
    outcome, before, after = _call(monkeypatch, graph, 'operator', call, pre_approved=pre_approved)
    assert outcome.kind == 'failed' and outcome.confirm_token is None, outcome
    assert i18n.t(MENU_KEY) in outcome.payload, outcome.payload
    assert after == before


@pytest.mark.parametrize('pre_approved', [False, True], ids=['preview', 'execute'])
@pytest.mark.parametrize(
    ('user', 'call'),
    [
        ('operator', 'create-plain'),
        *[('boss', call) for call in ('create-button', 'create-page', 'enable', 'disable', 'create-plain')],
    ],
)
def test_tools_allow_the_rest(
    monkeypatch: pytest.MonkeyPatch, graph: RoleGraph, user: str, call: str, *, pre_approved: bool
) -> None:
    outcome, before, after = _call(monkeypatch, graph, user, call, pre_approved=pre_approved)
    assert outcome.kind == ('ok' if pre_approved else 'confirm_required'), outcome
    assert (after != before) is pre_approved
