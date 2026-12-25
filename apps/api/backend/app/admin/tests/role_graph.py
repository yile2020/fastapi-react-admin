"""角色授权规则的测试用图：一个分级管理员，和一组权限比他小 / 大的角色、在他数据范围内 / 外的用户。

直接写库建图、按 id 硬删（同 `test_data_permission.py`）：HTTP 用例和 AI 工具用例共用这一份，
两边判的是同一批数据，结论才比得了。
"""

import uuid

from typing import Any

import bcrypt

from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncConnection

from backend.app.admin.crud.crud_menu import menu_dataset
from backend.app.admin.model import (
    DataRule,
    DataScope,
    Dept,
    Menu,
    Role,
    User,
    data_scope_rule,
    role_data_scope,
    role_menu,
    user_role,
)
from backend.app.admin.utils.password_security import get_hash_password
from backend.common.enums import MenuType
from backend.common.enums import RoleDataRuleExpressionType as Expr
from backend.common.enums import RoleDataRuleOperatorType as Op
from backend.database.db import create_database_async_engine, get_database_url
from backend.utils.snowflake import snowflake
from backend.utils.timezone import timezone

PASSWORD = 'Rg!123456'

#: 分级管理员的权限码：能管角色，外加一个「部门查询」。没有 `EXTRA_PERM`
OPERATOR_PERMS = (
    'sys:role:list',
    'sys:role:add',
    'sys:role:edit',
    'sys:role:del',
    'sys:role:menu:edit',
    'sys:role:scope:edit',
    'sys:dept:list',
)
#: 分级管理员没有的权限码
EXTRA_PERM = 'sys:user:del'
#: 改「权限本身怎么定义」的权限码（菜单、数据规则、数据范围）。默认谁都没有，用例里用 `grant` 授给角色
DEFINITION_PERMS = (
    'sys:menu:list',
    'sys:menu:add',
    'sys:menu:edit',
    'sys:menu:del',
    'data:rule:list',
    'data:rule:add',
    'data:rule:edit',
    'data:rule:del',
    'data:scope:list',
    'data:scope:add',
    'data:scope:edit',
    'data:scope:del',
    'data:scope:rule:edit',
)


class RoleGraph:
    """按名字取这次建出来的东西；写操作之后用 `members` / `menus` / `scopes` / `row` 读库核对"""

    def __init__(self) -> None:
        self.run = uuid.uuid4().hex[:8].upper()
        self.dept: dict[str, int] = {}
        self.rule: dict[str, int] = {}
        self.scope: dict[str, int] = {}
        self.role: dict[str, int] = {}
        self.user: dict[str, int] = {}
        #: 权限码 → 种子菜单里的按钮
        self.menu: dict[str, int] = {}
        #: `add_menu` 建的菜单，名字 → ID
        self.own_menu: dict[str, int] = {}
        #: `OPERATOR_PERMS` 那些按钮的全部上级菜单
        self.ancestors: set[int] = set()

    def username(self, key: str) -> str:
        return f'rg{self.run}_{key}'.lower()

    def role_name(self, key: str) -> str:
        return f'RG{self.run}-{key}'

    async def build(self) -> None:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with engine.begin() as conn:
                await self._build(conn)
        finally:
            await engine.dispose()

    async def _build(self, conn: AsyncConnection) -> None:
        now = timezone.now()
        base = {'deleted': 0, 'deleted_time': None, 'created_time': now, 'updated_time': None}

        parents = dict((await conn.execute(select(Menu.id, Menu.parent_id).where(Menu.deleted == 0))).tuples().all())
        for perm in (*OPERATOR_PERMS, EXTRA_PERM):
            pk = (await conn.execute(select(Menu.id).where(Menu.perms == perm, Menu.deleted == 0))).scalars().first()
            assert pk is not None, f'前置：种子菜单里要有 {perm}'
            self.menu[perm] = pk
        # 按钮所在的页面和目录也授给分级管理员（界面上授权就是这样存的；AI 工具授予按钮时会自动带上它们）
        for perm in OPERATOR_PERMS:
            pk = parents[self.menu[perm]]
            while pk is not None:
                self.ancestors.add(pk)
                pk = parents.get(pk)

        for key in ('IN', 'OUT'):
            self.dept[key] = snowflake.generate()
            await conn.execute(
                insert(Dept).values(
                    id=self.dept[key], code=f'RG{self.run}_{key}', name=f'部门{key}{self.run}', sort=0, status=1, **base
                )
            )

        # USER_IN / USER_OUT 是「或」规则：各放开一个部门；ENABLED 是「且」规则：再收紧一层
        rules = {
            'USER_IN': ('User', 'dept_id', Op.OR, Expr.eq, str(self.dept['IN'])),
            'USER_OUT': ('User', 'dept_id', Op.OR, Expr.eq, str(self.dept['OUT'])),
            'USER_IN_AND': ('User', 'dept_id', Op.AND, Expr.eq, str(self.dept['IN'])),
            'USER_ENABLED_AND': ('User', 'status', Op.AND, Expr.eq, '1'),
            'DEPT_IN': ('Dept', 'code', Op.OR, Expr.eq, f'RG{self.run}_IN'),
        }
        for key, (model, column, operator, expression, value) in rules.items():
            self.rule[key] = snowflake.generate()
            await conn.execute(
                insert(DataRule).values(
                    id=self.rule[key],
                    name=f'RG{self.run}-{key}',
                    model=model,
                    column=column,
                    operator=int(operator),
                    expression=int(expression),
                    value=value,
                    **base,
                )
            )
            self.scope[key] = snowflake.generate()
            await conn.execute(
                insert(DataScope).values(id=self.scope[key], name=f'RG{self.run}-{key}', status=1, **base)
            )
            await conn.execute(
                insert(data_scope_rule).values(
                    id=snowflake.generate(), data_scope_id=self.scope[key], data_rule_id=self.rule[key]
                )
            )

        await self.add_role(conn, 'operator', OPERATOR_PERMS, ['USER_IN'])
        for pk in self.ancestors:
            await self.link(conn, role_menu, role_id=self.role['operator'], menu_id=pk)
        await self.add_role(conn, 'low', ['sys:dept:list'], ['USER_IN'])
        await self.add_role(conn, 'high_menu', ['sys:dept:list', EXTRA_PERM], ['USER_IN'])
        await self.add_role(conn, 'high_scope', ['sys:dept:list'], ['USER_OUT'])
        await self.add_role(conn, 'unfiltered', ['sys:dept:list'], [], is_filter=False)

        salt = bcrypt.gensalt()
        self._password = {'password': get_hash_password(PASSWORD, salt), 'salt': salt}
        await self.add_user(conn, 'operator', ['operator'])
        await self.add_user(conn, 'mate', ['low'])
        await self.add_user(conn, 'mate2', [])
        await self.add_user(conn, 'outsider', ['low'], dept='OUT')
        await self.add_user(conn, 'boss', ['low'], superuser=True)

    async def add_role(
        self,
        conn: AsyncConnection,
        key: str,
        perms: Any,
        scopes: list[str],
        *,
        is_filter: bool = True,
        status: int = 1,
    ) -> int:
        pk = self.role[key] = snowflake.generate()
        await conn.execute(
            insert(Role).values(
                id=pk,
                code=f'RG{self.run}_{key.upper()}'[:32],
                name=self.role_name(key),
                status=status,
                is_filter_scopes=is_filter,
                remark=None,
                deleted=0,
                deleted_time=None,
                created_time=timezone.now(),
                updated_time=None,
            )
        )
        for perm in perms:
            await conn.execute(insert(role_menu).values(id=snowflake.generate(), role_id=pk, menu_id=self.menu[perm]))
        for scope in scopes:
            await conn.execute(
                insert(role_data_scope).values(id=snowflake.generate(), role_id=pk, data_scope_id=self.scope[scope])
            )
        return pk

    async def add_user(
        self, conn: AsyncConnection, key: str, roles: list[str], *, dept: str = 'IN', superuser: bool = False
    ) -> int:
        pk = self.user[key] = snowflake.generate()
        now = timezone.now()
        await conn.execute(
            insert(User).values(
                id=pk,
                uuid=str(uuid.uuid4()),
                username=self.username(key),
                nickname=self.username(key),
                email=f'{self.username(key)}@example.com',
                timezone='Asia/Shanghai',
                status=1,
                is_superuser=superuser,
                is_staff=True,
                join_time=now,
                last_login_time=now,
                last_password_changed_time=now,
                dept_id=self.dept[dept],
                deleted=0,
                deleted_time=None,
                created_time=now,
                updated_time=None,
                **self._password,
            )
        )
        for role in roles:
            await self.link(conn, user_role, user_id=pk, role_id=self.role[role])
        return pk

    async def grant(self, conn: AsyncConnection, role: str, perms: Any) -> None:
        """把种子菜单里带这些权限码的按钮授给角色"""
        for perm in perms:
            pk = (await conn.execute(select(Menu.id).where(Menu.perms == perm, Menu.deleted == 0))).scalars().first()
            assert pk is not None, f'前置：种子菜单里要有 {perm}'
            await self.link(conn, role_menu, role_id=self.role[role], menu_id=pk)

    async def add_menu(
        self,
        conn: AsyncConnection,
        key: str,
        *,
        type: MenuType,
        perms: str | None = None,
        parent: str | None = None,
        status: int = 1,
        role: str | None = None,
    ) -> int:
        """新建一个只属于这次用例的菜单，可以顺手授给一个角色；种子菜单别的用例也在读，不改它们"""
        pk = self.own_menu[key] = snowflake.generate()
        await conn.execute(
            insert(Menu).values(
                id=pk,
                title=self.role_name(key),
                name=f'RG{self.run}{key}',
                path=None if type == MenuType.button else f'/rg/{self.run}/{key}'.lower(),
                sort=0,
                icon=None,
                type=int(type),
                perms=perms,
                status=status,
                display=0 if type == MenuType.button else 1,
                link=None,
                remark=None,
                parent_id=self.own_menu[parent] if parent else None,
                deleted=0,
                deleted_time=None,
                created_time=timezone.now(),
                updated_time=None,
            )
        )
        if role:
            await self.link(conn, role_menu, role_id=self.role[role], menu_id=pk)
        return pk

    @staticmethod
    async def link(conn: AsyncConnection, table: Any, **values: int) -> None:
        await conn.execute(insert(table).values(id=snowflake.generate(), **values))

    async def teardown(self) -> None:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with engine.begin() as conn:
                # 用例里经接口新建的角色 / 菜单 / 数据规则 / 数据范围也带同一个前缀
                role_ids = select(Role.id).where(Role.name.like(f'RG{self.run}%'))
                for table, column in ((user_role, 'role_id'), (role_menu, 'role_id'), (role_data_scope, 'role_id')):
                    await conn.execute(delete(table).where(table.c[column].in_(role_ids)))
                await conn.execute(delete(user_role).where(user_role.c.user_id.in_(self.user.values())))
                await conn.execute(delete(Role).where(Role.name.like(f'RG{self.run}%')))
                await conn.execute(delete(Menu).where(Menu.title.like(f'RG{self.run}%')))
                scope_ids = select(DataScope.id).where(DataScope.name.like(f'RG{self.run}%'))
                await conn.execute(delete(data_scope_rule).where(data_scope_rule.c.data_scope_id.in_(scope_ids)))
                await conn.execute(delete(DataScope).where(DataScope.name.like(f'RG{self.run}%')))
                await conn.execute(delete(DataRule).where(DataRule.name.like(f'RG{self.run}%')))
                await conn.execute(delete(User).where(User.id.in_(self.user.values())))
                await conn.execute(delete(Dept).where(Dept.id.in_(self.dept.values())))
        finally:
            await engine.dispose()
            # 菜单是直接写库删的，进程内的菜单缓存不知道
            menu_dataset.invalidate_now()

    # ── 读库核对（期望值从库里取，不从别的接口取）──

    @staticmethod
    async def _scalars(stmt: Any) -> set[Any]:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with engine.connect() as conn:
                return set((await conn.execute(stmt)).scalars().all())
        finally:
            await engine.dispose()

    async def roles_of(self, user: str) -> set[int]:
        return await self._scalars(select(user_role.c.role_id).where(user_role.c.user_id == self.user[user]))

    async def menus_of(self, role: str) -> set[int]:
        return await self._scalars(select(role_menu.c.menu_id).where(role_menu.c.role_id == self.role[role]))

    async def scopes_of(self, role: str) -> set[int]:
        stmt = select(role_data_scope.c.data_scope_id).where(role_data_scope.c.role_id == self.role[role])
        return await self._scalars(stmt)

    async def row(self, model: Any, pk: int, *columns: str) -> tuple[Any, ...]:
        """一行里的几列；这一行已经不在了就是空元组"""
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with engine.connect() as conn:
                stmt = select(*(getattr(model, c) for c in columns)).where(model.id == pk)
                return tuple((await conn.execute(stmt)).one_or_none() or ())
        finally:
            await engine.dispose()

    async def definition_names(self) -> set[str]:
        """这次用例名下的菜单、数据规则、数据范围（看有没有多建出来）"""
        names: set[str] = set()
        for column in (Menu.title, DataRule.name, DataScope.name):
            names |= await self._scalars(select(column).where(column.like(f'RG{self.run}%')))
        return names

    async def rules_of(self, scope: str) -> set[int]:
        stmt = select(data_scope_rule.c.data_rule_id).where(data_scope_rule.c.data_scope_id == self.scope[scope])
        return await self._scalars(stmt)

    async def role_row(self, role: str) -> tuple[Any, ...]:
        """（名称, 状态, 过滤数据权限, 删没删）"""
        stmt = select(Role.name, Role.status, Role.is_filter_scopes, Role.deleted).where(Role.id == self.role[role])
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with engine.connect() as conn:
                name, status, is_filter, deleted = (await conn.execute(stmt)).one()
                return name, status, bool(is_filter), bool(deleted)
        finally:
            await engine.dispose()

    async def run_in_db(self, fn: Any) -> None:
        """改一下图（加角色 / 改状态），自己提交"""
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with engine.begin() as conn:
                await fn(conn)
        finally:
            await engine.dispose()

    async def set_status(self, model: Any, pk: int, status: int) -> None:
        async def _do(conn: AsyncConnection) -> None:
            await conn.execute(update(model).where(model.id == pk).values(status=status))

        await self.run_in_db(_do)
