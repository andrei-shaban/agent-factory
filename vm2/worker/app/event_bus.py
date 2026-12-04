# vm2/worker/app/event_bus.py
"""
Публикация событий рана в Redis Streams (ВМ №2).

Контракт: канон AG-UI 1.0.0 (SSOT §3.5, interfaces.md v0.3 §7). События
формируются здесь, в воркере; Gateway — прозрачный SSE-relay и граф не
исполняет. HITL-форма доставляется каноническими TOOL_CALL_* с именем
"a2ui.form" и возобновляется через REST resume с клиентским idempotency_key
(решение 3/4); размышления — CUSTOM name="reasoning".

Транспорт: лента на ран agui:run:{run_id}:events, XADD с MAXLEN и TTL на
горизонт HITL-паузы 30 дней (§3.1). Поля записи: type (для имени SSE-события
и детекции терминала) и payload (полный канонический объект события JSON).

Публичные обёртки publish_* сохранены по сигнатурам — графы и задачи менять
не требуется.
"""

import json
import uuid
from enum import Enum
from typing import Any, Dict, List, Optional

import redis.asyncio as redis
import structlog
from redis.asyncio import Redis

from worker.app.settings import get_settings

logger = structlog.get_logger()

STREAM_TTL_SECONDS = 30 * 86400
STREAM_MAXLEN = 10000

HITL_TOOL_NAME = "a2ui.form"


class EventType(str, Enum):
    RUN_STARTED = "RUN_STARTED"
    RUN_FINISHED = "RUN_FINISHED"
    RUN_ERROR = "RUN_ERROR"
    STEP_STARTED = "STEP_STARTED"
    STEP_FINISHED = "STEP_FINISHED"
    TEXT_MESSAGE_START = "TEXT_MESSAGE_START"
    TEXT_MESSAGE_CONTENT = "TEXT_MESSAGE_CONTENT"
    TEXT_MESSAGE_END = "TEXT_MESSAGE_END"
    TOOL_CALL_START = "TOOL_CALL_START"
    TOOL_CALL_ARGS = "TOOL_CALL_ARGS"
    TOOL_CALL_END = "TOOL_CALL_END"
    TOOL_CALL_RESULT = "TOOL_CALL_RESULT"
    STATE_SNAPSHOT = "STATE_SNAPSHOT"
    STATE_DELTA = "STATE_DELTA"
    MESSAGES_SNAPSHOT = "MESSAGES_SNAPSHOT"
    CUSTOM = "CUSTOM"


def stream_key(run_id: str) -> str:
    return f"agui:run:{run_id}:events"


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


def _hitl_tool_call_id(interrupt_id: Any) -> str:
    return f"hitl-{interrupt_id}"


class EventBus:
    def __init__(self, settings=None):
        self.settings = settings or get_settings()
        self._redis: Optional[redis.Redis] = None

    async def _get_redis(self) -> Redis | None:
        if self._redis is None:
            self._redis = redis.from_url(self.settings.redis_factory_url, decode_responses=True)
        return self._redis

    async def close(self) -> None:
        if self._redis:
            await self._redis.close()
            self._redis = None

    async def publish_event(self, run_id: str, event: Dict[str, Any]) -> str:
        """Публикует одно каноническое событие в ленту рана."""
        return await self._publish_many(run_id, [event])

    async def _publish_many(self, run_id: str, events: List[Dict[str, Any]]) -> str:
        client = await self._get_redis()
        key = stream_key(run_id)
        pipe = client.pipeline(transaction=False)
        for event in events:
            await pipe.xadd(
                key,
                {"type": event["type"], "payload": _dump(event)},
                maxlen=STREAM_MAXLEN,
                approximate=True,
            )
        await pipe.expire(key, STREAM_TTL_SECONDS)
        results = await pipe.execute()
        return results[len(events) - 1]

    async def publish_run_started(self, thread_id, run_id, graph_name, user_id):
        return await self.publish_event(run_id, {
            "type": EventType.RUN_STARTED.value,
            "threadId": str(thread_id),
            "runId": str(run_id),
        })

    async def publish_run_finished(self, thread_id, run_id, final_state):
        return await self.publish_event(run_id, {
            "type": EventType.RUN_FINISHED.value,
            "threadId": str(thread_id),
            "runId": str(run_id),
            "result": final_state,
        })

    async def publish_run_failed(self, thread_id, run_id, error_message):
        return await self.publish_event(run_id, {
            "type": EventType.RUN_ERROR.value,
            "message": str(error_message),
        })

    async def publish_node_started(self, thread_id, run_id, node_name):
        return await self.publish_event(run_id, {
            "type": EventType.STEP_STARTED.value,
            "stepName": str(node_name),
        })

    async def publish_node_finished(self, thread_id, run_id, node_name, output=None):
        return await self.publish_event(run_id, {
            "type": EventType.STEP_FINISHED.value,
            "stepName": str(node_name),
        })

    async def publish_hitl_interrupt(self, thread_id, run_id, interrupt_id, form_data):
        """Форма контроля: канонический tool-call, рендер — компонентом ленты."""
        tool_call_id = _hitl_tool_call_id(interrupt_id)
        args = dict(form_data) if isinstance(form_data, dict) else {"form": form_data}
        args["interrupt_id"] = str(interrupt_id)
        return await self._publish_many(run_id, [
            {
                "type": EventType.TOOL_CALL_START.value,
                "toolCallId": tool_call_id,
                "toolCallName": HITL_TOOL_NAME,
            },
            {
                "type": EventType.TOOL_CALL_ARGS.value,
                "toolCallId": tool_call_id,
                "delta": _dump(args),
            },
            {
                "type": EventType.TOOL_CALL_END.value,
                "toolCallId": tool_call_id,
            },
        ])

    async def publish_hitl_resumed(self, thread_id, run_id, interrupt_id, decision):
        return await self.publish_event(run_id, {
            "type": EventType.TOOL_CALL_RESULT.value,
            "messageId": str(uuid.uuid4()),
            "toolCallId": _hitl_tool_call_id(interrupt_id),
            "content": _dump(decision),
            "role": "tool",
        })

    async def publish_tool_executed(self, thread_id, run_id, tool_name, success, duration_ms=None):
        tool_call_id = f"tool-{uuid.uuid4()}"
        return await self._publish_many(run_id, [
            {
                "type": EventType.TOOL_CALL_START.value,
                "toolCallId": tool_call_id,
                "toolCallName": str(tool_name),
            },
            {
                "type": EventType.TOOL_CALL_ARGS.value,
                "toolCallId": tool_call_id,
                "delta": _dump({"tool_name": tool_name}),
            },
            {
                "type": EventType.TOOL_CALL_END.value,
                "toolCallId": tool_call_id,
            },
            {
                "type": EventType.TOOL_CALL_RESULT.value,
                "messageId": str(uuid.uuid4()),
                "toolCallId": tool_call_id,
                "content": _dump({"success": success, "duration_ms": duration_ms}),
                "role": "tool",
            },
        ])

    async def publish_sse_message(self, thread_id, run_id, message, role="assistant"):
        message_id = str(uuid.uuid4())
        return await self._publish_many(run_id, [
            {
                "type": EventType.TEXT_MESSAGE_START.value,
                "messageId": message_id,
                "role": role,
            },
            {
                "type": EventType.TEXT_MESSAGE_CONTENT.value,
                "messageId": message_id,
                "delta": str(message),
            },
            {
                "type": EventType.TEXT_MESSAGE_END.value,
                "messageId": message_id,
            },
        ])

    async def publish_reasoning(self, thread_id, run_id, text):
        return await self.publish_event(run_id, {
            "type": EventType.CUSTOM.value,
            "name": "reasoning",
            "value": {"text": str(text)},
        })

    async def publish_error(self, thread_id, run_id, error, node_name=None):
        """Нетерминальная ошибка узла: терминал — только RUN_ERROR."""
        return await self.publish_event(run_id, {
            "type": EventType.CUSTOM.value,
            "name": "error",
            "value": {
                "error": str(error),
                "error_type": type(error).__name__,
                "node": node_name,
            },
        })

    async def publish_state_snapshot(self, thread_id, run_id, state_values):
        return await self.publish_event(run_id, {
            "type": EventType.STATE_SNAPSHOT.value,
            "snapshot": state_values,
        })

    async def publish_state_delta(self, thread_id, run_id, delta):
        return await self.publish_event(run_id, {
            "type": EventType.STATE_DELTA.value,
            "delta": delta,
        })

    async def publish_messages_snapshot(self, thread_id, run_id, messages):
        return await self.publish_event(run_id, {
            "type": EventType.MESSAGES_SNAPSHOT.value,
            "messages": messages,
        })


event_bus = EventBus()