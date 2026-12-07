# vm2/worker/app/graphs/registry.py
"""
Реестр графов LangGraph и драйвер исполнения (ВМ №2).

Роль: регистрация графов, инициализация чекпоинтера PostgresSaver, исполнение
и возобновление рана в пользовательском контексте с трейсингом Langfuse.
События в ленту публикует event_bus; Gateway граф не исполняет (SSOT §3.5).

Аудит версии: при старте исполнения в запись рана пишутся trace_id (ссылка
в Langfuse, §5.7) и sha256 файла манифеста сценария (§3.7.1, §5.2). Манифест
ищется в MANIFESTS_PATH по паре (scenario_id, scenario_version) — тем же
способом, что и генератор scenarios.json. trace_id уходит и в STATE_SNAPSHOT,
откуда его берёт панель (interfaces.md v0.3 §11).

Параметры пула psycopg — по SSOT §3.1. Проверка доступов и in-memory индекс
манифестов — отдельный модуль; здесь только аудит версии и трейса.
"""

import hashlib
import os
import uuid
from pathlib import Path
from typing import Any, Dict, Optional

import structlog
from langfuse import get_client, propagate_attributes
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.graph import StateGraph
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Command
from psycopg_pool import AsyncConnectionPool

from worker.app.event_bus import event_bus
from worker.app.integrations import langfuse_client
from worker.app.settings import Settings, get_settings

logger = structlog.get_logger()

_MANIFEST_SUFFIXES = {".yaml", ".yml", ".json"}


def _normalize_pg_url(url: str) -> str:
    if url.startswith("postgresql+asyncpg://"):
        url = url.replace("postgresql+asyncpg://", "postgresql://", 1)
    elif url.startswith("postgresql+ssl://"):
        url = url.replace("postgresql+ssl://", "postgresql://", 1)
    if "sslmode=" not in url:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}sslmode=require"
    return url


def _find_scenario_digest(
    scenario_id: Optional[str], scenario_version: Optional[str]
) -> Optional[str]:
    """sha256 файла манифеста сценария; None, если манифест не найден."""
    if not scenario_id or not scenario_version:
        return None

    root = Path(os.getenv("MANIFESTS_PATH", "/app/manifests"))
    if not root.is_dir():
        logger.warning("Manifests directory not found", path=str(root))
        return None

    try:
        import yaml
    except ImportError:
        logger.warning("PyYAML unavailable; scenario digest not computed")
        return None

    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in _MANIFEST_SUFFIXES:
            continue
        raw = path.read_bytes()
        try:
            doc = yaml.safe_load(raw.decode("utf-8-sig"))
        except Exception:
            continue
        if not isinstance(doc, dict) or doc.get("kind") != "scenario":
            continue
        if doc.get("id") == scenario_id and str(doc.get("version")) == str(scenario_version):
            return "sha256:" + hashlib.sha256(raw).hexdigest()

    logger.warning(
        "Scenario manifest not found",
        scenario_id=scenario_id,
        scenario_version=scenario_version,
    )
    return None


class GraphRegistry:
    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()
        self._graphs: Dict[str, StateGraph] = {}
        self._compiled_graphs: Dict[str, CompiledStateGraph] = {}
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
            self._compiled_graphs.clear()
            logger.info("PostgresSaver closed")

    def _get_compiled(self, graph_name: str) -> CompiledStateGraph:
        if graph_name not in self._compiled_graphs:
            graph = self.get(graph_name)
            if graph is None:
                raise ValueError(f"Graph '{graph_name}' not found in registry")
            if self._checkpointer is None:
                raise RuntimeError("Checkpointer not initialized")
            self._compiled_graphs[graph_name] = graph.compile(checkpointer=self._checkpointer)
        return self._compiled_graphs[graph_name]

    async def _persist_run_context(
        self, run_id: str, trace_id: str, scenario_digest: Optional[str] = None
    ) -> None:
        """Аудит исполненной версии и трейса; сбой не прерывает исполнение."""
        if self._pool is None:
            return
        try:
            async with self._pool.connection() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        UPDATE runs
                        SET trace_id = %s,
                            scenario_digest = COALESCE(%s, scenario_digest),
                            updated_at = NOW()
                        WHERE run_id = %s
                        """,
                        (trace_id, scenario_digest, run_id),
                    )
        except Exception as e:
            logger.warning("Failed to persist run context", run_id=run_id, error=str(e))

    async def run(
        self,
        graph_name: str,
        initial_state: Dict[str, Any],
        thread_id: str,
        run_id: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        graph = self.get(graph_name)
        if graph is None:
            raise ValueError(f"Graph '{graph_name}' not found in registry")
        if self._checkpointer is None:
            await self.init_checkpointer()

        run_id = run_id or str(uuid.uuid4())
        log = logger.bind(run_id=run_id, thread_id=thread_id, graph=graph_name)
        log.info("Starting graph execution")

        handler = langfuse_client.get_callback_handler()
        client = get_client()
        trace_id = langfuse_client.create_trace_id(seed=run_id)

        scenario_digest = _find_scenario_digest(
            initial_state.get("scenario_id"), initial_state.get("scenario_version")
        )
        await self._persist_run_context(run_id, trace_id, scenario_digest)
        try:
            await event_bus.publish_state_snapshot(
                thread_id, run_id, {**initial_state, "trace_id": trace_id}
            )
        except Exception as e:
            log.warning("Failed to publish initial state snapshot", error=str(e))

        with client.start_as_current_observation(
            as_type="span",
            name=graph_name,
            trace_context={"trace_id": trace_id},
        ) as span:
            span.update(input=initial_state)
            with propagate_attributes(
                session_id=thread_id,
                user_id=user_id,
                tags=[graph_name, "factory-run"],
            ):
                config = {
                    "configurable": {"thread_id": thread_id},
                    "callbacks": [handler],
                }
                try:
                    compiled = self._get_compiled(graph_name)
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
        graph = self.get(graph_name)
        if graph is None:
            raise ValueError(f"Graph '{graph_name}' not found in registry")
        if self._checkpointer is None:
            await self.init_checkpointer()

        if not run_id:
            logger.warning(
                "resume() called without run_id — trace continuity may be broken",
                graph_name=graph_name,
                thread_id=thread_id,
            )
            run_id = str(uuid.uuid4())

        log = logger.bind(run_id=run_id, thread_id=thread_id, graph=graph_name)
        log.info("Resuming graph after HITL")

        handler = langfuse_client.get_callback_handler()
        client = get_client()
        trace_id = langfuse_client.create_trace_id(seed=run_id)
        await self._persist_run_context(run_id, trace_id)

        with client.start_as_current_observation(
            as_type="span",
            name=f"{graph_name} (resume)",
            trace_context={"trace_id": trace_id},
        ) as span:
            span.update(input=human_response)
            with propagate_attributes(
                session_id=thread_id,
                user_id=user_id,
                tags=[graph_name, "factory-resume"],
            ):
                config = {
                    "configurable": {"thread_id": thread_id},
                    "callbacks": [handler],
                }
                try:
                    compiled = self._get_compiled(graph_name)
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
        graph = self.get(graph_name)
        if graph is None:
            raise ValueError(f"Graph '{graph_name}' not found in registry")
        if self._checkpointer is None:
            await self.init_checkpointer()
        compiled = self._get_compiled(graph_name)
        snapshot = await compiled.aget_state({"configurable": {"thread_id": thread_id}})
        return dict(snapshot.values) if snapshot and snapshot.values else {}


graph_registry = GraphRegistry()