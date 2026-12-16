# vm2/worker/app/graphs/document_processing.py
"""
Document Processing Graph — пайплайн обработки ПЗД (акты КС-2/КС-3, УПД), ВМ №2.

События публикуются через event_bus в каноне AG-UI, чекпоинты — в PostgreSQL,
отмена — через cancellation-модуль. HITL-узлы разделены: подготовка формы и
interrupt() выполняются в разных нодах, побочных эффектов в interrupt-ноде нет
(SSOT §3.1).

Payload HITL-формы приведён к каноническому контракту (interfaces.md v0.3 §8):
form_type, mode, schema возобновления, source/extracted/diff. Форма доставляется
событиями TOOL_CALL_* с именем "a2ui.form"; ключ идемпотентности генерирует
клиент при отправке решения, поэтому в payload он не передаётся (решение 4).

Топология согласована с манифестом invoice-processing@2.2.0: отсутствие
расхождений пропускает только форму специалиста, но не формирование артефакта
и не подпись утверждающего.

Доказательность подписи: правки специалиста применяются до формирования
артефакта, после чего сверка пересчитывается тем же чистым предикатом. Сводка
для утверждающего строится из пересчитанного итога — он видит эффект правок.

Правки ограничены редактируемыми полями позиции: номер позиции неизменяем,
произвольные поля в артефакт не попадают. Перечень объявлен один раз и служит
и схемой для клиента, и принуждением при применении — разойтись они не могут.

Извлечение: распознанные таблицы подаются модели вместе с текстом (позиции
закрывающих документов табличные), номер страницы запрашивается для ссылки
в расхождениях, ответ разбирается со снятием обрамления кода и структурной
прекондицией по обязательным полям схемы extract.json.
"""

import json
import operator
import uuid
from typing import Annotated, Any, Dict, List, Literal, Optional, Tuple, TypedDict

import structlog
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from worker.app.cancellation import RunCancelledError, _check_cancellation
from worker.app.event_bus import event_bus
from worker.app.sandbox import SandboxClient
from worker.app.settings import get_settings

logger = structlog.get_logger()

PRICE_TOLERANCE = 0.01
NAME_MATCH_THRESHOLD = 0.75

# Обязательные поля позиции по schemas/extract.json. Прекондиция разбора:
# ловит отсутствие поля до того, как узлы начнут читать его со значением
# по умолчанию и породят ложное расхождение.
POSITION_REQUIRED_FIELDS = ("number", "name", "unit", "quantity", "price", "amount")

# Редактируемые поля позиции — единственный источник для схемы возобновления
# и для принуждения при применении правок. number исключён: это ключ
# сопоставления правок и итога сверки, его перезапись ломает и то, и другое.
# Состав и границы повторяют schemas/review_feedback.json.
POSITION_EDITABLE_SCHEMA: Dict[str, Any] = {
    "name": {"type": "string", "minLength": 1},
    "unit": {"type": "string", "minLength": 1},
    "quantity": {"type": "number", "minimum": 0},
    "price": {"type": "number", "minimum": 0},
    "amount": {"type": "number", "minimum": 0},
    "page": {"type": "integer", "minimum": 1},
}

SPECIALIST_RESUME_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["approved"],
    "properties": {
        "approved": {"type": "boolean"},
        "corrections": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["position_number", "values"],
                "properties": {
                    "position_number": {"type": ["string", "integer"]},
                    "values": {
                        "type": "object",
                        "additionalProperties": False,
                        "minProperties": 1,
                        "properties": POSITION_EDITABLE_SCHEMA,
                    },
                },
            },
        },
    },
}

APPROVER_RESUME_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["signed"],
    "properties": {"signed": {"type": "boolean"}},
}


class DocumentState(TypedDict):
    run_id: str
    thread_id: str
    user_id: str
    document_key: str
    document_type: str
    contract_id: Optional[str]
    ocr_text: Optional[str]
    ocr_tables: Optional[List[Dict[str, Any]]]
    positions: Optional[List[Dict[str, Any]]]
    rates: Optional[List[Dict[str, Any]]]
    verification: Optional[List[Dict[str, Any]]]
    mismatches: Optional[List[Dict[str, Any]]]
    specialist_decision: Optional[Dict[str, Any]]
    specialist_interrupt_id: Optional[str]
    specialist_form_data: Optional[Dict[str, Any]]
    output_artifact_key: Optional[str]
    approver_decision: Optional[Dict[str, Any]]
    approver_interrupt_id: Optional[str]
    approver_form_data: Optional[Dict[str, Any]]
    status: str
    messages: Annotated[List[Dict[str, Any]], operator.add]


async def load_and_ocr(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    node_name = "load_and_ocr"
    log = logger.bind(run_id=run_id, node=node_name)
    await _check_cancellation(run_id)
    await event_bus.publish_node_started(thread_id, run_id, node_name)
    try:
        log.info("Loading document and running OCR")
        settings = get_settings()
        file_bytes = await s3_download(settings, state["document_key"])
        ocr_result = await gpu_ocr(file_bytes, "pdf")
        pages = ocr_result.get("pages") or len(ocr_result.get("layoutParsingResults", []))
        ocr_text = ocr_result.get("fullText", "")
        if not ocr_text:
            raise ValueError("OCR returned empty text (layoutParsingResults empty)")
        log.info("OCR completed", pages=pages)
        await event_bus.publish_node_finished(thread_id, run_id, node_name, output={"pages": pages})
        return {
            "status": "ocr_done",
            "ocr_text": ocr_text,
            "ocr_tables": ocr_result.get("tables", []),
            "messages": [{"role": "system", "content": f"Документ распознан: {len(file_bytes)} байт"}],
        }
    except RunCancelledError:
        raise
    except Exception as e:
        log.error("OCR failed", error=str(e))
        await event_bus.publish_error(thread_id, run_id, e, node_name=node_name)
        raise


def _parse_positions_payload(raw: str) -> List[Dict[str, Any]]:
    """
    Разбор ответа модели: снятие обрамления кода и структурная прекондиция.

    Модель может обернуть JSON в fences или добавить прозу, поэтому берётся
    первый JSON-массив. Полная валидация типов и ограничений выполняется по
    схеме extract.json отдельным валидатором; здесь проверяются только форма
    контейнера и наличие обязательных полей — чтобы отсутствие цены не
    превратилось в ноль и ложное расхождение со ставкой.
    """
    text = raw.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        text = "\n".join(lines).strip()

    start, end = text.find("["), text.rfind("]")
    if start == -1 or end < start:
        raise ValueError("Model response does not contain a JSON array of positions")

    parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, list) or not parsed:
        raise ValueError("Model returned no positions")

    for index, item in enumerate(parsed):
        if not isinstance(item, dict):
            raise ValueError(f"Position {index} is not an object")
        missing = [field for field in POSITION_REQUIRED_FIELDS if field not in item]
        if missing:
            raise ValueError(f"Position {index} is missing required fields: {', '.join(missing)}")

    return parsed


async def extract_positions(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    node_name = "extract_positions"
    log = logger.bind(run_id=run_id, node=node_name)
    await _check_cancellation(run_id)
    await event_bus.publish_node_started(thread_id, run_id, node_name)
    try:
        tables = state.get("ocr_tables") or []
        # Позиции закрывающих документов табличные: без таблиц структура теряется.
        tables_block = (
            "\n\nРаспознанные таблицы документа (JSON):\n"
            + json.dumps(tables, ensure_ascii=False)
            if tables
            else ""
        )
        prompt = (
            "Извлеки из текста акта все позиции. Верни JSON-массив объектов с полями: "
            "number, name, unit, quantity, price, amount, page. "
            "page — номер страницы документа с позицией; если определить нельзя, поле не включай. "
            "Верни только JSON, без пояснений и обрамления. "
            "Извлекай строго по данным документа, ничего не домысливай.\n\n"
            f"Текст акта:\n{state['ocr_text']}"
            f"{tables_block}"
        )
        result = await gpu_chat(
            [
                {"role": "system", "content": "Ты — точный экстрактор данных из закрывающих документов."},
                {"role": "user", "content": prompt},
            ],
            temperature=0.0,
        )
        positions = _parse_positions_payload(result["choices"][0]["message"]["content"])
        log.info("Positions extracted", count=len(positions), tables_fed=len(tables))
        await event_bus.publish_node_finished(
            thread_id, run_id, node_name,
            output={"positions_count": len(positions), "tables_fed": len(tables)},
        )
        return {
            "status": "positions_extracted",
            "positions": positions,
            "messages": [{"role": "assistant", "content": f"Извлечено позиций: {len(positions)}"}],
        }
    except RunCancelledError:
        raise
    except Exception as e:
        log.error("Position extraction failed", error=str(e))
        await event_bus.publish_error(thread_id, run_id, e, node_name=node_name)
        raise


def _fuzzy_match_position(name: str, rates: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    from difflib import SequenceMatcher

    best, best_score = None, 0.0
    for r in rates:
        score = SequenceMatcher(None, name.lower(), r["item_name"].lower()).ratio()
        if score > best_score:
            best, best_score = r, score
    return best if best_score >= NAME_MATCH_THRESHOLD else None


def _verify_positions(
    positions: List[Dict[str, Any]],
    rates: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Чистый предикат сверки: итог по каждой позиции и список расхождений.

    Единственное место логики сверки — вызывается и при первичной проверке,
    и после правок специалиста, чтобы итог и расхождения не расходились.
    """
    verification: List[Dict[str, Any]] = []
    mismatches: List[Dict[str, Any]] = []

    for pos in positions:
        matched = _fuzzy_match_position(pos["name"], rates)
        if matched is None:
            mismatches.append({"position": pos, "reason": "missing_rate", "confidence": 0.0})
            verification.append({"position_number": pos["number"], "status": "missing_rate"})
            continue

        price_diff = abs(float(pos.get("price", 0)) - float(matched["price"]))
        if price_diff > PRICE_TOLERANCE:
            mismatches.append({
                "position": pos,
                "expected_price": matched["price"],
                "actual_price": pos.get("price"),
                "difference": price_diff,
                "reason": "mismatched",
                "confidence": 0.9,
                "page_number": pos.get("page"),
            })
            verification.append({"position_number": pos["number"], "status": "mismatched"})
        else:
            verification.append({"position_number": pos["number"], "status": "matched"})

    return verification, mismatches


async def match_rates(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    node_name = "match_rates"
    log = logger.bind(run_id=run_id, node=node_name)
    await _check_cancellation(run_id)
    await event_bus.publish_node_started(thread_id, run_id, node_name)
    try:
        rates = await corp_rates(state.get("contract_id"))
        verification, mismatches = _verify_positions(state["positions"], rates)

        await event_bus.publish_node_finished(
            thread_id, run_id, node_name,
            output={"verified": len(verification), "mismatches": len(mismatches)},
        )
        return {
            "status": "rates_matched",
            "rates": rates,
            "verification": verification,
            "mismatches": mismatches,
            "messages": [{"role": "assistant", "content": f"Сверка: расхождений {len(mismatches)}"}],
        }
    except RunCancelledError:
        raise
    except Exception as e:
        log.error("Rate matching failed", error=str(e))
        await event_bus.publish_error(thread_id, run_id, e, node_name=node_name)
        raise


async def specialist_review_prepare(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    node_name = "specialist_review_prepare"
    log = logger.bind(run_id=run_id, node=node_name)
    await _check_cancellation(run_id)
    await event_bus.publish_node_started(thread_id, run_id, node_name)
    try:
        if not state.get("mismatches"):
            log.info("No mismatches, skipping specialist review")
            await event_bus.publish_node_finished(
                thread_id, run_id, node_name, output={"auto_approved": True}
            )
            return {"status": "auto_approved", "specialist_decision": {"approved": True, "auto": True}}

        form_data = {
            "form_type": "a2ui/diff",
            "mode": "edit",
            "form_id": "specialist_verification",
            "title": "Проверка расхождений",
            "schema": SPECIALIST_RESUME_SCHEMA,
            "source": state.get("rates") or [],
            "extracted": state.get("positions") or [],
            "diff": state["mismatches"],
            "mismatches": state["mismatches"],
            "allowed_actions": ["approve", "correct", "reject"],
        }
        interrupt_id = str(uuid.uuid4())
        await event_bus.publish_hitl_interrupt(thread_id, run_id, interrupt_id, form_data)
        log.info("Prepared for specialist review", interrupt_id=interrupt_id)
        return {"specialist_interrupt_id": interrupt_id, "specialist_form_data": form_data}
    except RunCancelledError:
        raise
    except Exception as e:
        log.error("Specialist review prepare failed", error=str(e))
        await event_bus.publish_error(thread_id, run_id, e, node_name=node_name)
        raise


async def specialist_review_interrupt(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    log = logger.bind(run_id=run_id, node="specialist_review_interrupt")
    await _check_cancellation(run_id)

    interrupt_id = state.get("specialist_interrupt_id")
    form_data = state.get("specialist_form_data")
    if not interrupt_id or not form_data:
        raise ValueError("specialist_interrupt_id and specialist_form_data required")

    decision = interrupt(form_data)
    await _check_cancellation(run_id)
    await event_bus.publish_hitl_resumed(thread_id, run_id, interrupt_id, decision)
    log.info("Specialist decision received", approved=decision.get("approved"))

    # Отказ специалиста — терминальный исход, а не промежуточный статус.
    return {
        "status": "specialist_reviewed" if decision.get("approved") else "rejected",
        "specialist_decision": decision,
    }


async def generate_output(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    node_name = "generate_output"
    log = logger.bind(run_id=run_id, node=node_name)
    await _check_cancellation(run_id)
    await event_bus.publish_node_started(thread_id, run_id, node_name)
    try:
        settings = get_settings()
        sandbox = SandboxClient(settings)
        final_positions = _apply_specialist_corrections(
            state["positions"], state.get("specialist_decision", {})
        )
        # Сверка пересчитывается после правок: артефакт и сводка для подписи
        # обязаны отражать исправленные позиции, а не исходное извлечение.
        verification, mismatches = _verify_positions(final_positions, state.get("rates") or [])

        result = await sandbox.execute_tool(
            image=settings.toolset_image_excel,
            cmd=["python", "/app/tools/generate_sap_template.py"],
            input_files={
                "positions.json": _to_bytes(final_positions),
                "meta.json": _to_bytes({
                    "run_id": state["run_id"],
                    "contract_id": state.get("contract_id"),
                    "document_type": state["document_type"],
                }),
            },
            env={"RUN_ID": run_id, "TOOL_NAME": "generate_sap_template"},
        )
        if not result.success:
            return {
                "status": "failed",
                "messages": [{"role": "error", "content": result.error_message}],
            }

        output_bytes = result.artifacts.get("output.xlsx", b"")
        if not output_bytes:
            return {
                "status": "failed",
                "messages": [{"role": "error", "content": "Sandbox returned empty output.xlsx"}],
            }

        output_key = f"runs/{state['run_id']}/final_act.xlsx"
        await s3_upload(
            settings, output_key, output_bytes,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        await event_bus.publish_node_finished(
            thread_id, run_id, node_name,
            output={
                "artifact_key": output_key,
                "size": len(output_bytes),
                "mismatches_after_corrections": len(mismatches),
            },
        )
        log.info("Output generated", artifact_key=output_key, remaining_mismatches=len(mismatches))
        return {
            "status": "output_generated",
            "positions": final_positions,
            "verification": verification,
            "mismatches": mismatches,
            "output_artifact_key": output_key,
            "messages": [{"role": "assistant", "content": "Шаблон SAP сформирован"}],
        }
    except RunCancelledError:
        raise
    except Exception as e:
        log.error("Output generation failed", error=str(e))
        await event_bus.publish_error(thread_id, run_id, e, node_name=node_name)
        raise


def _apply_specialist_corrections(
    positions: List[Dict[str, Any]],
    decision: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """
    Применение правок специалиста с принуждением контракта.

    Отказ явный, а не молчаливый: пустая правка, запрещённое поле или
    несуществующий номер позиции раньше проходили без следа и терялись.
    Перечень разрешённых полей берётся из той же схемы, что уходит клиенту.
    """
    corrections = decision.get("corrections") or []
    if not corrections:
        return positions

    corrected = [dict(p) for p in positions]
    for corr in corrections:
        values = corr.get("values") or {}
        if not values:
            raise ValueError("Correction contains no fields to change")

        forbidden = sorted(key for key in values if key not in POSITION_EDITABLE_SCHEMA)
        if forbidden:
            raise ValueError(f"Correction may not modify fields: {', '.join(forbidden)}")

        target = corr.get("position_number")
        matched = [p for p in corrected if p["number"] == target]
        if not matched:
            raise ValueError(f"Correction targets unknown position: {target}")

        for position in matched:
            position.update(values)

    return corrected


def _to_bytes(data):
    return json.dumps(data, ensure_ascii=False).encode("utf-8")


async def approver_sign_prepare(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    node_name = "approver_sign_prepare"
    log = logger.bind(run_id=run_id, node=node_name)
    await _check_cancellation(run_id)
    await event_bus.publish_node_started(thread_id, run_id, node_name)
    try:
        form_data = {
            "form_type": "a2ui/approve",
            "mode": "approve",
            "form_id": "approver_sign",
            "title": "Утверждение акта",
            "schema": APPROVER_RESUME_SCHEMA,
            "output_artifact": state["output_artifact_key"],
            "summary": _build_summary(state),
            "diff": state.get("mismatches") or [],
            "allowed_actions": ["sign", "reject"],
        }
        interrupt_id = str(uuid.uuid4())
        await event_bus.publish_hitl_interrupt(thread_id, run_id, interrupt_id, form_data)
        return {"approver_interrupt_id": interrupt_id, "approver_form_data": form_data}
    except RunCancelledError:
        raise
    except Exception as e:
        log.error("Approver sign prepare failed", error=str(e))
        await event_bus.publish_error(thread_id, run_id, e, node_name=node_name)
        raise


async def approver_sign_interrupt(state: DocumentState) -> dict[str, Any]:
    await _check_cancellation(state["run_id"])
    interrupt_id = state.get("approver_interrupt_id")
    form_data = state.get("approver_form_data")
    if not interrupt_id or not form_data:
        raise ValueError("approver_interrupt_id and approver_form_data required")

    decision = interrupt(form_data)
    await _check_cancellation(state["run_id"])
    await event_bus.publish_hitl_resumed(state["thread_id"], state["run_id"], interrupt_id, decision)
    return {
        "status": "approved" if decision.get("signed") else "rejected",
        "approver_decision": decision,
    }


def _build_summary(state):
    return {
        "total_positions": len(state["positions"]),
        "matched": sum(1 for v in state["verification"] if v["status"] == "matched"),
        "contract_id": state.get("contract_id"),
    }


async def finalize(state: DocumentState) -> dict[str, Any]:
    run_id, thread_id = state["run_id"], state["thread_id"]
    node_name = "finalize"
    log = logger.bind(run_id=run_id, node=node_name)
    await _check_cancellation(run_id)
    await event_bus.publish_node_started(thread_id, run_id, node_name)
    try:
        status = state["status"]
        # Терминальное событие публикуется на любом исходе — иначе SSE не закрывается.
        if status in ("failed", "rejected"):
            await event_bus.publish_run_failed(
                thread_id, run_id, error_message=f"Run finished with status: {status}"
            )
        else:
            await event_bus.publish_run_finished(thread_id, run_id, state)
        await event_bus.publish_node_finished(thread_id, run_id, node_name)
        return {"messages": [{"role": "system", "content": f"Ран завершён: {status}"}]}
    except RunCancelledError:
        raise
    except Exception as e:
        log.error("Finalization failed", error=str(e))
        await event_bus.publish_error(thread_id, run_id, e, node_name=node_name)
        raise


def route_after_specialist_prepare(state) -> Literal["specialist_review_interrupt", "generate_output"]:
    # Отсутствие расхождений пропускает только форму специалиста: артефакт и
    # подпись обязательны на любом пути (манифест invoice-processing@2.2.0).
    return "generate_output" if state.get("specialist_decision", {}).get("auto") else "specialist_review_interrupt"


def route_after_review(state) -> Literal["generate_output", "finalize"]:
    return "generate_output" if state.get("specialist_decision", {}).get("approved") else "finalize"


def route_after_output(state) -> Literal["approver_sign_prepare", "finalize"]:
    # При сбое генерации не выходим на подпись несуществующего артефакта.
    return "finalize" if state.get("status") == "failed" else "approver_sign_prepare"


def route_after_approve(state) -> Literal["finalize"]:
    return "finalize"


def build_document_processing_graph() -> StateGraph:
    graph = StateGraph(DocumentState)
    for name, fn in [
        ("load_and_ocr", load_and_ocr),
        ("extract_positions", extract_positions),
        ("match_rates", match_rates),
        ("specialist_review_prepare", specialist_review_prepare),
        ("specialist_review_interrupt", specialist_review_interrupt),
        ("generate_output", generate_output),
        ("approver_sign_prepare", approver_sign_prepare),
        ("approver_sign_interrupt", approver_sign_interrupt),
        ("finalize", finalize),
    ]:
        graph.add_node(name, fn)

    graph.add_edge(START, "load_and_ocr")
    graph.add_edge("load_and_ocr", "extract_positions")
    graph.add_edge("extract_positions", "match_rates")
    graph.add_edge("match_rates", "specialist_review_prepare")
    graph.add_conditional_edges("specialist_review_prepare", route_after_specialist_prepare)
    graph.add_conditional_edges("specialist_review_interrupt", route_after_review)
    graph.add_conditional_edges("generate_output", route_after_output)
    graph.add_edge("approver_sign_prepare", "approver_sign_interrupt")
    graph.add_conditional_edges("approver_sign_interrupt", route_after_approve)
    graph.add_edge("finalize", END)
    return graph


from worker.app.graphs.registry import graph_registry  # noqa: E402

graph_registry.register("document_processing", build_document_processing_graph())


async def s3_download(settings, key):
    from worker.app.integrations import s3_client

    return await s3_client.download_file(bucket=settings.seaweed_s3_bucket_factory, key=key)


async def s3_upload(settings, key, content, content_type):
    from worker.app.integrations import s3_client

    return await s3_client.upload_file(
        bucket=settings.seaweed_s3_bucket_factory, key=key,
        file_content=content, content_type=content_type,
    )


async def gpu_ocr(file_bytes, file_type):
    from worker.app.integrations import gpu_client

    return await gpu_client.ocr(file_content=file_bytes, file_type=file_type)


async def gpu_chat(messages, temperature):
    from worker.app.integrations import gpu_client

    return await gpu_client.chat_completion(messages=messages, temperature=temperature)


async def corp_rates(contract_id):
    from worker.app.integrations import corp_pg_client

    return await corp_pg_client.get_rates_for_contract(contract_id=contract_id, as_of_date=None)