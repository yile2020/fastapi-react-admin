from collections.abc import Sequence
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTasks

from backend.app.admin.crud.crud_data_rule import data_rule_dao
from backend.app.admin.crud.crud_data_scope import data_scope_dao
from backend.app.admin.model import DataScope
from backend.app.admin.schema.data_scope import (
    CreateDataScopeParam,
    DeleteDataScopeParam,
    UpdateDataScopeParam,
    UpdateDataScopeRuleParam,
)
from backend.app.admin.schema.user import GetUserInfoWithRelationDetail
from backend.app.admin.utils.cache import user_cache_manager
from backend.common.exception import errors
from backend.common.i18n import t
from backend.common.pagination import paging_data


class DataScopeService:
    """数据范围服务类

    🔴 增、改、删、换规则**只有超管能做**，写方法必须传 `operator`（操作人的用户快照）：
    一个范围挂在多个角色上，改它就是同时改这些角色看得到什么；停用或删掉一个范围也可能让人看到更多
    （剩下的规则不管那张表，那张表就不过滤）。
    """

    @staticmethod
    def _check_operator(operator: GetUserInfoWithRelationDetail) -> None:
        if not operator.is_superuser:
            raise errors.ForbiddenError(msg=t('error.data_scope.definition_superuser_only'))

    @staticmethod
    async def get(*, db: AsyncSession, pk: int) -> DataScope:
        """
        获取数据范围详情

        :param db: 数据库会话
        :param pk: 范围 ID
        :return:
        """

        data_scope = await data_scope_dao.get(db, pk)
        if not data_scope:
            raise errors.NotFoundError(msg=t('error.data_scope.not_found'))
        return data_scope

    @staticmethod
    async def get_all(*, db: AsyncSession) -> Sequence[DataScope]:
        """
        获取所有数据范围

        :param db: 数据库会话
        :return:
        """

        data_scopes = await data_scope_dao.get_all(db)
        return data_scopes

    @staticmethod
    async def get_rules(*, db: AsyncSession, pk: int) -> DataScope:
        """
        获取数据范围规则

        :param db: 数据库会话
        :param pk: 范围 ID
        :return:
        """

        data_scope = await data_scope_dao.get_join(db, pk)
        if not data_scope:
            raise errors.NotFoundError(msg=t('error.data_scope.not_found'))
        return data_scope

    @staticmethod
    async def get_list(*, db: AsyncSession, name: str | None, status: int | None) -> dict[str, Any]:
        """
        获取数据范围列表

        :param db: 数据库会话
        :param name: 范围名称
        :param status: 范围状态
        :return:
        """
        data_scope_select = await data_scope_dao.get_select(name, status)
        return await paging_data(db, data_scope_select)

    async def create(
        self, *, db: AsyncSession, obj: CreateDataScopeParam, operator: GetUserInfoWithRelationDetail
    ) -> None:
        """
        创建数据范围

        :param db: 数据库会话
        :param obj: 数据范围参数
        :param operator: 操作人
        :return:
        """
        self._check_operator(operator)
        data_scope = await data_scope_dao.get_by_name(db, obj.name)
        if data_scope:
            raise errors.ConflictError(msg=t('error.data_scope.already_exists'))
        await data_scope_dao.create(db, obj)

    async def update(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        obj: UpdateDataScopeParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        更新数据范围

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 范围 ID
        :param obj: 数据范围更新参数
        :param operator: 操作人
        :return:
        """
        self._check_operator(operator)
        data_scope = await data_scope_dao.get(db, pk)
        if not data_scope:
            raise errors.NotFoundError(msg=t('error.data_scope.not_found'))
        if data_scope.name != obj.name and await data_scope_dao.get_by_name(db, obj.name):
            raise errors.ConflictError(msg=t('error.data_scope.already_exists'))
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_data_scope_id(db, background_tasks, [pk])
        return await data_scope_dao.update(db, pk, obj)

    async def update_data_scope_rule(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        pk: int,
        rule_ids: UpdateDataScopeRuleParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        更新数据范围规则

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param pk: 范围 ID
        :param rule_ids: 规则 ID 列表
        :param operator: 操作人
        :return:
        """
        self._check_operator(operator)
        data_scope = await data_scope_dao.get(db, pk)
        if not data_scope:
            raise errors.NotFoundError(msg=t('error.data_scope.not_found'))
        if rule_ids.rules:
            rules = await data_rule_dao.get_all_by_ids(db, list(set(rule_ids.rules)))
            if {rule.id for rule in rules} != set(rule_ids.rules):
                raise errors.NotFoundError(msg=t('error.data_rule.not_found'))
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_data_scope_id(db, background_tasks, [pk])
        return await data_scope_dao.update_rules(db, pk, rule_ids)

    async def delete(
        self,
        *,
        db: AsyncSession,
        background_tasks: BackgroundTasks,
        obj: DeleteDataScopeParam,
        operator: GetUserInfoWithRelationDetail,
    ) -> int:
        """
        批量删除数据范围

        :param db: 数据库会话
        :param background_tasks: FastAPI 后台任务
        :param obj: 范围 ID 列表
        :param operator: 操作人
        :return:
        """
        self._check_operator(operator)
        # 🔴 先查要清哪些人、再写（#472）：见 `user_cache_manager` 类注释「锁顺序」那段
        await user_cache_manager.clear_by_data_scope_id(db, background_tasks, obj.pks)
        return await data_scope_dao.delete(db, obj.pks)


data_scope_service: DataScopeService = DataScopeService()
