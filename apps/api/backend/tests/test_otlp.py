"""#580：本地 Prometheus、请求 ID 和 OTLP 外发互不依赖。"""

import logging
import os
import subprocess
import sys

from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import grpc
import pytest
import yaml

from fastapi import FastAPI
from starlette.testclient import TestClient

from backend.common.dataclasses import IpInfo
from backend.common.log import log, request_id_filter
from backend.common.observability import otel
from backend.core import registrar
from backend.core.conf import Settings, settings
from backend.core.path_conf import BASE_PATH, ENV_EXAMPLE_FILE_PATH
from backend.utils.trace_id import get_request_trace_id


@pytest.mark.parametrize(
    ['environment', 'metrics', 'export', 'endpoint', 'mount', 'send'],
    [
        ['prod', None, None, None, True, False],
        ['prod', '', None, ' ', True, False],
        ['prod', None, None, 'collector:4317', True, True],
        ['prod', None, None, 'fba_alloy:4317', True, True],
        ['prod', 'true', None, None, True, True],
        ['prod', 'false', None, 'collector:4317', False, False],
        ['prod', 'true', 'false', 'collector:4317', True, False],
        ['prod', 'false', 'true', None, False, True],
        ['dev', None, None, None, False, False],
        ['dev', None, None, 'collector:4317', False, False],
        ['dev', 'true', None, None, True, True],
        ['dev', None, 'true', None, False, True],
    ],
)
def test_otlp_priority_and_registration(monkeypatch, environment, metrics, export, endpoint, mount, send):
    monkeypatch.setenv('ENVIRONMENT', environment)
    monkeypatch.delenv('GRAFANA_ALLOY_DEPLOYED', raising=False)
    for key, value in {
        'GRAFANA_METRICS_ENABLE': metrics,
        'GRAFANA_OTLP_ENABLE': export,
        'GRAFANA_OTLP_GRPC_ENDPOINT': endpoint,
    }.items():
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)
    config = Settings(_env_file=ENV_EXAMPLE_FILE_PATH)
    monkeypatch.setattr(registrar, 'settings', config)
    init = Mock()
    hooks = Mock()
    monkeypatch.setattr(registrar, 'init_otel', init)
    monkeypatch.setattr(registrar, 'init_plugin_otel_hooks', hooks)
    app = FastAPI()
    registrar.register_metrics(app)
    assert any(route.path == config.GRAFANA_METRICS_PATH for route in app.routes) is mount
    assert init.call_count == hooks.call_count == int(send)
    expected_endpoint = (endpoint or '').strip() or 'fba_alloy:4317'
    assert expected_endpoint == config.GRAFANA_OTLP_GRPC_ENDPOINT


@pytest.mark.parametrize('value', ['', '  '])
def test_blank_otlp_switches_are_unset(monkeypatch, value):
    monkeypatch.setenv('ENVIRONMENT', 'prod')
    monkeypatch.setenv('GRAFANA_OTLP_ENABLE', value)
    monkeypatch.setenv('GRAFANA_ALLOY_DEPLOYED', value)
    monkeypatch.delenv('GRAFANA_METRICS_ENABLE', raising=False)
    monkeypatch.delenv('GRAFANA_OTLP_GRPC_ENDPOINT', raising=False)
    config = Settings(_env_file=ENV_EXAMPLE_FILE_PATH)
    assert config.GRAFANA_OTLP_ENABLE is None
    assert config.GRAFANA_ALLOY_DEPLOYED is False
    monkeypatch.setenv('GRAFANA_OTLP_GRPC_ENDPOINT', 'collector:4317')
    assert Settings(_env_file=ENV_EXAMPLE_FILE_PATH).GRAFANA_OTLP_ENABLE is True


def test_alloy_compose_respects_mounted_env(monkeypatch, tmp_path):
    compose = yaml.safe_load((BASE_PATH.parent / 'docker-compose.yml').read_text(encoding='utf-8'))
    monkeypatch.setenv('ENVIRONMENT', 'prod')
    for name in ('METRICS_ENABLE', 'OTLP_ENABLE', 'OTLP_GRPC_ENDPOINT', 'ALLOY_DEPLOYED'):
        monkeypatch.delenv(f'GRAFANA_{name}', raising=False)
    for item in compose['services']['fba_server']['environment']:
        key, value = item.split('=', 1)
        monkeypatch.setenv(key, value)
    assert Settings(_env_file=ENV_EXAMPLE_FILE_PATH).GRAFANA_OTLP_ENABLE is True
    env = tmp_path / '.env.server'
    env.write_text('GRAFANA_OTLP_ENABLE=false\nGRAFANA_OTLP_GRPC_ENDPOINT=collector:4317\n', encoding='utf-8')
    config = Settings(_env_file=(ENV_EXAMPLE_FILE_PATH, env))
    assert config.GRAFANA_OTLP_ENABLE is False
    assert config.GRAFANA_OTLP_GRPC_ENDPOINT == 'collector:4317'


@pytest.mark.parametrize('incoming', ['proxy-id', str(uuid4()), uuid4().hex])
def test_local_request_id_matches_log(monkeypatch, tmp_path, incoming):
    # 独立的 TestClient 不能跨事件循环复用全局 Redis 连接，替换无关的 IP 归属地查询。
    ip = IpInfo(ip='127.0.0.1', country=None, region=None, city=None)
    monkeypatch.setattr('backend.middleware.state_middleware.parse_ip_info', AsyncMock(return_value=ip))
    monkeypatch.setattr(settings, 'GRAFANA_OTLP_ENABLE', False)
    monkeypatch.setattr(settings, 'GRAFANA_METRICS_ENABLE', True)
    app = FastAPI()
    registrar.register_middleware(app)

    @app.get('/probe')
    def probe() -> str:
        log.info('probe')
        return get_request_trace_id()

    path = tmp_path / 'access.log'
    sink = log.add(path, format='{request_id} {message}', filter=request_id_filter)
    try:
        with TestClient(app) as client:
            response = client.get('/probe', headers={'X-Request-ID': incoming})
    finally:
        log.remove(sink)
    assert response.status_code == 200
    rid = response.headers['X-Request-ID']
    assert rid == response.json() == UUID(rid).hex
    assert rid != incoming
    assert f'{rid} probe' in path.read_text(encoding='utf-8')


def test_export_failures_keep_first_and_summarize_repeats(monkeypatch):
    limited = otel.ExportFailureFilter()
    clock = Mock()
    monkeypatch.setattr(otel, 'time', clock)
    clock.monotonic.return_value = 100

    def failure(signal, code='UNAVAILABLE'):
        return logging.LogRecord(
            'exporter',
            logging.ERROR,
            '',
            0,
            'Failed to export %s to %s, %s %s',
            (signal, 'collector', code, 'details'),
            None,
        )

    assert limited.filter(failure('logs'))
    assert limited.filter(failure('traces'))
    assert limited.filter(failure('logs', 'DEADLINE_EXCEEDED'))
    assert not limited.filter(failure('logs'))
    clock.monotonic.return_value += 60
    summary = failure('logs')
    assert limited.filter(summary)
    assert '省略 1 条' in summary.getMessage()


def test_grpc_logger_keeps_each_failure_and_counts_repeats(monkeypatch, caplog):
    logger = logging.getLogger('opentelemetry.exporter.otlp.proto.grpc.exporter')
    # 保留 SDK 注册的过滤器，验证整条日志路径。测试结束时恢复原列表。
    monkeypatch.setattr(logger, 'filters', logger.filters.copy())
    clock = Mock()
    monkeypatch.setattr(otel, 'time', clock)
    clock.monotonic.return_value = 100
    otel.configure_export_logging()
    failures = [
        ('logs', grpc.StatusCode.UNAUTHENTICATED),
        ('traces', grpc.StatusCode.PERMISSION_DENIED),
        ('metrics', grpc.StatusCode.UNIMPLEMENTED),
    ]

    def emit(signal, code):
        logger.error('Failed to export %s to %s, error code: %s, error details: %s', signal, 'collector', code, 'test')

    for signal, code in failures:
        emit(signal, code)
    assert [record.args[::2] for record in caplog.records] == failures
    otel.configure_export_logging()
    assert sum(isinstance(f, otel.ExportFailureFilter) for f in logger.filters) == 1
    caplog.clear()
    for count, (signal, code) in enumerate(failures, 1):
        for _ in range(count):
            emit(signal, code)
    assert not caplog.records
    clock.monotonic.return_value += 60
    for signal, code in failures:
        emit(signal, code)
    assert len(caplog.records) == 3
    for count, message in enumerate(caplog.messages, 1):
        assert f'省略 {count} 条' in message


@pytest.mark.parametrize('environment', ['dev', 'prod'])
def test_alembic_loads_models_without_starting_exporters(monkeypatch, environment):
    # Alembic 首次加载入口的行为只能在还没导入 backend.main 的新进程里验证。
    monkeypatch.setenv('GRAFANA_OTLP_ENABLE', 'true')
    monkeypatch.setenv('GRAFANA_METRICS_ENABLE', 'false')
    script = """
from alembic import command
from alembic.config import Config
from backend.core import registrar
from backend.core.conf import settings
from backend.common.model import MappedBase
import sys

def unexpected_export(app):
    raise AssertionError('Alembic started OTLP')

registrar.init_otel = unexpected_export
settings.ENVIRONMENT = sys.argv[1]
command.stamp(Config('alembic.ini'), 'head', sql=True)
assert 'sys_user' in MappedBase.metadata.tables
assert settings.GRAFANA_OTLP_ENABLE is True
"""
    result = subprocess.run(
        [sys.executable, '-c', script, environment],
        cwd=BASE_PATH,
        check=True,
        timeout=45,
        capture_output=True,
        text=True,
    )
    assert '已关闭 /metrics 和 OTLP' not in result.stdout + result.stderr


def test_all_exporters_reach_configured_receiver(monkeypatch):
    # SDK 的 provider 和插桩全局只装一次，用子进程隔离，避免污染其他测试。
    for key in os.environ.copy():
        if key.lower() in {'http_proxy', 'https_proxy', 'all_proxy', 'grpc_proxy'}:
            monkeypatch.delenv(key)
    monkeypatch.setenv('ENVIRONMENT', 'dev')
    monkeypatch.setenv('GRAFANA_METRICS_ENABLE', 'false')
    monkeypatch.setenv('GRAFANA_OTLP_ENABLE', 'true')
    received = {}

    def receiver(signal):
        def export(payload, context):
            received.setdefault(signal, []).append(payload)
            return b''  # 空的 Export*ServiceResponse

        return grpc.method_handlers_generic_handler(
            f'opentelemetry.proto.collector.{signal.lower()}.v1.{signal}Service',
            {'Export': grpc.unary_unary_rpc_method_handler(export)},
        )

    with ThreadPoolExecutor() as pool:
        server = grpc.server(pool)
        server.add_generic_rpc_handlers([receiver(s) for s in ('Logs', 'Metrics', 'Trace')])
        port = server.add_insecure_port('127.0.0.1:0')
        monkeypatch.setenv('GRAFANA_OTLP_GRPC_ENDPOINT', f'127.0.0.1:{port}')
        server.start()
        try:
            result = subprocess.run(
                [sys.executable, '-c', 'from backend.tests.test_otlp import _export_probe; _export_probe()'],
                cwd=BASE_PATH.parent,
                capture_output=True,
                text=True,
                check=True,
                timeout=45,
            )
        finally:
            server.stop(0).wait()
    trace_id = bytes.fromhex(result.stdout.split('probe-id=')[1].splitlines()[0])
    assert len(trace_id) == 16
    assert any(trace_id in batch for batch in received['Trace'])
    assert any(trace_id in batch and b'probe-log' in batch for batch in received['Logs'])
    assert any(b'probe.metric' in batch for batch in received['Metrics'])
    assert 'Exporter already shutdown' in result.stdout
    assert all(b'Exporter already shutdown' not in batch for batch in received['Logs'])


def _export_probe():
    from opentelemetry import _logs, metrics, trace

    from backend.common.log import setup_logging

    setup_logging()
    app = FastAPI()
    registrar.register_middleware(app)
    registrar.register_metrics(app)

    @app.get('/probe')
    def probe() -> str:
        log.info('probe-log')
        metrics.get_meter('probe').create_counter('probe.metric').add(1)
        return get_request_trace_id()

    with TestClient(app) as client:
        print(f'probe-id={client.get("/probe").json()}')
    # 重复 shutdown 让真实 SDK 经 stdlib logging → loguru 发出一条警告，不必等待网络超时。
    exporter = otel.OTLPLogExporter(endpoint=settings.GRAFANA_OTLP_GRPC_ENDPOINT, insecure=True)
    exporter.shutdown()
    exporter.shutdown()
    for provider in (trace.get_tracer_provider(), metrics.get_meter_provider(), _logs.get_logger_provider()):
        provider.force_flush()
