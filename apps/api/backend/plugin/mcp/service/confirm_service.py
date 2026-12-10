"""写操作的本人确认（#513 从 `plugin/ai/service/chat_service.py` 搬来）。

dispatcher 遇到要确认的写工具时只**发令牌**（`tool_dispatcher._stage_confirm`，存在 Redis，
记着发起人、工具、参数、入口），不执行；被代表的那个人登录网页、看过预演、点确认，才走到这里真正执行。
MCP 发起的写操作都是这一条路（#514 之前网页对话也是，它用 `on_settled()` 回调把结果写回卡片，跟对话一起删了）。
"""

import json

from collections.abc import AsyncIterator
from typing import Any

from backend.common.exception import errors
from backend.common.log import log
from backend.core.conf import settings
from backend.database.db import async_db_session
from backend.database.redis import redis_client
from backend.plugin.mcp.core.dispatcher import DispatchOutcome, _error_text, tool_dispatcher
from backend.plugin.mcp.core.events import AgentEvent, DoneEvent, ErrorEvent, ToolResultEvent
from backend.plugin.mcp.core.ports import RunContext, ToolCallRequest
from backend.plugin.mcp.core.registry import get_tool


def sse(event: AgentEvent) -> str:
    """一个事件 = 一帧 SSE。

    ⚠️ 结尾必须是**两个**换行，少一个浏览器就一直等下一行、整条流卡住不出字。
    """
    return f'data: {event.model_dump_json()}\n\n'


def _key(token: str) -> str:
    return f'{settings.MCP_CONFIRM_REDIS_PREFIX}:{token}'


async def confirm_stream(*, user: Any, token: str) -> AsyncIterator[str]:
    """用户点了确认之后，真正执行那个变更类工具（SSE：一帧结果 + 一帧结束）。

    令牌是**一次性**的：先消费再执行（同用户批量导入的 `import_token`）。
    顺序反过来的话，执行失败时令牌还在，用户刷新页面能把同一个变更再提交一次。

    顺序是「读 → 验归属 → 抢占 → 执行」，两处都是实测踩出来的
    （`tests/test_ai_confirm.py`）：

    - 🔴 **抢占要原子**：以 `DELETE` 的返回值为准，只有删到的那一个执行。
      原来是「GET 到就算数、再 DELETE」，热连接池下 5 个并发确认 5 个都读到令牌，
      同一个变更执行了 5 次（双击、网络重试、两个标签页都会触发）
    - 🔴 **验归属在抢占之前**：原来先删再比 `user_id`，别人拿到令牌试一次，
      本人再点确认只会看到「已过期」—— 查不出原因的作废
    """
    raw = await redis_client.get(_key(token))
    if not raw:
        yield sse(ErrorEvent(message='确认已过期，请重新发起这个操作', code='confirm_expired'))
        return

    staged = json.loads(raw)
    # 🔴 令牌里记着是谁发起的：换个账号拿到别人的令牌不能执行。
    # 令牌本身是随机的，但"随机"不等于"不会泄露"（日志、截图、转发都可能带出去）
    if staged['user_id'] != str(user.id):
        yield sse(ErrorEvent(message='这个确认不属于当前用户', code='confirm_mismatch'))
        return

    if not await redis_client.delete(_key(token)):
        # 并发的另一次确认已经抢到了 —— 对这一次来说令牌就是用过了
        yield sse(ErrorEvent(message='确认已过期，请重新发起这个操作', code='confirm_expired'))
        return

    spec = get_tool(staged['tool'])
    if spec is None:
        yield sse(ErrorEvent(message='工具不存在', code='tool_missing'))
        return

    async with async_db_session() as db:
        # 升级前 MCP 发的令牌里存的是 '0'（#521 之前用 0 占位），一并当成没有会话
        raw_conversation = staged.get('conversation_id')
        conversation_id = int(raw_conversation) if raw_conversation not in {None, '', '0'} else None
        # channel 原样带回：MCP 发起、网页确认的写操作，审计里仍记作 `mcp:<client>`
        ctx = RunContext(
            user=user,
            conversation_id=conversation_id,
            db=db,
            provider=None,
            channel=staged.get('channel'),
            pinned=staged.get('pinned') or {},
        )
        call = ToolCallRequest(call_id=token, name=staged['tool'], arguments=staged['arguments'])
        try:
            outcome = await tool_dispatcher.dispatch(call, ctx, pre_approved=True)
            await db.commit()
        except Exception as exc:
            await db.rollback()
            ctx.background_tasks.tasks.clear()
            log.exception('确认执行或提交失败')
            outcome = DispatchOutcome(
                kind='failed',
                payload=f'执行失败：{_error_text(exc)}',
                summary='操作未提交',
            )
        else:
            try:
                await ctx.background_tasks()
            except Exception:
                # The transaction is already committed. A cache invalidation
                # failure must not invite the user to repeat the business write.
                log.exception('确认提交后任务失败')

    ok = outcome.kind == 'ok'
    detail = None if ok else outcome.payload[:300]

    yield sse(ToolResultEvent(call_id=token, name=call.name, ok=ok, summary=outcome.summary, detail=detail))
    yield sse(DoneEvent())


async def get_pending_confirm(*, user: Any, token: str) -> dict[str, Any]:
    """给网页确认页读一个待确认的调用（**只读，不消费令牌**）。

    🔴 只给令牌的主人看：MCP 发起的确认链接会经过外部系统、聊天记录、邮件，
    别人拿到链接也只能看到「这不是你的确认」，看不到要改什么。
    """
    raw = await redis_client.get(_key(token))
    if not raw:
        raise errors.NotFoundError(msg='确认已过期或已经处理过，请重新发起这个操作')
    staged = json.loads(raw)
    if staged['user_id'] != str(user.id):
        raise errors.ForbiddenError(msg='这个确认不属于当前登录的用户')
    return {
        'tool': staged['tool'],
        'preview': staged.get('preview') or '',
        'channel': staged.get('channel'),
        'expires_in': max(await redis_client.ttl(_key(token)), 0),
    }
