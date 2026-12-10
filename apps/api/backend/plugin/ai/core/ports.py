"""工具层类型的兼容别名（#513 搬到了 `plugin/mcp/core/ports.py`）。

🔴 **这里的再导出不能删**：第三方插件在 `from backend.plugin.ai.core.ports import RunContext`
（1.0 兼容约定：插件用到的扩展点不改路径），2.0 再删。新代码从 `backend.plugin.mcp.core.ports` 导入。

网页对话引擎的端口 `AgentRuntimePort` 跟着对话一起删了（#514）。
"""

from backend.plugin.mcp.core.ports import RunContext, ToolCallRequest, ToolSchema, ToolSpec

__all__ = ['RunContext', 'ToolCallRequest', 'ToolSchema', 'ToolSpec']
