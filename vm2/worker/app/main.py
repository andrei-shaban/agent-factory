#vm2/worker/app/main.py
import structlog
from taskiq import TaskiqEvents, TaskiqState

from worker.app.broker import broker
from worker.app.integrations import corp_pg_client, gpu_client, langfuse_client, s3_client
from worker.app.settings import get_settings

from worker.app import tasks
from worker.app.graphs import document_processing
from worker.app.graphs.registry import graph_registry

logger = structlog.get_logger()


@broker.on_event(TaskiqEvents.WORKER_STARTUP)
async def startup(state: TaskiqState) -> None:
    settings = get_settings()
    log = logger.bind(
        environment=settings.environment,
        worker_id=getattr(state, "worker_id", "unknown"),
    )
    log.info("Worker startup initiated")

    try:
        await graph_registry.init_checkpointer()
        log.info(
            "LangGraph checkpointer initialized",
            registered_graphs=graph_registry.list_graphs(),
        )
    except Exception as e:
        log.error("Failed to initialize checkpointer", error=str(e), exc_info=True)
        raise

    try:
        langfuse_client.get_callback_handler()
        log.info("Langfuse SDK initialized", host=settings.langfuse_host)
    except Exception as e:
        log.error("Failed to initialize Langfuse", error=str(e), exc_info=True)
        raise

    log.info("Worker startup completed successfully")


@broker.on_event(TaskiqEvents.WORKER_SHUTDOWN)
async def shutdown(state: TaskiqState) -> None:
    log = logger.bind(worker_id=getattr(state, "worker_id", "unknown"))
    log.info("Worker shutdown initiated")

    try:
        await graph_registry.close_checkpointer()
        await gpu_client.close()
        await corp_pg_client.close()
        await langfuse_client.close()
        log.info("Worker shutdown completed successfully")
    except Exception as e:
        log.error("Error during worker shutdown", error=str(e), exc_info=True)