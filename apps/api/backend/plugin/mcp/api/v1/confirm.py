"""写操作的本人确认（#513 从 `plugin/ai/api/v1/chat.py` 搬来；#521 起主路径 `/api/v1/mcp/confirm`，
旧路径 `/api/v1/ai/chat/tools/confirm` 并存到 2.0）。

MCP 发起的写操作返回确认链接（`MCP_WEB_BASE_URL/mcp/confirm?token=…`，见 `gateway/server.py`），
本人打开确认页后打这两条。（#514 之前网页对话的确认卡片也打这里，对话已删。）

🔴 **只要登录，不要权限码**（#521，原来要 `ai:chat:use`）：确认是本人批准一件「他自己本来就有权做」的事 ——
令牌只给发起时被代表的那个人用（`confirm_stream` 先验归属），执行时 dispatcher 照样按他的权限码 / 数据范围 /
`is_staff` 重新判。原来的权限码属于网页对话，#514 删对话之后没人有它，确认就永远点不了。
"""

from typing import Annotated, Any

from fastapi import APIRouter, Path, Request
from starlette.responses import StreamingResponse

from backend.common.response.response_schema import ResponseSchemaModel, response_base
from backend.common.security.jwt import DependsJwtAuth
from backend.plugin.mcp.schema.tool import ConfirmToolParam
from backend.plugin.mcp.service.confirm_service import confirm_stream, get_pending_confirm

router = APIRouter()

# SSE 的响应头在第一个字节发出时就定死了，流中途失败**改不了状态码**，错误一律走 `type: "error"` 事件帧
_SSE_HEADERS = {
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    # 关掉 nginx 的响应缓冲，不然结果攒够一块才转发
    'X-Accel-Buffering': 'no',
}


@router.post(
    '',
    summary='确认执行一个变更类工具（SSE 流式）',
    dependencies=[DependsJwtAuth],
)
async def confirm_tool(request: Request, obj: ConfirmToolParam) -> StreamingResponse:
    return StreamingResponse(
        confirm_stream(user=request.user, token=obj.token),
        media_type='text/event-stream',
        headers=_SSE_HEADERS,
    )


@router.get(
    '/{token}',
    summary='查看一个待确认的变更（只读，不消费令牌）',
    dependencies=[DependsJwtAuth],
)
async def get_pending(
    request: Request, token: Annotated[str, Path(description='确认令牌')]
) -> ResponseSchemaModel[dict[str, Any]]:
    return response_base.success(data=await get_pending_confirm(user=request.user, token=token))
