"""预审的「怎么审」端口（#512）。

预审分两半：

- **业务这边**（`ai_review_service.run_review`）：什么时候审、读哪些材料（含附件）、最多等多久、结论合不合格式、
  落到 `wf_ai_review`、要不要据此自动同意、谁看得见 —— 这些都不随「谁来审」变
- **审核端**（这里的 `Reviewer`）：拿到材料，给出结论。Celery 里同步等的实现是调一次 LLM
  （`ai_review_service.LlmReviewer`）。
  外部审核引擎（#517，`review_engine_service`）是异步的：提交时发 Webhook、引擎经 MCP 读材料回结论 ——
  它不实现这个 Protocol，但回来的结论走的是同一道 `accept_outcome` 和同一个自动同意

🔴 **审核端只给建议，不受信任。** 它返回的结论业务这边会再按白名单校验一遍（`ai_review_service.accept_outcome`）：
verdict 不在三个值里、理由超长 / 超条数 → 这次预审作废（`bad_output`）；理由指向不存在的字段 → 降级成整体意见。
换成外部引擎时这一点尤其要紧 —— 它的输出和模型输出一样，不能因为「是我们自己接的系统」就直接落库。

这个文件只放类型，不 import 业务模块：审核端的实现可以在别处，反过来依赖它。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass(frozen=True, slots=True)
class ReviewMaterial:
    """交给审核端的材料。业务这边已经读好、截好了，审核端不再碰数据库"""

    form_schema: dict[str, Any]
    form_data: dict[str, Any]
    points: str
    """审核要点（管理员在流程上写的），可能为空"""
    attachments: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    """附件字段 ID → 读出来的附件（`name` / `text` / `note`，已截断）。附件的内容和表单一样是申请人提供的数据"""


@dataclass(slots=True)
class ReviewOutcome:
    """审核端给的结论。业务这边会再校验一遍（`accept_outcome`），这里的值不保证合格"""

    verdict: Any
    """应当是 `pass` / `attention` / `reject` 之一"""
    reasons: Any = field(default_factory=list)
    """应当是 `[{'field_id': str | None, 'text': str}]`，最多 10 条"""
    prompt_tokens: int | None = None
    completion_tokens: int | None = None


class Reviewer(Protocol):
    """审核端。每次预审新建一个（`get_reviewer()`），可以在实例上存这一次的状态。

    失败语义：
    - 直接抛异常就行，业务这边统一记成 `failed`：`ai_review_service._ReviewError(key)` 存语言包 key、
      按查看人的语言翻；`TimeoutError` 记成 `model_timeout`；其它异常存它的 `msg` / 原文（截 512 字）
    - 超时由业务这边控制（`ai_review_service.model_timeout()`），审核端不用自己再套一层
    """

    model: str | None
    """给出结论的模型 / 引擎名，进审计（不变式 5）。**失败时也会被读**：知道是哪个模型时尽早填上"""

    async def review(self, material: ReviewMaterial) -> ReviewOutcome: ...
