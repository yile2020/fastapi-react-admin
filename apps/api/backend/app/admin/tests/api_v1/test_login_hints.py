"""登录页提示（#560）：演示账号和联系链接，默认都不显示。"""

import pytest

from pydantic import ValidationError
from starlette.testclient import TestClient

from backend.core.conf import Settings, settings
from backend.utils.dynamic_config import (
    load_file_config,
    load_login_config,
    load_session_config,
    load_user_security_config,
)

_KEYS = ('DEMO_LOGIN_USERNAME', 'DEMO_LOGIN_PASSWORD', 'LOGIN_CONTACT_URL', 'LOGIN_CONTACT_URL_EN')

_EMPTY = {'demo_username': '', 'demo_password': '', 'contact_url': '', 'contact_url_en': ''}


@pytest.fixture
def hints(monkeypatch: pytest.MonkeyPatch):
    """四项先清空（不依赖本机 `.env` 里配了什么），用例自己往里填"""
    for key in _KEYS:
        monkeypatch.setattr(settings, key, '')

    def _set(**values: str) -> None:
        for key, value in values.items():
            monkeypatch.setattr(settings, key, value)

    return _set


def _get(client: TestClient, headers: dict[str, str] | None = None) -> dict[str, str]:
    response = client.get('/auth/login-hints', headers=headers)
    assert response.status_code == 200, response.text
    return response.json()['data']


def test_defaults_are_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in _KEYS:
        monkeypatch.delenv(key, raising=False)
        assert not Settings.model_fields[key].default


def test_anonymous_gets_empty_values_when_nothing_is_configured(client: TestClient, hints) -> None:
    assert _get(client) == _EMPTY


@pytest.mark.parametrize('only', ['DEMO_LOGIN_USERNAME', 'DEMO_LOGIN_PASSWORD'])
def test_half_configured_demo_account_is_not_exposed(client: TestClient, hints, only: str) -> None:
    hints(**{only: 'demo-value'})
    assert _get(client) == _EMPTY


def test_anonymous_gets_everything_when_configured(client: TestClient, hints) -> None:
    hints(
        DEMO_LOGIN_USERNAME='demo',
        DEMO_LOGIN_PASSWORD='Demo@123456',
        LOGIN_CONTACT_URL='https://example.com/contact',
        LOGIN_CONTACT_URL_EN='https://example.com/en/contact',
    )
    assert _get(client) == {
        'demo_username': 'demo',
        'demo_password': 'Demo@123456',
        'contact_url': 'https://example.com/contact',
        'contact_url_en': 'https://example.com/en/contact',
    }


def test_stale_token_does_not_block_the_login_page(client: TestClient, hints) -> None:
    """浏览器里留着过期 token 时 JWT 中间件不能先 401（`TOKEN_REQUEST_PATH_EXCLUDE`）"""
    assert _get(client, {'Authorization': 'Bearer not-a-token'}) == _EMPTY


@pytest.mark.parametrize('key', ['LOGIN_CONTACT_URL', 'LOGIN_CONTACT_URL_EN'])
@pytest.mark.parametrize('url', ['javascript:alert(1)', 'example.com/contact', '//example.com', 'mailto:a@example.com'])
def test_non_http_contact_url_fails_startup(monkeypatch: pytest.MonkeyPatch, key: str, url: str) -> None:
    monkeypatch.setenv(key, url)
    with pytest.raises(ValidationError) as e:
        Settings()
    assert f'{key} 要以 http:// 或 https:// 开头' in str(e.value)


@pytest.mark.parametrize('url', ['', 'http://example.com/contact', 'HTTPS://example.com/contact'])
def test_http_contact_url_is_accepted(monkeypatch: pytest.MonkeyPatch, url: str) -> None:
    monkeypatch.setenv('LOGIN_CONTACT_URL', url)
    assert url == Settings().LOGIN_CONTACT_URL


def test_settings_are_read_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in _KEYS:
        monkeypatch.setenv(key, f'https://example.com/{key}')
    loaded = Settings()
    assert [getattr(loaded, key) for key in _KEYS] == [f'https://example.com/{key}' for key in _KEYS]


def test_sys_config_cannot_override(
    client: TestClient, token_headers: dict[str, str], hints, monkeypatch: pytest.MonkeyPatch
) -> None:
    """超管往参数配置里塞同名键（每个会被运行时加载的分组都塞一遍），加载之后还是环境变量的值"""
    hints(LOGIN_CONTACT_URL='https://example.com/contact')
    # 名字带 PASSWORD 的键按密钥加密落库，没配加密密钥时写不进去
    monkeypatch.setattr(settings, 'CONFIG_ENCRYPT_SECRET_KEY', 'ab' * 32)
    attacker = 'https://attacker.example.com'
    try:
        for key in _KEYS:
            res = client.post(
                '/sys/configs',
                headers=token_headers,
                json={'name': key, 'type': 'login', 'key': key, 'value': attacker, 'is_frontend': True, 'remark': None},
            )
            assert res.status_code == 200, res.text
        rows = client.get('/sys/configs?page=1&size=200', headers=token_headers).json()['data']['items']
        assert {r['key'] for r in rows} >= set(_KEYS), '超管确实写进了参数配置表'

        # 把运行时加载参数配置的四条路都走一遍
        for loader in (load_login_config, load_user_security_config, load_file_config, load_session_config):
            _run_loader(client, loader)
        client.get('/auth/captcha')

        assert _get(client) == _EMPTY | {'contact_url': 'https://example.com/contact'}
        assert all(attacker != getattr(settings, key) for key in _KEYS)
    finally:
        rows = client.get('/sys/configs?page=1&size=200', headers=token_headers).json()['data']['items']
        pks = [int(r['id']) for r in rows if r['key'] in _KEYS]
        if pks:
            client.request('DELETE', '/sys/configs', headers=token_headers, json=pks)


def _run_loader(client: TestClient, loader) -> None:
    from backend.database.db import create_database_async_engine, create_database_async_session, get_database_url

    async def _run() -> None:
        engine = create_database_async_engine(get_database_url(unittest=True))
        try:
            async with create_database_async_session(engine)() as session:
                await loader(session)
        finally:
            await engine.dispose()

    client.portal.call(_run)
