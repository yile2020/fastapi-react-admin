# plugin/ai —— 只剩导入路径的兼容别名（2.0 删）

> 能力型插件（没有路由、没有表、没有配置）。网页对话（引擎 · 会话 · 模型密钥）#514 删了，改由外部 agent 中枢经 MCP 接入（总览 #510）；
> 工具层 #513 起在 [`plugin/mcp`](../mcp/AGENTS.md)。
>
> 这份文件是 [`apps/api` 分册](../../../AGENTS.md) 的**子分册**，Claude Code 读到本目录下的
> 文件时才把它加载进上下文（惰性加载）。跨模块的硬纪律只在根 `CLAUDE.md` 里有一份；
> **新增结论请追加到离代码最近的那一份**。

## 剩下什么、为什么不能删

| 文件 | 转发到 |
|---|---|
| `core/registry.py`（`@ai_tool` 等） | `plugin/mcp/core/registry.py` |
| `core/ports.py`（`RunContext` / `ToolSpec` / `ToolSchema` / `ToolCallRequest`） | `plugin/mcp/core/ports.py` |
| `core/dispatcher.py` · `core/events.py` · `core/permission.py` | `plugin/mcp/core/` 同名文件 |
| `enums.py`（`ToolInvocationStatus`） | `plugin/mcp/enums.py` |
| `model.py`（`AiMcpClient` / `AiToolInvocation`） | `plugin/mcp/model` |

🔴 **2.0 之前一个都不能删**：第三方插件写工具用的是 `from backend.plugin.ai.core.registry import ai_tool`
（`plugin/workflow/ai_tools.py` 也是），1.0 兼容约定里插件扩展点不改路径。新代码从 `backend.plugin.mcp` 导入。

🔴 **`model.py` 刻意是一个模块，不是 `model/` 目录**：插件校验器（`plugin/validator.py`）见到 `model/` 目录就要求带
建表 / 删表 SQL，而这个插件已经没有自己的表。改回目录的话，这个插件当场装不上。
导入路径 `backend.plugin.ai.model` 两种写法都一样。

⚠️ 这个目录还得是一个插件（带 `plugin.toml`）：`plugin/core.py: get_plugins()` 把 `plugin/` 下所有带 `__init__.py` 的目录都当插件，
缺 `plugin.toml` 就报错。老迁移里的 `check_plugin_installed('ai')` 看的也是这个目录在不在。

## #514 删了什么（发版说明的依据）

- 代码：engines · llm（#511 起转发到 `common/llm`）· service · api（`/api/v1/ai/{chat,conversations,providers}`）·
  crud · schema · data_change · 引擎端口 `AgentRuntimePort` · `MessageRole` / `ProviderType`
- 表：`ai_conversation` / `ai_message` / `ai_provider`（迁移 `az000000dropaichat`，会话记录不迁移）
- 菜单：「对话助手」「模型密钥管理」及按钮（`ai:chat:use` / `ai:provider:*`）。「AI 助手」目录：自增主键的库上 MCP 两页还挂在它下面，
  迁移把它**原地改成「MCP 接入」**，不删（见迁移注释）
- 配置：`AI_AGENT_ENGINE` · `AI_MAX_TOOL_ROUNDS` · `AI_ENCRYPT_SECRET_KEY` · `AI_CHAT_RATE_PER_MINUTE` · `AI_CONFIRM_MUTATING_TOOLS`。
  `Settings` 是 `extra='allow'`，老 `.env` 里留着这几行不影响启动
- 依赖：`pydantic-ai-slim`（`openai` 随之移除；`common/llm` 本来就不依赖它们）
- 行为：写操作一律要本人在网页确认（原来本人在网页对话里时可以关掉确认）；`RunContext.user_present` 先留着、不再有效果

还有用的结论挪到了别处：
- 「入口拿到的工具清单里不能有可执行体」→ `plugin/mcp/tests/test_mcp_dispatch_contract.py`（原来守的是引擎，现在守 MCP 网关和以后的入口）
- 流式解析 / 重试 / 报错不带上游响应体 → [`common/llm` 分册](../../common/llm/AGENTS.md)、`tests/test_llm_client.py`
- 工具描述要经真模型验证 → 以后在 agent 中枢那边做（原来用的是被删的引擎）
