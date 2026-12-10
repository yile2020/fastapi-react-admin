"""插件校验器认「model 目录」要看里面有没有 .py，不能只看目录在不在。

`ai` 插件把 `model/` 换成了 `model.py`（#514）。老检出 `git pull` 之后，被跟踪的 .py 删了，
没被跟踪的 `__pycache__/` 还在，空壳目录就留下来了；只看 `is_dir()` 的话，
`plugin.toml` 已经不声明 `database`，启动时 `PluginConfigError` 直接起不来。
"""

from pathlib import Path

import pytest

from backend.plugin import validator
from backend.plugin.errors import PluginConfigError

CONFIG = {'plugin': {'summary': 's', 'version': '0.0.1', 'description': 'd', 'author': 'a', 'tags': ['ai']}}


@pytest.fixture
def plugin_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(validator, 'PLUGIN_DIR', tmp_path)
    (tmp_path / 'demo').mkdir()
    return tmp_path / 'demo'


def test_leftover_pycache_only_model_dir_is_not_a_model_package(plugin_dir: Path) -> None:
    cache = plugin_dir / 'model' / '__pycache__'
    cache.mkdir(parents=True)
    (cache / '__init__.cpython-312.pyc').write_bytes(b'')

    validator.validate_plugin_config('demo', CONFIG)


def test_real_model_package_still_requires_database(plugin_dir: Path) -> None:
    (plugin_dir / 'model').mkdir()
    (plugin_dir / 'model' / '__init__.py').write_text('', encoding='utf-8')

    with pytest.raises(PluginConfigError, match='必须声明支持的数据库'):
        validator.validate_plugin_config('demo', CONFIG)
