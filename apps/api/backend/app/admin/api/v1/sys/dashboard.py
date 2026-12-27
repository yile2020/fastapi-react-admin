from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response

from backend.app.admin.schema.dashboard_default import (
    DashboardDraft,
    DashboardRevision,
    PublishedDashboard,
    SaveDashboardDraft,
)
from backend.app.admin.service import dashboard_default_service, dashboard_service
from backend.common.build_info import build_info
from backend.common.response.response_schema import ResponseModel, ResponseSchemaModel, response_base
from backend.common.schema import IanaTimeZone
from backend.common.security.jwt import DependsJwtAuth, DependsSuperUser
from backend.common.security.permission import RequestAnyPermission, RequestPermission
from backend.common.security.rbac import DependsRBAC
from backend.database.db import CurrentSession, CurrentSessionTransaction

router = APIRouter()

# 工作台「系统运行」区（#202）。三块各一个接口：一块挂了只影响那一张卡片


@router.get('/attention', summary='需要你留意的异常（按各条目自己的权限过滤）', dependencies=[DependsJwtAuth])
async def get_attention(
    request: Request,
    db: CurrentSession,
    tz: Annotated[IanaTimeZone | None, Query(description='按哪个时区算「今天」，不传 = 服务端时区')] = None,
) -> ResponseModel:
    # 只挂登录：一个总权限码挡不住「看得到定时任务、看不到 Webhook」这种组合，过滤在 service 里逐条做
    return response_base.success(data=await dashboard_service.attention(db, request.user, tz=tz))


@router.get('/services', summary='服务状态 + 在线会话（按端）', dependencies=[DependsSuperUser])
async def get_services() -> ResponseModel:
    # 超管：在线会话来自会话索引，和在线用户页（`/monitors/sessions`）同一个门槛
    return response_base.success(data=await dashboard_service.services())


@router.get('/about', summary='后端版本号 + 提交号（「关于」弹窗用）', dependencies=[DependsJwtAuth])
async def get_about() -> ResponseModel:
    # 只挂登录：这两个值在不鉴权的 `/health/status` 里本来就有，没有可藏的。单开一条是因为那条的地址
    # 随部署形态变（经 nginx 是 `/api/health/status`，直连后端是 `/health/status`），前端拼不出一个到处都对的
    return response_base.success(data=build_info())


@router.get(
    '/visits',
    summary='近 N 天每天的登录成功 / 失败次数',
    dependencies=[Depends(RequestPermission('log:login:list')), DependsRBAC],
)
async def get_visits(
    db: CurrentSession,
    days: Annotated[int, Query(ge=1, le=dashboard_service.VISITS_MAX_DAYS, description='看几天（含今天）')] = 14,
    tz: Annotated[IanaTimeZone | None, Query(description='按哪个时区切「哪一天」，不传 = 服务端时区')] = None,
) -> ResponseModel:
    return response_base.success(data=await dashboard_service.visits(db, days=days, tz=tz))


@router.get('/default', summary='当前已发布工作台（未发布时布局为空）', dependencies=[DependsJwtAuth])
async def get_dashboard_default(
    db: CurrentSession, request: Request, response: Response
) -> ResponseSchemaModel[PublishedDashboard]:
    response.headers['Cache-Control'] = 'private, no-store'
    return response_base.success(data=await dashboard_default_service.published(db, user=request.user))


@router.delete('/personal', summary='移除本人的工作台覆盖，重新跟随默认', dependencies=[DependsJwtAuth])
async def reset_dashboard(db: CurrentSessionTransaction, request: Request) -> ResponseSchemaModel[PublishedDashboard]:
    return response_base.success(data=await dashboard_default_service.reset(db, user=request.user))


@router.get(
    '/draft',
    summary='读取或预览工作台草稿',
    dependencies=[Depends(RequestAnyPermission('sys:dashboard:edit', 'sys:dashboard:publish')), DependsRBAC],
)
async def get_dashboard_draft(db: CurrentSession, response: Response) -> ResponseSchemaModel[DashboardDraft]:
    response.headers['Cache-Control'] = 'private, no-store'
    return response_base.success(data=await dashboard_default_service.draft(db))


@router.put(
    '/draft',
    summary='保存工作台草稿',
    dependencies=[Depends(RequestPermission('sys:dashboard:edit')), DependsRBAC],
)
async def save_dashboard_draft(
    db: CurrentSessionTransaction, obj: SaveDashboardDraft
) -> ResponseSchemaModel[DashboardDraft]:
    return response_base.success(data=await dashboard_default_service.save(db, obj))


@router.post(
    '/publish',
    summary='按版本发布已保存的工作台草稿',
    dependencies=[Depends(RequestPermission('sys:dashboard:publish')), DependsRBAC],
)
async def publish_dashboard(
    db: CurrentSessionTransaction, request: Request, obj: DashboardRevision
) -> ResponseSchemaModel[DashboardDraft]:
    return response_base.success(
        data=await dashboard_default_service.publish(db, revision=obj.revision, user_id=request.user.id)
    )
