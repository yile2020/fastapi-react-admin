from pydantic import Field

from backend.common.schema import SchemaBase


class GetLoginHints(SchemaBase):
    """登录页提示（#560）。没配的项是空串"""

    demo_username: str = Field(description='演示账号')
    demo_password: str = Field(description='演示账号密码')
    contact_url: str = Field(description='联系链接')
    contact_url_en: str = Field(description='非中文界面的联系链接')
