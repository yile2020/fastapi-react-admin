from typing import Any

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTasks

from backend.app.admin.crud.crud_menu import SIDEBAR_MENU_TYPES, menu_dao, menu_dataset
from backend.app.admin.model import Menu
from backend.app.admin.schema.menu import CreateMenuParam, UpdateMenuParam
from backend.app.admin.schema.user import GetUserInfoWithRelationDetail
from backend.app.admin.utils.cache import user_cache_manager
from backend.common.enums import StatusType
from backend.common.exception import errors
from backend.common.i18n import t
from backend.common.security.perms import split_perms
from backend.utils.build_tree import get_tree_data, get_vben5_tree_data


class MenuService:
    """菜单服务类

    🔴 `perms` / `status` / `parent_id` 决定「持有这个菜单的角色有哪些权限码」，**只有超管能改**：
    权限码写在菜单上、菜单和它的每一级上级都启用才生效，改任何一个都影响所有挂着它的角色。
    其余字段（标题、图标、排序、类型…）不参与权限判定，按接口上的权限码放行。
    `create` / `update` 必须传 `operator`（操作人的用户快照），HTTP 接口、AI 工具的预演和执行共用 `check_*`。

    删除不在此列：没有下级才删得掉，删掉只会让权限码变少。
    """

    @staticmethod
    def _changes_permissions(menu: Menu, obj: UpdateMenuParam) -> bool:
        """这次更新有没有动到决定权限码的字段。比的是值：提交整张表单、这几项没变的不算

        权限码按集合比，老数据里的空格、顺序不同不算改。落库走 exclude_unset，请求里没带的字段就是不改
        """
        changed = {
            'perms': set(split_perms(obj.perms)) != set(split_perms(menu.perms)),
            'status': obj.status != menu.status,
            'parent_id': (obj.parent_id or None) != (menu.parent_id or None),
        }
        return any(changed[field] for field in changed.keys() & obj.model_fields_set)

    @staticmethod
    async def get(*, db: AsyncSession, pk: int) -> Menu:
        """
        获取菜单详情

        :param db: 数据库会话
        :param pk: 菜单 ID
        :return:
        """

        menu = await menu_dao.get(db, menu_id=pk)
        if not menu:
            raise errors.NotFoundError(msg=t('error.menu.not_found'))
        return menu

    @staticmethod
    async def get_tree(*, db: AsyncSession, title: str | None, status: int | None) -> list[dict[str, Any]]:
        """
        获取菜单树形结构

        :param db: 数据库会话
        :param title: 菜单标题
        :param status: 状态
        :return:
        """

        if title is None and status is None:
            # 不带筛选的整棵树走进程内缓存（菜单管理页默认就是这个）；带筛选的照旧查库
            menu_data: Any = (await menu_dataset.get(db)).rows
        else:
            menu_data = await menu_dao.get_all(db, title=title, status=status)
        return get_tree_data(menu_data)

    @staticmethod
    async def get_sidebar(*, db: AsyncSession, request: Request) -> list[dict[str, Any] | None]:
        """
        获取用户的菜单侧边栏

        :param db: 数据库会话
        :param request: FastAPI 请求对象
        :return:
        """
        allowed: set[int] | None = None
        if not request.user.is_superuser:
            roles = [role for role in request.user.roles if role.status == StatusType.enable]
            allowed = {menu.id for role in roles for menu in role.menus}
            # 🔴 角色都没挂菜单时返回空。原来按 ID 查库那一版在 ID 列表为空时不加过滤（`if menu_ids:`），
            # 返回的是**整张**侧边栏（接口照样 403，但侧边栏全显示出来）
            if not allowed:
                return []

        # 整张菜单表读进程内缓存（`menu_dataset`），不再每个请求查库、建 ORM 对象
        snapshot = await menu_dataset.get(db)
        # 停用的连同整棵下级一起不下发（`snapshot.disabled`）。整棵去掉、不会留下孤儿：
        # 只去掉某一项的话，它的下级找不到上级，会被 `traversal_to_tree` 提到顶层
        rows = [
            row
            for row in snapshot.rows
            if row['type'] in SIDEBAR_MENU_TYPES
            and row['id'] not in snapshot.disabled
            and (allowed is None or row['id'] in allowed)
        ]
        return get_vben5_tree_data(rows) if rows else []

    @staticmethod
    async def check_create(
        *, db: AsyncSession, obj: CreateMenuParam, operator: GetUserInfoWithRelationDetail
    ) -> Menu | None:
        """
        创建前的业务校验（只读）。`create` 和 AI 工具的预演共用这一份

        :param db: 数据库会话
        :param obj: 菜单创建参数
        :param operator: 操作人
        :return: 上级菜单（顶级为 None）
        """
        if not operator.is_superuser and split_perms(obj.perms):
            raise errors.ForbiddenError(msg=t('error.menu.permission_fields_superuser_only'))
        if await menu_dao.get_by_title(db, obj.title):
            raise errors.ConflictError(msg=t('error.menu.title_exists'))
        parent_menu = None
        if obj.parent_id:
            parent_menu = await menu_dao.get(db, obj.parent_id)
            if not parent_menu:
                raise errors.NotFoundError(msg=t('error.menu.parent_not_found'))
        return parent_menu

    async def create(self, *, db: AsyncSession, obj: CreateMenuParam, operator: GetUserInfoWithRelationDetail) -> None:
        """
        创建菜单

        :param db: 数据库会话
        :param obj: 菜单创建参数
        :param operator: 操作人
        :return:
        """

        await self.check_create(db=db, obj=obj, operator=operator)
        await menu_dao.create(db, obj)
        menu_dataset.invalidate_after_commit(db)

    @staticmethod
    async def check_update(
        *, db: AsyncSession, pk: int, obj: UpdateMenuParam, operator: GetUserInfoWithRelationDetail
    ) -> Menu:
        """
        更新前的业务校验（只读）。`update` 和 AI 工具的预演共用这一份

        :param db: 数据库会话
        :param pk: 菜单 ID
        :param obj: 菜单更新参数
        :param operator: 操作人
        :return: 改之前的菜单
        """
        menu = await menu_dao.get(db, pk)
        if not menu:
            raise errors.NotFoundError(msg=t('error.menu.not_found'))
        if not operator.is_superuser and MenuService._changes_permissions(menu, obj):
            raise errors.ForbiddenError(msg=t('error.menu.permission_fields_superuser_only'))
        if menu.title != obj.title and await menu_dao.get_by_title(db, obj.title):
            raise errors.ConflictError(msg=t('error.menu.title_exists'))
        if obj.parent_id:
            parent_menu = await menu_dao.get(db, obj.parent_id)
            if not parent_menu:
                raise errors.NotFoundError(msg=t('error.menu.parent_not_found'))
        if obj.parent_id == menu.id:
            raise errors.ForbiddenError(msg=t('error.menu.cannot_be_own_parent'))
        # 🔴 也不能挂到自己的下级下面（同部门 #135）：成环之后那棵子树找不到根，从菜单树里整个消失，
        # 而库里每一行都还在。前端的上级下拉排除了自己那棵子树，直接打接口 / AI 工具就绕过去了
        if (
            obj.parent_id
            and obj.parent_id != menu.parent_id
            and menu.id in await menu_dao.get_ancestor_ids(db, obj.parent_id)
        ):
            raise errors.ForbiddenError(msg=t('error.menu.cannot_be_own_descendant'))
        return menu

    async def update(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        obj: UpdateMenuParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        更新菜单

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 菜单 ID
        :param obj: 菜单更新参数
        :param operator: 操作人
        :return:
        """

        await self.check_update(db=db, pk=pk, obj=obj, operator=operator)
        # 整棵下级都要清：停用 / 挪到停用的目录下，影响的是下级按钮的权限码，
        # 而持有那些按钮的角色未必持有这一项（用户缓存里的菜单状态是按上级算过的，见 `get_jwt_user`）
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_menu_id(db, background_tasks, await menu_dao.get_subtree_ids(db, pk))
        count = await menu_dao.update(db, pk, obj)
        menu_dataset.invalidate_after_commit(db)
        return count

    @staticmethod
    async def delete(*, db: AsyncSession, background_tasks: BackgroundTasks, pk: int) -> int:
        """
        删除菜单

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 菜单 ID
        :return:
        """

        children = await menu_dao.get_children(db, pk)
        if children:
            raise errors.ConflictError(msg=t('error.menu.has_children'))
        # 🔴 先查要清哪些人、再删：`menu_dao.delete` 会连带删掉角色 ↔ 菜单的关联行，删完再查就一个人都查不到了；
        # 锁顺序也是这个先后（#472，见 `user_cache_manager` 类注释）
        await user_cache_manager.clear_by_menu_id(db, background_tasks, [pk])
        count = await menu_dao.delete(db, pk)
        if count:
            menu_dataset.invalidate_after_commit(db)
        return count


menu_service: MenuService = MenuService()
