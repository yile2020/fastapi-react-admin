"""应用上 MCP 那一半的「发的人够不够格」（#314 / #372，#515 从 `plugin/mcp` 挪到这里）。

放在 open 插件而不是 mcp 插件：mcp 依赖 open（`depends_on`），反过来不行 —— 而应用的编辑 / 删除（open 的接口）
也要过这道闸：超管开的 MCP，非超管不能借「改应用」把它停掉、改掉或删掉。
"""

import json

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.admin.crud.crud_user import user_dao
from backend.app.admin.model import User
from backend.common.exception import errors
from backend.common.security.data_scope import scoped_to_user
from backend.core.conf import settings
from backend.plugin.open.model import OpenApp


def is_review_engine_client(client_id: str | None) -> bool:
    """这份 MCP 凭据是不是配置点名的外部审核引擎（#517，`WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT`）。

    网关按同一个判据把它认成服务身份（`plugin/mcp/gateway/auth.py: service_for_client`）
    """
    engine = settings.WORKFLOW_AI_REVIEW_ENGINE_MCP_CLIENT.strip()
    return bool(engine) and client_id == engine


def check_review_engine_manageable(client_id: str | None, operator: Any) -> None:
    """🔴 审核引擎凭据只有超管能发 / 改 / 停 / 换令牌 / 撤销 / 删（#517 评审）。

    它读得到每一张等预审的单，而身份只认 `client_id` 这个字符串：配置里点名了一个还不存在的标识，
    有 `mcp:client:add` 的非超管抢先建一份就成了审核引擎。原来借「允许代表超管」这个勾挡
    （#314 那道闸让非超管设不了它），代价是点名一换，这份凭据就成了能代表超管的普通凭据。
    现在它不带任何代表人的配置，这里按标识直接判
    """
    if is_review_engine_client(client_id) and not operator.is_superuser:
        raise errors.ForbiddenError(msg='审核引擎凭据只有超级管理员能管理')


async def check_mcp_grantable(db: AsyncSession, *, act_as: list[str], allow_superuser: bool, operator: Any) -> None:
    """🔴 **发凭据的人自己够不够格**（#314）：凭据能代表谁，不能超出发它的人自己管得着的范围。

    原来只校验「用户名存在、工具存在」：一个被授予 `mcp:client:add` / `edit` 的**非超管**管理员，能发一份
    `act_as=["*"]` + `allow_superuser=true` 的凭据，再带 `X-Acting-User: admin` 调网关 —— 以超管身份跑全部只读工具，
    不受他自己的数据范围限制；凭据开了写的话，确认链接发给的也是被代表的那个人。

    - `allow_superuser` 和 `act_as` 里的 `*` 只有超管能设
    - `act_as` 里点名的人必须在操作者的数据范围内（看不见的人不能被他发凭据代表）。和「不存在」报同一句话：
      分开报就是一个按用户名探测范围外的人在不在的口子

    同一道闸也管「重新生成令牌」：换令牌 = 拿到一把能代表这些人的明文令牌，等于重新发了一次
    """
    if operator.is_superuser:
        return
    if allow_superuser:
        raise errors.ForbiddenError(msg='只有超级管理员能允许凭据代表超级管理员')
    if '*' in act_as:
        raise errors.ForbiddenError(msg='只有超级管理员能发「可代表任何普通用户」（act_as 含 *）的凭据')
    if not act_as:
        return
    # 显式锚定到操作者，不靠 JWT 中间件「反正会设」（AI 分册「行级数据权限由 dispatcher 锚定」同一个理由）
    with scoped_to_user(operator):
        visible = {u.username for u in await user_dao.select_models(db, User.username.in_(act_as), User.deleted == 0)}
    if missing := [n for n in act_as if n not in visible]:
        raise errors.RequestError(msg=f'这些用户名不存在或不在你的数据范围内：{"、".join(missing)}')


def has_mcp(row: OpenApp) -> bool:
    """开通过 MCP（发过令牌）。停用了也算 —— 停用的那份配置照样是某个人发的"""
    return row.mcp_token_sha256 is not None


async def guard_existing_mcp(db: AsyncSession, row: OpenApp, operator: Any) -> None:
    """按**现在的值**过一遍闸：编辑 / 删除应用、改 / 停 / 撤销 MCP、换令牌之前都要过（#372 那条「旧值也要判」）。

    应用的启停、失效时间、限流两边共用（#515），所以「改应用」也能让一份 MCP 凭据失效 ——
    超管发的那份，非超管不能借编辑应用把它停掉
    """
    if not has_mcp(row):
        return
    check_review_engine_manageable(row.mcp_client_id, operator)
    await check_mcp_grantable(
        db, act_as=json.loads(row.mcp_act_as or '[]'), allow_superuser=row.mcp_allow_superuser, operator=operator
    )
