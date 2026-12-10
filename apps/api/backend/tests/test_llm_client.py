"""`common/llm/client.py`（业务里调一次模型用，#511）的守卫：流式解析 · 失败重试 · 给人看的错误文案。

#514 删网页对话时从 `plugin/ai/tests/` 挪过来（`test_ai_llm_retry` · `test_ai_engine_security` 的流式解析 ·
`test_ai_provider_errors` 的 `user_facing_error`）：
客户端留着（审批预审 / 填单 / 设计器生成在用），它的测试不能跟着对话一起删。

重试只在还没吐出内容之前（连接失败 / 超时 / 408 · 409 · 429 · 5xx，同 openai SDK 的判据）；
流开始之后不重来 —— 前半截已经推给调用方了。不连真网关：`_client` 换成 MockTransport。
"""

import asyncio
import json

from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
import pytest

from backend.common.exception import errors
from backend.common.llm import client as client_mod
from backend.common.llm.client import (
    CONNECT_FAILED,
    OpenAICompatClient,
    _parse_sse_line,
    accumulate_tool_calls,
    user_facing_error,
)


def _sse(text: str) -> bytes:
    chunk = {'choices': [{'delta': {'content': text}, 'finish_reason': None}]}
    return f'data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n'.encode()


def _client(monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response], retries: int):
    monkeypatch.setattr(client_mod.asyncio, 'sleep', _no_sleep)
    c = OpenAICompatClient(base_url='http://gw/v1', api_key='k', model='m', max_retries=retries)
    monkeypatch.setattr(c, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    return c


async def _no_sleep(_seconds: float) -> None:  # ruff: ignore[unused-async] - 替身要和 asyncio.sleep 一样是协程
    return None


def _collect(c: OpenAICompatClient) -> str:
    async def go() -> str:
        return ''.join([d.text async for d in c.stream_chat([{'role': 'user', 'content': 'hi'}])])

    return asyncio.run(go())


def test_retries_a_503_then_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[int] = []

    def handler(_req: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(503, text='busy') if len(calls) == 1 else httpx.Response(200, content=_sse('好'))

    assert _collect(_client(monkeypatch, handler, retries=1)) == '好'
    assert len(calls) == 2


def test_retries_a_connect_error_then_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[int] = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ConnectError('refused', request=req)
        return httpx.Response(200, content=_sse('好'))

    assert _collect(_client(monkeypatch, handler, retries=2)) == '好'
    assert len(calls) == 2


@pytest.mark.parametrize(('status', 'retries', 'expected_calls'), [(503, 0, 1), (503, 2, 3), (400, 3, 1), (401, 3, 1)])
def test_gives_up_after_the_configured_count_and_never_retries_a_client_error(
    monkeypatch: pytest.MonkeyPatch, status: int, retries: int, expected_calls: int
) -> None:
    calls: list[int] = []

    def handler(_req: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(status, text='nope')

    with pytest.raises(errors.ServerError):
        _collect(_client(monkeypatch, handler, retries=retries))
    assert len(calls) == expected_calls


class _BreaksMidStream(httpx.AsyncByteStream):
    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield _sse('前半截').split(b'data: [DONE]')[0]
        raise httpx.ReadTimeout('stalled')


def test_no_retry_once_output_has_started(monkeypatch: pytest.MonkeyPatch) -> None:
    """吐过字之后超时：报超时，不重来（重来会把「前半截」再推一遍）"""
    calls: list[int] = []
    seen: list[str] = []

    def handler(_req: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(200, stream=_BreaksMidStream())

    c = _client(monkeypatch, handler, retries=3)

    async def go() -> None:
        async for d in c.stream_chat([{'role': 'user', 'content': 'hi'}]):  # 逐条收：抛错前收到的要留着
            seen.append(d.text)  # ruff: ignore[manual-list-comprehension]

    with pytest.raises(errors.ServerError):
        asyncio.run(go())
    assert (len(calls), seen) == (1, ['前半截'])


@pytest.mark.parametrize(
    'exc',
    [httpx.ConnectTimeout('slow connect'), httpx.ReadTimeout('no first byte'), httpx.RemoteProtocolError('gw dropped')],
)
def test_transport_errors_before_any_output_are_retried(monkeypatch: pytest.MonkeyPatch, exc: Exception) -> None:
    """同 openai SDK：出字之前的超时 / 网络错误 / 对端断连都重试（PR #509 评审：原来只认 ConnectError / ReadTimeout）"""
    calls: list[int] = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            exc.request = req  # type: ignore[attr-defined]
            raise exc
        return httpx.Response(200, content=_sse('好'))

    assert _collect(_client(monkeypatch, handler, retries=1)) == '好'
    assert len(calls) == 2


class _Tracked(httpx.AsyncByteStream):
    def __init__(self, closed: list[bool]) -> None:
        self.closed = closed

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield _sse('一').split(b'data: [DONE]')[0]
        yield _sse('二').split(b'data: [DONE]')[0]

    async def aclose(self) -> None:
        self.closed.append(True)


def test_closing_the_stream_early_closes_the_http_response_right_away(monkeypatch: pytest.MonkeyPatch) -> None:
    """调用方提前关流（切会话）时，上游连接要当场收尾，不能等 GC（PR #509 评审实测：包一层生成器后晚了一拍）。
    变异：去掉 aclosing → 红。
    """
    closed: list[bool] = []
    c = _client(monkeypatch, lambda _req: httpx.Response(200, stream=_Tracked(closed)), retries=1)

    async def go() -> None:
        gen = c.stream_chat([{'role': 'user', 'content': 'hi'}])
        first = await gen.__anext__()
        assert first.text == '一'
        await gen.aclose()
        assert closed == [True], 'aclose 返回时 HTTP 响应还没关'

    asyncio.run(go())


class TestStreamParsing:
    def test_tool_call_fragments_are_concatenated(self) -> None:
        """🔴 OpenAI 把一次工具调用拆成多个 delta 发，arguments 是被切碎的字符串。

        每个 delta 当成一次独立调用的话，表现是"模型调用了 N 次工具、
        每次参数都是残缺 JSON"，而错误会被当成模型的锅。
        """
        buffer: dict[int, dict[str, Any]] = {}
        accumulate_tool_calls(
            buffer, [{'index': 0, 'id': 'call_1', 'function': {'name': 'role_list', 'arguments': '{"a"'}}]
        )
        accumulate_tool_calls(buffer, [{'index': 0, 'function': {'arguments': ':1}'}}])
        assert buffer[0] == {'id': 'call_1', 'name': 'role_list', 'arguments': '{"a":1}'}

    def test_parallel_tool_calls_keep_separate_slots(self) -> None:
        buffer: dict[int, dict[str, Any]] = {}
        accumulate_tool_calls(
            buffer,
            [
                {'index': 0, 'id': 'a', 'function': {'name': 'role_list', 'arguments': '{}'}},
                {'index': 1, 'id': 'b', 'function': {'name': 'dept_list', 'arguments': '{}'}},
            ],
        )
        assert buffer[0]['name'] == 'role_list'
        assert buffer[1]['name'] == 'dept_list'

    @pytest.mark.parametrize('line', ['', ': ping', 'data: [DONE]', 'event: message'])
    def test_non_data_lines_are_skipped(self, line: str) -> None:
        """空行 / 心跳 / [DONE] 当 JSON 解析会在对话中途抛异常，而上一秒还在正常出字"""
        assert _parse_sse_line(line) is None

    def test_malformed_json_is_skipped_not_raised(self) -> None:
        assert _parse_sse_line('data: {not json') is None


SECRET = 'INTERNAL-ONLY-7f3a'


class _UpstreamHTTPError(Exception):
    """带 `status_code`、`str()` 里带着上游响应体 —— httpx / openai 的 HTTP 错误都是这个形状"""

    def __init__(self, status_code: int, body: Any) -> None:
        super().__init__(f'status_code: {status_code}, body: {body}')
        self.status_code = status_code


class TestUserFacingError:
    """审批预审 / 填单 / 设计器的兜底都走它：上游异常的 `str()` 里带着响应体（内网地址、密钥回显）"""

    def test_http_error_keeps_the_status_drops_the_body(self) -> None:
        e = _UpstreamHTTPError(500, {'error': SECRET})
        assert SECRET in str(e), '前置：str(e) 本来就带着响应体'
        message = user_facing_error(e)
        assert '500' in message
        assert SECRET not in message

    def test_connect_failure_is_explained(self) -> None:
        cause = httpx.ConnectError('All connection attempts failed')
        assert user_facing_error(cause) == CONNECT_FAILED

    def test_wrapped_connect_failure_is_recognised_through_the_chain(self) -> None:
        """调用方把连接错误包一层再 `raise … from e`：只看最外层的话说的是「RuntimeError」，不是「连不上」"""
        try:
            try:
                raise httpx.ConnectError('All connection attempts failed')
            except httpx.ConnectError as cause:
                raise RuntimeError('llm call failed') from cause
        except RuntimeError as wrapped:
            assert user_facing_error(wrapped) == CONNECT_FAILED

    def test_unknown_exception_text_is_not_shown(self) -> None:
        message = user_facing_error(RuntimeError(f'connect to http://10.0.0.5:9200/{SECRET} failed'))
        assert SECRET not in message
        assert '10.0.0.5' not in message
        assert 'RuntimeError' in message
