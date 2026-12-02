# vm2/worker/app/main.py
"""
TaskIQ Worker Main — Инициализация брокера, жизненный цикл и регистрация задач.
Production Blueprint v5.3.1. — ВМ №2

Назначение:
  - Настройка хуков жизненного цикла брокера (startup/shutdown).
  - Инициализация LangGraph Checkpoint Saver (PostgreSQL).
  - Инициализация пулов соединений и внешних клиентов.
  - Импорт модулей с задачами для их регистрации в брокере.

Интеграция с Langfuse (§5.5):
  Langfuse Python SDK v5.2.0 (OTel-native). Клиент ленивый:
  обёртка LangfuseClient создаёт httpx-клиент с mTLS и инстанс Langfuse
  при первом обращении. При старте воркера выполняется принудительная
  инициализация для fail-fast-проверки конфигурации (ключи, сертификаты,
  base_url) до приёма первой задачи из очереди TaskIQ.
  При завершении выполняется flush + shutdown для гарантии доставки
  трейсов перед остановкой процесса.
"""

import structlog
from taskiq import TaskiqState

from worker.app.broker import broker
from worker.app.integrations import corp_pg_client, gpu_client, langfuse_client, s3_client
from worker.app.settings import get_settings

from worker.app import tasks  # noqa: F401
from worker.app.graphs import document_processing  # noqa: F401 (side-effect: регистрация графа)
from worker.app.graphs.registry import graph_registry

logger = structlog.get_logger()


@broker.on_event("startup")
async def startup(state: TaskiqState) -> None:
    """
    Инициализация ресурсов при старте воркера.
    Выполняется один раз при запуске процесса worker.
    """
    settings = get_settings()
    log = logger.bind(
        environment=settings.environment,
        worker_id=getattr(state, "worker_id", "unknown"),
    )
    log.info("Worker startup initiated")

    # 1. Инициализация LangGraph Checkpoint Saver (PostgreSQL)
    # Blueprint §3.1: чекпоинты живут в PostgreSQL ВМ №2.
    try:
        await graph_registry.init_checkpointer()
        log.info(
            "LangGraph checkpointer initialized",
            registered_graphs=graph_registry.list_graphs(),
        )
    except Exception as e:
        log.error("Failed to initialize checkpointer", error=str(e), exc_info=True)
        raise

    # 2. Явная инициализация Langfuse SDK v5.2.0 (OTel-native).
    # Blueprint §5.5: "SDK langfuse==5.2.0 в воркере."
    # Вызов _get_client() — контракт точки входа (единый стиль с gpu_client/s3_client).
    # Создаёт httpx mTLS-клиент и инстанс Langfuse, что позволяет fail-fast
    # обнаружить ошибки конфигурации (ключи, сертификаты, base_url)
    # до приёма первой задачи из очереди TaskIQ.
    try:
        langfuse_client._get_client()
        # settings.langfuse_base_url появится после синхронизации Settings;
        # до тех пор fallback на существующее поле langfuse_host.
        langfuse_url = getattr(settings, "langfuse_base_url", None) or settings.langfuse_host
        log.info("Langfuse SDK v5 initialized", base_url=langfuse_url)
    except Exception as e:
        log.error("Failed to initialize Langfuse", error=str(e), exc_info=True)
        raise

    # 3. Ленивая инициализация внешних клиентов (первый вызов создаст подключения)
    # gpu_client, s3_client, corp_pg_client — создадут подключения при первом вызове.

    log.info("Worker startup completed successfully")


@broker.on_event("shutdown")
async def shutdown(state: TaskiqState) -> None:
    """
    Очистка ресурсов при graceful shutdown воркера.
    Выполняется при получении SIGTERM/SIGINT.
    """
    log = logger.bind(worker_id=getattr(state, "worker_id", "unknown"))
    log.info("Worker shutdown initiated")

    try:
        # 1. Закрытие LangGraph Checkpoint Saver (PostgreSQL pool)
        await graph_registry.close_checkpointer()

        # 2. Закрытие HTTP-клиентов и пулов соединений
        await gpu_client.close()
        await corp_pg_client.close()

        # 3. Flush + shutdown Langfuse SDK.
        # Метод close() внутри выполняет:
        #   - flush() — отправка всех буферизованных трейсов
        #   - shutdown() — закрытие внутренних очередей
        #   - закрытие mTLS HTTP-клиента
        # Blueprint §5.7: "OTel-инжест синхронных и фоновых ранов виден."
        await langfuse_client.close()

        # s3_client — boto3, не требует явного закрытия

        log.info("Worker shutdown completed successfully")
    except Exception as e:
        log.error("Error during worker shutdown", error=str(e), exc_info=True)