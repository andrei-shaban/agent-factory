# vm1/gateway/app/main.py
"""
AG-UI Gateway (ВМ №1). Роль по SSOT §3.5: приём канонического RunAgentInput,
постановка задач в Redis через TaskIQ и прозрачный SSE-relay событий воркера.
Граф здесь не исполняется.

Контракты зафиксированы в docs/interfaces.md v0.3 §18:
  • вход — camelCase (threadId/runId/forwardedProps); сценарий и эндпоинт
    выбираются в forwardedProps, principal — только из X-Forwarded-*;
  • SSE — id = Redis Stream ID, data = каноническое событие AG-UI. Воркер кладёт
    в стрим type + payload (плоские строки Redis), Gateway отдаёт payload как есть;
    реконнект по Last-Event-ID в порядке «живой хвост → снапшот → дедуп»;
  • resume — обязательный idempotency_key; повтор ключа даёт детерминированный
    409 с исходным решением (SSOT §3.1, §5.6);
  • артефакты скачиваются прокси через Gateway (браузер ходит только на ВМ №1).

Доступ к PostgreSQL — роль Gateway: реестр ранов, lease, решения HITL и реестр
артефактов (read-only). Параметры пула psycopg — по SSOT §3.1.
"""

import asyncio
import logging
import os
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import AsyncGenerator, Optional

import boto3
import orjson
import redis.asyncio as redis
import structlog
from botocore.config import Config as BotoConfig
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from pydantic_settings import BaseSettings
from taskiq_redis import ListQueueBroker

_settings_log_level = logging.INFO
structlog.configure(
    processors=[
        structlog.contextvars.merge_contextvars,
        structlog.processors.add_log_level,
        structlog.processors.StackInfoRenderer(),
        structlog.dev.set_exc_info,
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.JSONRenderer(),
    ],
    wrapper_class=structlog.make_filtering_bound_logger(_settings_log_level),
    context_class=dict,
    logger_factory=structlog.PrintLoggerFactory(),
    cache_logger_on_first_use=False,
)
logger = structlog.get_logger()


class Settings(BaseSettings):
    environment: str = "production"
    log_level: str = "info"
    redis_factory_url: str = "rediss://agui_svc:password@10.0.0.2:6379"
    task_queue_name: str = "agui:tasks"
    default_graph_name: str = "document_processing"
    postgres_runtime_url: str = (
        "postgresql://factory_gateway:password@10.0.0.2:5432/factory?sslmode=require"
    )
    stale_lock_ttl_minutes: int = 5
    base_domain: str = Field(default="corp.example.com", validation_alias="BASE_DOMAIN")
    seaweed_s3_endpoint: str = "https://seaweedfs-s3:8333"
    s3_access_key: str = ""
    s3_secret_key: str = ""
    s3_region: str = "us-east-1"
    s3_bucket_factory: str = "factory-artifacts"
    ssl_ca_bundle: str = Field(default="/run/certs/ca.crt", validation_alias="SSL_CERT_FILE")
    model_config = {"env_file": ".env", "extra": "ignore"}


settings = Settings()

TASK_QUEUE_KEY = settings.task_queue_name
TASK_RUN_AGENT = "factory.run_agent"
TASK_RESUME_RUN = "factory.resume_run"
TASK_PUBLISH_SNAPSHOT = "factory.publish_snapshot"

TERMINAL_RUN_STATUSES = ("SUCCEEDED", "FAILED", "CANCELLED")
ACTIVE_RUN_STATUSES = ("QUEUED", "RUNNING", "WAITING_HUMAN")
TERMINAL_EVENT_TYPES = ("RUN_FINISHED", "RUN_ERROR", "RUN_FAILED")

broker = ListQueueBroker(url=settings.redis_factory_url, queue_name=TASK_QUEUE_KEY)


@broker.task(task_name=TASK_RUN_AGENT)
async def _proxy_run_agent(*args, **kwargs):
    raise NotImplementedError("Proxy task — executed on Worker")


@broker.task(task_name=TASK_RESUME_RUN)
async def _proxy_resume_run(*args, **kwargs):
    raise NotImplementedError("Proxy task — executed on Worker")


@broker.task(task_name=TASK_PUBLISH_SNAPSHOT)
async def _proxy_publish_snapshot(*args, **kwargs):
    raise NotImplementedError("Proxy task — executed on Worker")


class RunAgentInput(BaseModel):
    """Канонический вход AG-UI: wire-формат camelCase."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    thread_id: str = Field(..., description="Идентификатор треда")
    run_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    messages: list[dict] = Field(default_factory=list)
    state: dict = Field(default_factory=dict)
    tools: list[dict] = Field(default_factory=list)
    context: dict = Field(default_factory=dict)
    forwarded_props: dict = Field(default_factory=dict)


class RunStatus(BaseModel):
    run_id: str
    thread_id: str
    status: str
    user: str
    created_at: str
    updated_at: str


class ResumeRequest(BaseModel):
    interrupt_id: str
    idempotency_key: str
    value: dict


def _stream_key(run_id: str) -> str:
    return f"agui:run:{run_id}:events"


def _principal(request: Request) -> tuple[str, list[str]]:
    user = request.headers.get("X-Forwarded-User", "")
    groups = [
        g.strip()
        for g in request.headers.get("X-Forwarded-Groups", "").split(",")
        if g.strip()
    ]
    return user, groups


def _iso(value) -> Optional[str]:
    return value.isoformat() if value else None


def _decision_conflict(row: dict) -> dict:
    """Детерминированный отказ по уже зафиксированному решению HITL."""
    return {
        "code": "idempotency_conflict",
        "detail": "HITL decision already recorded",
        "run_id": str(row["run_id"]),
        "interrupt_id": str(row["interrupt_id"]),
        "user": row["user"],
        "decision": row["decision"],
        "decided_at": _iso(row.get("decided_at")),
    }


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    logger.info("Starting AG-UI Gateway", environment=settings.environment)

    app.state.redis = redis.from_url(settings.redis_factory_url, decode_responses=True)
    try:
        await app.state.redis.ping()
        logger.info("Redis connection established")
    except Exception as e:
        logger.error("Failed to connect to Redis", error=str(e))
        raise

    app.state.pg_pool = AsyncConnectionPool(
        conninfo=settings.postgres_runtime_url,
        min_size=2,
        max_size=10,
        open=False,
        kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": 0},
    )
    await app.state.pg_pool.open()
    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute("SELECT 1")
        logger.info("PostgreSQL connection established")
    except Exception as e:
        logger.error("Failed to connect to PostgreSQL", error=str(e))
        raise

    app.state.s3 = None
    if settings.s3_access_key and settings.s3_secret_key:
        try:
            app.state.s3 = boto3.client(
                "s3",
                endpoint_url=settings.seaweed_s3_endpoint,
                aws_access_key_id=settings.s3_access_key,
                aws_secret_access_key=settings.s3_secret_key,
                region_name=settings.s3_region,
                verify=settings.ssl_ca_bundle,
                config=BotoConfig(
                    signature_version="s3v4",
                    s3={"addressing_style": "path"},
                    retries={"max_attempts": 3, "mode": "standard"},
                ),
            )
            logger.info("S3 client initialized", endpoint=settings.seaweed_s3_endpoint)
        except Exception as e:
            logger.error("Failed to initialize S3 client", error=str(e))
    else:
        logger.warning("S3 credentials are not configured; artifact download disabled")

    await broker.startup()
    app.state.broker = broker
    logger.info("Taskiq broker initialized", queue=TASK_QUEUE_KEY)

    yield

    logger.info("Shutting down AG-UI Gateway")
    await app.state.redis.close()
    await app.state.pg_pool.close()
    await broker.shutdown()


app = FastAPI(
    title="AG-UI Gateway",
    description="FastAPI gateway для протокола AG-UI",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[os.getenv("FACTORY_CORS_ORIGIN", f"https://factory.{settings.base_domain}")],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def extract_user_headers(request: Request, call_next):
    user, groups = _principal(request)
    structlog.contextvars.clear_contextvars()
    structlog.contextvars.bind_contextvars(user=user or "anonymous", groups=",".join(groups))
    return await call_next(request)


@app.get("/health")
async def health():
    try:
        await app.state.redis.ping()
        async with app.state.pg_pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute("SELECT 1")
        return {"status": "healthy", "redis": "ok", "postgres": "ok"}
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"Unhealthy: {str(e)}")


async def _fetch_run_state(run_id: str) -> Optional[dict]:
    async with app.state.pg_pool.connection() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT status, error, thread_id FROM runs WHERE run_id = %s",
                (run_id,),
            )
            return await cur.fetchone()


def _terminal_sse(run_id: str, thread_id: str, status: str, error: Optional[str]) -> str:
    if status == "SUCCEEDED":
        event = {"type": "RUN_FINISHED", "threadId": thread_id, "runId": run_id}
    else:
        event = {
            "type": "RUN_ERROR",
            "message": error or status,
            "code": status,
            "threadId": thread_id,
            "runId": run_id,
        }
    return f"event: {event['type']}\ndata: {orjson.dumps(event).decode('utf-8')}\n\n"


async def _sse_loop(stream_key: str, last_id: str, run_id: str) -> AsyncGenerator[str, None]:
    try:
        while True:
            result = await app.state.redis.xread({stream_key: last_id}, count=100, block=10000)
            if not result:
                row = await _fetch_run_state(run_id)
                if row and row["status"] in TERMINAL_RUN_STATUSES:
                    yield _terminal_sse(
                        run_id, str(row["thread_id"]), row["status"], row["error"]
                    )
                    return
                yield ": heartbeat\n\n"
                continue

            for _, messages in result:
                for msg_id, msg_data in messages:
                    last_id = msg_id
                    event_type = msg_data.get("type", "message")
                    # Воркер кладёт каноническое событие в payload; записи старого
                    # формата (до канонизации) отдаём целиком, чтобы не терять ленту.
                    data = msg_data.get("payload") or orjson.dumps(msg_data).decode("utf-8")
                    yield (
                        f"id: {msg_id}\n"
                        f"event: {event_type}\n"
                        f"data: {data}\n\n"
                    )
                    if event_type in TERMINAL_EVENT_TYPES:
                        return
    except asyncio.CancelledError:
        logger.info("SSE connection closed", run_id=run_id)
    except Exception as e:
        logger.error("SSE error", run_id=run_id, error=str(e))
        yield f"event: error\ndata: {orjson.dumps({'message': str(e)}).decode('utf-8')}\n\n"


async def _resolve_run_for_thread(thread_id: str) -> Optional[str]:
    async with app.state.pg_pool.connection() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                SELECT run_id FROM runs
                WHERE thread_id = %s
                ORDER BY (status IN ('QUEUED','RUNNING','WAITING_HUMAN')) DESC, created_at DESC
                LIMIT 1
                """,
                (thread_id,),
            )
            row = await cur.fetchone()
            return str(row["run_id"]) if row else None


async def _free_stale_lock(conn, thread_id: str) -> None:
    async with conn.cursor() as cur:
        await cur.execute(
            "DELETE FROM thread_locks WHERE thread_id = %s AND locked_at < NOW() - make_interval(mins => %s)",
            (thread_id, settings.stale_lock_ttl_minutes),
        )


def _sse_response(generator: AsyncGenerator[str, None]) -> StreamingResponse:
    return StreamingResponse(
        generator,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


async def _reconnect_gen(run_id: str, thread_id: str, start_id: str) -> AsyncGenerator[str, None]:
    """Живой хвост → снапшот из чекпоинта → дедуп по Stream ID (SSOT §3.1)."""
    key = _stream_key(run_id)
    caught = await app.state.redis.xread({key: start_id}, count=100)
    row = await _fetch_run_state(run_id)
    status = row["status"] if row else None

    if not caught:
        if status in TERMINAL_RUN_STATUSES:
            yield _terminal_sse(run_id, thread_id, status, row["error"])
            return
        if status in ACTIVE_RUN_STATUSES:
            await _proxy_publish_snapshot.kiq(run_id, thread_id, settings.default_graph_name)

    async for chunk in _sse_loop(key, start_id, run_id):
        yield chunk


@app.get("/api/me")
async def get_me(request: Request):
    user, groups = _principal(request)
    if not user:
        raise HTTPException(status_code=401, detail="Unauthorized")
    return {
        "user": user,
        "groups": groups,
        "email": request.headers.get("X-Forwarded-Email", ""),
    }


@app.post("/api/agent")
async def run_agent(input: RunAgentInput, request: Request):
    user, groups = _principal(request)
    user = user or "anonymous"
    graph_name = str(input.context.get("graph_name") or settings.default_graph_name)

    forwarded = input.forwarded_props or {}
    scenario_id = forwarded.get("scenarioId")
    scenario_version = forwarded.get("scenarioVersion")
    endpoint_id = forwarded.get("endpointId")

    now = datetime.now(timezone.utc)
    logger.info(
        "RunAgentInput received",
        thread_id=input.thread_id,
        run_id=input.run_id,
        user=user,
        graph_name=graph_name,
        scenario_id=scenario_id,
        scenario_version=scenario_version,
        endpoint_id=endpoint_id,
    )

    run_payload = {
        "graph_name": graph_name,
        "messages": input.messages,
        "state": input.state,
        "tools": input.tools,
        "context": input.context,
        "forwarded_props": forwarded,
        "groups": groups,
    }

    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await _free_stale_lock(conn, input.thread_id)
                    await cur.execute(
                        """
                        INSERT INTO runs (
                            run_id, thread_id, status, "user", payload,
                            scenario_id, scenario_version, created_at, updated_at
                        )
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
                        ON CONFLICT (run_id) DO NOTHING
                        """,
                        (
                            input.run_id, input.thread_id, "QUEUED", user,
                            orjson.dumps(run_payload).decode("utf-8"),
                            scenario_id, scenario_version, now, now,
                        ),
                    )
                    if cur.rowcount == 0:
                        raise HTTPException(status_code=409, detail="Duplicate run_id")

                    await cur.execute(
                        """
                        INSERT INTO thread_locks (thread_id, run_id, locked_by, locked_at)
                        VALUES (%s,%s,%s,%s)
                        ON CONFLICT (thread_id) DO NOTHING
                        """,
                        (input.thread_id, input.run_id, user, now),
                    )
                    if cur.rowcount == 0:
                        raise HTTPException(status_code=409, detail="Thread already has an active run")

        logger.info("Run created in registry", run_id=input.run_id, status="QUEUED")
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Failed to create run in registry", run_id=input.run_id, error=str(e))
        raise HTTPException(status_code=500, detail="Failed to create run")

    initial_state = {
        **input.state,
        "run_id": input.run_id,
        "thread_id": input.thread_id,
        "user_id": user,
        "user_groups": groups,
        "scenario_id": scenario_id,
        "scenario_version": scenario_version,
        "endpoint_id": endpoint_id,
    }

    try:
        await _proxy_run_agent.kiq(input.run_id, input.thread_id, graph_name, initial_state)
        logger.info("Task enqueued via Taskiq", run_id=input.run_id, graph_name=graph_name)
    except Exception as e:
        logger.error("Failed to enqueue task", run_id=input.run_id, error=str(e))
        async with app.state.pg_pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "UPDATE runs SET status=%s, updated_at=%s WHERE run_id=%s",
                    ("FAILED", datetime.now(timezone.utc), input.run_id),
                )
                await cur.execute("DELETE FROM thread_locks WHERE run_id=%s", (input.run_id,))
        raise HTTPException(status_code=500, detail="Failed to enqueue task")

    return _sse_response(_sse_loop(_stream_key(input.run_id), "0-0", input.run_id))


@app.get("/api/runs")
async def list_runs(
    request: Request,
    status: Optional[str] = None,
    scenario_id: Optional[str] = None,
    thread_id: Optional[str] = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    conditions = []
    params: list = []
    if status:
        conditions.append("status = %s")
        params.append(status)
    if scenario_id:
        conditions.append("scenario_id = %s")
        params.append(scenario_id)
    if thread_id:
        conditions.append("thread_id = %s")
        params.append(thread_id)

    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    params.extend([limit, offset])

    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    f"""
                    SELECT run_id, thread_id, status, "user", scenario_id, scenario_version,
                           trace_id, created_at, updated_at, started_at, finished_at,
                           COUNT(*) OVER() AS total
                    FROM runs
                    {where}
                    ORDER BY created_at DESC
                    LIMIT %s OFFSET %s
                    """,
                    params,
                )
                rows = await cur.fetchall()
    except Exception as e:
        logger.error("Failed to list runs", error=str(e))
        raise HTTPException(status_code=500, detail="Failed to list runs")

    items = [
        {
            "run_id": str(r["run_id"]),
            "thread_id": str(r["thread_id"]),
            "status": r["status"],
            "user": r["user"],
            "scenario_id": r["scenario_id"],
            "scenario_version": r["scenario_version"],
            "trace_id": r["trace_id"],
            "created_at": _iso(r["created_at"]),
            "updated_at": _iso(r["updated_at"]),
            "started_at": _iso(r["started_at"]),
            "finished_at": _iso(r["finished_at"]),
        }
        for r in rows
    ]
    return {
        "items": items,
        "total": int(rows[0]["total"]) if rows else 0,
        "limit": limit,
        "offset": offset,
    }


@app.get("/api/runs/{run_id}")
async def get_run_detail(run_id: str, request: Request):
    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    SELECT run_id, thread_id, status, "user", interrupt_id, graph_version,
                           scenario_id, scenario_version, scenario_digest, trace_id,
                           payload, error, created_at, updated_at, started_at, finished_at
                    FROM runs WHERE run_id = %s
                    """,
                    (run_id,),
                )
                row = await cur.fetchone()
                if not row:
                    raise HTTPException(status_code=404, detail="Run not found")

                await cur.execute(
                    """
                    SELECT interrupt_id, idempotency_key, "user", decision, decided_at
                    FROM interrupt_decisions WHERE run_id = %s ORDER BY decided_at
                    """,
                    (run_id,),
                )
                decisions = await cur.fetchall()

                await cur.execute(
                    """
                    SELECT id, document_type, file_path, file_size, file_hash, uploaded_at, metadata
                    FROM documents WHERE run_id = %s ORDER BY uploaded_at
                    """,
                    (run_id,),
                )
                documents = await cur.fetchall()
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Failed to get run detail", run_id=run_id, error=str(e))
        raise HTTPException(status_code=500, detail="Failed to get run detail")

    payload = row["payload"] if isinstance(row["payload"], dict) else {}
    return {
        "run_id": str(row["run_id"]),
        "thread_id": str(row["thread_id"]),
        "status": row["status"],
        "user": row["user"],
        "interrupt_id": str(row["interrupt_id"]) if row["interrupt_id"] else None,
        "graph_version": row["graph_version"],
        "scenario": {
            "id": row["scenario_id"],
            "version": row["scenario_version"],
            "digest": row["scenario_digest"],
        },
        "trace_id": row["trace_id"],
        "graph_name": payload.get("graph_name"),
        "error": row["error"],
        "created_at": _iso(row["created_at"]),
        "updated_at": _iso(row["updated_at"]),
        "started_at": _iso(row["started_at"]),
        "finished_at": _iso(row["finished_at"]),
        "hitl_decisions": [
            {
                "interrupt_id": str(d["interrupt_id"]),
                "idempotency_key": str(d["idempotency_key"]),
                "user": d["user"],
                "decision": d["decision"],
                "decided_at": _iso(d["decided_at"]),
            }
            for d in decisions
        ],
        "artifacts": [
            {
                "artifact_id": str(a["id"]),
                "document_type": a["document_type"],
                "name": (a["file_path"] or "").rsplit("/", 1)[-1],
                "size": a["file_size"],
                "hash": a["file_hash"],
                "uploaded_at": _iso(a["uploaded_at"]),
            }
            for a in documents
        ],
    }


@app.get("/api/runs/{run_id}/events")
async def run_events(run_id: str, request: Request, last_event_id: Optional[str] = None):
    row = await _fetch_run_state(run_id)
    if not row:
        raise HTTPException(status_code=404, detail="Run not found")

    start_id = request.headers.get("Last-Event-ID") or last_event_id or "0-0"
    thread_id = str(row["thread_id"])
    logger.info("Reconnect requested", run_id=run_id, last_event_id=start_id)
    return _sse_response(_reconnect_gen(run_id, thread_id, start_id))


@app.get("/api/runs/{run_id}/artifacts/{artifact_id}")
async def download_artifact(run_id: str, artifact_id: str, request: Request):
    if app.state.s3 is None:
        raise HTTPException(status_code=503, detail="Artifact storage is not configured")

    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "SELECT file_path, metadata FROM documents WHERE id = %s AND run_id = %s",
                    (artifact_id, run_id),
                )
                row = await cur.fetchone()
    except Exception as e:
        logger.error("Failed to resolve artifact", run_id=run_id, error=str(e))
        raise HTTPException(status_code=500, detail="Failed to resolve artifact")

    if not row or not row["file_path"]:
        raise HTTPException(status_code=404, detail="Artifact not found")

    metadata = row["metadata"] if isinstance(row["metadata"], dict) else {}
    bucket = metadata.get("bucket") or settings.s3_bucket_factory
    key = row["file_path"]

    try:
        obj = app.state.s3.get_object(Bucket=bucket, Key=key)
    except Exception as e:
        logger.error("Failed to fetch artifact from S3", bucket=bucket, key=key, error=str(e))
        raise HTTPException(status_code=502, detail="Failed to fetch artifact")

    filename = key.rsplit("/", 1)[-1] or "artifact"
    return StreamingResponse(
        obj["Body"].iter_chunks(),
        media_type=obj.get("ContentType") or "application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/threads/{thread_id}/events")
async def reconnect_events(thread_id: str, request: Request, last_event_id: Optional[str] = None):
    user, _ = _principal(request)
    run_id = await _resolve_run_for_thread(thread_id)
    if not run_id:
        raise HTTPException(status_code=404, detail="No run found for this thread")

    start_id = request.headers.get("Last-Event-ID") or last_event_id or "0-0"
    logger.info(
        "Reconnect requested",
        thread_id=thread_id,
        run_id=run_id,
        last_event_id=start_id,
        user=user,
    )
    return _sse_response(_reconnect_gen(run_id, thread_id, start_id))


@app.post("/api/threads/{thread_id}/resume")
async def resume_run(thread_id: str, resume_req: ResumeRequest, request: Request):
    user, _ = _principal(request)
    user = user or "anonymous"
    logger.info(
        "Resume requested",
        thread_id=thread_id,
        interrupt_id=resume_req.interrupt_id,
        idempotency_key=resume_req.idempotency_key,
        user=user,
    )

    active_run_id = None
    graph_name = settings.default_graph_name

    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        SELECT run_id, interrupt_id, "user", decision, decided_at
                        FROM interrupt_decisions WHERE idempotency_key = %s
                        """,
                        (resume_req.idempotency_key,),
                    )
                    prior_key = await cur.fetchone()
                    if prior_key:
                        raise HTTPException(status_code=409, detail=_decision_conflict(prior_key))

                    await cur.execute(
                        """
                        SELECT run_id, status, interrupt_id, payload FROM runs
                        WHERE thread_id = %s AND status IN ('RUNNING','WAITING_HUMAN')
                        ORDER BY created_at DESC LIMIT 1
                        """,
                        (thread_id,),
                    )
                    active = await cur.fetchone()
                    if not active:
                        await cur.execute(
                            """
                            SELECT run_id, interrupt_id, "user", decision, decided_at
                            FROM interrupt_decisions
                            WHERE interrupt_id = %s ORDER BY decided_at DESC LIMIT 1
                            """,
                            (resume_req.interrupt_id,),
                        )
                        prior = await cur.fetchone()
                        if prior:
                            raise HTTPException(
                                status_code=409, detail=_decision_conflict(prior)
                            )
                        raise HTTPException(
                            status_code=404,
                            detail="No running run found for this thread",
                        )

                    active_run_id = active["run_id"]
                    current_interrupt_id = active["interrupt_id"]
                    if current_interrupt_id and str(current_interrupt_id) != resume_req.interrupt_id:
                        raise HTTPException(status_code=409, detail="Interrupt id mismatch")

                    payload = active["payload"] if isinstance(active["payload"], dict) else {}
                    graph_name = str(payload.get("graph_name") or settings.default_graph_name)

                    await cur.execute(
                        """
                        INSERT INTO interrupt_decisions (
                            run_id, interrupt_id, idempotency_key, "user", decision
                        )
                        VALUES (%s,%s,%s,%s,%s)
                        ON CONFLICT DO NOTHING
                        """,
                        (
                            str(active_run_id), resume_req.interrupt_id,
                            resume_req.idempotency_key, user,
                            orjson.dumps(resume_req.value).decode("utf-8"),
                        ),
                    )
                    if cur.rowcount == 0:
                        await cur.execute(
                            """
                            SELECT run_id, interrupt_id, "user", decision, decided_at
                            FROM interrupt_decisions
                            WHERE run_id = %s AND interrupt_id = %s
                            """,
                            (str(active_run_id), resume_req.interrupt_id),
                        )
                        recorded = await cur.fetchone()
                        raise HTTPException(
                            status_code=409,
                            detail=_decision_conflict(recorded) if recorded
                            else {"code": "idempotency_conflict",
                                  "detail": "Interrupt decision already recorded"},
                        )

                    await cur.execute(
                        "UPDATE runs SET interrupt_id=%s, updated_at=%s WHERE run_id=%s",
                        (resume_req.interrupt_id, datetime.now(timezone.utc), str(active_run_id)),
                    )
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Failed to update run status", thread_id=thread_id, error=str(e))
        raise HTTPException(status_code=500, detail="Failed to update run status")

    try:
        await _proxy_resume_run.kiq(
            str(active_run_id), thread_id, graph_name,
            resume_req.interrupt_id, resume_req.value, user,
        )
        logger.info(
            "Resume task enqueued via Taskiq",
            thread_id=thread_id,
            run_id=str(active_run_id),
            interrupt_id=resume_req.interrupt_id,
        )
    except Exception as e:
        async with app.state.pg_pool.connection() as conn:
            await conn.execute(
                "DELETE FROM interrupt_decisions WHERE idempotency_key=%s",
                (resume_req.idempotency_key,),
            )
        logger.error(
            "Resume enqueue failed, decision rolled back",
            thread_id=thread_id,
            error=str(e),
        )
        raise HTTPException(status_code=500, detail="Failed to enqueue resume task")

    return JSONResponse({"status": "accepted", "thread_id": thread_id})


@app.post("/api/runs/{run_id}/cancel")
async def cancel_run(run_id: str, request: Request):
    user, _ = _principal(request)
    logger.info("Cancel requested", run_id=run_id, user=user)
    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await cur.execute(
                        """
                        UPDATE runs SET status=%s, updated_at=%s
                        WHERE run_id=%s AND status IN ('QUEUED','RUNNING','WAITING_HUMAN')
                        """,
                        ("CANCELLED", datetime.now(timezone.utc), run_id),
                    )
                    if cur.rowcount == 0:
                        raise HTTPException(
                            status_code=404,
                            detail="Run not found or already completed",
                        )
                    await cur.execute("DELETE FROM thread_locks WHERE run_id=%s", (run_id,))
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Failed to cancel run", run_id=run_id, error=str(e))
        raise HTTPException(status_code=500, detail="Failed to cancel run")

    logger.info("Run cancelled", run_id=run_id)
    return JSONResponse({"status": "accepted", "run_id": run_id})


@app.get("/api/runs/{run_id}/status")
async def get_run_status(run_id: str, request: Request):
    try:
        async with app.state.pg_pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    'SELECT run_id, thread_id, status, "user", created_at, updated_at '
                    'FROM runs WHERE run_id=%s',
                    (run_id,),
                )
                row = await cur.fetchone()
                if not row:
                    raise HTTPException(status_code=404, detail="Run not found")
                return RunStatus(
                    run_id=str(row["run_id"]),
                    thread_id=str(row["thread_id"]),
                    status=row["status"],
                    user=row["user"],
                    created_at=_iso(row["created_at"]) or "",
                    updated_at=_iso(row["updated_at"]) or "",
                )
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Failed to get run status", run_id=run_id, error=str(e))
        raise HTTPException(status_code=500, detail="Failed to get run status")


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.error("Unhandled exception", error=str(exc), exc_info=True)
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        workers=4,
        log_level=settings.log_level.lower(),
    )