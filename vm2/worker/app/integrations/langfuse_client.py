# vm2/worker/app/integrations/langfuse_client.py
"""
Langfuse Client — интеграция с Langfuse observability (SDK v5.2.0, OTel-native).
Production Blueprint v5.3.1 — ВМ №2

Назначение:
  - Инициализация Langfuse SDK v5.2.0 для трейсинга графов.
  - Предоставление CallbackHandler для LangGraph (авто-трейсинг узлов).
  - Инжест через OTel-эндпоинт /api/public/otel/v1/traces (§3.6).
  - mTLS клиентским сертификатом воркера (§3.4).
  - trace_id прокидывается в задачи (§5.5).

Совместимость:
  - langfuse==5.2.0 (Python SDK v5, OTel-native)
  - Langfuse server v4.59.0+ (§3.6)
  - Python >=3.11 (Blueprint: Python 3.14)
  - langchain-core>=1 (§3.6: langgraph 1.2.24)
"""

import os
from typing import Optional

import httpx
import structlog

from worker.app.settings import Settings, get_settings

# OTel OTLP-экспортер (requests) читает пути mTLS-сертификатов из env при импорте SDK
_boot_settings = get_settings()
if _boot_settings.langfuse_ca_cert_path:
    os.environ.setdefault("OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE", _boot_settings.langfuse_ca_cert_path)
    os.environ.setdefault("OTEL_EXPORTER_OTLP_CERTIFICATE", _boot_settings.langfuse_ca_cert_path)
if _boot_settings.langfuse_client_cert_path:
    os.environ.setdefault("OTEL_EXPORTER_OTLP_TRACES_CLIENT_CERTIFICATE", _boot_settings.langfuse_client_cert_path)
    os.environ.setdefault("OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE", _boot_settings.langfuse_client_cert_path)
if _boot_settings.langfuse_client_key_path:
    os.environ.setdefault("OTEL_EXPORTER_OTLP_TRACES_CLIENT_KEY", _boot_settings.langfuse_client_key_path)
    os.environ.setdefault("OTEL_EXPORTER_OTLP_CLIENT_KEY", _boot_settings.langfuse_client_key_path)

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

    Blueprint §5.5: "SDK langfuse==5.2.0 в воркере, trace_id прокидывается в задачи."
    Blueprint §3.6: "Инжест — OTel-эндпоинт /api/public/otel/v1/traces."
    Blueprint §3.4: "mTLS клиентским сертификатом воркера."
    """

    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()
        self._http_client: Optional[httpx.Client] = None
        self._initialized: bool = False

    def _init_sdk(self) -> None:
        """
        Ленивая инициализация глобального Langfuse singleton с mTLS.

        Конструктор Langfuse() регистрирует экземпляр как глобальный клиент.
        Последующие вызовы get_client() возвращают этот же экземпляр.
        SDK v5 отправляет трейсы через OTel-эндпоинт /api/public/otel/v1/traces.
        """
        if self._initialized:
            return

        # mTLS HTTP-клиент для REST-вызовов SDK (§3.4)
        self._http_client = httpx.Client(
            verify=self.settings.langfuse_ca_cert_path,
            cert=(
                self.settings.langfuse_client_cert_path,
                self.settings.langfuse_client_key_path,
            ),
            timeout=30.0,
            trust_env=False,
        )

        # Инициализация глобального Langfuse клиента (§3.6).
        # Конструктор регистрирует его как singleton для get_client().
        Langfuse(
            public_key=self.settings.langfuse_public_key,
            secret_key=self.settings.langfuse_secret_key,
            host=self.settings.langfuse_host,
            httpx_client=self._http_client,
        )

        self._initialized = True
        logger.info(
            "Langfuse SDK v5 initialized",
            host=self.settings.langfuse_host,
        )

    def get_callback_handler(self) -> CallbackHandler:
        """
        Создание CallbackHandler для LangGraph.

        Handler автоматически наследует текущий контекст трейса
        (trace_id, session_id, user_id), заданный через
        propagate_attributes() или start_as_current_observation()
        в вызывающем коде (registry.py).

        Returns:
            CallbackHandler для передачи в config={"callbacks": [handler]}.
        """
        self._init_sdk()
        return CallbackHandler()

    @staticmethod
    def create_trace_id(seed: str) -> str:
        """
        Генерация детерминированного trace_id из seed (run_id).

        Blueprint §5.5: "trace_id прокидывается в задачи."
        Обеспечивает группировку всех наблюдений одного рана в единый трейс.

        Args:
            seed: Строка-основа (обычно run_id).

        Returns:
            Детерминированный trace_id (hex, 32 символа).
        """
        return Langfuse.create_trace_id(seed=seed)

    def flush(self) -> None:
        """Принудительная отправка всех буферизованных трейсов в Langfuse."""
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


# Глобальный экземпляр клиента
langfuse_client = LangfuseClient()
