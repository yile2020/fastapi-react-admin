from datetime import datetime
from typing import Annotated, Any, Literal, Self

from pydantic import ConfigDict, Field, StrictBool, model_validator

from backend.app.admin.schema.user_preference import dump_preference_value
from backend.common.schema import SchemaBase

# 与 cards/registry.ts 对账。每张卡片必须显式声明显隐，不能用漏传来表示隐藏。
CARD_GROUPS = {
    'todo': 'work',
    'initiated': 'work',
    'quick-start': 'work',
    'quick-links': 'work',
    'unread': 'work',
    'notices': 'work',
    'attention': 'system',
    'services': 'system',
    'visits': 'system',
}


class DashboardCard(SchemaBase):
    model_config = ConfigDict(extra='forbid')

    id: str
    group: Literal['work', 'system']
    width: Literal['third', 'half', 'two-thirds', 'full']
    visible: StrictBool


class DefaultLayout(SchemaBase):
    model_config = ConfigDict(extra='forbid')

    v: Literal[1]
    cards: list[DashboardCard] = Field(max_length=len(CARD_GROUPS))
    quick_links: list[Annotated[str, Field(pattern=r'^/[^/\\?#\s][^\\?#\s]*$', max_length=256)]] | None = Field(
        default=None, max_length=64, alias='quickLinks'
    )

    @model_validator(mode='after')
    def validate_snapshot(self) -> Self:
        if {card.id: card.group for card in self.cards} != CARD_GROUPS:
            raise ValueError('工作台卡片缺失、重复、标识未知或分组错误')
        if self.quick_links and len(set(self.quick_links)) != len(self.quick_links):
            raise ValueError('常用入口不能重复')
        dump_preference_value(self.model_dump(exclude_none=True, by_alias=True))
        return self


class DashboardRevision(SchemaBase):
    model_config = ConfigDict(extra='forbid')

    revision: int = Field(ge=0, le=2147483646, strict=True)


class SaveDashboardDraft(DashboardRevision):
    layout: DefaultLayout


# 读路径宽容历史卡片，写和发布路径以当前注册表严格验证。
class PublishedDashboard(SchemaBase):
    version: int
    layout: dict[str, Any] | None


class DashboardDraft(PublishedDashboard):
    revision: int
    published_by: str | None
    published_time: datetime | None
