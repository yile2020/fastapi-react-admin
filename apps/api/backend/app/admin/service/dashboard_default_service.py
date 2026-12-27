import json

from typing import NoReturn

from pydantic import ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.admin.crud.crud_menu import SIDEBAR_MENU_TYPES
from backend.app.admin.model import DashboardDefault, UserPreference
from backend.app.admin.schema.dashboard_default import (
    DashboardDraft,
    DefaultLayout,
    PublishedDashboard,
    SaveDashboardDraft,
)
from backend.app.admin.schema.user import GetUserInfoWithRelationDetail
from backend.common.enums import MenuType
from backend.common.exception import errors
from backend.common.i18n import t
from backend.common.security.rbac import collect_effective_menus, user_has_perm
from backend.utils.timezone import timezone


def _conflict() -> NoReturn:
    raise errors.ConflictError(msg=t('error.dashboard.conflict'))


async def published(db: AsyncSession, *, user: GetUserInfoWithRelationDetail) -> PublishedDashboard:
    # 单行主键读，不缓存，也不把草稿或发布人信息带给普通用户。
    row = (
        await db.execute(select(DashboardDefault.version, DashboardDefault.published).where(DashboardDefault.id == 1))
    ).one_or_none()
    if not row or not row.published:
        return PublishedDashboard(version=0, layout=None)
    layout = json.loads(row.published)
    # 不下发受限入口。只裁剪本次响应，个人记录与全局快照都不回写。
    if not user.is_superuser:
        paths = {
            f'/embedded/{m.name}' if m.type == MenuType.embedded else m.path
            for m in collect_effective_menus(user).values()
            if m.type in SIDEBAR_MENU_TYPES and m.display
        }
        if layout.get('quickLinks'):
            layout['quickLinks'] = [p for p in layout['quickLinks'] if p in paths]
        allowed = {'unread', 'quick-links', 'notices'}
        if '/workflow/inbox' in paths:
            allowed.update({'todo', 'initiated', 'quick-start'})
        if user_has_perm(user, 'log:login:list'):
            allowed.update({'attention', 'visits'})
        elif user_has_perm(user, 'task:scheduler:edit') or user_has_perm(user, 'open:webhook:list'):
            allowed.add('attention')
        layout['cards'] = [card for card in layout['cards'] if card['id'] in allowed]
    return PublishedDashboard(version=row.version, layout=layout)


async def draft(db: AsyncSession) -> DashboardDraft:
    row = await db.get(DashboardDefault, 1, populate_existing=True)
    return DashboardDraft(
        revision=row.revision if row else 0,
        version=row.version if row else 0,
        layout=json.loads(row.draft) if row else None,
        published_by=str(row.published_by) if row and row.published_by else None,
        published_time=row.published_time if row else None,
    )


async def save(db: AsyncSession, obj: SaveDashboardDraft) -> DashboardDraft:
    text = obj.layout.model_dump_json(exclude_none=True, by_alias=True)
    if obj.revision == 0:
        # 首次并发创建由固定主键裁决。冲突抛出事务，由 CurrentSessionTransaction 回滚。
        db.add(DashboardDefault(id=1, revision=1, draft=text))
        try:
            await db.flush()
        except IntegrityError:
            _conflict()
    else:
        result = await db.execute(
            update(DashboardDefault)
            .where(DashboardDefault.id == 1, DashboardDefault.revision == obj.revision)
            .values(revision=obj.revision + 1, draft=text)
        )
        if result.rowcount != 1:
            _conflict()
    return await draft(db)


async def publish(db: AsyncSession, *, revision: int, user_id: int) -> DashboardDraft:
    row = await db.get(DashboardDefault, 1)
    if not row or row.revision != revision:
        _conflict()
    try:
        DefaultLayout.model_validate_json(row.draft)
    except ValidationError as exc:
        raise errors.RequestError(msg=t('error.dashboard.invalid')) from exc

    # 同一条有版本条件的 UPDATE 切换快照和全部发布信息。校验期间有人保存或发布也会冲突。
    result = await db.execute(
        update(DashboardDefault)
        .where(DashboardDefault.id == 1, DashboardDefault.revision == revision)
        .values(
            revision=revision + 1,
            version=DashboardDefault.version + 1,
            published=DashboardDefault.draft,
            published_by=user_id,
            published_time=timezone.now(),
        )
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        _conflict()
    return await draft(db)


async def reset(db: AsyncSession, *, user: GetUserInfoWithRelationDetail) -> PublishedDashboard:
    await db.execute(
        delete(UserPreference).where(UserPreference.user_id == user.id, UserPreference.key == 'dashboard.layout')
    )
    return await published(db, user=user)
