"""分级管理员能对哪些角色做什么：给不出自己没有的权限，也不能改自己。

全部走真实登录 + 真实 HTTP + 权限校验；是否改动过一律读库核对，不看别的接口。
角色 / 用户 / 数据范围的图见 `backend/app/admin/tests/role_graph.py`：

- `operator`：持有角色管理的全部权限码，数据范围是「本部门的用户」
- 角色 `low` 不超过他；`high_menu` 多一个他没有的菜单；`high_scope` 看得到别的部门；`unfiltered` 不过滤数据
- 用户 `mate` / `mate2` 在他的数据范围内，`outsider` 在范围外，`boss` 是同部门的超管
"""

import asyncio
import inspect

from collections.abc import Iterator
from typing import Any

import pytest

from starlette.testclient import TestClient

from backend.app.admin.model import Menu, user_role
from backend.app.admin.service.role_service import role_service
from backend.app.admin.tests.role_graph import EXTRA_PERM, OPERATOR_PERMS, PASSWORD, RoleGraph
from backend.common.i18n import i18n
from backend.core.conf import settings
from backend.database.redis import redis_client

EXCEEDING_ROLES = ['high_menu', 'high_scope', 'unfiltered']
MISSING_USER_ID = 1


@pytest.fixture
def graph(client: TestClient) -> Iterator[RoleGraph]:
    g = RoleGraph()
    asyncio.run(g.build())
    try:
        yield g
    finally:
        asyncio.run(g.teardown())


def _login(client: TestClient, g: RoleGraph, user: str = 'operator') -> dict[str, str]:
    res = client.post('/auth/login/swagger', params={'username': g.username(user), 'password': PASSWORD})
    assert res.status_code == 200, res.text
    return {'Authorization': f'Bearer {res.json()["access_token"]}'}


@pytest.fixture
def operator(client: TestClient, graph: RoleGraph) -> dict[str, str]:
    return _login(client, graph)


def _members(
    client: TestClient, headers: dict[str, str], g: RoleGraph, method: str, role: str, users: list[int]
) -> Any:
    return client.request(method, f'/sys/roles/{g.role[role]}/users', headers=headers, json={'users': users})


def _update(client: TestClient, headers: dict[str, str], g: RoleGraph, role: str, **changes: Any) -> Any:
    name, status, is_filter, _ = asyncio.run(g.role_row(role))
    body = {'name': name, 'status': status, 'is_filter_scopes': is_filter, 'remark': None, **changes}
    return client.put(f'/sys/roles/{g.role[role]}', headers=headers, json=body)


def _put_menus(client: TestClient, headers: dict[str, str], g: RoleGraph, role: str, perms: Any) -> Any:
    menus = [g.menu[p] for p in perms]
    return client.put(f'/sys/roles/{g.role[role]}/menus', headers=headers, json={'menus': menus})


def _put_scopes(client: TestClient, headers: dict[str, str], g: RoleGraph, role: str, scopes: list[str]) -> Any:
    ids = [g.scope[s] for s in scopes]
    return client.put(f'/sys/roles/{g.role[role]}/scopes', headers=headers, json={'scopes': ids})


def _delete(client: TestClient, headers: dict[str, str], ids: list[int]) -> Any:
    return client.request('DELETE', '/sys/roles', headers=headers, json={'pks': ids})


def _assert_ok(res: Any) -> None:
    assert res.status_code == 200 and res.json()['code'] == 200, res.text


def _assert_refused(res: Any, key: str) -> None:
    assert res.status_code == 403, res.text
    assert res.json()['msg'] == i18n.t(key), res.text


# ── 自己的角色关联 ────────────────────────────────────────────────────────────


@pytest.mark.parametrize('role', [*EXCEEDING_ROLES, 'low'])
def test_cannot_add_self_to_a_role(client: TestClient, graph: RoleGraph, operator: dict[str, str], role: str) -> None:
    codes = client.get('/auth/codes', headers=operator).json()['data']
    before = asyncio.run(graph.roles_of('operator'))

    res = _members(client, operator, graph, 'POST', role, [graph.user['operator']])

    _assert_refused(res, 'error.role.self_membership_forbidden')
    assert asyncio.run(graph.roles_of('operator')) == before
    again = _login(client, graph)
    assert sorted(client.get('/auth/codes', headers=again).json()['data']) == sorted(codes)
    assert EXTRA_PERM not in codes


def test_cannot_remove_self_from_a_role(client: TestClient, graph: RoleGraph, operator: dict[str, str]) -> None:
    res = _members(client, operator, graph, 'DELETE', 'operator', [graph.user['operator']])
    _assert_refused(res, 'error.role.self_membership_forbidden')
    assert asyncio.run(graph.roles_of('operator')) == {graph.role['operator']}


# ── 别人的角色关联 ────────────────────────────────────────────────────────────


@pytest.mark.parametrize('role', EXCEEDING_ROLES)
def test_cannot_add_others_to_a_role_beyond_own(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], role: str
) -> None:
    res = _members(client, operator, graph, 'POST', role, [graph.user['mate']])
    key = 'error.role.exceeds_own_menus' if role == 'high_menu' else 'error.role.exceeds_own_data_scope'
    _assert_refused(res, key)
    assert asyncio.run(graph.roles_of('mate')) == {graph.role['low']}


@pytest.mark.parametrize('role', EXCEEDING_ROLES)
def test_cannot_remove_others_from_a_role_beyond_own(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], role: str
) -> None:
    mate, pk = graph.user['mate'], graph.role[role]
    asyncio.run(graph.run_in_db(lambda conn: graph.link(conn, user_role, user_id=mate, role_id=pk)))
    res = _members(client, operator, graph, 'DELETE', role, [mate])
    assert res.status_code == 403, res.text
    assert pk in asyncio.run(graph.roles_of('mate'))


def test_can_manage_members_of_a_role_within_own(
    client: TestClient, graph: RoleGraph, operator: dict[str, str]
) -> None:
    mate2 = graph.user['mate2']
    _assert_ok(_members(client, operator, graph, 'POST', 'low', [mate2]))
    assert asyncio.run(graph.roles_of('mate2')) == {graph.role['low']}
    _assert_ok(_members(client, operator, graph, 'DELETE', 'low', [mate2]))
    assert asyncio.run(graph.roles_of('mate2')) == set()
    # 自己持有的角色也能给别人：给出去的不比自己多
    _assert_ok(_members(client, operator, graph, 'POST', 'operator', [mate2]))
    assert asyncio.run(graph.roles_of('mate2')) == {graph.role['operator']}


@pytest.mark.parametrize('method', ['POST', 'DELETE'])
def test_users_outside_data_scope_look_missing(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], method: str
) -> None:
    # 前置：范围外的人本来在 low 里（移出时有东西可动），再加一个不在的角色给「加入」用
    asyncio.run(graph.run_in_db(lambda conn: graph.add_role(conn, 'low2', ['sys:dept:list'], ['USER_IN'])))
    role = 'low2' if method == 'POST' else 'low'
    before = asyncio.run(graph.roles_of('outsider'))
    outside = _members(client, operator, graph, method, role, [graph.user['outsider']])
    missing = _members(client, operator, graph, method, role, [MISSING_USER_ID])
    assert outside.status_code == missing.status_code == 404, (outside.text, missing.text)
    assert outside.json()['msg'] == missing.json()['msg'] == i18n.t('error.user.not_found')
    assert asyncio.run(graph.roles_of('outsider')) == before == {graph.role['low']}


@pytest.mark.parametrize('method', ['POST', 'DELETE'])
def test_cannot_change_roles_of_a_superuser(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], method: str
) -> None:
    asyncio.run(graph.run_in_db(lambda conn: graph.add_role(conn, 'low2', ['sys:dept:list'], ['USER_IN'])))
    role = 'low2' if method == 'POST' else 'low'
    res = _members(client, operator, graph, method, role, [graph.user['boss']])
    _assert_refused(res, 'error.role.superuser_membership_forbidden')
    assert asyncio.run(graph.roles_of('boss')) == {graph.role['low']}


# ── 角色菜单 ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ('role', 'perms', 'key'),
    [
        ('low', ['sys:dept:list', EXTRA_PERM], 'error.role.exceeds_own_menus'),
        ('operator', ['sys:dept:list'], 'error.role.own_role_forbidden'),
        ('operator', [*OPERATOR_PERMS, EXTRA_PERM], 'error.role.own_role_forbidden'),
        # 改之前就超过自己的角色：收成自己有的也不行
        ('high_menu', ['sys:dept:list'], 'error.role.exceeds_own_menus'),
        ('unfiltered', ['sys:dept:list'], 'error.role.exceeds_own_data_scope'),
    ],
)
def test_menu_grants_stay_within_own(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], role: str, perms: list[str], key: str
) -> None:
    before = asyncio.run(graph.menus_of(role))
    _assert_refused(_put_menus(client, operator, graph, role, perms), key)
    assert asyncio.run(graph.menus_of(role)) == before


def test_can_grant_and_clear_own_menus(client: TestClient, graph: RoleGraph, operator: dict[str, str]) -> None:
    _assert_ok(_put_menus(client, operator, graph, 'low', ['sys:dept:list', 'sys:role:list']))
    assert asyncio.run(graph.menus_of('low')) == {graph.menu['sys:dept:list'], graph.menu['sys:role:list']}
    _assert_ok(_put_menus(client, operator, graph, 'low', []))
    assert asyncio.run(graph.menus_of('low')) == set()


# ── 数据范围与角色本身 ────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ('role', 'scopes', 'key'),
    [
        ('low', ['USER_OUT'], 'error.role.exceeds_own_data_scope'),
        ('low', ['USER_IN', 'USER_OUT'], 'error.role.exceeds_own_data_scope'),
        ('operator', [], 'error.role.own_role_forbidden'),
        ('high_scope', ['USER_IN'], 'error.role.exceeds_own_data_scope'),
    ],
)
def test_data_scope_grants_stay_within_own(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], role: str, scopes: list[str], key: str
) -> None:
    before = asyncio.run(graph.scopes_of(role))
    _assert_refused(_put_scopes(client, operator, graph, role, scopes), key)
    assert asyncio.run(graph.scopes_of(role)) == before


def test_can_grant_and_clear_own_data_scopes(client: TestClient, graph: RoleGraph, operator: dict[str, str]) -> None:
    _assert_ok(_put_scopes(client, operator, graph, 'low', []))
    assert asyncio.run(graph.scopes_of('low')) == set()
    _assert_ok(_put_scopes(client, operator, graph, 'low', ['USER_IN']))
    assert asyncio.run(graph.scopes_of('low')) == {graph.scope['USER_IN']}


@pytest.mark.parametrize(
    ('role', 'changes', 'key'),
    [
        ('low', {'is_filter_scopes': False}, 'error.role.exceeds_own_data_scope'),
        ('operator', {'is_filter_scopes': False}, 'error.role.own_role_forbidden'),
        ('operator', {'remark': 'x'}, 'error.role.own_role_forbidden'),
        ('operator', {'status': 0}, 'error.role.own_role_forbidden'),
        ('high_menu', {'status': 0}, 'error.role.exceeds_own_menus'),
        ('high_scope', {'remark': 'x'}, 'error.role.exceeds_own_data_scope'),
        ('unfiltered', {'is_filter_scopes': True}, 'error.role.exceeds_own_data_scope'),
    ],
)
def test_role_edits_stay_within_own(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], role: str, changes: dict[str, Any], key: str
) -> None:
    before = asyncio.run(graph.role_row(role))
    _assert_refused(_update(client, operator, graph, role, **changes), key)
    assert asyncio.run(graph.role_row(role)) == before


def test_can_edit_and_delete_a_role_within_own(client: TestClient, graph: RoleGraph, operator: dict[str, str]) -> None:
    _assert_ok(_update(client, operator, graph, 'low', status=0))
    assert asyncio.run(graph.role_row('low'))[1] == 0
    _assert_ok(_update(client, operator, graph, 'low', status=1))
    _assert_ok(_delete(client, operator, [graph.role['low']]))
    assert asyncio.run(graph.role_row('low'))[3] is True


@pytest.mark.parametrize('role', ['operator', *EXCEEDING_ROLES])
def test_cannot_delete_own_role_or_one_beyond_own(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], role: str
) -> None:
    res = _delete(client, operator, [graph.role[role]])
    assert res.status_code == 403, res.text
    assert asyncio.run(graph.role_row(role))[3] is False


def test_new_role_cannot_skip_data_filtering(client: TestClient, graph: RoleGraph, operator: dict[str, str]) -> None:
    body = {'name': graph.role_name('new'), 'code': f'RG{graph.run}_NEW', 'status': 1}
    res = client.post('/sys/roles', headers=operator, json={**body, 'is_filter_scopes': False})
    _assert_refused(res, 'error.role.exceeds_own_data_scope')
    # 被拒的那次没有落库：同一个编码还建得出来
    _assert_ok(client.post('/sys/roles', headers=operator, json=body))


# ── 整批 ─────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize('bad', ['operator', 'outsider', 'boss'])
def test_one_bad_user_fails_the_whole_batch(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], bad: str
) -> None:
    good, other = graph.user['mate2'], graph.user[bad]
    res = _members(client, operator, graph, 'POST', 'operator', [good, other])
    assert res.status_code in {403, 404}, res.text
    assert asyncio.run(graph.roles_of('mate2')) == set()

    asyncio.run(graph.run_in_db(lambda conn: graph.link(conn, user_role, user_id=good, role_id=graph.role['low'])))
    res = _members(client, operator, graph, 'DELETE', 'low', [good, other])
    assert res.status_code in {403, 404}, res.text
    assert asyncio.run(graph.roles_of('mate2')) == {graph.role['low']}


@pytest.mark.parametrize('bad', ['operator', 'high_menu', 'missing'])
def test_one_bad_role_fails_the_whole_delete(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], bad: str
) -> None:
    res = _delete(client, operator, [graph.role['low'], graph.role.get(bad, 1)])
    assert res.status_code in {403, 404}, res.text
    assert asyncio.run(graph.role_row('low'))[3] is False


def test_a_refused_change_leaves_user_caches_alone(
    client: TestClient, graph: RoleGraph, operator: dict[str, str]
) -> None:
    _assert_ok(client.get('/sys/users/me', headers=_login(client, graph, 'mate')))
    key = f'{settings.JWT_USER_REDIS_PREFIX}:{graph.user["mate"]}'
    assert client.portal.call(redis_client.exists, key) == 1

    mate, outsider = graph.user['mate'], graph.user['outsider']
    assert _members(client, operator, graph, 'POST', 'operator', [mate, outsider]).status_code == 404
    assert _members(client, operator, graph, 'DELETE', 'low', [mate, outsider]).status_code == 404
    assert _put_menus(client, operator, graph, 'low', [EXTRA_PERM]).status_code == 403
    assert _put_scopes(client, operator, graph, 'low', ['USER_OUT']).status_code == 403
    assert _update(client, operator, graph, 'low', is_filter_scopes=False).status_code == 403
    assert _delete(client, operator, [graph.role['low'], graph.role['high_menu']]).status_code == 403
    assert client.portal.call(redis_client.exists, key) == 1


# ── 什么才算「自己有的」 ──────────────────────────────────────────────────────


def _give_operator_a_role(graph: RoleGraph, perms: list[str], scopes: list[str], **kwargs: Any) -> None:
    async def _do(conn: Any) -> None:
        pk = await graph.add_role(conn, 'second', perms, scopes, **kwargs)
        await graph.link(conn, user_role, user_id=graph.user['operator'], role_id=pk)

    asyncio.run(graph.run_in_db(_do))


def test_a_disabled_role_gives_the_operator_nothing(client: TestClient, graph: RoleGraph) -> None:
    _give_operator_a_role(graph, [EXTRA_PERM], ['USER_OUT'], is_filter=False, status=0)
    headers = _login(client, graph)
    _assert_refused(_put_menus(client, headers, graph, 'low', [EXTRA_PERM]), 'error.role.exceeds_own_menus')
    _assert_refused(_put_scopes(client, headers, graph, 'low', ['USER_OUT']), 'error.role.exceeds_own_data_scope')
    # 自己持有的停用角色也不能自己启用
    _assert_refused(_update(client, headers, graph, 'second', status=1), 'error.role.own_role_forbidden')


def test_a_disabled_menu_cannot_be_granted(client: TestClient, graph: RoleGraph) -> None:
    """停用的菜单不算自己有的，不能再给出去；角色里原来就有的不碍事（操作人自己也挂着它，以后重新启用也不比他多）"""
    _give_operator_a_role(graph, [EXTRA_PERM], [])
    pk = graph.menu[EXTRA_PERM]
    try:
        asyncio.run(graph.set_status(Menu, pk, 0))
        headers = _login(client, graph)
        _assert_refused(
            _put_menus(client, headers, graph, 'low', ['sys:dept:list', EXTRA_PERM]), 'error.role.exceeds_own_menus'
        )
        _assert_ok(_put_menus(client, headers, graph, 'high_menu', ['sys:role:list', EXTRA_PERM]))
        assert asyncio.run(graph.menus_of('high_menu')) == {graph.menu['sys:role:list'], pk}
    finally:
        asyncio.run(graph.set_status(Menu, pk, 1))


def test_an_unfiltered_operator_can_hand_out_any_data_scope(client: TestClient, graph: RoleGraph) -> None:
    _give_operator_a_role(graph, ['sys:dept:list'], [], is_filter=False)
    headers = _login(client, graph)
    _assert_ok(_put_scopes(client, headers, graph, 'low', ['USER_OUT']))
    _assert_ok(_update(client, headers, graph, 'low', is_filter_scopes=False))
    _assert_ok(_members(client, headers, graph, 'POST', 'unfiltered', [graph.user['outsider']]))
    # 菜单照样只能给自己有的
    _assert_refused(_put_menus(client, headers, graph, 'low', [EXTRA_PERM]), 'error.role.exceeds_own_menus')


# ── 操作人必传 ────────────────────────────────────────────────────────────────


def test_every_role_write_requires_an_operator() -> None:
    """漏传操作人要当场报错，不能当成「没有限制」"""
    names = [n for n in dir(role_service) if n.startswith(('check_', 'create', 'update', 'delete', 'add_', 'remove_'))]
    assert len(names) >= 13, names
    for name in names:
        param = inspect.signature(getattr(role_service, name)).parameters['operator']
        assert param.default is inspect.Parameter.empty, name


# ── 超管不受限制 ──────────────────────────────────────────────────────────────


def test_superuser_is_not_limited(client: TestClient, graph: RoleGraph) -> None:
    """`boss` 自己也挂着 `low`：改自己持有的角色、给自己加角色都照旧"""
    root = _login(client, graph, 'boss')
    for role in EXCEEDING_ROLES:
        _assert_ok(_members(client, root, graph, 'POST', role, [graph.user['boss'], graph.user['outsider']]))
        assert graph.role[role] in asyncio.run(graph.roles_of('boss')) & asyncio.run(graph.roles_of('outsider'))
        _assert_ok(_members(client, root, graph, 'DELETE', role, [graph.user['boss'], graph.user['outsider']]))
    assert asyncio.run(graph.roles_of('boss')) == {graph.role['low']}
    # 移出时名单里有不存在的人：一直是照常成功
    _assert_ok(_members(client, root, graph, 'DELETE', 'low', [MISSING_USER_ID]))

    _assert_ok(_put_menus(client, root, graph, 'low', [*OPERATOR_PERMS, EXTRA_PERM]))
    assert graph.menu[EXTRA_PERM] in asyncio.run(graph.menus_of('low'))
    _assert_ok(_put_scopes(client, root, graph, 'low', ['USER_OUT']))
    assert asyncio.run(graph.scopes_of('low')) == {graph.scope['USER_OUT']}
    _assert_ok(_update(client, root, graph, 'low', is_filter_scopes=False))
    assert asyncio.run(graph.role_row('low'))[2] is False
    _assert_ok(_update(client, root, graph, 'high_menu', status=0))
    assert asyncio.run(graph.role_row('high_menu'))[1] == 0
    body = {'name': graph.role_name('new'), 'code': f'RG{graph.run}_NEW', 'status': 1, 'is_filter_scopes': False}
    _assert_ok(client.post('/sys/roles', headers=root, json=body))
    _assert_ok(_delete(client, root, [graph.role[r] for r in ('low', 'operator', *EXCEEDING_ROLES)]))
    assert asyncio.run(graph.role_row('unfiltered'))[3] is True
