from collections.abc import Sequence
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTasks

from backend.app.admin.crud.crud_data_scope import data_scope_dao
from backend.app.admin.crud.crud_menu import menu_dao
from backend.app.admin.crud.crud_role import role_dao
from backend.app.admin.crud.crud_user import user_dao
from backend.app.admin.model import Role
from backend.app.admin.schema.role import (
    CreateRoleParam,
    DeleteRoleParam,
    UpdateRoleMenuParam,
    UpdateRoleParam,
    UpdateRoleScopeParam,
    UpdateRoleUserParam,
)
from backend.app.admin.schema.user import GetUserInfoWithRelationDetail
from backend.app.admin.utils.cache import user_cache_manager
from backend.common.exception import errors
from backend.common.i18n import t
from backend.common.pagination import paging_data
from backend.common.security.data_scope import scoped_to_user
from backend.common.security.permission import data_scopes_exceed
from backend.common.security.rbac import collect_effective_menus, collect_held_menu_ids
from backend.utils.build_tree import get_tree_data


class RoleService:
    """角色服务类

    🔴 **写操作一律要传 `operator`（操作人的用户快照），没有默认值。** 角色决定「谁有什么权限」，
    权限码只说明「能不能管角色」，管得到哪些角色由这里的 `check_*` 判（超管不受限制）：

    - 给不出自己没有的：角色的菜单、数据范围都不能超过操作人，**改之前和改之后都算**
    - 不能改自己：不能把自己加进 / 移出角色，不能动自己持有的角色
    - 加人 / 移人时目标用户要在操作人的数据范围内，且不能是超管

    HTTP 接口、AI 工具的预演和执行都走这一份；加新的写入口时传真正的操作人，不要绕过去直接调 DAO。
    """

    # ── 操作人能不能动这个角色 ──

    @staticmethod
    async def _get_role(db: AsyncSession, pk: int, operator: GetUserInfoWithRelationDetail) -> Role:
        """取操作人看得见的角色；看不见的和不存在的一样，都是 404"""
        with scoped_to_user(operator):
            role = await role_dao.get(db, pk)
        if not role:
            raise errors.NotFoundError(msg=t('error.role.not_found'))
        return role

    @staticmethod
    def _check_not_own(role: Role, operator: GetUserInfoWithRelationDetail) -> None:
        """不能动自己持有的角色（停用着的也算：重新启用它同样是给自己加权限）"""
        if not operator.is_superuser and role.id in {int(own.id) for own in operator.roles}:
            raise errors.ForbiddenError(msg=t('error.role.own_role_forbidden'))

    @staticmethod
    async def _check_within_own(db: AsyncSession, role: Role, operator: GetUserInfoWithRelationDetail) -> None:
        """角色现在给出的菜单和数据范围都不超过操作人。

        不看角色自己启没启用：停用着的角色重新启用，给出去的就是这些
        """
        if operator.is_superuser:
            return
        menus = await role_dao.get_menus(db, role.id) or []
        if {menu.id for menu in menus} - collect_held_menu_ids(operator):
            raise errors.ForbiddenError(msg=t('error.role.exceeds_own_menus'))
        await RoleService._check_scopes_within_own(
            db, await role_dao.get_scope_ids(db, role.id), operator, is_filter_scopes=role.is_filter_scopes
        )

    @staticmethod
    async def _check_scopes_within_own(
        db: AsyncSession, scope_ids: list[int], operator: GetUserInfoWithRelationDetail, *, is_filter_scopes: bool
    ) -> None:
        """挂着这些数据范围的角色，看到的不比操作人多"""
        if operator.is_superuser:
            return
        scopes = await data_scope_dao.get_with_rules(db, scope_ids)
        if data_scopes_exceed(operator, scopes, is_filter_scopes=is_filter_scopes):
            raise errors.ForbiddenError(msg=t('error.role.exceeds_own_data_scope'))

    # ── 查询 ──

    @staticmethod
    async def get(*, db: AsyncSession, pk: int) -> Role:
        """
        获取角色详情

        :param db: 数据库会话
        :param pk: 角色 ID
        :return:
        """

        role = await role_dao.get_join(db, pk)
        if not role:
            raise errors.NotFoundError(msg=t('error.role.not_found'))
        return role

    @staticmethod
    async def get_all(*, db: AsyncSession) -> Sequence[Role]:
        """
        获取所有角色

        :param db: 数据库会话
        :return:
        """

        roles = await role_dao.get_all(db)
        return roles

    @staticmethod
    async def get_list(*, db: AsyncSession, name: str | None, code: str | None, status: int | None) -> dict[str, Any]:
        """
        获取角色列表

        :param db: 数据库会话
        :param name: 角色名称
        :param code: 角色编码
        :param status: 状态
        :return:
        """
        role_select = await role_dao.get_select(name=name, code=code, status=status)
        return await paging_data(db, role_select)

    @staticmethod
    async def get_menu_tree(*, db: AsyncSession, pk: int) -> list[dict[str, Any] | None]:
        """
        获取角色的菜单树形结构

        :param db: 数据库会话
        :param pk: 角色 ID
        :return:
        """

        role = await role_dao.get(db, pk)
        if not role:
            raise errors.NotFoundError(msg=t('error.role.not_found'))
        menus = await role_dao.get_menus(db, pk)
        menu_tree = get_tree_data(menus) if menus else []
        return menu_tree

    @staticmethod
    async def get_scopes(*, db: AsyncSession, pk: int) -> list[int]:
        """
        获取角色数据范围列表

        :param db: 数据库会话
        :param pk:
        :return:
        """

        role = await role_dao.get_join(db, pk)
        if not role:
            raise errors.NotFoundError(msg=t('error.role.not_found'))
        scope_ids = [scope.id for scope in role.scopes]
        return scope_ids

    # ── 写入 ──

    async def check_create(
        self, *, db: AsyncSession, obj: CreateRoleParam, operator: GetUserInfoWithRelationDetail
    ) -> None:
        """
        创建前的业务校验（只读）。`create` 和 AI 工具的预演共用这一份，
        不要在别处另写一套 —— 两份校验迟早有一份漏掉新加的规则

        :param db: 数据库会话
        :param obj: 角色创建参数
        :param operator: 操作人
        :return:
        """
        await self._check_scopes_within_own(db, [], operator, is_filter_scopes=obj.is_filter_scopes)
        if await role_dao.get_by_code(db, obj.code):
            raise errors.ConflictError(msg=t('error.role.code_exists'))
        if await role_dao.get_by_name(db, obj.name):
            raise errors.ConflictError(msg=t('error.role.already_exists'))

    async def create(self, *, db: AsyncSession, obj: CreateRoleParam, operator: GetUserInfoWithRelationDetail) -> None:
        """
        创建角色

        :param db: 数据库会话
        :param obj: 角色创建参数
        :param operator: 操作人
        :return:
        """

        await self.check_create(db=db, obj=obj, operator=operator)
        await role_dao.create(db, obj)

    async def check_update(
        self, *, db: AsyncSession, pk: int, obj: UpdateRoleParam, operator: GetUserInfoWithRelationDetail
    ) -> Role:
        """
        更新前的业务校验（只读）。`update` 和 AI 工具的预演共用这一份

        :param db: 数据库会话
        :param pk: 角色 ID
        :param obj: 角色更新参数
        :param operator: 操作人
        :return: 改之前的角色
        """
        role = await self._get_role(db, pk, operator)
        self._check_not_own(role, operator)
        await self._check_within_own(db, role, operator)
        # 落库走 exclude_unset：请求里没带这个字段就是不改
        if 'is_filter_scopes' in obj.model_fields_set and obj.is_filter_scopes != role.is_filter_scopes:
            await self._check_scopes_within_own(
                db, await role_dao.get_scope_ids(db, pk), operator, is_filter_scopes=obj.is_filter_scopes
            )
        if role.name != obj.name and await role_dao.get_by_name(db, obj.name):
            raise errors.ConflictError(msg=t('error.role.already_exists'))
        return role

    async def update(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        obj: UpdateRoleParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        更新角色

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 角色 ID
        :param obj: 角色更新参数
        :param operator: 操作人
        :return:
        """

        await self.check_update(db=db, pk=pk, obj=obj, operator=operator)
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_role_id(db, background_tasks, [pk])
        return await role_dao.update(db, pk, obj)

    async def check_role_menu(
        self, *, db: AsyncSession, pk: int, menu_ids: UpdateRoleMenuParam, operator: GetUserInfoWithRelationDetail
    ) -> Role:
        """
        改角色菜单前的业务校验（只读）。`update_role_menu` 和 AI 工具的预演共用这一份

        :param db: 数据库会话
        :param pk: 角色 ID
        :param menu_ids: 菜单 ID 列表
        :param operator: 操作人
        :return: 角色
        """
        role = await self._get_role(db, pk, operator)
        self._check_not_own(role, operator)
        await self._check_within_own(db, role, operator)
        after = set(menu_ids.menus)
        if after:
            menus = await menu_dao.get_all_by_ids(db, list(after))
            if {menu.id for menu in menus} != after:
                raise errors.NotFoundError(msg=t('error.menu.not_found'))
        if not operator.is_superuser:
            # 原来就有的上面查过了；新加的要是操作人**现在生效**的菜单，停用着的不算他有
            added = after - {menu.id for menu in await role_dao.get_menus(db, pk) or []}
            if added - collect_effective_menus(operator).keys():
                raise errors.ForbiddenError(msg=t('error.role.exceeds_own_menus'))
        return role

    async def update_role_menu(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        menu_ids: UpdateRoleMenuParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        更新角色菜单

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 角色 ID
        :param menu_ids: 菜单 ID 列表
        :param operator: 操作人
        :return:
        """

        await self.check_role_menu(db=db, pk=pk, menu_ids=menu_ids, operator=operator)
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_role_id(db, background_tasks, [pk])
        return await role_dao.update_menus(db, pk, menu_ids)

    async def check_role_users(
        self, *, db: AsyncSession, pk: int, user_ids: list[int], operator: GetUserInfoWithRelationDetail
    ) -> Role:
        """
        给角色加人 / 移人前的业务校验（只读）

        :param db: 数据库会话
        :param pk: 角色 ID
        :param user_ids: 用户 ID 列表
        :param operator: 操作人
        :return: 角色
        """
        role = await self._get_role(db, pk, operator)
        if not operator.is_superuser and int(operator.id) in user_ids:
            raise errors.ForbiddenError(msg=t('error.role.self_membership_forbidden'))
        await self._check_within_own(db, role, operator)
        if user_ids:
            # 操作人数据范围外的用户查不到，和不存在的同一个 404，不透露这个人在不在
            with scoped_to_user(operator):
                users = await user_dao.get_all_by_ids(db, user_ids)
            if {user.id for user in users} != set(user_ids):
                raise errors.NotFoundError(msg=t('error.user.not_found'))
            if not operator.is_superuser and any(user.is_superuser for user in users):
                raise errors.ForbiddenError(msg=t('error.role.superuser_membership_forbidden'))
        return role

    async def add_users(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        obj: UpdateRoleUserParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        给角色添加用户

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 角色 ID
        :param obj: 用户 ID 列表
        :param operator: 操作人
        :return:
        """
        user_ids = list(dict.fromkeys(obj.users))
        await self.check_role_users(db=db, pk=pk, user_ids=user_ids, operator=operator)

        count = await role_dao.add_users(db, pk, user_ids)
        # 权限码和侧边栏都缓存在 Redis 里，不清的话新角色要等 token 过期才生效
        user_cache_manager.clear(background_tasks, user_ids)
        return count

    async def remove_users(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        obj: UpdateRoleUserParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        把用户移出角色

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 角色 ID
        :param obj: 用户 ID 列表
        :param operator: 操作人
        :return:
        """
        user_ids = list(dict.fromkeys(obj.users))
        # 超管移人不要求名单里的人都还在：关联行可能比账号活得久，要能清掉
        await self.check_role_users(db=db, pk=pk, user_ids=[] if operator.is_superuser else user_ids, operator=operator)
        count = await role_dao.remove_users(db, pk, user_ids)
        user_cache_manager.clear(background_tasks, user_ids)
        return count

    async def check_role_scope(
        self, *, db: AsyncSession, pk: int, scope_ids: UpdateRoleScopeParam, operator: GetUserInfoWithRelationDetail
    ) -> Role:
        """
        改角色数据范围前的业务校验（只读）

        :param db: 数据库会话
        :param pk: 角色 ID
        :param scope_ids: 数据范围 ID 列表
        :param operator: 操作人
        :return: 角色
        """
        role = await self._get_role(db, pk, operator)
        self._check_not_own(role, operator)
        await self._check_within_own(db, role, operator)
        after = list(set(scope_ids.scopes))
        if after:
            scopes = await data_scope_dao.get_all_by_ids(db, after)
            if {scope.id for scope in scopes} != set(after):
                raise errors.NotFoundError(msg=t('error.data_scope.not_found'))
        await self._check_scopes_within_own(db, after, operator, is_filter_scopes=role.is_filter_scopes)
        return role

    async def update_role_scope(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        scope_ids: UpdateRoleScopeParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        更新角色数据范围

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 角色 ID
        :param scope_ids: 权限规则 ID 列表
        :param operator: 操作人
        :return:
        """

        await self.check_role_scope(db=db, pk=pk, scope_ids=scope_ids, operator=operator)
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_role_id(db, background_tasks, [pk])
        return await role_dao.update_scopes(db, pk, scope_ids)

    async def check_delete(
        self, *, db: AsyncSession, obj: DeleteRoleParam, operator: GetUserInfoWithRelationDetail
    ) -> None:
        """
        删除前的业务校验（只读）：有一个不能删，整批都不删

        :param db: 数据库会话
        :param obj: 角色 ID 列表
        :param operator: 操作人
        :return:
        """
        # 超管照旧：名单里已经不在的角色跳过，不算失败
        if operator.is_superuser:
            return
        for pk in dict.fromkeys(obj.pks):
            role = await self._get_role(db, pk, operator)
            self._check_not_own(role, operator)
            await self._check_within_own(db, role, operator)

    async def delete(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        obj: DeleteRoleParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        批量删除角色

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param obj: 角色 ID 列表
        :param operator: 操作人
        :return:
        """

        await self.check_delete(db=db, obj=obj, operator=operator)
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_role_id(db, background_tasks, obj.pks)
        return await role_dao.delete(db, obj.pks)


role_service: RoleService = RoleService()
