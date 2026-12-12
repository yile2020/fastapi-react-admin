"""通用 OIDC 登录（#528）：本系统做登录方（RP），对接客户自己的 IdP。

授权跳转 / state 绑浏览器 / 回调失败回前端 / 关联本地用户，都和 GitHub、Google 走同一套
（`state_binding.py` · `oauth2_service.login_or_binding`）。这里只放 OIDC 自己多出来的几件事：

- **发现文档**（`{issuer}/.well-known/openid-configuration`）：端点地址、令牌端点的认证方式、
  支不支持 PKCE 都从这里读，不写死。🔴 文档里的 `issuer` 必须和配置的一字不差（OIDC Discovery 4.3），
  否则拒绝 —— 那是「这份文档是不是这个 IdP 的」唯一的判据
- **PKCE 按发现文档决定**：声明了 S256 才用。有的 IdP 不支持（发现文档里没有
  `code_challenge_methods_supported`），硬发 `code_challenge` 的后果取决于对方怎么处理不认识的参数
- 🔴 **id_token 全校验**：只收非对称签名（公钥从 JWKS 取，不认识的 `kid` 重拉一次）· `iss` · `aud`（多个 aud 时 `azp`）·
  `exp` / `iat` · `nonce`。用户信息接口返回的 `sub` 必须和 id_token 的一致（OIDC Core 5.3.2），
  否则就是拿别人的 access token 换来的用户信息
- **nonce 由 state 派生**（HMAC，密钥是 `TOKEN_SECRET_KEY`）：state 已经绑在发起授权的浏览器上、只能用一次，
  nonce 跟着它就把 id_token 绑到了同一次授权上，不用另存
- 🔴 **sid = `issuer#sub`**：`sub` 只在一个 IdP 里唯一（常见的就是对方的用户 ID，比如 `"10001"`）。只存 `sub` 的话，
  换一个 IdP（或者以后接第二家）时，对方的 10001 号会直接登进这边绑过 10001 的那个人
"""

import base64
import hashlib
import hmac
import secrets
import time

from dataclasses import dataclass
from typing import Any

import httpx
import jwt

from fastapi_oauth20.oauth20 import OAuth20Base

from backend.common.exception import errors
from backend.common.i18n import t
from backend.common.log import log
from backend.core.conf import settings
from backend.database.redis import redis_client
from backend.plugin.oauth2.profile import NICKNAME_MAX_LENGTH, USERNAME_MAX_LENGTH, clean_avatar, clip

# 只收非对称签名：HS256 的密钥是 client_secret，规范允许，但那等于「谁有 secret 谁就能造 id_token」，
# 而 secret 在本系统的 .env 里。`none` 当然更不行
ASYMMETRIC_ALGS = ('RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA')
LEEWAY_SECONDS = 60  # 两边时钟差
DISCOVERY_TTL_SECONDS = 3600
# 发现文档拉不到时记住这次失败：IdP 挂了的那段时间，每点一次「企业账号登录」都去连一次对方没有意义
DISCOVERY_FAILURE_TTL_SECONDS = 30
# JWKS 到点就重拉：原来只在遇到不认识的 kid 时重拉，IdP 撤掉的钥匙（kid 没变）会一直被信任到进程重启
JWKS_TTL_SECONDS = 900
JWKS_REFETCH_MIN_INTERVAL = 30  # 不认识的 kid 最多 30 秒重拉一次：伪造的 kid 不能让我们一直去打对方的 JWKS
HTTP_TIMEOUT = 10
SID_MAX_LENGTH = 256  # sys_user_social.sid 的列宽


def _now() -> float:
    """缓存判过期用的时钟。测试打桩这一个，不去动全局的 `time.monotonic`（事件循环也在用它）"""
    return time.monotonic()


def enabled() -> bool:
    return bool(
        settings.OAUTH2_OIDC_ISSUER
        and settings.OAUTH2_OIDC_CLIENT_ID
        and settings.OAUTH2_OIDC_CLIENT_SECRET
        and settings.OAUTH2_OIDC_REDIRECT_URI
    )


def display_name() -> str:
    return settings.OAUTH2_OIDC_DISPLAY_NAME


def scopes() -> list[str]:
    configured = [s for s in settings.OAUTH2_OIDC_SCOPES if s]
    return configured if 'openid' in configured else ['openid', *configured]


async def get_json(url: str, *, headers: dict[str, str] | None = None) -> Any:
    """测试里打桩这一个函数就能换掉所有出网请求"""
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as client:
        response = await client.get(url, headers={'Accept': 'application/json', **(headers or {})})
        response.raise_for_status()
        return response.json()


@dataclass
class _Cache:
    discovery: dict[str, Any] | None = None
    discovery_at: float = 0
    discovery_issuer: str = ''
    jwks: jwt.PyJWKSet | None = None
    jwks_at: float = 0
    jwks_uri: str = ''
    discovery_failed_at: float | None = None
    discovery_failed_issuer: str = ''
    discovery_failure: str = ''


_cache = _Cache()


def reset_cache() -> None:
    global _cache
    _cache = _Cache()


def fail(detail: str) -> errors.AuthorizationError:
    # 原因记日志、界面上只说「企业账号登录失败」：校验细节对用户没有用，对试探的人有用
    log.warning(f'OIDC 登录失败：{detail}')
    return errors.AuthorizationError(msg=t('error.oauth2.oidc_failed'))


async def discovery() -> dict[str, Any]:
    issuer = settings.OAUTH2_OIDC_ISSUER
    now = _now()
    if _cache.discovery and _cache.discovery_issuer == issuer and now - _cache.discovery_at < DISCOVERY_TTL_SECONDS:
        return _cache.discovery
    if (
        _cache.discovery_failed_at is not None
        and _cache.discovery_failed_issuer == issuer
        and now - _cache.discovery_failed_at < DISCOVERY_FAILURE_TTL_SECONDS
    ):
        raise fail(f'{_cache.discovery_failure}（{DISCOVERY_FAILURE_TTL_SECONDS} 秒内不重试）')
    try:
        doc = await _fetch_discovery(issuer)
    except errors.AuthorizationError:
        _cache.discovery_failed_at, _cache.discovery_failed_issuer = now, issuer
        raise
    _cache.discovery, _cache.discovery_at, _cache.discovery_issuer = doc, now, issuer
    _cache.discovery_failed_at = None
    return doc


async def _fetch_discovery(issuer: str) -> dict[str, Any]:
    def failed(detail: str) -> errors.AuthorizationError:
        _cache.discovery_failure = detail
        return fail(detail)

    url = issuer.rstrip('/') + '/.well-known/openid-configuration'
    try:
        doc = await get_json(url)
    except Exception as e:
        raise failed(f'读不到发现文档 {url}：{e}') from e
    if not isinstance(doc, dict):
        raise failed('发现文档不是 JSON 对象')
    if doc.get('issuer') != issuer:
        raise failed(f'发现文档的 issuer 是 {doc.get("issuer")!r}，配置的是 {issuer!r}（要一字不差）')
    for key in ('authorization_endpoint', 'token_endpoint', 'jwks_uri'):
        if not isinstance(doc.get(key), str) or not doc[key]:
            raise failed(f'发现文档缺 {key}')
    return doc


def _basic_auth(doc: dict[str, Any]) -> bool:
    # 规范的默认值是 client_secret_basic；只声明了 post 的才用 post
    methods = doc.get('token_endpoint_auth_methods_supported') or ['client_secret_basic']
    return 'client_secret_basic' in methods or 'client_secret_post' not in methods


def supports_pkce(doc: dict[str, Any]) -> bool:
    return 'S256' in (doc.get('code_challenge_methods_supported') or [])


async def client() -> OAuth20Base:
    doc = await discovery()
    return OAuth20Base(
        settings.OAUTH2_OIDC_CLIENT_ID,
        settings.OAUTH2_OIDC_CLIENT_SECRET,
        authorize_endpoint=doc['authorization_endpoint'],
        access_token_endpoint=doc['token_endpoint'],
        userinfo_endpoint=doc.get('userinfo_endpoint') or '',
        default_scopes=scopes(),
        token_endpoint_basic_auth=_basic_auth(doc),
    )


def nonce_for(state: str) -> str:
    return hmac.new(settings.TOKEN_SECRET_KEY.encode(), f'oidc-nonce:{state}'.encode(), hashlib.sha256).hexdigest()


def _pkce_key(state: str) -> str:
    return f'{settings.OAUTH2_STATE_REDIS_PREFIX}:pkce:{state}'


async def authorize_params(state: str) -> dict[str, str]:
    """跳去 IdP 时多带的参数：nonce，加上（对方支持时）PKCE"""
    params = {'nonce': nonce_for(state)}
    if supports_pkce(await discovery()):
        verifier = secrets.token_urlsafe(64)
        await redis_client.set(_pkce_key(state), verifier, ex=settings.OAUTH2_STATE_EXPIRE_SECONDS)
        digest = hashlib.sha256(verifier.encode()).digest()
        params['code_challenge'] = base64.urlsafe_b64encode(digest).rstrip(b'=').decode()
        params['code_challenge_method'] = 'S256'
    return params


async def take_code_verifier(state: str) -> str | None:
    """回调时取出 PKCE 的 verifier（只能取一次）。对方不支持 PKCE 时本来就没有"""
    return await redis_client.getdel(_pkce_key(state))


async def _jwks(*, force: bool) -> jwt.PyJWKSet:
    doc = await discovery()
    uri = doc['jwks_uri']
    now = _now()
    fresh = _cache.jwks is not None and _cache.jwks_uri == uri and now - _cache.jwks_at < JWKS_TTL_SECONDS
    if fresh and not force:
        return _cache.jwks  # type: ignore[return-value]
    if fresh and force and now - _cache.jwks_at < JWKS_REFETCH_MIN_INTERVAL:
        return _cache.jwks  # type: ignore[return-value]
    try:
        data = await get_json(uri)
        keys = jwt.PyJWKSet.from_dict(data)
    except Exception as e:
        raise fail(f'读不到 JWKS {uri}：{e}') from e
    _cache.jwks, _cache.jwks_at, _cache.jwks_uri = keys, now, uri
    return keys


async def _signing_key(kid: str | None) -> jwt.PyJWK:
    for force in (False, True):
        keys = await _jwks(force=force)
        candidates = [k for k in keys.keys if kid is None or k.key_id == kid]
        candidates = [k for k in candidates if getattr(k, 'public_key_use', None) in {None, 'sig'}]
        if kid is None and len(candidates) == 1:
            return candidates[0]
        if kid is not None and candidates:
            return candidates[0]
    raise fail(f'JWKS 里没有 kid={kid!r} 的签名公钥')


async def verify_id_token(id_token: str, *, state: str) -> dict[str, Any]:
    """校验 id_token 并返回 claims。任何一项不对都拒绝"""
    doc = await discovery()
    try:
        header = jwt.get_unverified_header(id_token)
    except jwt.PyJWTError as e:
        raise fail(f'id_token 不是合法的 JWT：{e}') from e
    alg = header.get('alg')
    offered = doc.get('id_token_signing_alg_values_supported') or ['RS256']
    if alg not in ASYMMETRIC_ALGS or alg not in offered:
        raise fail(f'id_token 的签名算法 {alg!r} 不接受')
    key = await _signing_key(header.get('kid'))
    client_id = settings.OAUTH2_OIDC_CLIENT_ID
    try:
        claims = jwt.decode(
            id_token,
            key=key.key,
            algorithms=[alg],
            audience=client_id,
            issuer=settings.OAUTH2_OIDC_ISSUER,
            leeway=LEEWAY_SECONDS,
            options={'require': ['iss', 'sub', 'aud', 'exp', 'iat']},
        )
    except jwt.PyJWTError as e:
        raise fail(f'id_token 校验不过：{e}') from e
    aud = claims['aud']
    if isinstance(aud, list) and len(aud) > 1 and claims.get('azp') != client_id:
        raise fail('id_token 有多个 aud，azp 不是本系统')
    if 'azp' in claims and claims['azp'] != client_id:
        raise fail('id_token 的 azp 不是本系统')
    nonce = claims.get('nonce')
    if not isinstance(nonce, str) or not hmac.compare_digest(nonce, nonce_for(state)):
        raise fail('id_token 的 nonce 对不上这次授权')
    if not isinstance(claims['sub'], str) or not claims['sub']:
        raise fail('id_token 的 sub 为空')
    return claims


async def fetch_userinfo(access_token: str, sub: str) -> dict[str, Any]:
    doc = await discovery()
    endpoint = doc.get('userinfo_endpoint')
    if not settings.OAUTH2_OIDC_FETCH_USERINFO or not endpoint:
        return {}
    try:
        info = await get_json(endpoint, headers={'Authorization': f'Bearer {access_token}'})
    except Exception as e:
        raise fail(f'调用户信息接口失败：{e}') from e
    if not isinstance(info, dict) or info.get('sub') != sub:
        raise fail('用户信息接口返回的 sub 和 id_token 不一致')
    return info


def to_user(claims: dict[str, Any], info: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """拼成 `oauth2_service._profile` 认的形状，外加邮箱验没验证过。用户信息接口的优先（更全），id_token 兜底"""
    merged = {**claims, **info}

    def text(source: dict[str, Any], name: str) -> str | None:
        value = source.get(name)
        return value.strip() or None if isinstance(value, str) else None

    sid = f'{settings.OAUTH2_OIDC_ISSUER}#{claims["sub"]}'
    if len(sid) > SID_MAX_LENGTH:
        raise fail(f'issuer#sub 有 {len(sid)} 个字符，超过 sys_user_social.sid 的 {SID_MAX_LENGTH}')
    # 🔴 邮箱和「验证过没有」必须出自同一处：合并之后取，用户信息接口给了另一个邮箱、没带 email_verified 时，
    # 会拿 id_token 里那个 true 去担保一个没验证过的地址（按邮箱关联已有用户就是看这个，#227）
    email_source = info if text(info, 'email') else claims
    user = {
        'uuid': sid,
        # 🔴 按本地列的形状收（合并后复查）：企业 IdP 的用户名 / 显示名不受 64 字符限制，picture 可能是相对地址。
        # 原样往下传是 ValidationError / DataError，不是业务异常 —— 回调接不住，停在 API 域名的一页 JSON 上
        'username': clip(text(merged, settings.OAUTH2_OIDC_USERNAME_CLAIM), USERNAME_MAX_LENGTH),
        'nickname': clip(text(merged, settings.OAUTH2_OIDC_NICKNAME_CLAIM), NICKNAME_MAX_LENGTH),
        'email': text(email_source, 'email'),
        'avatar_url': clean_avatar(text(merged, 'picture')),
    }
    return user, email_source.get('email_verified') is True
