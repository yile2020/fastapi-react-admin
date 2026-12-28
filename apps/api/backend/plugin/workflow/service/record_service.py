"""关联记录只允许本人已通过的表单。目录、提交与回显必须使用同一条查询。"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.plugin.workflow.enums import FORM_BIZ_TYPE, InstanceStatus
from backend.plugin.workflow.model import WfInstance


async def records(
    db: AsyncSession, user_id: int, *, ids: list[int] | None = None, keyword: str | None = None, limit: int = 20
) -> list[dict[str, str]]:
    stmt = select(WfInstance.id, WfInstance.title).where(
        WfInstance.initiator_id == user_id,
        WfInstance.biz_type == FORM_BIZ_TYPE,
        WfInstance.status == InstanceStatus.approved,
    )
    if ids is not None:
        if not ids:
            return []
        stmt = stmt.where(WfInstance.id.in_(ids))
    elif keyword:
        stmt = stmt.where(WfInstance.title.contains(keyword, autoescape=True))
    rows = await db.execute(stmt.order_by(WfInstance.id.desc()).limit(limit))
    return [{'id': str(pk), 'title': title} for pk, title in rows]


async def inaccessible(db: AsyncSession, user_id: int, schema: dict, data: dict) -> set[str]:
    """字段可见不代表能看关联目标，即使有监控权限也必须单独查。"""
    refs = {f['id']: data[f['id']] for f in schema.get('fields') or [] if f['type'] == 'relation' and f['id'] in data}
    if not refs:
        return set()
    ids = list({int(v) for v in refs.values()})
    visible = {r['id'] for r in await records(db, user_id, ids=ids, limit=len(ids))}
    return {k for k, v in refs.items() if v not in visible}
