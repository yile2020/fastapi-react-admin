"""兼容别名（#513 搬到了 `plugin/mcp/model`），2.0 删。

模型收集按「类定义在哪个模块」认（`get_model_objects`），这里再导出不会让它们被当成 AI 插件的模型收两遍。
🔴 刻意是一个**模块**而不是 `model/` 目录：插件校验器见到 `model/` 目录就要求带建表 / 删表 SQL，
而这个插件已经没有自己的表了（#514 删了 `ai_conversation` / `ai_message` / `ai_provider`）。
"""

from backend.plugin.mcp.model import AiToolInvocation

# `AiMcpClient` 没有别名可给：#515 把 `ai_mcp_client` 表并进了能力开放的应用（`plugin/open/model/app.py` 的 `mcp_*` 列）
__all__ = ['AiToolInvocation']
