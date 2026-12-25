"""AI 工具改角色时守的规则，和 `/sys/roles` 接口是同一份（`role_service` 的 `check_*`）。

HTTP 那一侧的用例在 `app/admin/tests/security/test_role_grant_rules.py`，两边用同一张图、断言同一句提示。
每条都跑两遍：预演（请人确认之前）和已确认的执行 —— 预演拦住了不等于执行也拦得住，反过来也一样。
"""

import asyncio

from collections.abc import Iterator
from typing import Any

import pytest

from backend.app.admin.crud.crud_role import role_dao
from backend.app.admin.crud.crud_user import user_dao
from backend.app.admin.model import Role
from backend.app.admin.schema.user import GetUserInfoWithRelationDetail
from backend.app.admin.tests.role_graph import EXTRA_PERM, RoleGraph
from backend.common.i18n import i18n
from backend.plugin.mcp.core.registry import load_builtin_tools
from backend.plugin.mcp.tests.test_ai_write_tools import (  # ruff: ignore[unused-import] —— _patch_audit 是 autouse fixture
    _ctx,
    _dispatch,
    _patch_audit,
    _run,
)


@pytest.fixture(autouse=True)
def _tools() -> None:
    load_builtin_tools()


@pytest.fixture
def graph() -> Iterator[RoleGraph]:
    g = RoleGraph()
    asyncio.run(g.build())
    try:
        yield g
    finally:
        asyncio.run(g.teardown())


async def _snapshot(db: Any, graph: RoleGraph, user: str) -> GetUserInfoWithRelationDetail:
    """和 `get_jwt_user` 建的快照同一个形状"""
    return GetUserInfoWithRelationDetail.model_validate(await user_dao.get_join(db, user_id=graph.user[user]))


async def _state(db: Any, graph: RoleGraph, role: str) -> tuple[Any, ...]:
    row = await db.get(Role, graph.role[role], populate_existing=True)
    menus = {m.id for m in await role_dao.get_menus(db, row.id) or []}
    return row.name, row.status, row.is_filter_scopes, menus


CASES = [
    ('role_rename', 'operator', {'new_name': 'x'}, 'error.role.own_role_forbidden'),
    ('role_rename', 'high_menu', {'new_name': 'x'}, 'error.role.exceeds_own_menus'),
    ('role_rename', 'high_scope', {'new_name': 'x'}, 'error.role.exceeds_own_data_scope'),
    ('role_set_status', 'operator', {'enabled': False}, 'error.role.own_role_forbidden'),
    ('role_set_status', 'unfiltered', {'enabled': False}, 'error.role.exceeds_own_data_scope'),
    ('role_update_menus', 'operator', {'grant_menu_ids': [EXTRA_PERM]}, 'error.role.own_role_forbidden'),
    ('role_update_menus', 'low', {'grant_menu_ids': [EXTRA_PERM]}, 'error.role.exceeds_own_menus'),
    ('role_update_menus', 'high_menu', {'revoke_menu_ids': [EXTRA_PERM]}, 'error.role.exceeds_own_menus'),
]


def _args(graph: RoleGraph, role: str, args: dict[str, Any]) -> dict[str, Any]:
    """用例里写的是权限码，换成这次图里的菜单 ID"""
    out = {k: [str(graph.menu[p]) for p in v] if k.endswith('_menu_ids') else v for k, v in args.items()}
    return {'role_id': str(graph.role[role]), **out}


@pytest.mark.parametrize('pre_approved', [False, True], ids=['preview', 'execute'])
@pytest.mark.parametrize(('tool', 'role', 'args', 'key'), CASES)
def test_tools_refuse_what_the_api_refuses(
    monkeypatch: pytest.MonkeyPatch,
    graph: RoleGraph,
    tool: str,
    role: str,
    args: dict[str, Any],
    key: str,
    *,
    pre_approved: bool,
) -> None:
    async def scenario(db: Any) -> tuple[Any, Any, Any]:
        ctx = _ctx(await _snapshot(db, graph, 'operator'), db)
        before = await _state(db, graph, role)
        outcome = await _dispatch(ctx, tool, pre_approved=pre_approved, **_args(graph, role, args))
        await db.flush()
        return outcome, before, await _state(db, graph, role)

    outcome, before, after = _run(monkeypatch, scenario)
    assert outcome.kind == 'failed' and outcome.confirm_token is None, outcome
    assert i18n.t(key) in outcome.payload, outcome.payload
    assert after == before


@pytest.mark.parametrize('user', ['operator', 'boss'])
def test_tools_allow_what_the_api_allows(monkeypatch: pytest.MonkeyPatch, graph: RoleGraph, user: str) -> None:
    calls = [
        ('role_rename', {'new_name': graph.role_name('renamed')}),
        ('role_set_status', {'enabled': False}),
        ('role_update_menus', {'grant_menu_ids': ['sys:role:list'], 'revoke_menu_ids': ['sys:dept:list']}),
    ]

    async def scenario(db: Any) -> tuple[list[Any], Any]:
        ctx = _ctx(await _snapshot(db, graph, user), db)
        outcomes = []
        for tool, args in calls:
            for pre_approved in (False, True):
                outcomes.append(await _dispatch(ctx, tool, pre_approved=pre_approved, **_args(graph, 'low', args)))
                await db.flush()
        return outcomes, await _state(db, graph, 'low')

    outcomes, (name, status, _, menus) = _run(monkeypatch, scenario)
    assert [o.kind for o in outcomes] == ['confirm_required', 'ok'] * 3, outcomes
    assert (name, status) == (graph.role_name('renamed'), 0)
    assert graph.menu['sys:role:list'] in menus and graph.menu['sys:dept:list'] not in menus


def test_superuser_tools_are_not_limited(monkeypatch: pytest.MonkeyPatch, graph: RoleGraph) -> None:
    async def scenario(db: Any) -> list[Any]:
        ctx = _ctx(await _snapshot(db, graph, 'boss'), db)
        calls = [c for c in CASES if c[2] != {'new_name': 'x'}]
        return [
            await _dispatch(ctx, tool, pre_approved=ok, **_args(graph, role, args))
            for tool, role, args, _ in calls
            for ok in (False, True)
        ]

    outcomes = _run(monkeypatch, scenario)
    assert [o.kind for o in outcomes] == ['confirm_required', 'ok'] * (len(outcomes) // 2), outcomes
