"""OpenAI 兼容的流式 chat 客户端。

**刻意不引入任何 LLM SDK**：`openai` / `langchain-openai` 带来的东西我们几乎都不用
（它们的会话管理、重试、provider 抽象都要被我们自己那套替换掉），而多一个依赖就是
多一条要跟着升级的链。协议本身只是一个 POST + SSE 解析。

两条约束来自真实的内网网关（参考 `sop2ppt` 的 `app/llm/client.py`），
不实现的话失败方式都极具误导性：

- `verify=False`：内网自签 / 内网 CA 证书，Python 的 certifi 验不过。
  报错是 `SSLCertVerificationError`，看起来像"网关挂了"
- 代理走不走由 `use_proxy` 决定（`trust_env`），**不能写死**：同一个内网网关
  在不同位置的可达路径可能是相反的。实测：本机 WSL 里直连 TCP 全被挡、必须经
  企业代理才通；而 sop2ppt 那台机器上是代理到不了、必须直连。
  配错的表现都是纯超时，看起来像"网关挂了"。默认 `False`（直连）
"""

import asyncio
import contextlib
import json

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import httpx

from backend.common.exception import errors
from backend.common.log import log


@dataclass(slots=True)
class StreamDelta:
    """一次流式增量：要么是正文片段，要么是工具调用的片段，也可能都有"""

    text: str = ''
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    finish_reason: str | None = None
    usage: dict[str, int] | None = None


class OpenAICompatClient:
    """一个供应商配置对应一个客户端实例"""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        timeout: int = 120,
        verify_ssl: bool = True,
        use_proxy: bool = False,
        max_retries: int = 0,
    ) -> None:
        # base_url 必须带 /v1（由配置方保证：供应商表单 / `LLM_BASE_URL` 的校验），这里只做尾斜杠归一
        self.base_url = base_url.rstrip('/')
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        self.verify_ssl = verify_ssl
        self.use_proxy = use_proxy
        #: 供应商配置的「失败重试次数」（#498：原来存了不用）。判据见 `stream_chat`
        self.max_retries = max(0, max_retries)

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            verify=self.verify_ssl,
            trust_env=self.use_proxy,
            timeout=httpx.Timeout(self.timeout, connect=min(30, self.timeout)),
            headers={
                'Authorization': f'Bearer {self.api_key}',
                'Content-Type': 'application/json',
            },
        )

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        *,
        temperature: float = 0.3,
        response_format: dict[str, Any] | None = None,
    ) -> AsyncIterator[StreamDelta]:
        """流式调用 `/chat/completions`。

        :param messages: OpenAI 形状的消息列表
        :param tools: OpenAI function-calling 形状的工具定义；为空则不带这个字段
        :param response_format: 如 `{'type': 'json_object'}`（JSON 模式：服务端约束解码，输出一定是合法 JSON）；
            为空则不带
        """
        payload: dict[str, Any] = {
            'model': self.model,
            'messages': messages,
            'stream': True,
            'temperature': temperature,
            # 要用量就得显式开，否则最后一帧没有 usage。不是所有网关都支持，
            # 不支持的会忽略这个字段（而不是报错），所以带上是安全的
            'stream_options': {'include_usage': True},
        }
        if tools:
            payload['tools'] = tools
            payload['tool_choice'] = 'auto'
        if response_format:
            payload['response_format'] = response_format

        # 🔴 「失败重试次数」只在**还没吐出任何内容之前**生效（#498）：
        # 连接失败 / 超时 / 网络错误 / 408 · 409 · 429 · 5xx，判据照 openai SDK
        # （pydantic-ai 引擎直接交给 SDK 的 `max_retries`）。
        # 差别：SDK 认 `Retry-After`（单次最长 120 秒），这里固定 1、2、4… 秒、最多 8 秒 —— 对话是有人在屏幕前等的。
        # 流已经开始了就不重来：前半截已经推给用户了，再来一遍是重复输出
        attempt = 0
        while True:
            try:
                # aclosing：调用方提前关流（切会话 / break）时当场关掉内层，HTTP 连接跟着收尾 —— 不包的话
                # 内层要等 GC 触发的 asyncgen 终结钩子，晚一拍，事件循环正要结束时可能根本不跑（PR #509 评审实测）
                async with contextlib.aclosing(
                    self._stream_once(payload, can_retry=attempt < self.max_retries)
                ) as deltas:
                    async for delta in deltas:
                        yield delta
            except _RetryableError:
                attempt += 1
                log.warning(f'LLM 网关 {self.base_url} 请求失败，第 {attempt} 次重试')
                await asyncio.sleep(_retry_delay(attempt))
            else:
                return

    async def _stream_once(self, payload: dict[str, Any], *, can_retry: bool) -> AsyncIterator[StreamDelta]:
        """发一次请求。还没吐出内容、又允许重试时，值得重试的失败抛 `_RetryableError`；其余照常翻译成 ServerError"""
        produced = False
        async with self._client() as client:
            try:
                async with client.stream('POST', f'{self.base_url}/chat/completions', json=payload) as response:
                    if response.status_code != 200:
                        body = (await response.aread()).decode('utf-8', errors='replace')
                        log.error(f'LLM 网关 {self.base_url} 返回 {response.status_code}: {body[:500]}')
                        if can_retry and _retryable_status(response.status_code):
                            raise _RetryableError
                        # 把网关的状态码翻译成一句人能懂的话；响应体只进日志（见 `_explain_http_error`）
                        raise errors.ServerError(msg=_explain_http_error(response.status_code))

                    async for line in response.aiter_lines():
                        delta = _parse_sse_line(line)
                        if delta is not None:
                            produced = True
                            yield delta
            except httpx.TransportError as e:
                # 同 openai SDK：连接失败 / 超时 / 网络错误 / 对端协议错误都值得再试一次 —— 但只在还没出字之前
                retryable = isinstance(e, (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError))
                if isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout)):
                    # 🔴 地址只进日志：这句话会经对话的错误帧发给每一个能聊天的普通用户（#317）
                    log.error(f'连不上模型网关 {self.base_url}：{e}')
                if retryable and can_retry and not produced:
                    raise _RetryableError from e
                if isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout)):
                    raise errors.ServerError(msg=CONNECT_FAILED) from e
                if isinstance(e, httpx.TimeoutException):
                    raise errors.ServerError(msg=f'模型响应超时（{self.timeout} 秒）') from e
                raise


CONNECT_FAILED = '连不上模型网关，请检查模型的接口地址和网络（详情见服务端日志）'


class _RetryableError(Exception):
    """网关回了一个值得重试的状态码（只在 `stream_chat` 里用来跳到下一次尝试）"""


def _retryable_status(status: int) -> bool:
    """同 openai SDK 的 `_should_retry`：超时 / 冲突 / 限流 / 服务端错误"""
    return status in (408, 409, 429) or status >= 500


def _retry_delay(attempt: int) -> float:
    """第 n 次重试前等多久：1、2、4… 秒，最多 8 秒"""
    return float(min(2 ** (attempt - 1), 8))


def _explain_http_error(status: int) -> str:
    """把网关 HTTP 状态翻译成面向用户的话。

    🔴 **不带上游响应体、不带地址**（#317）。这句话会回给发起操作的普通用户（审批预审 / 填单 / 设计器生成的报错；
    #514 之前还有网页对话的错误帧）。`base_url` 可以指向任意内网地址，
    回显响应体 = 能读内网服务报错内容的半盲 SSRF。响应体只进服务端日志
    """
    if status == 400:
        return (
            '模型网关拒绝了这个请求（400）：常见原因是模型名不对、或这个模型不支持图片 / 工具调用（详情见服务端日志）'
        )
    if status == 401:
        return 'API Key 无效或已过期，请更新模型配置里的 API Key'
    if status == 404:
        return '接口地址不对：请确认 base_url 带 /v1（例如 https://host/v1）'
    if status == 429:
        return '模型网关限流，请稍后再试'
    return f'模型网关返回 {status}（详情见服务端日志）'


def user_facing_error(e: BaseException) -> str:
    """模型调用失败时**给人看**的那句话。调用方自己先 `log.exception` 留全文。

    🔴 不要把 `str(e)` 直接给人（#317）：HTTP 错误的 `str` 里带着上游响应体，httpx 的连接错误里可能带地址，
    未知异常里可能是 SQL。认得出的翻成人话，认不出的只说类型
    """
    if isinstance(e, errors.BaseExceptionError):
        # 自己抛的（`stream_chat` 里那几句）：本来就是给人看的
        return str(e.msg)
    # 顺着异常链按**类型**认，不只看最外层：调用方把 httpx 的连接 / 超时错误包一层再 `raise … from e` 时照样认得出
    # （#514 之前 pydantic-ai 引擎就是这么包的，同一次断网两个引擎两种说法）
    for cause in _chain(e):
        status = getattr(cause, 'status_code', None)
        if isinstance(status, int):
            return _explain_http_error(status)
        if isinstance(cause, (httpx.TimeoutException, TimeoutError)):
            return '模型响应超时，请稍后再试'
        if isinstance(cause, (httpx.ConnectError, ConnectionError)):
            return CONNECT_FAILED
    return f'模型调用失败（{type(e).__name__}），详情见服务端日志'


def _chain(e: BaseException) -> list[BaseException]:
    seen: list[BaseException] = []
    current: BaseException | None = e
    while current is not None and current not in seen and len(seen) < 8:
        seen.append(current)
        current = current.__cause__ or current.__context__
    return seen


def _parse_sse_line(line: str) -> StreamDelta | None:
    """解析一行 SSE。

    ⚠️ 空行、注释行（`:` 开头的心跳）、`[DONE]` 都要安静跳过 ——
    把它们当成 JSON 解析会在对话中途抛异常，而上一秒还在正常出字。
    """
    if not line or not line.startswith('data:'):
        return None
    data = line[5:].strip()
    if not data or data == '[DONE]':
        return None

    try:
        chunk = json.loads(data)
    except json.JSONDecodeError:
        log.warning(f'LLM 流式响应里有一行解析不了，已跳过：{data[:200]}')
        return None

    result = StreamDelta()
    if usage := chunk.get('usage'):
        result.usage = {
            'prompt_tokens': usage.get('prompt_tokens', 0),
            'completion_tokens': usage.get('completion_tokens', 0),
        }

    choices = chunk.get('choices') or []
    if not choices:
        # 只带 usage 的收尾帧没有 choices，这是正常的
        return result if result.usage else None

    choice = choices[0]
    delta = choice.get('delta') or {}
    result.text = delta.get('content') or ''
    result.tool_calls = delta.get('tool_calls') or []
    result.finish_reason = choice.get('finish_reason')
    return result


def accumulate_tool_calls(buffer: dict[int, dict[str, Any]], deltas: list[dict[str, Any]]) -> None:
    """把流式的工具调用增量按 `index` 累积进 buffer。

    🔴 **这是整条流式链路里最容易写错的一处。** OpenAI 把一次工具调用拆成多个
    delta 发：`id` 只在第一个片段里出现，`function.arguments` 是**一个字符串被切碎**，
    要按 index 拼回去。常见的错法是每个 delta 当成一次独立调用 ——
    表现是模型"调用了 20 次工具"，每次参数都是残缺的 JSON 片段，
    而解析失败被当成"模型参数填错了"，永远查不到流式解析这一层。
    """
    for item in deltas:
        index = item.get('index', 0)
        slot = buffer.setdefault(index, {'id': '', 'name': '', 'arguments': ''})
        if item_id := item.get('id'):
            slot['id'] = item_id
        function = item.get('function') or {}
        if name := function.get('name'):
            slot['name'] = name
        if (arguments := function.get('arguments')) is not None:
            # 用 += 不是 =：这里收到的是被切碎的片段
            slot['arguments'] += arguments
