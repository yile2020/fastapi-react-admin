"""往业务对象上挂附件：操作人自己得先读得了这个文件；文件统计要文件列表的权限码。

挂载同时也是授权（公告登记了「挂在公告上的附件，看得见公告就能读」），所以只查「文件存在」不够。
读不了和不存在报同一个错，不透露 ID 是否存在。公告表单那条路在 `test_notice_reach.py`。

种子里没有「能上传、能管公告、又看不到文件列表」的账号，这里现建。
"""

import asyncio
import hashlib
import uuid

from collections.abc import Callable, Generator, Iterator
from pathlib import Path

import pytest

from sqlalchemy import delete, select
from starlette.testclient import TestClient

from backend.app.admin.model import File, FileRelation, Role, User
from backend.app.admin.model.m2m import role_data_scope, role_menu, user_role
from backend.app.admin.tests.api_v1.test_file import _docx_bytes
from backend.database.db import create_database_async_engine, get_database_url

FILES = '/sys/files'
RELATIONS = f'{FILES}/relations'
NOTICES = '/sys/notices'
PASSWORD = 'Tmp@123456'

#: `make_user(权限码…, filter_scopes=)` → 登录头
MakeUser = Callable[..., dict[str, str]]


@pytest.fixture(autouse=True)
def isolated_upload_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Generator[None, None, None]:
    """同 `test_file.py` 的同名 fixture：两棵落盘树都顶到 tmp"""
    from backend.utils import file_ops

    (tmp_path / 'upload').mkdir()
    (tmp_path / 'upload-public').mkdir()
    monkeypatch.setattr(file_ops, 'UPLOAD_DIR', tmp_path / 'upload')
    monkeypatch.setattr(file_ops, 'PUBLIC_UPLOAD_DIR', tmp_path / 'upload-public')
    yield


async def _purge(role_ids: list[int], user_ids: list[int], file_ids: list[int]) -> None:
    """接口的删除是逻辑删除，收尾直连库硬删（独立引擎，理由同 `conftest.py: temp_user`）"""
    engine = create_database_async_engine(get_database_url(unittest=True))
    try:
        async with engine.begin() as conn:
            await conn.execute(delete(FileRelation).where(FileRelation.file_id.in_(file_ids)))
            await conn.execute(delete(File).where(File.id.in_(file_ids)))
            for table in (user_role, role_menu, role_data_scope):
                await conn.execute(delete(table).where(table.c.role_id.in_(role_ids)))
            await conn.execute(delete(User.__table__).where(User.__table__.c.id.in_(user_ids)))
            await conn.execute(delete(Role.__table__).where(Role.__table__.c.id.in_(role_ids)))
    finally:
        await engine.dispose()


async def _relation_count(file_ids: list[str]) -> int:
    """库里有几条关联（含逻辑删除的）—— 不走接口，附件列表会把读不了的滤掉，看不出落没落"""
    engine = create_database_async_engine(get_database_url(unittest=True))
    try:
        async with engine.connect() as conn:
            stmt = select(FileRelation.id).where(FileRelation.file_id.in_([int(i) for i in file_ids]))
            return len((await conn.execute(stmt)).all())
    finally:
        await engine.dispose()


def _relations(*file_ids: str) -> int:
    return asyncio.run(_relation_count(list(file_ids)))


@pytest.fixture
def uploads() -> Iterator[list[str]]:
    """本条测试传上去的文件 ID，收尾硬删"""
    ids: list[str] = []
    yield ids
    asyncio.run(_purge([], [], [int(i) for i in ids]))


@pytest.fixture
def make_user(client: TestClient, token_headers: dict[str, str]) -> Iterator[MakeUser]:
    menu_ids: dict[str, str] = {}

    def _walk(nodes: list[dict]) -> None:
        for node in nodes:
            for perm in (node.get('perms') or '').split(','):
                if perm.strip():
                    menu_ids.setdefault(perm.strip(), node['id'])
            _walk(node.get('children') or [])

    _walk(client.get('/sys/menus', headers=token_headers).json()['data'])
    dept_id = client.get('/sys/depts', headers=token_headers).json()['data'][0]['id']
    role_ids: list[int] = []
    user_ids: list[int] = []

    def _make(*perms: str, filter_scopes: bool = False) -> dict[str, str]:
        code = f'ZFR{uuid.uuid4().hex[:10].upper()}'
        res = client.post(
            '/sys/roles',
            headers=token_headers,
            json={'name': code, 'code': code, 'status': 1, 'is_filter_scopes': filter_scopes},
        )
        assert res.json()['code'] == 200, res.text
        [role] = client.get('/sys/roles', headers=token_headers, params={'code': code}).json()['data']['items']
        role_ids.append(int(role['id']))
        res = client.put(
            f'/sys/roles/{role["id"]}/menus', headers=token_headers, json={'menus': [menu_ids[p] for p in perms]}
        )
        assert res.json()['code'] == 200, res.text
        res = client.post(
            '/sys/users',
            headers=token_headers,
            json={
                'username': code.lower(),
                'password': PASSWORD,
                'nickname': code,
                'dept_id': dept_id,
                'roles': [role['id']],
            },
        )
        assert res.json()['code'] == 200, res.text
        user_ids.append(int(res.json()['data']['id']))
        # 写接口另要「后台管理」开关（建号默认关），开上才走得到权限码那一层
        res = client.put(f'/sys/users/{user_ids[-1]}/permissions', headers=token_headers, params={'type': 'staff'})
        assert res.json()['code'] == 200, res.text
        body = client.post('/auth/login/swagger', params={'username': code.lower(), 'password': PASSWORD}).json()
        headers = {'Authorization': f'{body["token_type"]} {body["access_token"]}'}
        # 前提：拿到的权限码就是要的那几个，不多不少
        assert set(client.get('/auth/codes', headers=headers).json()['data']) == set(perms)
        return headers

    try:
        yield _make
    finally:
        asyncio.run(_purge(role_ids, user_ids, []))


@pytest.fixture
def notice(client: TestClient, token_headers: dict[str, str]) -> Iterator[str]:
    res = client.post(
        NOTICES, headers=token_headers, json={'title': 'pytest 挂载', 'type': 0, 'status': 1, 'content': '<p>x</p>'}
    )
    pk = res.json()['data']['id']
    yield pk
    client.request('DELETE', NOTICES, headers=token_headers, json={'pks': [pk]})


def _upload(client: TestClient, headers: dict[str, str], uploads: list[str], content: bytes | None = None) -> str:
    # 内容默认每次不同：同一人 + 同名 + 同内容会秒传复用旧记录
    data = content or _docx_bytes(uuid.uuid4().hex)
    res = client.post(f'{FILES}/upload', headers=headers, files={'file': ('附件.docx', data)})
    assert res.status_code == 200 and res.json()['code'] == 200, res.text
    pk = res.json()['data']['id']
    uploads.append(pk)
    return pk


def _attach(client: TestClient, headers: dict[str, str], notice: str, *file_ids: str):
    return client.post(
        RELATIONS, headers=headers, json={'file_ids': list(file_ids), 'target_type': 'NOTICE', 'target_id': notice}
    )


NOTICE_EDITOR = ('sys:file:upload', 'sys:notice:add', 'sys:notice:edit')


def test_attach_requires_the_operator_to_read_the_file(
    client: TestClient, token_headers: dict[str, str], make_user: MakeUser, notice: str, uploads: list[str]
) -> None:
    editor = make_user(*NOTICE_EDITOR)
    private = _upload(client, token_headers, uploads)
    assert client.get(f'{FILES}/{private}/download', headers=editor).status_code == 404

    res = _attach(client, editor, notice, private)
    missing = _attach(client, editor, notice, '1')
    assert res.status_code == missing.status_code == 404, res.text
    # 和「文件不存在」分不出来（trace_id 之类的逐请求字段不比）
    assert {k: res.json()[k] for k in ('code', 'msg', 'data')} == {
        k: missing.json()[k] for k in ('code', 'msg', 'data')
    }
    assert _relations(private) == 0
    assert client.get(f'{FILES}/{private}/download', headers=editor).status_code == 404


def test_attach_is_all_or_nothing(
    client: TestClient, token_headers: dict[str, str], make_user: MakeUser, notice: str, uploads: list[str]
) -> None:
    editor = make_user(*NOTICE_EDITOR)
    own = _upload(client, editor, uploads)
    private = _upload(client, token_headers, uploads)
    for batch in ((own, private), (private, own)):
        assert _attach(client, editor, notice, *batch).status_code == 404
        assert _relations(own, private) == 0, batch


def test_already_attached_does_not_skip_the_check(
    client: TestClient, token_headers: dict[str, str], make_user: MakeUser, uploads: list[str]
) -> None:
    """已经挂在上面的也要先过校验：跳过的话，从成败就能看出某个文件挂没挂在某个对象上"""
    uploader = make_user('sys:file:upload')
    private = _upload(client, token_headers, uploads)
    body = {'file_ids': [private], 'target_type': 'PYTEST', 'target_id': '9101'}
    assert client.post(RELATIONS, headers=token_headers, json=body).status_code == 200
    assert client.post(RELATIONS, headers=uploader, json=body).status_code == 404


@pytest.mark.parametrize('filter_scopes', [False, True])
def test_attach_own_file_and_repeat(
    client: TestClient, make_user: MakeUser, notice: str, uploads: list[str], *, filter_scopes: bool
) -> None:
    """自己传的照常挂得上，重复挂载照常成功。

    「开了数据范围过滤、一个范围都没配」的角色也一样 —— 原来它传得上去、挂不上（按数据范围查不到自己的文件）
    """
    editor = make_user(*NOTICE_EDITOR, filter_scopes=filter_scopes)
    own = _upload(client, editor, uploads)
    for _ in range(2):
        assert _attach(client, editor, notice, own).status_code == 200
        assert _relations(own) == 1


def test_file_manager_attaches_any_file(
    client: TestClient, token_headers: dict[str, str], make_user: MakeUser, notice: str, uploads: list[str]
) -> None:
    manager = make_user(*NOTICE_EDITOR, 'sys:file:list')
    other = _upload(client, token_headers, uploads)
    assert _attach(client, manager, notice, other).status_code == 200
    assert _relations(other) == 1


def test_instant_upload_only_reuses_own_record_and_can_be_attached(
    client: TestClient, token_headers: dict[str, str], make_user: MakeUser, notice: str, uploads: list[str]
) -> None:
    """秒传命中的一定是本人的记录，所以「传完自动挂附件」不会被读权限挡住"""
    editor = make_user(*NOTICE_EDITOR)
    content = _docx_bytes(uuid.uuid4().hex)
    probe = {'sha256': hashlib.sha256(content).hexdigest(), 'name': '附件.docx'}
    others = _upload(client, token_headers, uploads, content)
    assert client.get(f'{FILES}/check', headers=token_headers, params=probe).json()['data']['id'] == others
    # 别人传过同名同内容：探测不命中，真上传得到自己的一条
    assert client.get(f'{FILES}/check', headers=editor, params=probe).json()['data'] is None
    own = _upload(client, editor, uploads, content)
    assert own != others
    # 自己传过：探测和再次上传都命中自己那条，挂得上
    hit = client.get(f'{FILES}/check', headers=editor, params=probe).json()['data']
    assert hit['id'] == own == _upload(client, editor, uploads, content)
    assert _attach(client, editor, notice, hit['id']).status_code == 200
    assert _relations(own) == 1


def test_statistics_needs_the_file_list_code(client: TestClient, make_user: MakeUser) -> None:
    assert client.get(f'{FILES}/statistics', headers=make_user('sys:file:upload')).status_code == 403
    res = client.get(f'{FILES}/statistics', headers=make_user('sys:file:list'))
    assert res.status_code == 200 and 'total_count' in res.json()['data'], res.text
