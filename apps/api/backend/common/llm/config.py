"""按 `LLM_*` 配置建客户端（#511）。业务里「调一次模型」的功能都从这里取，不经过 AI 插件"""

from backend.common.llm.client import OpenAICompatClient, _retry_delay
from backend.core.conf import settings

REQUIRED_KEYS = ('LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL')
#: 外层超时在「每次请求都用满 `LLM_TIMEOUT`、重试之间的等待也等满」之外多留的余量（秒）
CALL_SLACK_SECONDS = 5


class LlmNotConfiguredError(Exception):
    """`LLM_*` 没配全或地址不对。调用方翻成当前语言的那句「没有配置模型」"""

    def __init__(self, missing: list[str]) -> None:
        self.missing = missing
        super().__init__(f'模型网关没有配置好：{", ".join(missing)}')


def configured_client() -> OpenAICompatClient:
    """按当前配置建一个客户端；没配全抛 `LlmNotConfiguredError`。

    每次调用都现读 `settings`，不缓存客户端：客户端本身很轻（连接在 `stream_chat` 里按需开），
    缓存了反而让测试里改配置不生效。
    """
    missing = [key for key in REQUIRED_KEYS if not str(getattr(settings, key)).strip()]
    base_url = settings.LLM_BASE_URL.strip()
    if base_url and not base_url.startswith(('http://', 'https://')):
        # 和供应商表单同一条校验：地址不对的失败方式是一串看不懂的 httpx 报错，这里先拦下来说清楚
        missing.append('LLM_BASE_URL（必须以 http:// 或 https:// 开头）')
    # 范围同原来的供应商表单：超时 0 时每次请求当场超时、还会按重试次数再失败几轮，看起来像网关挂了
    if not 1 <= settings.LLM_TIMEOUT <= 600:
        missing.append('LLM_TIMEOUT（1–600 秒）')
    if not 0 <= settings.LLM_MAX_RETRIES <= 5:
        missing.append('LLM_MAX_RETRIES（0–5）')
    if missing:
        raise LlmNotConfiguredError(missing)
    return OpenAICompatClient(
        base_url=base_url,
        api_key=settings.LLM_API_KEY.strip(),
        model=settings.LLM_MODEL.strip(),
        timeout=settings.LLM_TIMEOUT,
        verify_ssl=settings.LLM_VERIFY_SSL,
        use_proxy=settings.LLM_USE_PROXY,
        max_retries=settings.LLM_MAX_RETRIES,
    )


def call_timeout(*, cap: float) -> float:
    """调用方套在「调一次模型」外面的超时：(LLM_MAX_RETRIES + 1) × LLM_TIMEOUT + 重试间隔 + 余量，不超过 `cap`

    🔴 原来审批的填单 / 设计器 / 预审外面套的是写死的 90 / 90 / 240 秒：默认 120 秒的单次请求到 90 秒就被掐掉，
    `LLM_TIMEOUT`（「单次请求超时」）和 `LLM_MAX_RETRIES` 在这三处都不是它写的意思（1.3.0 发版前复查）。
    `cap` 是调用方自己的硬顶（nginx / Celery 任务的 300 秒）：配得再大，超过它的部分也等不到
    """
    retries = max(0, settings.LLM_MAX_RETRIES)
    waits = sum(_retry_delay(attempt) for attempt in range(1, retries + 1))
    return min(cap, max(1, settings.LLM_TIMEOUT) * (retries + 1) + waits + CALL_SLACK_SECONDS)
