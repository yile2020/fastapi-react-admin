from fastapi import APIRouter

from backend.core.conf import settings
from backend.plugin.mcp.api.v1.app_mcp import router as app_mcp_router
from backend.plugin.mcp.api.v1.confirm import router as confirm_router
from backend.plugin.mcp.api.v1.mcp_client import router as mcp_client_router
from backend.plugin.mcp.api.v1.tool import router as tool_router
from backend.plugin.mcp.core.registry import load_builtin_tools

_V1 = settings.FASTAPI_API_V1_PATH

v1 = APIRouter()

current = APIRouter(prefix=f'{_V1}/mcp')
current.include_router(tool_router, prefix='/tools', tags=['MCP 工具'])
# 旧的「MCP 凭据」管理接口（#515 起 deprecated，读写落到能力开放的应用上），2.0 删
current.include_router(mcp_client_router, prefix='/clients', tags=['MCP 凭据（旧接口）'])
current.include_router(confirm_router, prefix='/confirm', tags=['写操作确认'])

# 1.2 及以前的路径（#521）：旧前端（桌面端安装包里打包的那份）和已经发出去的确认链接还在打它们。
# 新旧并存一个 minor，标成 deprecated（契约里还在，旧客户端的类型照常生成），2.0 删
legacy = APIRouter(prefix=f'{_V1}/ai', deprecated=True)
legacy.include_router(tool_router, prefix='/tools', tags=['MCP 工具（旧路径）'])
legacy.include_router(mcp_client_router, prefix='/mcp-clients', tags=['MCP 凭据（旧路径）'])
legacy.include_router(confirm_router, prefix='/chat/tools/confirm', tags=['写操作确认（旧路径）'])

# 应用上的 MCP（#515）：外部系统只在「能力开放 → 应用管理」登记一次
apps = APIRouter(prefix=f'{_V1}/open-apps')
apps.include_router(app_mcp_router, tags=['能力开放应用 · MCP'])

v1.include_router(current)
v1.include_router(apps)
v1.include_router(legacy)

# 在路由装配时把内置工具注册进来。
# ⚠️ 放这里而不是某个 startup 钩子：插件加载器一定会 import 这个模块，
# 而"没被 import 的工具等于不存在"的表现是「我没有这个能力」——不报错。
load_builtin_tools()
