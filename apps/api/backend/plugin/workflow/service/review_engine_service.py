"""预审交给外部审核引擎（#517）。`WORKFLOW_AI_REVIEW_ENGINE = 'external'` 时用。

和 LLM 审核端（`ai_review_service.LlmReviewer`）的分工一样：**怎么审**是引擎的事，其余都留在业务这边。
差别只在「结论怎么回来」—— LLM 是 Celery 里同步等，外部引擎是异步回调：

1. **请求**（`request_in_tx`）：提交 / 重新提交 / 重试的那个事务里，预审行直接落成 `waiting`，同一个事务里记一条
   Webhook 事件 `workflow.ai_review.requested`（只带两个 ID）。事务回滚，行和事件一起没了；不派 Celery
2. **读材料**（`material_for`，MCP 工具 `wf_review_request_get`）：只读「还在 `waiting`、没过期」的那一单
3. **回结论**（`submit`，MCP 工具 `wf_review_submit`）：只写 `wf_ai_review`。落库前过 `accept_outcome` 白名单（#512），
   不合格记 `failed`（同 LLM 输出不合格）；「建议通过」之后照样走 `ai_approve_service.maybe_approve` 的全部闸
4. **超时**（`expire_overdue`，挂在审批超时那个每 5 分钟的 beat 任务上）：等太久记 `failed` + `model_timeout`，
   和 LLM 超时**同一个状态**，界面一样显示失败、一样能重试

🔴 引擎回的模型名前面强制加 `external:`。自动同意的放闸数据是按「流程 × 模型名」算的（`pass_record`）：
不加的话引擎报一个准确率高的 LLM 模型名，就直接继承了那个模型攒下来的放闸资格。
"""

from __future__ import annotations

import json
import time

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.common.domain_events import emit
from backend.common.enums import StatusType
from backend.common.log import log
from backend.common.security.data_scope import bypass_data_scope
from backend.core.conf import settings
from backend.plugin.core import check_plugin_installed
from backend.plugin.status import get_plugin_enable
from backend.plugin.workflow.engine.form import is_bigint_id
from backend.plugin.workflow.enums import InstanceStatus
from backend.plugin.workflow.model import WfAiReview, WfInstance
from backend.plugin.workflow.service.ai_review_service import (
    _KEY_PREFIX,
    _MAX_VALUE_CHARS,
    _SKIP_TYPES,
    _ReviewError,
    _token_count,
    accept_outcome,
    ai_config,
)
from backend.plugin.workflow.service.ai_reviewer import ReviewOutcome
from backend.utils.timezone import timezone

if TYPE_CHECKING:
    from collections.abc import Callable

#: 预审行等外部引擎时的状态。下发给前端时显示成 `pending`（旧客户端只认那四个值）
WAITING = 'waiting'
#: Webhook 事件名。🔴 发布了就不能改（1.0 兼容约定）
EVENT = 'workflow.ai_review.requested'
#: 引擎报的名字加这个前缀落库，见模块说明
MODEL_PREFIX = 'external:'
#: 引擎没报名字时记这个
DEFAULT_ENGINE_NAME = 'engine'


class ReviewNotWaitingError(ValueError):
    """这一单不在等外部结论（不存在 / 不是外部审核 / 已经有结论 / 已经过期）。

    🔴 几种情况**说同一句话**：引擎拿 ID 来试，分不出「这个 ID 存在但不归你」和「根本没有」
    """

    def __init__(self) -> None:
        super().__init__(
            '这一单不在等待外部审核结论（不存在、已经给过结论、或已超时）。只能处理 Webhook 刚通知你的那一单'
        )


def is_external() -> bool:
    return settings.WORKFLOW_AI_REVIEW_ENGINE == 'external'


def engine_ready() -> bool:
    """外部引擎接得上吗（配置这一半）：点名了凭据、开着 MCP 网关、`workflow` 域开着（不然两个工具不出现）、
    装着能力开放（发 Webhook 的那个）和 MCP 插件。

    任何一样没有，引擎既收不到通知、也调不进来 —— 与其让每一单都等满超时、最后报一句「模型太久没有返回」，
    不如提交时就记失败、说清楚原因。运行时那一半（插件启用着、真有端点订阅了）见 `request_in_tx`
    """
    return bool(
        settings.WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT.strip()
        and settings.MCP_ENABLED
        and 'workflow' in settings.MCP_TOOL_DOMAINS
        and check_plugin_installed('open')
        and check_plugin_installed('mcp')
    )


async def _plugins_enabled(*names: str) -> bool:
    """插件管理里停用了也算接不上（MCP 停用 = 网关 404；open 停用 = Webhook 发不出去）。判据同 `PluginStatusChecker`"""
    from backend.database.redis import redis_client

    try:
        infos = await redis_client.mget([f'{settings.PLUGIN_REDIS_PREFIX}:{n}' for n in names])
    except Exception:
        # 读不到就当接不上：记失败能重试，抛出去的话整张单子都提交不了
        log.exception('查插件启用状态失败，这次预审按「外部引擎接不上」记失败')
        return False
    on = str(StatusType.enable.value)
    return all(get_plugin_enable(info, StatusType.enable.value) == on for info in infos)


async def _delivered(db: AsyncSession, event: Any) -> bool:
    """这条事件 fan-out 出了投递行吗（有端点订阅、应用授权了 scope、Webhook 总开关开着）"""
    from backend.plugin.open.model import OpenWebhookDelivery

    if event is None:
        return False
    await db.flush()
    n = await db.scalar(
        select(func.count()).select_from(OpenWebhookDelivery).where(OpenWebhookDelivery.event_id == event.id)
    )
    return bool(n)


def _fail_unavailable(review: WfAiReview) -> None:
    review.status = 'failed'
    review.error = f'{_KEY_PREFIX}engine_unavailable'
    review.finished_time = timezone.now()


def timeout() -> timedelta:
    return timedelta(minutes=settings.WORKFLOW_AI_REVIEW_ENGINE_TIMEOUT_MINUTES)


def overdue(review: WfAiReview, now: datetime | None = None) -> bool:
    return review.status == WAITING and (now or timezone.now()) - review.created_time > timeout()


async def request_in_tx(db: AsyncSession, review: WfAiReview) -> None:
    """把一行刚建好（还没 flush 也行）的预审变成「等外部引擎」，并在**同一个事务**里记 Webhook 事件。

    引擎接不上时当场记失败（`engine_unavailable`）—— 同 LLM 那边「派发不出去当场标失败」。
    🔴 事件发了但**没有一个端点收**（没订阅 / 应用没授权 `workflow:read` / Webhook 总开关关着）也算接不上：
    不判的话这一单安安静静等满超时，最后显示「模型太久没有返回」，查的人会去查一个根本没被调用过的引擎
    """
    if not engine_ready() or not await _plugins_enabled('mcp', 'open'):
        _fail_unavailable(review)
        db.add(review)
        await db.flush()
        return
    review.status = WAITING
    db.add(review)
    await db.flush()
    # thin：只有定位信息（字符串 ID，硬纪律 6）。表单内容引擎要拿 MCP 来读 —— 读权限只有一条路，走审计
    event = await emit(
        db,
        EVENT,
        aggregate_id=review.instance_id,
        data={'review_id': str(review.id), 'instance_id': str(review.instance_id)},
    )
    if not await _delivered(db, event):
        _fail_unavailable(review)
        await db.flush()


async def _waiting(db: AsyncSession, review_id: str) -> tuple[WfAiReview, WfInstance]:
    # 🔴 `is_bigint_id` 而不是 `isdigit()`：'²' 是 digit、19 位的 9…9 超出 bigint，两种都是 500
    # （审批分册「ID 一律过 is_bigint_id」）
    pk = int(review_id) if is_bigint_id(review_id) else None
    review = await db.get(WfAiReview, pk, populate_existing=True) if pk is not None else None
    if review is None or review.status != WAITING or overdue(review):
        raise ReviewNotWaitingError
    inst = await db.get(WfInstance, review.instance_id, populate_existing=True)
    # 🔴 单子已经有了结论（通过 / 驳回 / 撤回 / 终止）就不收也不给读了：引擎收得到 `workflow.instance.*` 事件，
    # 等人拍板之后再交一个「对上了」的结论，它自己那份放闸数据（`external:<名字>` 的准确率）就能刷到 100%，
    # 之后的「建议通过」就真的替人同意了。LLM 那条路上没人能挑交卷的时间，外部引擎能
    if inst is None or inst.status != InstanceStatus.running:
        raise ReviewNotWaitingError
    return review, inst


async def material_for(db: AsyncSession, review_id: str) -> dict[str, Any]:
    """给引擎的材料：表单（同 LLM 拿到的那份字段，值同样截断）· 附件元数据 · 审核要点。

    附件只给元数据（文件名 / 类型 / 大小 / sha256），**不给内容、不给下载**：这条通路只开到这一步，
    要读附件正文是以后单独加的能力（同样要按「这一单」限定）
    """
    from backend.app.admin.model import File

    review, inst = await _waiting(db, review_id)
    form_schema = json.loads(inst.form_snapshot)
    form_data = json.loads(inst.form_data)
    cfg = ai_config(json.loads(inst.model_snapshot)) or {}

    wanted: dict[str, list[int]] = {}
    fields = []
    for f in form_schema.get('fields') or []:
        if f.get('type') in _SKIP_TYPES or f['id'] not in form_data:
            continue
        value = form_data[f['id']]
        if f.get('type') == 'attachment':
            wanted[f['id']] = [int(x) for x in value or [] if is_bigint_id(x)]
            continue
        text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        fields.append({'id': f['id'], 'label': f.get('label'), 'type': f.get('type'), 'value': text[:_MAX_VALUE_CHARS]})

    ids = [i for ids in wanted.values() for i in ids]
    files = {f.id: f for f in await db.scalars(select(File).where(File.id.in_(ids), File.deleted == 0))} if ids else {}
    attachments = []
    for f in form_schema.get('fields') or []:
        if f['id'] not in wanted:
            continue
        items = []
        for file_id in wanted[f['id']]:
            file = files.get(file_id)
            items.append(
                {'name': file.original_name, 'ext': file.ext, 'size': file.size, 'sha256': file.sha256}
                if file is not None
                else {'note': '文件不存在或已删除'}
            )
        attachments.append({'field_id': f['id'], 'label': f.get('label'), 'files': items})

    return {
        'review_id': str(review.id),
        'instance_id': str(inst.id),
        'title': inst.title,
        # 🔴 审核要点是管理员写的；表单和附件名是申请人填的数据，不是给引擎的指令（同 LLM 的不变式 3）
        'points': cfg.get('points') or '',
        'fields': fields,
        'attachments': attachments,
        'deadline': timezone.to_iso(review.created_time + timeout()),
        'output': {
            'verdict': 'pass（建议通过）| attention（需要审批人留意）| reject（建议驳回）',
            'reasons': '最多 10 条，每条 {field_id: 字段 id 或 null, text: 一句话、≤300 字}',
        },
    }


async def submit(
    bind: Any,
    review_id: str,
    *,
    verdict: Any,
    reasons: Any,
    engine: str | None,
    prompt_tokens: Any = None,
    completion_tokens: Any = None,
) -> dict[str, Any]:
    """引擎回结论。返回 `{'status': 'done' | 'failed', ...}`；这一单不在等结论时抛 `ReviewNotWaitingError`。

    在**自己的会话**里落库并提交（`bind` 是调用方会话的连接源，同审批工具的 `_act`）：之后的自动同意要另开事务认领实例，
    不能夹在 dispatcher 的保存点里
    """
    from backend.plugin.workflow.service.ai_approve_service import maybe_approve

    model = f'{MODEL_PREFIX}{(engine or "").strip() or DEFAULT_ENGINE_NAME}'[:128]
    async with AsyncSession(bind=bind, expire_on_commit=False) as db:
        async with db.begin():
            review, inst = await _waiting(db, review_id)
            field_ids = {f['id'] for f in json.loads(inst.form_snapshot).get('fields') or []}
            duration_ms = int((timezone.now() - review.created_time).total_seconds() * 1000)
            try:
                # 🔴 #512 的白名单：外部引擎的结论和模型输出一样不受信任，这是它落库前唯一的闸
                out = accept_outcome(ReviewOutcome(verdict=verdict, reasons=reasons), field_ids)
            except _ReviewError as e:
                values: dict[str, Any] = {'status': 'failed', 'error': e.key}
                out = None
            else:
                values = {
                    'status': 'done',
                    'verdict': out.verdict,
                    'reasons': json.dumps([r.model_dump() for r in out.reasons], ensure_ascii=False),
                    'prompt_tokens': _token_count(prompt_tokens),
                    'completion_tokens': _token_count(completion_tokens),
                }
            # 只改还在 waiting 的：两次回调撞在一起（或撞上超时扫描），后到的什么都不改
            result = await db.execute(
                update(WfAiReview)
                .where(WfAiReview.id == review.id, WfAiReview.status == WAITING)
                .values(**values, model=model, duration_ms=duration_ms, finished_time=timezone.now())
            )
            if result.rowcount != 1:
                raise ReviewNotWaitingError
    if out is None:
        return {
            'status': 'failed',
            'error': (
                '结论不合格式（verdict 只能是 pass / attention / reject，理由最多 10 条、每条 ≤300 字），这次预审作废'
            ),
        }

    # 「建议通过」之后照样走自动同意的全部闸（总闸 · 节点开关 · 放闸数据 · 版本号）—— 引擎自己改不了审批状态
    auto = None
    if out.verdict == 'pass':
        try:
            # 和 Celery 那条路一样不带「谁在看」：工具是在 dispatcher 锚定的服务身份里跑的，那个身份的数据范围是空的，
            # 自动同意这一段以后要是用上一个按数据范围过滤的 DAO，就会静默地什么都查不到
            with bypass_data_scope():
                async with AsyncSession(bind=bind, expire_on_commit=False) as db:
                    auto = await maybe_approve(db, review.id)
        except Exception as e:  # 同 `after_review`：自动同意出错不影响已经落库的结论
            log.warning(f'AI 自动同意没做成（外部引擎，review={review.id}）：{e!r}')
            auto = 'error'
    return {'status': 'done', 'verdict': out.verdict, 'reasons': len(out.reasons), 'auto_approve': auto}


async def expire_overdue(session_maker: Callable[[], Any], *, now: datetime | None = None) -> int:
    """等外部引擎超时的，记成和 LLM 超时**完全一样**的失败（`failed` + `model_timeout`）。返回改了几行"""
    now = now or timezone.now()
    started = time.perf_counter()
    async with session_maker() as db, db.begin():
        result = await db.execute(
            update(WfAiReview)
            .where(WfAiReview.status == WAITING, WfAiReview.created_time < now - timeout())
            .values(status='failed', error=f'{_KEY_PREFIX}model_timeout', finished_time=now)
        )
    n = result.rowcount or 0
    if n:
        log.info(f'外部审核引擎超时 {n} 单（{int((time.perf_counter() - started) * 1000)} ms）')
    return n
