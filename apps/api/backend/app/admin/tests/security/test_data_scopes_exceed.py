"""「这个角色看到的会不会比操作人多」（`data_scopes_exceed`）。

规则怎么落到表上由真正的过滤器说了算，这里只测比较本身。每条都写成「操作人有哪些范围 / 角色挂哪些范围」。
"""

from types import SimpleNamespace
from typing import Any

import pytest

from backend.common.enums import RoleDataRuleExpressionType as Expr
from backend.common.enums import RoleDataRuleOperatorType as Op
from backend.common.security.permission import data_scopes_exceed


class _Rule(SimpleNamespace):
    def __hash__(self) -> int:
        return hash(self.id)


def _rule(pk: int, model: str, column: str, operator: Op, value: str) -> Any:
    return _Rule(id=pk, model=model, column=column, operator=int(operator), expression=int(Expr.eq), value=value)


RULES = {
    'user_a': _rule(1, 'User', 'dept_id', Op.OR, '1'),
    'user_b': _rule(2, 'User', 'dept_id', Op.OR, '2'),
    'user_dept_and': _rule(3, 'User', 'dept_id', Op.AND, '1'),
    'user_enabled_and': _rule(4, 'User', 'status', Op.AND, '1'),
    'dept_only': _rule(5, 'Dept', 'code', Op.OR, 'X'),
    'all_dept': _rule(6, '__ALL__', '__dept_id__', Op.AND, '${dept_id}'),
    'broken': _rule(7, 'User', 'no_such_column', Op.OR, '1'),
}


def _scope(key: str) -> Any:
    """`-xxx` = 停用着的范围；`empty` = 一条规则都没有"""
    name = key.removeprefix('-')
    index = list(RULES).index(name) if name in RULES else 99
    return SimpleNamespace(id=100 + index, status=int(name == key), rules=[RULES[name]] if name in RULES else [])


def _user(scopes: list[str], *, filtered: bool = True, status: int = 1, superuser: bool = False) -> Any:
    role = SimpleNamespace(id=1, status=status, is_filter_scopes=filtered, scopes=[_scope(s) for s in scopes])
    return SimpleNamespace(id=1, dept_id=None, is_superuser=superuser, roles=[role])


@pytest.mark.parametrize(
    ('own', 'given', 'exceeds'),
    [
        # 自己一个范围都没有 = 什么都看不到，不是「没有限制」
        ([], [], False),
        ([], ['user_a'], True),
        ([], ['empty'], True),
        (['user_a'], [], False),
        (['user_a'], ['user_a'], False),
        (['user_a'], ['user_b'], True),
        (['user_a'], ['user_a', 'user_b'], True),
        # 「或」规则：给其中一个是变窄
        (['user_a', 'user_b'], ['user_a'], False),
        # 「且」规则：少给一条是变宽
        (['user_dept_and', 'user_enabled_and'], ['user_dept_and'], True),
        (['user_dept_and', 'user_enabled_and'], ['user_enabled_and'], True),
        (['user_dept_and', 'user_enabled_and'], ['user_dept_and', 'user_enabled_and'], False),
        (['user_dept_and', 'user_b'], ['user_b'], False),
        (['user_dept_and', 'user_b'], ['user_dept_and'], False),
        # 规则不管的表不过滤：只给管部门表的那个，用户表就放开了
        (['user_a', 'dept_only'], ['dept_only'], True),
        (['user_a', 'dept_only'], ['user_a'], True),
        (['user_a', 'dept_only'], ['user_a', 'dept_only'], False),
        (['user_enabled_and', 'all_dept'], ['all_dept'], True),
        # 自己有读不懂的规则 = 那张表什么都看不到
        (['user_a', 'broken'], ['user_a'], True),
        (['user_a', 'broken'], ['broken'], False),
        # 停用着的范围不算自己有的规则
        (['user_a', '-user_b'], ['user_b'], True),
        (['user_a', '-user_b'], ['user_a', '-user_b'], False),
    ],
)
def test_filtered_operator(own: list[str], given: list[str], *, exceeds: bool) -> None:
    assert data_scopes_exceed(_user(own), [_scope(s) for s in given], is_filter_scopes=True) is exceeds


def test_unfiltered_role_needs_an_unfiltered_operator() -> None:
    assert data_scopes_exceed(_user(['user_a']), [], is_filter_scopes=False) is True
    # 停用着的角色没开过滤，不算「自己不受过滤」
    assert data_scopes_exceed(_user([], filtered=False, status=0), [], is_filter_scopes=False) is True
    for operator in (_user([], filtered=False), _user([], superuser=True)):
        assert data_scopes_exceed(operator, [], is_filter_scopes=False) is False
        assert data_scopes_exceed(operator, [_scope('user_a')], is_filter_scopes=True) is False
