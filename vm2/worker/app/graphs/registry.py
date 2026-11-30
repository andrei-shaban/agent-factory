# vm2/worker/app/graphs/registry.py
"""
Graph Registry — реестр и оркестратор графов LangGraph.
Production Blueprint v5.3.1. — ВМ №2

Регистрация графов, компиляция с AsyncPostgresSaver (чекпоинты в PG),
запуск, resume после HITL и чтение состояния для снапшота.

Интеграция с Langfuse (§3.6, §5.5):
  - CallbackHandler для авто-трейсинга узлов графа.
  - Детерминированный trace_id из run_id.
  - session_id = thread_id, user_id из контекста пользователя.
  - Теги для фильтрации в Langfuse UI.
"""
import uuid
from typing import Any, Dict, Optional

import structlog
from langfuse import get_client, propagate_attributes
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.graph import StateGraph
from langgraph.types import Command
from psycopg_pool import AsyncConnectionPool

from worker.app.integrations import langfuse_client
from worker.app.settings import Settings, get_settings

logger = structlog.get_logger()


def _normalize_pg_url(url: str) -> str:
    """psycopg 3 понимает только postgresql:// / postgres://."""
    if url.startswith("postgresql+asyncpg://"):
        url = url.replace("postgresql+asyncpg://", "postgresql://", 1)
    elif url.startswith("postgresql+ssl://"):
        url = url.replace("postgresql+ssl://", "postgresql://", 1)
    if "sslmode=" not in url:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}sslmode=require"
    return url


class GraphRegistry:
    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()
        self._graphs: Dict[str, StateGraph] = {}
        self._pool: Optional[AsyncConnectionPool] = None
        self._checkpointer: Optional[AsyncPostgresSaver] = None

    def register(self, name: str, graph: StateGraph) -> None:
        if name in self._graphs:
            logger.warning("Graph already registered, overwriting", graph_name=name)
        self._graphs[name] = graph
        logger.info("Graph registered", graph_name=name)

    def get(self, name: str) -> Optional[StateGraph]:
        return self._graphs.get(name)

    def list_graphs(self) -> list[str]:
        return list(self._graphs.keys())

    async def init_checkpointer(self) -> None:
        if self._checkpointer is not None:
            return
        conninfo = _normalize_pg_url(self.settings.postgres_runtime_url)
        logger.info("Initializing PostgresSaver", url=conninfo.split("@")[-1])
        # Служебный пул чекпоинтера: row_factory НЕ dict_row —
        # AsyncPostgresSaver читает строки по индексам.
        self._pool = AsyncConnectionPool(
            conninfo=conninfo,
            min_size=2,
            max_size=10,
            timeout=30,
            kwargs={"autocommit": True, "prepare_threshold": 0},
        )
        await self._pool.open()
        self._checkpointer = AsyncPostgresSaver(self._pool)
        await self._checkpointer.setup()
        logger.info("PostgresSaver initialized and schema ready")

    async def close_checkpointer(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None
            self._checkpointer = None
            logger.info("PostgresSaver closed")

    async def run(
        self,
        graph_name: str,
        initial_state: Dict[str, Any],
        thread_id: str,
        run_id: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Запуск графа с чекпоинтами и трейсингом в Langfuse.

        Blueprint §5.5: "trace_id прокидывается в задачи."
        Blueprint §3.7.2: "Воркер исполняет ран в пользовательском контексте."

        Args:
            graph_name: Имя зарегистрированного графа.
            initial_state: Начальное состояние графа.
            thread_id: Идентификатор треда (= session_id в Langfuse).
            run_id: Идентификатор рана (= trace_id в Langfuse).
            user_id: Идентификатор пользователя (из Keycloak).
        """
        graph = self.get(graph_name)
        if graph is None:
            raise ValueError(f"Graph '{graph_name}' not found in registry")
        if self._checkpointer is None:
            await self.init_checkpointer()

        run_id = run_id or str(uuid.uuid4())
        log = logger.bind(run_id=run_id, thread_id=thread_id, graph=graph_name)
        log.info("Starting graph execution")

        compiled = graph.compile(checkpointer=self._checkpointer)

        # --- Langfuse трейсинг (§5.5) ---
        # Инициализация SDK и создание CallbackHandler
        handler = langfuse_client.get_callback_handler()
        trace_id = langfuse_client.create_trace_id(seed=run_id)
        client = get_client()

        # Оборачиваем вызов графа в контекст трейса с детерминированным trace_id.
        # Все наблюдения (узлы графа, LLM-вызовы, tools) будут частью этого трейса.
        with client.start_as_current_observation(
            as_type="span",
            name=graph_name,
            trace_context={"trace_id": trace_id},
        ) as span:
            span.update(input=initial_state)

            # Устанавливаем атрибуты трейса: session_id, user_id
            with propagate_attributes(
                session_id=thread_id,
                user_id=user_id,
            ):
                config = {
                    "configurable": {"thread_id": thread_id},
                    "callbacks": [handler],
                    "metadata": {
                        "langfuse_tags": [graph_name, "factory-run"],
                    },
                }
                try:
                    final_state = await compiled.ainvoke(initial_state, config)
                    log.info(
                        "Graph execution finished",
                        status=final_state.get("status", "unknown"),
                    )
                    span.update(output=final_state)
                    return final_state
                except Exception as e:
                    log.error("Graph execution failed", error=str(e), exc_info=True)
                    raise

    async def resume(
        self,
        graph_name: str,
        thread_id: str,
        human_response: Dict[str, Any],
        run_id: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Возобновление графа после HITL-паузы.

        Blueprint §5.5: "trace_id прокидывается в задачи."
        Blueprint §3.1: "TTL на ключ Stream на горизонт HITL-паузы (30 дней)."

        Args:
            graph_name: Имя зарегистрированного графа.
            thread_id: Идентификатор треда (= session_id в Langfuse).
            human_response: Ответ пользователя из HITL-формы.
            run_id: Идентификатор рана (= trace_id в Langfuse).
            user_id: Идентификатор пользователя (из Keycloak).
        """
        graph = self.get(graph_name)
        if graph is None:
            raise ValueError(f"Graph '{graph_name}' not found in registry")
        if self._checkpointer is None:
            await self.init_checkpointer()

        run_id = run_id or str(uuid.uuid4())
        log = logger.bind(run_id=run_id, thread_id=thread_id, graph=graph_name)
        log.info("Resuming graph after HITL")

        compiled = graph.compile(checkpointer=self._checkpointer)

        # --- Langfuse трейсинг (§5.5) ---
        handler = langfuse_client.get_callback_handler()
        trace_id = langfuse_client.create_trace_id(seed=run_id)
        client = get_client()

        with client.start_as_current_observation(
            as_type="span",
            name=f"{graph_name} (resume)",
            trace_context={"trace_id": trace_id},
        ) as span:
            span.update(input=human_response)

            with propagate_attributes(
                session_id=thread_id,
                user_id=user_id,
            ):
                config = {
                    "configurable": {"thread_id": thread_id},
                    "callbacks": [handler],
                    "metadata": {
                        "langfuse_tags": [graph_name, "factory-resume"],
                    },
                }
                try:
                    final_state = await compiled.ainvoke(
                        Command(resume=human_response), config
                    )
                    log.info("Graph resumed", status=final_state.get("status", "unknown"))
                    span.update(output=final_state)
                    return final_state
                except Exception as e:
                    log.error("Graph resume failed", error=str(e), exc_info=True)
                    raise

    async def get_state(self, graph_name: str, thread_id: str) -> Dict[str, Any]:
        """Актуальное состояние из чекпоинта PG — для снапшота при реконнекте (§3.1)."""
        graph = self.get(graph_name)
        if graph is None:
            raise ValueError(f"Graph '{graph_name}' not found in registry")
        if self._checkpointer is None:
            await self.init_checkpointer()
        compiled = graph.compile(checkpointer=self._checkpointer)
        snapshot = await compiled.aget_state({"configurable": {"thread_id": thread_id}})
        return dict(snapshot.values) if snapshot and snapshot.values else {}


graph_registry = GraphRegistry()