import logging
import time

from threading import Lock

from fastapi import FastAPI
from opentelemetry import _logs, metrics, trace
from opentelemetry.exporter.otlp.proto.grpc._log_exporter import OTLPLogExporter
from opentelemetry.exporter.otlp.proto.grpc.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.asyncio import AsyncioInstrumentor
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
from opentelemetry.instrumentation.logging import LoggingInstrumentor
from opentelemetry.instrumentation.redis import RedisInstrumentor
from opentelemetry.instrumentation.sqlalchemy import SQLAlchemyInstrumentor
from opentelemetry.sdk._logs import LoggerProvider, LoggingHandler
from opentelemetry.sdk._logs._internal.export import BatchLogRecordProcessor
from opentelemetry.sdk._shared_internal import DuplicateFilter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from redis.observability.config import OTelConfig
from redis.observability.providers import get_observability_instance

from backend.common.log import log, request_id_filter
from backend.core.conf import settings
from backend.database.db import get_database_engines
from backend.database.redis import redis_client


class ExportFailureFilter(logging.Filter):
    """SDK 1.45 的 DuplicateFilter 只对比上一条，三种信号的重试和最终失败交错就会刷屏。"""

    def __init__(self) -> None:
        super().__init__()
        self._recent: dict[tuple[str, str, str], tuple[float, int]] = {}
        self._lock = Lock()

    def filter(self, record: logging.LogRecord) -> bool:
        # 只合并 gRPC exporter 两个已知模板。SDK 改格式时宁可多打，也不能漏掉新的告警。
        if not isinstance(record.args, tuple) or not isinstance(record.msg, str):
            return True
        if record.msg.startswith('Transient error %s') and len(record.args) == 5:
            code, signal = record.args[:2]
        elif record.msg.startswith('Failed to export %s') and len(record.args) == 4:
            signal, _, code, _ = record.args
        else:
            return True

        key = (record.msg, str(signal), str(code))
        now = time.monotonic()
        with self._lock:
            last, skipped = self._recent.get(key, (-float('inf'), 0))
            if now - last < 60:
                self._recent[key] = (last, skipped + 1)
                return False
            self._recent[key] = (now, 0)
        if skipped:
            record.msg += f'（期间省略 {skipped} 条同类日志）'
        return True


def init_resource(service_name: str) -> Resource:
    """
    初始化资源

    :param service_name: 服务名称
    :return:
    """
    from backend import __version__

    return Resource(
        attributes={
            'service.name': service_name,
            'service.version': __version__,
            'deployment.environment': settings.ENVIRONMENT,
        },
    )


def init_tracer(resource: Resource) -> None:
    """
    初始化追踪器

    :param resource: 遥测资源
    :return:
    """
    provider = TracerProvider(resource=resource)
    exporter = OTLPSpanExporter(endpoint=settings.GRAFANA_OTLP_GRPC_ENDPOINT, insecure=True)
    processor = BatchSpanProcessor(span_exporter=exporter)

    provider.add_span_processor(processor)
    trace.set_tracer_provider(provider)


def init_metrics(resource: Resource) -> None:
    """
    初始化指标

    :param resource: 遥测资源
    :return:
    """
    exporter = OTLPMetricExporter(endpoint=settings.GRAFANA_OTLP_GRPC_ENDPOINT, insecure=True)
    reader = PeriodicExportingMetricReader(exporter=exporter)
    provider = MeterProvider(resource=resource, metric_readers=[reader])

    metrics.set_meter_provider(provider)


def init_logging(resource: Resource) -> None:
    """
    初始化日志

    :param resource: 遥测资源
    :return:
    """
    provider = LoggerProvider(resource=resource)
    exporter = OTLPLogExporter(endpoint=settings.GRAFANA_OTLP_GRPC_ENDPOINT, insecure=True)
    processor = BatchLogRecordProcessor(exporter=exporter)

    provider.add_log_record_processor(processor)
    _logs.set_logger_provider(provider)

    otel_logging_handler = LoggingHandler(logger_provider=provider)
    log.add(
        otel_logging_handler,
        level=settings.LOG_STD_LEVEL,
        format=settings.LOG_FORMAT,
        # SDK 自身的重试和失败仍写本地日志，不能再入队触发下一轮导出。
        filter=lambda record: not (record['name'] or '').startswith('opentelemetry.') and request_id_filter(record),
    )


def configure_export_logging() -> None:
    # SDK 按模板去重，会把不同信号、状态码的首条失败一起吞掉。只替换这个 logger 上的去重器。
    logger = logging.getLogger('opentelemetry.exporter.otlp.proto.grpc.exporter')
    for existing in logger.filters.copy():
        if isinstance(existing, DuplicateFilter):
            logger.removeFilter(existing)
    if not any(isinstance(f, ExportFailureFilter) for f in logger.filters):
        logger.addFilter(ExportFailureFilter())


def init_otel(app: FastAPI) -> None:
    """
    初始化 OpenTelemetry

    :param app: FastAPI 应用实例
    :return:
    """
    configure_export_logging()
    resource = init_resource(settings.GRAFANA_PROMETHEUS_APP_NAME)
    init_tracer(resource)
    init_metrics(resource)
    init_logging(resource)

    # Redis 原生指标
    redis_otel = get_observability_instance()
    redis_otel.init(OTelConfig())

    AsyncioInstrumentor().instrument()
    HTTPXClientInstrumentor().instrument()
    # 禁止自动将 OTel handler 安装到 stdlib root logger，
    # 避免与上面注册的 LoggingHandler（loguru sink）重复推送。
    LoggingInstrumentor().instrument(set_logging_format=True, enable_log_auto_instrumentation=False)
    RedisInstrumentor.instrument_client(client=redis_client)  # type: ignore
    for engine in get_database_engines().values():
        SQLAlchemyInstrumentor().instrument(engine=engine.sync_engine)
    FastAPIInstrumentor.instrument_app(app)
