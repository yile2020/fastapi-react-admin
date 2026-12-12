"""审批 AI 三处外层超时跟着 `LLM_TIMEOUT` / `LLM_MAX_RETRIES` 走（1.3.0 发版前复查）

`LLM_TIMEOUT` 写的是「单次请求超时」，`LLM_MAX_RETRIES` 写的是「最坏要等 (N+1) × LLM_TIMEOUT」。
原来外层套的是写死的 90 / 90 / 240 秒：默认 120 秒的单次请求，填单和设计器到 90 秒就被掐掉，
两项配置在这三处都不是它写的意思 —— 配大了不生效、配了重试也轮不到。

现在外层 = (N+1) × LLM_TIMEOUT + 重试间隔 + 余量，再受各自的硬顶（nginx / Celery 任务的 300 秒）约束。
"""

import pytest

from backend.common.llm.config import CALL_SLACK_SECONDS, call_timeout
from backend.core.conf import settings
from backend.plugin.workflow.service import ai_design_service, ai_fill_service, ai_review_service


def _all() -> tuple[float, float, float]:
    return ai_fill_service.round_timeout(), ai_design_service.round_timeout(), ai_review_service.model_timeout()


@pytest.mark.parametrize(
    ('timeout', 'retries', 'expected'),
    [
        # 不重试：单次请求超时 + 余量
        (100, 0, 100 + CALL_SLACK_SECONDS),
        # 重试两次：三次请求 + 两次重试前的等待（1、2 秒）+ 余量
        (30, 2, 30 * 3 + 1 + 2 + CALL_SLACK_SECONDS),
    ],
)
def test_outer_timeouts_are_derived_from_the_llm_settings(
    monkeypatch: pytest.MonkeyPatch, timeout: int, retries: int, expected: float
) -> None:
    monkeypatch.setattr(settings, 'LLM_TIMEOUT', timeout)
    monkeypatch.setattr(settings, 'LLM_MAX_RETRIES', retries)
    assert call_timeout(cap=10_000) == expected
    assert _all() == (expected, expected, expected)


def test_the_default_single_request_is_not_cut_short(monkeypatch: pytest.MonkeyPatch) -> None:
    """🔴 默认配置（120 秒 · 重试 1 次）下，一次 100 秒才回来的请求不能被外层掐掉（原来填单 / 设计器 90 秒就掐）"""
    monkeypatch.setattr(settings, 'LLM_TIMEOUT', 120)
    monkeypatch.setattr(settings, 'LLM_MAX_RETRIES', 1)
    assert min(_all()) >= 120


def test_the_hard_ceilings_still_hold(monkeypatch: pytest.MonkeyPatch) -> None:
    """配得再大也不能越过外层：设计器两轮要落在 nginx 的 300 秒里，预审加读附件要落在任务的 300 秒里"""
    monkeypatch.setattr(settings, 'LLM_TIMEOUT', 600)
    monkeypatch.setattr(settings, 'LLM_MAX_RETRIES', 5)
    fill, design, review = _all()
    assert fill < 300
    assert 2 * design < 300
    assert review + ai_review_service.ATTACHMENT_TIMEOUT_SECONDS < 300
