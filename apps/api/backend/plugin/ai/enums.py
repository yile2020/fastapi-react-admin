"""兼容别名（#513 搬到了 `plugin/mcp/enums.py`），2.0 删。

网页对话的 `MessageRole` / `ProviderType` 跟着对话删了（#514）。
"""

from backend.plugin.mcp.enums import ToolInvocationStatus

__all__ = ['ToolInvocationStatus']
