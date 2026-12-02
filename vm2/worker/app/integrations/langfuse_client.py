# vm2/worker/app/integrations/langfuse_client.py
"""
Langfuse Client — интеграция с Langfuse observability (SDK v5.2.0, OTel-native).
Production Blueprint v5.3.1 — ВМ №2
"""

import os
from typing import Optional

import httpx
import structlog

from worker.app.settings import Settings, get_settings

_boot_settings = get_settings()

if getattr(_boot_settings, "langfuse_ca_cert_path", None):
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE",
        _boot_settings.langfuse_ca_cert_path,
    )
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_CERTIFICATE",
        _boot_settings.langfuse_ca_cert_path,
    )

if getattr(_boot_settings, "langfuse_client_cert_path", None) and getattr(
    _boot_settings, "langfuse_client_key_path", None
):
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_TRACES_CLIENT_CERTIFICATE",
        _boot_settings.langfuse_client_cert_path,
    )
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE",
        _boot_settings.langfuse_client_cert_path,
    )
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_TRACES_CLIENT_KEY",
        _boot_settings.langfuse_client_key_path,
    )
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_CLIENT_KEY",
        _boot_settings.langfuse_client_key_path,
    )

_otel_compression = getattr(_boot_settings, "langfuse_otel_compression", None)
if _otel_compression:
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_TRACES_COMPRESSION",
        _otel_compression,
    )
    os.environ.setdefault(
        "OTEL_EXPORTER_OTLP_COMPRESSION",
        _otel_compression,
    )

from langfuse import Langfuse, get_client  # noqa: E402
from langfuse.langchain import CallbackHandler  # noqa: E402

logger = structlog.get_logger()


class LangfuseClient:
    """
    Обёртка над Langfuse SDK v5.2.0 для воркера.

    Задачи:
      1. Инициализация глобального singleton Langfuse с mTLS.
      2. Создание CallbackHandler для LangGraph (авто-трейсинг).
      3. Управление жизненным циклом: flush / shutdown.
    """

    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()
        self._http_client: Optional[httpx.Client] = None
        self._initialized: bool = False

    def _init_sdk(self) -> None:
        """
        Ленивая инициализация глобального Langfuse singleton с mTLS.

        Конструктор регистрирует экземпляр как глобальный клиент,
        последующие вызовы get_client() возвращают этот же экземпляр.
        Трейсы уходят через отдельный экспортёр на
        /api/public/otel/v1/traces (mTLS — из переменных окружения выше).
        """
        if self._initialized:
            return

        httpx_kwargs = {
            "timeout": 30.0,
            "trust_env": False,
        }

        if getattr(self.settings, "langfuse_ca_cert_path", None):
            httpx_kwargs["verify"] = self.settings.langfuse_ca_cert_path

        cert_path = getattr(self.settings, "langfuse_client_cert_path", None)
        key_path = getattr(self.settings, "langfuse_client_key_path", None)
        if cert_path and key_path:
            httpx_kwargs["cert"] = (cert_path, key_path)

        self._http_client = httpx.Client(**httpx_kwargs)

        base_url = getattr(self.settings, "langfuse_host", None)

        Langfuse(
            public_key=self.settings.langfuse_public_key,
            secret_key=self.settings.langfuse_secret_key,
            base_url=base_url,
            httpx_client=self._http_client,
            debug=getattr(self.settings, "langfuse_debug", False),
            sample_rate=getattr(self.settings, "langfuse_sample_rate", 1.0),
            otel_compression=getattr(self.settings, "langfuse_otel_compression", None),
        )

        self._initialized = True
        logger.info(
            "Langfuse SDK v5 initialized",
            base_url=base_url,
        )

    def get_callback_handler(self) -> CallbackHandler:
        """
        Создание CallbackHandler для LangGraph.

        Handler наследует текущий контекст трейса (trace_id, session_id,
        user_id), заданный через propagate_attributes() или
        start_as_current_observation() в вызывающем коде (registry.py).
        """
        self._init_sdk()
        return CallbackHandler()

    @staticmethod
    def create_trace_id(seed: str) -> str:
        """
        Детерминированный trace_id из seed (обычно run_id).

        Blueprint §5.5: "trace_id прокидывается в задачи."
        Обеспечивает группировку всех наблюдений одного рана в единый трейс.
        """
        return Langfuse.create_trace_id(seed=seed)

    def flush(self) -> None:
        """Принудительная отправка всех буферизованных трейсов."""
        if not self._initialized:
            return
        try:
            get_client().flush()
            logger.debug("Langfuse traces flushed")
        except Exception as e:
            logger.warning("Langfuse flush failed", error=str(e))

    def shutdown(self) -> None:
        """Flush + shutdown SDK. Закрывает внутренние очереди и соединения."""
        if not self._initialized:
            return
        try:
            get_client().shutdown()
            logger.info("Langfuse SDK shut down")
        except Exception as e:
            logger.warning("Langfuse shutdown error", error=str(e))
        finally:
            if self._http_client:
                self._http_client.close()
                self._http_client = None
            self._initialized = False

    async def close(self) -> None:
        """Async-обёртка для совместимости с shutdown hook в main.py."""
        self.shutdown()


langfuse_client = LangfuseClient()