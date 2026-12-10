"""dispatcher 交给入口的东西（#514 从 `plugin/ai/tests/` 挪过来：网页对话删了，这些守的是 dispatcher 本身）

- 工具参数错 / 数据库报错回给调用方的文案：要说人话，**不能带 SQL 和参数**（MCP 的结果会转给中枢、再发给模型供应商）
- 入口（MCP 网关，以后的别的入口）拿到的工具清单里不能有可执行体：要执行唯一的路是 `dispatch()`
"""

import dataclasses

from types import SimpleNamespace

import pytest

from pydantic import BaseModel, Field, ValidationError

from backend.plugin.mcp.core.dispatcher import _argument_problem, _error_text, tool_dispatcher
from backend.plugin.mcp.core.ports import ToolSchema
from backend.plugin.mcp.core.registry import load_builtin_tools
from backend.plugin.mcp.tests.test_ai_security import _user


class TestArgumentErrorsAreReadable:
    """修复前回给用户的原文：`_preview_create() missing 2 required positional arguments: 'name' and 'code'`、
    `invalid literal for int() with base 10: 'abc'`、整段带链接的 pydantic 英文"""

    def test_missing_and_unknown_arguments(self) -> None:
        spec = SimpleNamespace(
            parameters={'properties': {'name': {}, 'code': {}, 'parent_id': {}}, 'required': ['name', 'code']}
        )
        assert _argument_problem(spec, {'name': 'A', 'code': 'B'}) is None
        problem = _argument_problem(spec, {'nmae': 'A'})
        assert '缺少必填参数 name、code' in problem
        assert '没有这些参数 nmae' in problem

    def test_validation_error_is_localized_without_link(self) -> None:
        class P(BaseModel):
            code: str = Field(pattern=r'^[A-Z][A-Z0-9_]*$')

        with pytest.raises(ValidationError) as exc:
            P(code='abc')
        text = _error_text(exc.value)
        assert text.startswith('code ')
        assert 'errors.pydantic.dev' not in text
        assert 'validation error' not in text

    def test_bad_int_id(self) -> None:
        try:
            int('abc')
        except ValueError as e:
            assert 'ID 格式不对' in _error_text(e)

    def test_database_error_does_not_echo_sql_or_parameters(self) -> None:
        """🔴 #372：`str(IntegrityError)` 带 SQL 和参数，会原样进工具结果（发给模型供应商）、确认卡片和审计"""
        from sqlalchemy.exc import IntegrityError, OperationalError

        e = IntegrityError(
            'INSERT INTO sys_dept (name, phone) VALUES (?, ?)',
            ('研发部', '13800000000'),
            Exception('UNIQUE constraint failed: sys_dept.name'),
        )
        assert '13800000000' in str(e), '前提：原文里确实带参数'
        for err in (e, OperationalError('SELECT secret FROM t WHERE id = ?', (42,), Exception('timeout'))):
            text = _error_text(err)
            for leaked in ('INSERT', 'SELECT', 'SQL', 'parameters', '研发部', '13800000000', 'secret'):
                assert leaked not in text, text
        assert '已存在同名' in _error_text(e)

    def test_business_error_wrapped_by_flush_keeps_its_message(self) -> None:
        """flush 里抛的业务异常（雪花发号失败之类）会被包成 StatementError：说里面那层的话，不说「数据库操作失败」"""
        from sqlalchemy.exc import StatementError

        from backend.common.exception import errors

        inner = errors.ServerError(msg='雪花 ID 生成失败')
        e = StatementError('wrapped', 'INSERT INTO t VALUES (?)', ('x',), inner)
        assert _error_text(e) == '雪花 ID 生成失败'


def test_entries_only_ever_get_schemas_never_callables() -> None:
    load_builtin_tools()
    schemas = tool_dispatcher.visible_schemas(_user(superuser=True))
    assert schemas, '前置：超管应当看得到工具'
    for schema in schemas:
        assert isinstance(schema, ToolSchema)
        for f in dataclasses.fields(schema):
            assert not callable(getattr(schema, f.name)), f'{schema.name}.{f.name} 是可执行的'
