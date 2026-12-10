"""应用上的 MCP（#515）：`/api/v1/open-apps/{pk}/mcp`。

挂在 mcp 插件里而不是 open 插件：MCP 的校验（工具注册表、写工具）在这边，而 mcp 依赖 open、反过来不行。
权限码沿用原「MCP 凭据」页的 `mcp:client:*`（按钮挪到了「应用管理」下面）：管 MCP 的人不因为合并就能管开放接口，反之亦然
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request

from backend.common.response.response_schema import ResponseModel, ResponseSchemaModel, response_base
from backend.common.security.permission import RequestPermission
from backend.common.security.rbac import DependsRBAC
from backend.database.db import CurrentSessionTransaction
from backend.plugin.mcp.schema.mcp_client import EnableOpenAppMcpParam, IssuedAiMcpToken, UpdateOpenAppMcpParam
from backend.plugin.mcp.service.mcp_client_service import mcp_access_service

router = APIRouter()


@router.post(
    '/{pk}/mcp',
    summary='给能力开放应用开通 MCP（明文令牌只在这次响应里出现）',
    dependencies=[Depends(RequestPermission('mcp:client:add')), DependsRBAC],
)
async def enable_open_app_mcp(
    request: Request,
    db: CurrentSessionTransaction,
    pk: Annotated[int, Path(description='应用 ID')],
    obj: EnableOpenAppMcpParam,
) -> ResponseSchemaModel[IssuedAiMcpToken]:
    data = await mcp_access_service.enable(db=db, pk=pk, obj=obj, operator=request.user)
    return response_base.success(data=data)


@router.put(
    '/{pk}/mcp',
    summary='修改能力开放应用的 MCP 配置',
    dependencies=[Depends(RequestPermission('mcp:client:edit')), DependsRBAC],
)
async def update_open_app_mcp(
    request: Request,
    db: CurrentSessionTransaction,
    pk: Annotated[int, Path(description='应用 ID')],
    obj: UpdateOpenAppMcpParam,
) -> ResponseModel:
    await mcp_access_service.update(db=db, pk=pk, obj=obj, operator=request.user)
    return response_base.success()


@router.post(
    '/{pk}/mcp/token',
    summary='重新生成能力开放应用的 MCP 令牌（旧令牌立即失效）',
    dependencies=[Depends(RequestPermission('mcp:client:edit')), DependsRBAC],
)
async def rotate_open_app_mcp_token(
    request: Request, db: CurrentSessionTransaction, pk: Annotated[int, Path(description='应用 ID')]
) -> ResponseSchemaModel[IssuedAiMcpToken]:
    data = await mcp_access_service.rotate(db=db, pk=pk, operator=request.user)
    return response_base.success(data=data)


@router.delete(
    '/{pk}/mcp',
    summary='撤销能力开放应用的 MCP（令牌立即失效，开放接口不受影响）',
    dependencies=[Depends(RequestPermission('mcp:client:del')), DependsRBAC],
)
async def revoke_open_app_mcp(
    request: Request, db: CurrentSessionTransaction, pk: Annotated[int, Path(description='应用 ID')]
) -> ResponseModel:
    await mcp_access_service.revoke(db=db, pk=pk, operator=request.user)
    return response_base.success()
