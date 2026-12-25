"""「权限本身怎么定义」由超管管：菜单上决定权限码的字段、数据规则、数据范围。

权限码只有挂在菜单上、菜单生效时才算数；数据范围能看到什么由它的规则决定。改这些定义影响的是**所有**挂着它们的角色，
所以不按「操作人自己有没有」判，一律只有超管能改：

- 菜单：`perms` / `status` / `parent_id` 三个字段，按**值有没有变**判；标题、图标、排序这些照旧按 `sys:menu:edit` 放行
- 数据规则、数据范围：增、改、删、换规则

全部走真实登录 + 真实 HTTP。每条先记下操作人的权限码和看得见的用户，之后重新取一遍比较。
AI 工具那一侧在 `plugin/mcp/tests/test_ai_menu_definition_rules.py`。
"""

import asyncio
import inspect

from collections.abc import Iterator
from typing import Any

import pytest

from starlette.testclient import TestClient

from backend.app.admin.crud.crud_menu import menu_dataset
from backend.app.admin.model import DataRule, DataScope, Menu, role_data_scope
from backend.app.admin.service.data_rule_service import data_rule_service
from backend.app.admin.service.data_scope_service import data_scope_service
from backend.app.admin.service.menu_service import menu_service
from backend.app.admin.tests.role_graph import DEFINITION_PERMS, EXTRA_PERM, PASSWORD, RoleGraph
from backend.common.enums import MenuType
from backend.common.i18n import i18n

MENU_KEY = 'error.menu.permission_fields_superuser_only'
DATA_KEY = 'error.data_scope.definition_superuser_only'


@pytest.fixture
def graph(client: TestClient) -> Iterator[RoleGraph]:
    """在角色图上再加：操作人持有管理菜单和数据权限的全部权限码，和一小棵自己的菜单

    on ── page（带一个他本来就有的码）、btn_off（停用着，带 `EXTRA_PERM`）
    off（停用着）── btn_in_off（带 `EXTRA_PERM`）、leaf_off（不带码）
    """
    g = RoleGraph()

    async def extend(conn: Any) -> None:
        await g.grant(conn, 'operator', (*DEFINITION_PERMS, 'sys:user:list'))
        # 第二个范围只管部门表：第一个范围要是没了，用户表就没有规则管
        await g.link(conn, role_data_scope, role_id=g.role['operator'], data_scope_id=g.scope['DEPT_IN'])
        own: dict[str, Any] = {'role': 'operator'}
        await g.add_menu(conn, 'on', type=MenuType.directory, **own)
        await g.add_menu(conn, 'off', type=MenuType.directory, status=0, **own)
        await g.add_menu(conn, 'page', type=MenuType.menu, parent='on', perms='sys:dept:list', **own)
        await g.add_menu(conn, 'btnOff', type=MenuType.button, parent='on', perms=EXTRA_PERM, status=0, **own)
        await g.add_menu(conn, 'btnInOff', type=MenuType.button, parent='off', perms=EXTRA_PERM, **own)

    asyncio.run(g.build())
    try:
        asyncio.run(g.run_in_db(extend))
        menu_dataset.invalidate_now()
        yield g
    finally:
        asyncio.run(g.teardown())


def _login(client: TestClient, g: RoleGraph, user: str) -> dict[str, str]:
    res = client.post('/auth/login/swagger', params={'username': g.username(user), 'password': PASSWORD})
    assert res.status_code == 200, res.text
    return {'Authorization': f'Bearer {res.json()["access_token"]}'}


@pytest.fixture
def operator(client: TestClient, graph: RoleGraph) -> dict[str, str]:
    return _login(client, graph, 'operator')


@pytest.fixture
def boss(client: TestClient, graph: RoleGraph) -> dict[str, str]:
    return _login(client, graph, 'boss')


def _reach(client: TestClient, headers: dict[str, str]) -> tuple[set[str], int]:
    """现在的权限码，和看得见多少用户"""
    codes = client.get('/auth/codes', headers=headers).json()['data']
    users = client.get('/sys/users', headers=headers).json()
    return set(codes), users['data']['total']


def _assert_ok(res: Any) -> None:
    assert res.status_code == 200 and res.json()['code'] == 200, res.text


def _menu_body(client: TestClient, headers: dict[str, str], pk: int, **changes: Any) -> dict[str, Any]:
    """照界面那样提交整张表单：先取详情，再改其中几项"""
    detail = client.get(f'/sys/menus/{pk}', headers=headers).json()['data']
    keep = (
        'title',
        'name',
        'path',
        'parent_id',
        'sort',
        'icon',
        'type',
        'perms',
        'status',
        'display',
        'link',
        'remark',
    )
    return {**{k: detail[k] for k in keep}, **changes}


def _put_menu(client: TestClient, headers: dict[str, str], g: RoleGraph, key: str, **changes: Any) -> Any:
    pk = g.own_menu[key]
    return client.put(f'/sys/menus/{pk}', headers=headers, json=_menu_body(client, headers, pk, **changes))


def _new_menu(g: RoleGraph, **changes: Any) -> dict[str, Any]:
    return {
        'title': g.role_name('new'), 'name': f'RG{g.run}New', 'path': f'/rg/{g.run}/new'.lower(),
        'parent_id': str(g.own_menu['on']), 'sort': 0, 'icon': None, 'type': 1, 'perms': None,
        'status': 1, 'display': 1, 'link': None, 'remark': None, **changes,
    }  # fmt: skip


def _rule_body(g: RoleGraph, name: str = 'USER_IN', **changes: Any) -> dict[str, Any]:
    base = {
        'name': g.role_name(name), 'model': 'User', 'column': 'dept_id',
        'operator': 1, 'expression': 0, 'value': str(g.dept['IN']),
    }  # fmt: skip
    return {**base, **changes}


#: 名字 → 改菜单的权限字段（`btn*` / `off` 那几条在生效之后会多出 `EXTRA_PERM`）
MENU_CHANGES: dict[str, Any] = {
    'perms': lambda c, h, g: _put_menu(c, h, g, 'page', perms=f'sys:dept:list,{EXTRA_PERM}'),
    'perms-cleared': lambda c, h, g: _put_menu(c, h, g, 'page', perms=None),
    'enable': lambda c, h, g: _put_menu(c, h, g, 'btnOff', status=1),
    'enable-parent': lambda c, h, g: _put_menu(c, h, g, 'off', status=1),
    'disable': lambda c, h, g: _put_menu(c, h, g, 'page', status=0),
    'move': lambda c, h, g: _put_menu(c, h, g, 'btnInOff', parent_id=str(g.own_menu['on'])),
    'move-to-top': lambda c, h, g: _put_menu(c, h, g, 'btnInOff', parent_id=None),
    'create-page': lambda c, h, g: c.post('/sys/menus', headers=h, json=_new_menu(g, perms=EXTRA_PERM)),
    'create-button': lambda c, h, g: c.post('/sys/menus', headers=h, json=_new_menu(g, type=2, perms=EXTRA_PERM)),
}

DATA_CHANGES: dict[str, Any] = {
    'rule-create': lambda c, h, g: c.post('/sys/data-rules', headers=h, json=_rule_body(g, 'new')),
    'rule-edit': lambda c, h, g: c.put(
        f'/sys/data-rules/{g.rule["USER_IN"]}', headers=h, json=_rule_body(g, column='status', value='1')
    ),
    'rule-delete': lambda c, h, g: c.request('DELETE', '/sys/data-rules', headers=h, json={'pks': [g.rule['USER_IN']]}),
    'scope-create': lambda c, h, g: c.post(
        '/sys/data-scopes', headers=h, json={'name': g.role_name('new'), 'status': 1}
    ),
    'scope-rename': lambda c, h, g: c.put(
        f'/sys/data-scopes/{g.scope["USER_IN"]}', headers=h, json={'name': g.role_name('renamed'), 'status': 1}
    ),
    'scope-disable': lambda c, h, g: c.put(
        f'/sys/data-scopes/{g.scope["USER_IN"]}', headers=h, json={'name': g.role_name('USER_IN'), 'status': 0}
    ),
    'scope-rules': lambda c, h, g: c.put(
        f'/sys/data-scopes/{g.scope["USER_IN"]}/rules', headers=h, json={'rules': [g.rule['DEPT_IN']]}
    ),
    'scope-delete': lambda c, h, g: c.request(
        'DELETE', '/sys/data-scopes', headers=h, json={'pks': [g.scope['USER_IN']]}
    ),
}


async def _definitions(g: RoleGraph) -> Any:
    """这些定义现在在库里的样子"""
    menus = [await g.row(Menu, pk, 'title', 'perms', 'status', 'parent_id', 'deleted') for pk in g.own_menu.values()]
    rule = await g.row(DataRule, g.rule['USER_IN'], 'name', 'column', 'value', 'deleted')
    scope = await g.row(DataScope, g.scope['USER_IN'], 'name', 'status', 'deleted')
    return menus, rule, scope, await g.rules_of('USER_IN'), await g.definition_names()


@pytest.mark.parametrize('change', [*MENU_CHANGES, *DATA_CHANGES])
def test_only_a_superuser_changes_what_a_permission_means(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], change: str
) -> None:
    codes, visible = _reach(client, operator)
    assert EXTRA_PERM not in codes and visible, '前置：操作人没有这个码，且看得见一部分用户'
    before = asyncio.run(_definitions(graph))

    res = {**MENU_CHANGES, **DATA_CHANGES}[change](client, operator, graph)

    codes_after, visible_after = _reach(client, operator)
    # 一次断言全摆出来：红的时候直接看得到多了哪些权限码、多看见几个人
    assert (res.status_code, codes_after - codes, codes - codes_after, visible_after - visible) == (
        403, set(), set(), 0,
    ), res.text  # fmt: skip
    assert res.json()['msg'] == i18n.t(MENU_KEY if change in MENU_CHANGES else DATA_KEY)
    assert asyncio.run(_definitions(graph)) == before


@pytest.mark.parametrize('change', [*MENU_CHANGES, *DATA_CHANGES])
def test_superuser_changes_them_as_before(
    client: TestClient, graph: RoleGraph, boss: dict[str, str], change: str
) -> None:
    before = asyncio.run(_definitions(graph))
    _assert_ok({**MENU_CHANGES, **DATA_CHANGES}[change](client, boss, graph))
    assert asyncio.run(_definitions(graph)) != before


# ── 菜单的其他字段照旧 ────────────────────────────────────────────────────────


def test_other_menu_fields_still_follow_the_permission_code(
    client: TestClient, graph: RoleGraph, operator: dict[str, str]
) -> None:
    """提交的是整张表单，权限字段都在里面、只是没变"""
    codes, _ = _reach(client, operator)
    title = graph.role_name('retitled')
    changes = {'title': title, 'icon': 'IconUser', 'sort': 9, 'display': 0, 'remark': '备注', 'path': '/rg/other'}
    _assert_ok(_put_menu(client, operator, graph, 'page', **changes))
    row = asyncio.run(graph.row(Menu, graph.own_menu['page'], *changes))
    assert dict(zip(changes, row, strict=True)) == changes
    # 停用着的菜单、停用的目录下面的菜单同样能改标题
    for key in ('btnOff', 'btnInOff', 'off'):
        _assert_ok(_put_menu(client, operator, graph, key, sort=3))
    assert _reach(client, operator)[0] == codes


@pytest.mark.parametrize('type_', [0, 1, 3, 4])
def test_changing_the_type_changes_no_permission(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], type_: int
) -> None:
    """`type` 不参与权限判定：权限码在哪种类型的菜单上都一样算"""
    codes, _ = _reach(client, operator)
    link = 'https://example.com/' if type_ in {3, 4} else None
    _assert_ok(_put_menu(client, operator, graph, 'page', type=type_, link=link))
    assert _reach(client, operator)[0] == codes
    # 按钮改成别的类型，停用着的还是不生效
    _assert_ok(_put_menu(client, operator, graph, 'btnOff', type=type_, link=link, path='/rg/btn'))
    assert _reach(client, operator)[0] == codes


def test_the_same_codes_written_differently_are_not_a_change(
    client: TestClient, graph: RoleGraph, operator: dict[str, str]
) -> None:
    """库里可能有老数据：带空格、顺序不同。写回去是同一组权限码就不算改"""
    pk = graph.own_menu['page']

    async def legacy(conn: Any) -> None:
        await conn.execute(Menu.__table__.update().where(Menu.id == pk).values(perms='sys:dept:list, sys:role:list'))

    asyncio.run(graph.run_in_db(legacy))
    _assert_ok(_put_menu(client, operator, graph, 'page', perms='sys:role:list,sys:dept:list,', sort=5))
    assert asyncio.run(graph.row(Menu, pk, 'sort')) == (5,)


def test_can_still_create_a_menu_without_codes(client: TestClient, graph: RoleGraph, operator: dict[str, str]) -> None:
    codes, _ = _reach(client, operator)
    _assert_ok(client.post('/sys/menus', headers=operator, json=_new_menu(graph)))
    assert _reach(client, operator)[0] == codes


@pytest.mark.parametrize('key', ['page', 'btnOff', 'btnInOff'])
def test_deleting_a_menu_never_adds_a_code(
    client: TestClient, graph: RoleGraph, operator: dict[str, str], key: str
) -> None:
    """删除照旧按 `sys:menu:del` 放行：它只会让权限变少"""
    codes, visible = _reach(client, operator)
    _assert_ok(client.delete(f'/sys/menus/{graph.own_menu[key]}', headers=operator))
    codes_after, visible_after = _reach(client, operator)
    assert codes_after <= codes and visible_after == visible


def test_a_disabled_directory_cannot_be_deleted_from_above_its_children(
    client: TestClient, graph: RoleGraph, operator: dict[str, str]
) -> None:
    """下级还在时删不掉上级 —— 否则停用的目录一删，下级就重新生效了"""
    codes, _ = _reach(client, operator)
    res = client.delete(f'/sys/menus/{graph.own_menu["off"]}', headers=operator)
    assert res.status_code == 409, res.text
    assert _reach(client, operator)[0] == codes


# ── 漏传操作人要当场报错 ──────────────────────────────────────────────────────


@pytest.mark.parametrize(
    'method',
    [
        menu_service.check_create, menu_service.create, menu_service.check_update, menu_service.update,
        data_rule_service.create, data_rule_service.update, data_rule_service.delete,
        data_scope_service.create, data_scope_service.update,
        data_scope_service.update_data_scope_rule, data_scope_service.delete,
    ],
    ids=lambda m: m.__qualname__,
)  # fmt: skip
def test_operator_is_a_required_argument(method: Any) -> None:
    operator = inspect.signature(method).parameters['operator']
    assert operator.kind is inspect.Parameter.KEYWORD_ONLY and operator.default is inspect.Parameter.empty
