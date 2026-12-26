from datetime import datetime

import sqlalchemy as sa

from sqlalchemy.orm import Mapped, mapped_column

from backend.common.model import DataClassBase, TimeZone, UniversalText


class DashboardDefault(DataClassBase):
    """全局工作台布局（首次保存草稿时创建唯一一行）"""

    __tablename__ = 'sys_dashboard_default'

    id: Mapped[int] = mapped_column(sa.BigInteger, primary_key=True, autoincrement=False, comment='固定为 1')
    revision: Mapped[int] = mapped_column(comment='每次保存和发布递增的并发令牌')
    draft: Mapped[str] = mapped_column(UniversalText, comment='草稿 JSON')
    version: Mapped[int] = mapped_column(default=0, comment='生效版本，0 表示未发布')
    published: Mapped[str | None] = mapped_column(UniversalText, default=None, comment='生效布局 JSON')
    published_by: Mapped[int | None] = mapped_column(sa.BigInteger, default=None, comment='发布人 ID')
    published_time: Mapped[datetime | None] = mapped_column(TimeZone, default=None, comment='发布时间')
