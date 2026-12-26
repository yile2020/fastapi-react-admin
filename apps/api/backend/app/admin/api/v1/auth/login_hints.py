from fastapi import APIRouter, Depends
from pyrate_limiter import Duration, Rate

from backend.app.admin.schema.login_hints import GetLoginHints
from backend.common.response.response_schema import ResponseSchemaModel, response_base
from backend.core.conf import settings
from backend.utils.limiter import RateLimiter

router = APIRouter()


@router.get(
    '/login-hints',
    summary='获取登录页提示',
    dependencies=[Depends(RateLimiter(Rate(30, Duration.MINUTE)))],
)
async def get_login_hints() -> ResponseSchemaModel[GetLoginHints]:
    # 🔴 不用登录就能调：只回这四项，别把别的配置加进来。账号和密码缺一个就两个都不回
    demo = bool(settings.DEMO_LOGIN_USERNAME and settings.DEMO_LOGIN_PASSWORD)
    data = GetLoginHints(
        demo_username=settings.DEMO_LOGIN_USERNAME if demo else '',
        demo_password=settings.DEMO_LOGIN_PASSWORD if demo else '',
        contact_url=settings.LOGIN_CONTACT_URL,
        contact_url_en=settings.LOGIN_CONTACT_URL_EN,
    )
    return response_base.success(data=data)
