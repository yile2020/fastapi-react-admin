"""通用 OIDC 登录（#528）：发现文档 · nonce / PKCE · id_token 校验 · `issuer#sub` 关联

IdP 是假的：一把现生成的 RSA 钥匙签 id_token，发现文档 / JWKS / 用户信息接口都从 `oidc.get_json` 打桩返回，
换 token 打桩 `OAuth20Base.get_access_token`。路由走 TestClient 真请求（真测试库 + 真 Redis）。
"""

import asyncio
import base64
import hashlib
import time

from collections.abc import Generator
from http.cookies import SimpleCookie
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest

from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi_oauth20.oauth20 import OAuth20Base
from starlette.testclient import TestClient

from backend.common.exception import errors
from backend.core.conf import settings
from backend.plugin.oauth2 import oidc
from backend.plugin.oauth2.service import oauth2_service as oauth2_service_module
from backend.plugin.oauth2.state_binding import STATE_COOKIE_KEY, STATE_COOKIE_PATH

ISSUER = 'https://idp.test/api'
CLIENT_ID = 'fra-client'
REDIRECT = 'http://127.0.0.1:8088/api/v1/oauth2/oidc/callback'


def _rsa() -> rsa.RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _jwk(key: rsa.RSAPrivateKey, kid: str) -> dict[str, Any]:
    jwk = jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key(), as_dict=True)
    return {**jwk, 'kid': kid, 'use': 'sig', 'alg': 'RS256'}


class FakeIdp:
    """一个假 IdP：发现文档、JWKS、用户信息、换 token，外加记下每次出网请求"""

    def __init__(self) -> None:
        self.key = _rsa()
        self.kid = 'k1'
        self.keys = [_jwk(self.key, self.kid)]
        self.discovery: dict[str, Any] = {
            'issuer': ISSUER,
            'authorization_endpoint': f'{ISSUER}/oauth2/authorize',
            'token_endpoint': f'{ISSUER}/oauth2/token',
            'userinfo_endpoint': f'{ISSUER}/oauth2/userinfo',
            'jwks_uri': f'{ISSUER}/oauth2/jwks',
            'id_token_signing_alg_values_supported': ['RS256'],
            'token_endpoint_auth_methods_supported': ['client_secret_post', 'client_secret_basic'],
        }
        self.userinfo: dict[str, Any] = {'sub': '10001', 'preferred_username': 'corp_zhang', 'name': '张三'}
        self.fetched: list[str] = []
        self.token_calls: list[dict[str, Any]] = []
        self.id_token: str | None = None

    async def get_json(self, url: str, *, headers: dict[str, str] | None = None) -> Any:
        self.fetched.append(url)
        if url == f'{ISSUER}/.well-known/openid-configuration':
            return self.discovery
        if url == self.discovery['jwks_uri']:
            return {'keys': self.keys}
        if url == self.discovery['userinfo_endpoint']:
            assert headers == {'Authorization': 'Bearer at-1'}
            return self.userinfo
        raise AssertionError(url)

    def sign(self, *, key: Any = None, alg: str = 'RS256', kid: str | None = None, **overrides: Any) -> str:
        now = int(time.time())
        claims = {'iss': ISSUER, 'sub': '10001', 'aud': CLIENT_ID, 'iat': now, 'exp': now + 600, **overrides}
        claims = {k: v for k, v in claims.items() if v is not None}
        return jwt.encode(claims, key or self.key, algorithm=alg, headers={'kid': kid or self.kid})

    async def token(self, **kwargs: Any) -> dict[str, Any]:
        self.token_calls.append(kwargs)
        return {'access_token': 'at-1', 'id_token': self.id_token, 'token_type': 'Bearer'}


@pytest.fixture
def idp(monkeypatch: pytest.MonkeyPatch) -> Generator[FakeIdp, None, None]:
    fake = FakeIdp()
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_ISSUER', ISSUER)
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_CLIENT_ID', CLIENT_ID)
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_CLIENT_SECRET', 'shh')
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_REDIRECT_URI', REDIRECT)
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_SCOPES', ['openid', 'userinfo'])
    monkeypatch.setattr(settings, 'OAUTH2_AUTO_REGISTER', False)
    monkeypatch.setattr(oidc, 'get_json', fake.get_json)
    monkeypatch.setattr(OAuth20Base, 'get_access_token', fake.token)
    oidc.reset_cache()
    yield fake
    oidc.reset_cache()


@pytest.fixture
def fresh_cookies(client: TestClient) -> Generator[TestClient, None, None]:
    client.cookies.clear()
    yield client
    client.cookies.clear()


def _verify(token: str, state: str = 's1') -> dict[str, Any]:
    return asyncio.run(oidc.verify_id_token(token, state=state))


def _authorize(client: TestClient, query: str = '') -> tuple[str, dict[str, list[str]]]:
    res = client.get(f'/oauth2/oidc/authorize{query}', follow_redirects=False)
    assert res.status_code in {302, 307}, res.text
    params = parse_qs(urlparse(res.headers['location']).query)
    jar = SimpleCookie()
    for header in res.headers.get_list('set-cookie'):
        jar.load(header)
    client.cookies.set(STATE_COOKIE_KEY, jar[STATE_COOKIE_KEY].value, path=STATE_COOKIE_PATH)
    return params['state'][0], params


def _callback(client: TestClient, state: str) -> Any:
    return client.get('/oauth2/oidc/callback', params={'code': 'c1', 'state': state}, follow_redirects=False)


# ─── 没配置 = 关闭 ────────────────────────────────────────────────────────────


def test_not_configured_means_no_button_and_no_endpoints(
    fresh_cookies: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_ISSUER', '')  # 本机 .env 配了也要能跑
    assert not oidc.enabled()
    assert fresh_cookies.get('/oauth2/oidc/enabled').json()['data'] == {'enabled': False, 'display_name': ''}
    assert fresh_cookies.get('/oauth2/oidc').json()['code'] == 404
    assert fresh_cookies.get('/oauth2/oidc/authorize', follow_redirects=False).json()['code'] == 404


# ─── 发现文档 ─────────────────────────────────────────────────────────────────


def test_discovery_whose_issuer_differs_is_refused(idp: FakeIdp) -> None:
    """🔴 发现文档的 issuer 必须和配置一字不差：那是「这份文档属于这个 IdP」唯一的判据"""
    idp.discovery['issuer'] = ISSUER + '/'
    with pytest.raises(errors.AuthorizationError):
        asyncio.run(oidc.discovery())


# ─── 跳去 IdP：nonce / scope / PKCE ───────────────────────────────────────────


def test_authorize_sends_nonce_and_configured_scopes_without_pkce_when_not_offered(
    idp: FakeIdp, fresh_cookies: TestClient
) -> None:
    """有的 IdP 就是这样：只认自定义 scope、不支持 PKCE —— 不能发 `profile email`，也不发 code_challenge"""
    state, params = _authorize(fresh_cookies)
    assert params['nonce'] == [oidc.nonce_for(state)]
    assert params['scope'] == ['openid userinfo']
    assert params['client_id'] == [CLIENT_ID]
    assert params['redirect_uri'] == [REDIRECT]
    assert 'code_challenge' not in params


def test_pkce_is_used_when_the_idp_offers_s256(idp: FakeIdp, fresh_cookies: TestClient) -> None:
    idp.discovery['code_challenge_methods_supported'] = ['S256']
    state, params = _authorize(fresh_cookies)
    assert params['code_challenge_method'] == ['S256']
    idp.id_token = idp.sign(nonce=oidc.nonce_for(state))
    _callback(fresh_cookies, state)
    verifier = idp.token_calls[-1]['code_verifier']
    digest = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
    assert digest == params['code_challenge'][0], '换 token 时带的 verifier 要对得上跳转时的 challenge'


# ─── id_token 校验 ────────────────────────────────────────────────────────────


def test_a_good_id_token_passes(idp: FakeIdp) -> None:
    assert _verify(idp.sign(nonce=oidc.nonce_for('s1')))['sub'] == '10001'


@pytest.mark.parametrize(
    'case',
    [
        'other_key',
        'wrong_iss',
        'wrong_aud',
        'expired',
        'wrong_nonce',
        'no_nonce',
        'hs256',
        'none',
        'foreign_azp',
        'foreign_azp_single_aud',
    ],
)
def test_a_bad_id_token_is_refused(idp: FakeIdp, case: str) -> None:
    nonce = oidc.nonce_for('s1')
    token = {
        'other_key': lambda: idp.sign(key=_rsa(), nonce=nonce),
        'wrong_iss': lambda: idp.sign(iss='https://evil.test', nonce=nonce),
        'wrong_aud': lambda: idp.sign(aud='someone-else', nonce=nonce),
        'expired': lambda: idp.sign(exp=int(time.time()) - 3600, nonce=nonce),
        'wrong_nonce': lambda: idp.sign(nonce=oidc.nonce_for('another-state')),
        'no_nonce': lambda: idp.sign(),
        # 拿 client_secret 当 HMAC 密钥签：规范允许，但 secret 在我们自己的 .env 里，不收
        'hs256': lambda: idp.sign(key='shh' * 12, alg='HS256', nonce=nonce),
        'none': lambda: jwt.encode({'iss': ISSUER, 'sub': '10001', 'aud': CLIENT_ID}, None, algorithm='none'),
        'foreign_azp': lambda: idp.sign(aud=[CLIENT_ID, 'other'], azp='other', nonce=nonce),
        # 只有一个 aud（是我们）但 azp 是别人：上一条被「多个 aud」那道先拦住，这条只有 azp 那道能拦
        'foreign_azp_single_aud': lambda: idp.sign(azp='other', nonce=nonce),
    }[case]()
    with pytest.raises(errors.AuthorizationError):
        _verify(token)


def test_a_rotated_key_is_picked_up_by_refetching_jwks_once(idp: FakeIdp, monkeypatch: pytest.MonkeyPatch) -> None:
    """IdP 换了钥匙：缓存里没有新的 kid 时重拉一次 JWKS，而不是一直拒绝（距上次拉取要过了最小间隔，这里设成 0）"""
    monkeypatch.setattr(oidc, 'JWKS_REFETCH_MIN_INTERVAL', 0)
    _verify(idp.sign(nonce=oidc.nonce_for('s1')))  # 缓存旧的 JWKS
    idp.key, idp.kid = _rsa(), 'k2'
    idp.keys = [_jwk(idp.key, 'k2')]
    assert _verify(idp.sign(nonce=oidc.nonce_for('s1')))['sub'] == '10001'
    assert idp.fetched.count(idp.discovery['jwks_uri']) == 2


def test_a_forged_kid_does_not_make_us_hammer_the_jwks_endpoint(idp: FakeIdp) -> None:
    _verify(idp.sign(nonce=oidc.nonce_for('s1')))
    for _ in range(3):
        with pytest.raises(errors.AuthorizationError):
            _verify(idp.sign(kid='forged', nonce=oidc.nonce_for('s1')))
    assert idp.fetched.count(idp.discovery['jwks_uri']) <= 2


def test_userinfo_for_another_subject_is_refused(idp: FakeIdp) -> None:
    """🔴 用户信息接口的 sub 必须和 id_token 一致（OIDC Core 5.3.2）"""
    idp.userinfo['sub'] = '10002'
    with pytest.raises(errors.AuthorizationError):
        asyncio.run(oidc.fetch_userinfo('at-1', '10001'))


# ─── 回调：关联本地用户 ───────────────────────────────────────────────────────


def test_a_stranger_goes_back_to_the_login_page_with_the_reason(idp: FakeIdp, fresh_cookies: TestClient) -> None:
    state, _ = _authorize(fresh_cookies)
    idp.id_token = idp.sign(nonce=oidc.nonce_for(state))
    res = _callback(fresh_cookies, state)
    assert res.status_code in {302, 307}, res.text
    location = urlparse(res.headers['location'])
    assert f'{location.scheme}://{location.netloc}{location.path}' == settings.OAUTH2_FRONTEND_LOGIN_REDIRECT_URI
    assert parse_qs(location.query)['error'][0]


def test_a_bad_id_token_in_the_callback_goes_back_with_a_generic_reason(
    idp: FakeIdp, fresh_cookies: TestClient
) -> None:
    state, _ = _authorize(fresh_cookies)
    idp.id_token = idp.sign(nonce=oidc.nonce_for('not-this-state'))
    res = _callback(fresh_cookies, state)
    assert res.status_code in {302, 307}, res.text
    assert 'error' in parse_qs(urlparse(res.headers['location']).query)


class _Reached(Exception):  # ruff: ignore[error-suffix-on-exception-name]
    """登录走到了账号状态检查 —— 带着它认出来的 user_id"""


def test_binding_then_login_maps_issuer_and_sub_to_that_user(
    idp: FakeIdp, fresh_cookies: TestClient, token_headers: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """绑定之后同一个 IdP 的同一个 sub 登录 → 认成绑定的人；另一个 IdP 的同号用户 → 不认（sid 是 `issuer#sub`）"""
    url = fresh_cookies.get('/oauth2/me/binding', params={'source': 'OIDC'}, headers=token_headers).json()['data']
    ticket = parse_qs(urlparse(url).query)['ticket'][0]
    try:
        state, _ = _authorize(fresh_cookies, f'?ticket={ticket}')
        idp.id_token = idp.sign(nonce=oidc.nonce_for(state))
        res = _callback(fresh_cookies, state)
        assert res.status_code in {302, 307}, res.text
        assert 'error' not in parse_qs(urlparse(res.headers['location']).query), res.headers['location']
        bindings = fresh_cookies.get('/oauth2/me/bindings', headers=token_headers).json()['data']
        assert 'OIDC' in bindings

        async def reached(user_id: int, _status: int) -> None:  # ruff:ignore[unused-async]
            raise _Reached(user_id)

        monkeypatch.setattr(oauth2_service_module.password_security_service, 'peek_lock_reason', reached)
        me = fresh_cookies.get('/sys/users/me', headers=token_headers).json()['data']['id']

        state, _ = _authorize(fresh_cookies)
        idp.id_token = idp.sign(nonce=oidc.nonce_for(state))
        with pytest.raises(_Reached) as hit:
            _callback(fresh_cookies, state)
        assert str(hit.value.args[0]) == str(me)

        # 换一家 IdP（配置的 issuer 变了），对方也有个 10001 号：不能登进这个人
        other = 'https://other-idp.test'
        monkeypatch.setattr(settings, 'OAUTH2_OIDC_ISSUER', other)
        idp.discovery = {**idp.discovery, 'issuer': other}
        monkeypatch.setattr(oidc, 'get_json', lambda url, **kw: idp.get_json(url.replace(other, ISSUER, 1), **kw))
        oidc.reset_cache()
        state, _ = _authorize(fresh_cookies)
        idp.id_token = idp.sign(iss=other, nonce=oidc.nonce_for(state))
        res = _callback(fresh_cookies, state)
        assert 'error' in parse_qs(urlparse(res.headers['location']).query), '另一家的 10001 号被认成了本地用户'
    finally:
        fresh_cookies.delete('/oauth2/me/unbinding', params={'source': 'OIDC'}, headers=token_headers)


# ─── 评审补的（#529）─────────────────────────────────────────────────────────


def test_an_unverified_email_from_userinfo_is_not_vouched_for_by_the_id_token(idp: FakeIdp) -> None:
    """🔴 id_token 说 a 验证过，用户信息接口给了另一个 b、没说验没验证：b 不能算验证过（按邮箱关联已有用户看它）"""
    claims = {'sub': '10001', 'email': 'a@corp.test', 'email_verified': True}
    user, verified = oidc.to_user(claims, {'sub': '10001', 'email': 'b@corp.test'})
    assert (user['email'], verified) == ('b@corp.test', False)
    # 用户信息接口没给邮箱：用 id_token 里那一对
    user, verified = oidc.to_user(claims, {'sub': '10001'})
    assert (user['email'], verified) == ('a@corp.test', True)


def test_an_overlong_issuer_and_sub_is_refused_instead_of_failing_at_commit(
    idp: FakeIdp, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(errors.AuthorizationError):
        oidc.to_user({'sub': 'x' * 300}, {})


def test_an_unreachable_token_endpoint_goes_back_to_the_login_page(
    idp: FakeIdp, fresh_cookies: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """IdP 在 authorize 和回调之间挂了：回登录页带原因，不是 API 域名上的一页 500"""

    async def down(_self: OAuth20Base, **_: Any) -> dict[str, Any]:  # ruff:ignore[unused-async]
        raise httpx.ConnectError('connection refused')

    state, _ = _authorize(fresh_cookies)
    monkeypatch.setattr(OAuth20Base, 'get_access_token', down)
    res = _callback(fresh_cookies, state)
    assert res.status_code in {302, 307}, res.text
    assert 'error' in parse_qs(urlparse(res.headers['location']).query)


def test_an_unreachable_idp_on_authorize_goes_back_to_the_login_page(
    idp: FakeIdp, fresh_cookies: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def down(_url: str, **_: Any) -> Any:  # ruff:ignore[unused-async]
        raise httpx.ConnectError('connection refused')

    monkeypatch.setattr(oidc, 'get_json', down)
    oidc.reset_cache()
    res = fresh_cookies.get('/oauth2/oidc/authorize', follow_redirects=False)
    assert res.status_code in {302, 307}, res.text
    location = urlparse(res.headers['location'])
    assert f'{location.scheme}://{location.netloc}{location.path}' == settings.OAUTH2_FRONTEND_LOGIN_REDIRECT_URI
    assert parse_qs(location.query)['error'][0]


# ─── 评审补的（合并后复查）────────────────────────────────────────────────────


@pytest.mark.parametrize('picture', ['/avatars/u.png', 'avatars/u.png', '//cdn.test/u.png', 'javascript:alert(1)', 42])
def test_to_user_drops_a_picture_that_is_not_an_absolute_http_url(picture: Any) -> None:
    user, _ = oidc.to_user({'sub': '10001'}, {'sub': '10001', 'picture': picture})
    assert user['avatar_url'] is None


def test_to_user_keeps_an_absolute_picture_and_clips_long_names(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_USERNAME_CLAIM', 'preferred_username')
    monkeypatch.setattr(settings, 'OAUTH2_OIDC_NICKNAME_CLAIM', 'name')
    info = {'sub': '10001', 'picture': 'https://cdn.test/u.png', 'preferred_username': 'u' * 80, 'name': 'n' * 80}
    user, _ = oidc.to_user({'sub': '10001'}, info)
    assert user['avatar_url'] == 'https://cdn.test/u.png'
    assert user['username'] == 'u' * 64
    assert user['nickname'] == 'n' * 64


@pytest.mark.parametrize('kind', ['validation', 'database'])
def test_an_unexpected_error_after_the_idp_still_goes_back_to_the_login_page(
    idp: FakeIdp, fresh_cookies: TestClient, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """🔴 回调是顶层跳转：业务异常之外的错（pydantic 校验 / 写库）原来漏出去，停在 API 域名的一页 JSON 上"""
    from pydantic import BaseModel, HttpUrl
    from sqlalchemy.exc import DataError

    from backend.plugin.oauth2.api.v1 import oidc as oidc_api

    class _Avatar(BaseModel):
        avatar: HttpUrl

    async def crash(**_: Any) -> Any:  # ruff:ignore[unused-async]
        if kind == 'validation':
            _Avatar(avatar='/relative.png')  # type: ignore[arg-type]
        raise DataError('INSERT INTO sys_user ...', {}, Exception('value too long for type character varying(64)'))

    monkeypatch.setattr(oidc_api.oauth2_service, 'login_or_binding', crash)
    state, _ = _authorize(fresh_cookies)
    idp.id_token = idp.sign(nonce=oidc.nonce_for(state))
    res = _callback(fresh_cookies, state)
    assert res.status_code in {302, 307}, res.text
    location = urlparse(res.headers['location'])
    assert f'{location.scheme}://{location.netloc}{location.path}' == settings.OAUTH2_FRONTEND_LOGIN_REDIRECT_URI
    assert parse_qs(location.query)['error'][0]


@pytest.mark.parametrize('cookie', ['missing', 'other'])
def test_a_missing_or_foreign_state_cookie_goes_back_to_the_login_page_without_exchanging(
    idp: FakeIdp, fresh_cookies: TestClient, cookie: str
) -> None:
    """state cookie 过期（在 IdP 那边停了超过 OAUTH2_STATE_EXPIRE_SECONDS）/ 不是这个浏览器发起的：
    原来是依赖里抛 403，浏览器停在 API 域名的一页 JSON 上。照样不去 IdP 换 token"""
    state, _ = _authorize(fresh_cookies)
    fresh_cookies.cookies.clear()
    if cookie == 'other':
        fresh_cookies.cookies.set(STATE_COOKIE_KEY, 'someone-else', path=STATE_COOKIE_PATH)
    res = _callback(fresh_cookies, state)
    assert res.status_code in {302, 307}, res.text
    location = urlparse(res.headers['location'])
    assert f'{location.scheme}://{location.netloc}{location.path}' == settings.OAUTH2_FRONTEND_LOGIN_REDIRECT_URI
    assert parse_qs(location.query)['error'][0]
    assert idp.token_calls == [], 'cookie 对不上就不该去 IdP 换 token'


def test_jwks_is_refetched_after_its_ttl_so_a_revoked_key_stops_being_trusted(
    idp: FakeIdp, monkeypatch: pytest.MonkeyPatch
) -> None:
    """原来 JWKS 只在遇到不认识的 kid 时重拉：IdP 撤掉的钥匙（kid 不变时）一直被信任到进程重启"""
    now = [1000.0]
    monkeypatch.setattr(oidc, '_now', lambda: now[0])
    good = idp.sign(nonce=oidc.nonce_for('s1'))
    _verify(good)
    assert idp.fetched.count(idp.discovery['jwks_uri']) == 1

    # IdP 把 k1 撤了、换成同一个 kid 的新钥匙
    idp.key = _rsa()
    idp.keys = [_jwk(idp.key, idp.kid)]
    now[0] += oidc.JWKS_TTL_SECONDS - 1
    _verify(good)  # TTL 之内照旧用缓存（不能每次登录都去拉）
    assert idp.fetched.count(idp.discovery['jwks_uri']) == 1

    now[0] += 2
    with pytest.raises(errors.AuthorizationError):
        _verify(good)
    assert idp.fetched.count(idp.discovery['jwks_uri']) == 2


def test_a_failing_discovery_is_cached_briefly(idp: FakeIdp, monkeypatch: pytest.MonkeyPatch) -> None:
    """IdP 挂了时每次点「企业账号登录」都去连一次发现文档：authorize 没有限流时这就是一个打对方的放大器"""
    now = [1000.0]
    monkeypatch.setattr(oidc, '_now', lambda: now[0])
    calls: list[str] = []

    async def down(url: str, **_: Any) -> Any:  # ruff:ignore[unused-async]
        calls.append(url)
        raise httpx.ConnectError('connection refused')

    monkeypatch.setattr(oidc, 'get_json', down)
    for _ in range(3):
        with pytest.raises(errors.AuthorizationError):
            asyncio.run(oidc.discovery())
    assert len(calls) == 1

    now[0] += oidc.DISCOVERY_FAILURE_TTL_SECONDS + 1
    monkeypatch.setattr(oidc, 'get_json', idp.get_json)
    assert asyncio.run(oidc.discovery())['issuer'] == ISSUER


def test_authorize_is_rate_limited() -> None:
    from backend.plugin.oauth2.api.v1 import oidc as oidc_api
    from backend.utils.limiter import RateLimiter

    [endpoint] = [r for r in oidc_api.router.routes if getattr(r, 'path', None) == '/authorize']
    calls = [d.call for d in endpoint.dependant.dependencies]  # type: ignore[attr-defined]
    assert any(isinstance(c, RateLimiter) for c in calls)
