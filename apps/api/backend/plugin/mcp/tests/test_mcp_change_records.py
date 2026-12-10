"""#281：MCP 凭据的改动进数据变更记录

#514 从 `plugin/ai/tests/test_ai_change_records.py` 挪过来（模型密钥那半跟着对话删了）。

令牌的 sha256 只记「改过」；明文、哈希都不能进记录。前几位跟着变，不另记；「最近使用时间」每次鉴权都写，不出记录。

#515 起凭据长在能力开放的应用上（`open_app` 的 `mcp_*` 列），登记跟着搬到 `plugin/open/data_change.py`：
旧接口建的凭据 = 一个只开 MCP 的应用，记录记在 `open_app` 名下。
"""

import uuid

from collections.abc import Iterator

import pytest
import sqlalchemy as sa

from starlette.testclient import TestClient

from backend.plugin.open.model import OpenApp
from backend.tests.utils.data_change import (
    assert_never_recorded,
    changes_of,
    column_value,
    engine,
    field,
    write_in_session,
)
from backend.utils.timezone import timezone

_RUN = uuid.uuid4().hex[:8]
CLIENTS = '/mcp/clients'


@pytest.fixture(autouse=True)
def _cleanup() -> Iterator[None]:
    yield
    # 接口的删除是逻辑删除：硬删本文件建的行
    table = OpenApp.__table__
    with engine().begin() as conn:
        conn.execute(sa.delete(table).where(table.c.code == f'PYTEST_DC_{_RUN.upper()}'))


def test_mcp_client_lifecycle_is_recorded_without_the_token(client: TestClient, token_headers: dict[str, str]) -> None:
    body = {'client_id': f'pytest-dc-{_RUN}', 'name': '测试系统', 'act_as': ['test']}
    issued = client.post(CLIENTS, headers=token_headers, json=body).json()['data']
    pk = issued['id']
    hashes = [column_value(OpenApp, pk, 'mcp_token_sha256')]
    edited_body = {'name': '改名的系统', 'act_as': ['test'], 'allow_write': True}
    assert client.put(f'{CLIENTS}/{pk}', headers=token_headers, json=edited_body).json()['code'] == 200
    rotated = client.post(f'{CLIENTS}/{pk}/rotate', headers=token_headers).json()['data']
    hashes.append(column_value(OpenApp, pk, 'mcp_token_sha256'))

    # 每次鉴权都写「最近使用时间」：不出记录（先断言它真的写了）
    before = len(changes_of('open_app', pk))
    table = OpenApp.__table__
    write_in_session(sa.update(table).where(table.c.id == int(pk)).values(mcp_last_used_time=timezone.now()))
    assert column_value(OpenApp, pk, 'mcp_last_used_time') is not None
    assert len(changes_of('open_app', pk)) == before

    assert client.delete(f'{CLIENTS}/{pk}', headers=token_headers).json()['code'] == 200
    records = changes_of('open_app', pk)
    assert [r['action'] for r in records] == ['create', 'update', 'update', 'delete']
    _, edited, rerolled, _ = records
    assert (
        field(edited, 'mcp_allow_write')['old_label'] == '否' and field(edited, 'mcp_allow_write')['new_label'] == '是'
    )
    assert field(edited, 'name')['new'] == '改名的系统'
    assert [c['field'] for c in rerolled['changes']] == ['mcp_token_sha256'], '前几位（hint）跟着变，不另记'
    assert field(rerolled, 'mcp_token_sha256') == {'field': 'mcp_token_sha256', 'label': '令牌', 'secret': True}
    assert_never_recorded(records, issued['mcp_token'], rotated['mcp_token'], *hashes)
