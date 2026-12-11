"""预审的审核端口（#512）：换一个不是 LLM 的审核端，整条「预审 → 自动同意」照样走；它给的结论照样要过白名单。

审核端用假的（不调模型），Celery 用假的（同 `test_ai_review.py`）。放闸数据直接给定（同 `test_ai_approve.py`）。
"""

import asyncio

from typing import Any

import pytest

from sqlalchemy import text
from starlette.testclient import TestClient

from backend.app.task.celery import celery_app
from backend.common.i18n import i18n
from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url
from backend.plugin.workflow.service import ai_approve_service, ai_review_service
from backend.plugin.workflow.service.ai_reviewer import ReviewMaterial, ReviewOutcome
from backend.plugin.workflow.tests.test_ai_approve import _after, _define, _flow
from backend.plugin.workflow.tests.test_ai_review import POINTS, Login, Uid, _review, _start
from backend.plugin.workflow.tests.test_ops import _detail
from backend.plugin.workflow.tests.test_timeouts import _no_push  # ruff: ignore[unused-import] —— autouse fixture


class _Engine:
    """一个不是 LLM 的审核端：照剧本给结论，记下收到的材料"""

    def __init__(self, outcome: ReviewOutcome | Exception, *, model: str = 'review-engine-x') -> None:
        self.outcome = outcome
        self.model: str | None = None
        self._name = model
        self.seen: list[ReviewMaterial] = []

    async def review(self, material: ReviewMaterial) -> ReviewOutcome:
        self.model = self._name
        self.seen.append(material)
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """派发出去的 review ID（同 `test_ai_review.py`）"""
    out: list[int] = []
    monkeypatch.setattr(celery_app, 'send_task', lambda name, args: out.append(args[0]))
    return out


@pytest.fixture
def data(monkeypatch: pytest.MonkeyPatch) -> Any:
    """给定放闸看的数据（同 `test_ai_approve.py`）：（建议通过且有结论的单数，其中通过的）"""

    def set_data(samples: int, approved: int) -> None:
        async def fake(_db: Any, *, code: str, model: str | None) -> tuple[int, int]:  # ruff: ignore[unused-async]
            return samples, approved

        monkeypatch.setattr(ai_approve_service, 'pass_record', fake)

    return set_data


@pytest.fixture
def engine(monkeypatch: pytest.MonkeyPatch) -> Any:
    def use(outcome: ReviewOutcome | Exception) -> _Engine:
        fake = _Engine(outcome)
        monkeypatch.setattr(ai_review_service, 'get_reviewer', lambda: fake)
        return fake

    return use


def _row(instance_id: str) -> dict[str, Any]:
    async def go() -> dict[str, Any]:
        db_engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with create_database_async_session(db_engine)() as s:
                row = await s.execute(
                    text(
                        'SELECT status, verdict, reasons, error, model, prompt_tokens, completion_tokens '
                        'FROM wf_ai_review WHERE instance_id = :i ORDER BY id DESC'
                    ),
                    {'i': int(instance_id)},
                )
                return dict(row.first()._mapping)
        finally:
            await db_engine.dispose()

    return asyncio.run(go())


def test_another_reviewer_runs_the_whole_chain_through_to_auto_approval(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    engine: Any,
    data: Any,
) -> None:
    """换掉审核端，触发 / 落库 / 自动同意都不用动：审计记的是审核端报的名字"""
    _define(client, token_headers, 'PYTEST_PORT_OK', _flow(uid))
    pk = _start(client, login, 'PYTEST_PORT_OK')
    fake = engine(
        ReviewOutcome(
            verdict='pass', reasons=[{'field_id': 'f', 'text': '事由清楚'}], prompt_tokens=12, completion_tokens=3
        )
    )
    data(40, 39)
    assert _after(sent[-1]) == 'pass:approved'

    # 材料是业务这边读好交过去的
    assert len(fake.seen) == 1
    assert fake.seen[0].points == POINTS and fake.seen[0].form_data['f'] == '出差', fake.seen[0]

    row = _row(pk)
    assert (row['status'], row['verdict'], row['model']) == ('done', 'pass', 'review-engine-x'), row
    assert (row['prompt_tokens'], row['completion_tokens']) == (12, 3), row
    rec = [r for r in _detail(client, token_headers, pk)['records'] if r['action'] == 'ai_approve']
    assert len(rec) == 1 and rec[0]['actor_name'] == 'review-engine-x', rec


@pytest.mark.parametrize(
    'outcome',
    [
        ReviewOutcome(verdict='approve'),  # 不在三个值里
        ReviewOutcome(verdict='pass', reasons=[{'field_id': None, 'text': ''}]),  # 空理由
        ReviewOutcome(verdict='pass', reasons=[{'field_id': None, 'text': '理由'}] * 11),  # 超过 10 条
        ReviewOutcome(verdict='pass', reasons='都挺好'),  # 形状不对
    ],
)
def test_a_reviewer_outcome_outside_the_whitelist_is_not_trusted(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    engine: Any,
    data: Any,
    outcome: ReviewOutcome,
) -> None:
    """🔴 审核端的结论和模型输出一样不受信任：不合格记 failed（bad_output），更不能拿去自动同意"""
    _define(client, token_headers, 'PYTEST_PORT_BAD', _flow(uid))
    pk = _start(client, login, 'PYTEST_PORT_BAD')
    engine(outcome)
    data(40, 39)
    assert _after(sent[-1]) == 'failed'
    row = _row(pk)
    assert (row['status'], row['error']) == ('failed', 'workflow.ai_review.bad_output'), row
    assert row['model'] == 'review-engine-x', '失败的那次也要记是谁审的'
    assert not [r for r in _detail(client, token_headers, pk)['records'] if r['action'] == 'ai_approve']


def test_a_reason_on_a_field_that_does_not_exist_becomes_an_overall_remark(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], engine: Any, data: Any
) -> None:
    _define(client, token_headers, 'PYTEST_PORT_FIELD', _flow(uid))
    pk = _start(client, login, 'PYTEST_PORT_FIELD')
    engine(ReviewOutcome(verdict='attention', reasons=[{'field_id': 'no_such_field', 'text': '金额偏高'}]))
    data(0, 0)
    _after(sent[-1])
    assert _row(pk)['reasons'] == '[{"field_id": null, "text": "金额偏高"}]'


def test_a_reviewer_that_fails_is_recorded_with_its_name_and_reason(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], engine: Any, data: Any
) -> None:
    """审核端直接抛异常：记 failed、带上它的名字；超时归成 model_timeout（同模型超时，界面上按语言翻）"""
    _define(client, token_headers, 'PYTEST_PORT_FAIL', _flow(uid))
    pk = _start(client, login, 'PYTEST_PORT_FAIL')
    engine(TimeoutError())
    data(40, 39)
    assert _after(sent[-1]) == 'failed'
    row = _row(pk)
    assert (row['status'], row['model'], row['error']) == (
        'failed',
        'review-engine-x',
        'workflow.ai_review.model_timeout',
    )
    got = _review(client, token_headers, pk)
    assert got['error'] == i18n.locales['zh-CN']['workflow']['ai_review']['model_timeout'], got


def test_an_overlong_name_and_odd_token_counts_still_get_written(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], engine: Any, data: Any
) -> None:
    """🔴 审核端报的名字 / token 数原样写库的话，超长或类型不对就在写结论的事务里炸掉，这一行停在 pending"""
    _define(client, token_headers, 'PYTEST_PORT_LONG', _flow(uid))
    pk = _start(client, login, 'PYTEST_PORT_LONG')
    fake = engine(ReviewOutcome(verdict='attention', prompt_tokens='12', completion_tokens=-1))  # type: ignore[arg-type]
    fake._name = 'x' * 200
    data(0, 0)
    assert _after(sent[-1]) == 'attention'
    row = _row(pk)
    assert row['status'] == 'done' and row['model'] == 'x' * 128, row
    assert (row['prompt_tokens'], row['completion_tokens']) == (None, None), row


def test_token_counts_beyond_a_32_bit_column_are_dropped_not_left_pending(
    client: TestClient, token_headers: dict[str, str], login: Login, uid: Uid, sent: list[int], engine: Any, data: Any
) -> None:
    """🔴 `wf_ai_review.prompt_tokens` / `completion_tokens` 是 32 位 Integer：2**31 是非负整数、原来照记，
    写结论时溢出 —— 那一步不在 try 里，这一行停在 pending 直到 10 分钟超时（合并后复查）"""
    _define(client, token_headers, 'PYTEST_PORT_HUGE', _flow(uid))
    pk = _start(client, login, 'PYTEST_PORT_HUGE')
    engine(ReviewOutcome(verdict='attention', prompt_tokens=2**31, completion_tokens=2**31 - 1))
    data(0, 0)
    assert _after(sent[-1]) == 'attention'
    row = _row(pk)
    assert row['status'] == 'done', row
    assert (row['prompt_tokens'], row['completion_tokens']) == (None, 2**31 - 1), row


def test_a_reviewer_that_cannot_even_be_built_fails_on_the_spot(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    data: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """外部审核端在构造时就发现没配好：当场记 failed，不能停在 pending 等 10 分钟"""
    _define(client, token_headers, 'PYTEST_PORT_BUILD', _flow(uid))
    pk = _start(client, login, 'PYTEST_PORT_BUILD')

    def broken() -> Any:
        raise RuntimeError('审核引擎地址没配')

    monkeypatch.setattr(ai_review_service, 'get_reviewer', broken)
    data(0, 0)
    assert _after(sent[-1]) == 'failed'
    row = _row(pk)
    assert (row['status'], row['model'], row['error']) == ('failed', None, '审核引擎地址没配'), row


def test_the_connection_is_released_while_the_reviewer_works(
    client: TestClient,
    token_headers: dict[str, str],
    login: Login,
    uid: Uid,
    sent: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """🔴 等审核端时会话里不能开着事务：预审最多等 240 秒，开着就一直占一个连接（池子 30 个）"""
    _define(client, token_headers, 'PYTEST_PORT_CONN', _flow(uid))
    _start(client, login, 'PYTEST_PORT_CONN')
    sessions: list[Any] = []
    states: list[bool] = []

    class _Watching(_Engine):
        async def review(self, material: ReviewMaterial) -> ReviewOutcome:
            states.append(sessions[-1].in_transaction())
            return await super().review(material)

    monkeypatch.setattr(ai_review_service, 'get_reviewer', lambda: _Watching(ReviewOutcome(verdict='attention')))

    async def go() -> str:
        db_engine = create_database_async_engine(get_database_url(unittest=True))
        factory = create_database_async_session(db_engine)

        def tracking() -> Any:
            sessions.append(factory())
            return sessions[-1]

        try:
            return await ai_review_service.run_review(tracking, sent[-1])
        finally:
            await db_engine.dispose()

    assert asyncio.run(go()) == 'attention'
    assert states == [False], '等审核端时会话里还开着事务'
