#vm2/worker/app/integrations/gpu_client.py
import base64
import json
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx
import structlog
from langfuse import get_client

from worker.app.settings import Settings, get_settings

logger = structlog.get_logger()

OCR_MAX_BASE64_BYTES = 20 * 1024 * 1024


class GPUClient:
    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()
        self._client: Optional[httpx.AsyncClient] = None
        self._stream_client: Optional[httpx.AsyncClient] = None

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            cert = (
                self.settings.mtls_client_cert_path,
                self.settings.mtls_client_key_path,
            )
            self._client = httpx.AsyncClient(
                base_url=self.settings.gpu_endpoint_url,
                cert=cert,
                verify=self.settings.mtls_ca_cert_path,
                timeout=httpx.Timeout(
                    connect=10.0,
                    read=self.settings.gpu_llm_timeout,
                    write=30.0,
                    pool=10.0,
                ),
            )
            logger.info("GPU client initialized", endpoint=self.settings.gpu_endpoint_url)
        return self._client

    async def _get_stream_client(self) -> httpx.AsyncClient:
        if self._stream_client is None:
            cert = (
                self.settings.mtls_client_cert_path,
                self.settings.mtls_client_key_path,
            )
            self._stream_client = httpx.AsyncClient(
                base_url=self.settings.gpu_endpoint_url,
                cert=cert,
                verify=self.settings.mtls_ca_cert_path,
                timeout=httpx.Timeout(
                    connect=10.0,
                    read=self.settings.gpu_llm_stream_timeout,
                    write=30.0,
                    pool=10.0,
                ),
            )
        return self._stream_client

    async def close(self) -> None:
        if self._client:
            await self._client.aclose()
            self._client = None
        if self._stream_client:
            await self._stream_client.aclose()
            self._stream_client = None

    async def chat_completion(
        self,
        messages: List[Dict[str, str]],
        model: Optional[str] = None,
        max_tokens: int = 4096,
        temperature: float = 0.7,
        stream: bool = False,
    ) -> Dict[str, Any]:
        if stream:
            raise ValueError("Use chat_completion_stream() for streaming")

        client = await self._get_client()
        model = model or await self._get_default_model()
        payload = {
            "model": model,
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": False,
        }
        logger.info("LLM request", model=model, messages_count=len(messages))

        lf_client = get_client()
        with lf_client.start_as_current_observation(
            as_type="generation",
            name="chat_completion",
            model=model,
            input=messages,
            model_parameters={
                "max_tokens": str(max_tokens),
                "temperature": str(temperature),
            },
        ) as gen:
            try:
                resp = await client.post("/v1/chat/completions", json=payload)
                resp.raise_for_status()
                result = resp.json()

                usage = result.get("usage", {})
                gen.update(
                    output=result.get("choices", [{}])[0].get("message", {}),
                    usage_details={
                        "input": usage.get("prompt_tokens", 0),
                        "output": usage.get("completion_tokens", 0),
                        "total": usage.get("total_tokens", 0),
                    },
                )
                return result
            except httpx.HTTPStatusError as e:
                gen.update(level="ERROR", status_message=e.response.text[:500])
                logger.error("LLM request failed", status=e.response.status_code, error=e.response.text)
                raise
            except Exception as e:
                gen.update(level="ERROR", status_message=str(e)[:500])
                logger.error("LLM request error", error=str(e))
                raise

    async def chat_completion_stream(
        self,
        messages: List[Dict[str, str]],
        model: Optional[str] = None,
        max_tokens: int = 4096,
        temperature: float = 0.7,
    ) -> AsyncGenerator[Dict[str, Any], None]:
        client = await self._get_stream_client()
        model = model or await self._get_default_model()
        payload = {
            "model": model,
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": True,
            "stream_options": {"include_usage": True},
        }
        logger.info("LLM streaming request", model=model, messages_count=len(messages))

        lf_client = get_client()
        with lf_client.start_as_current_observation(
            as_type="generation",
            name="chat_completion_stream",
            model=model,
            input=messages,
            model_parameters={
                "max_tokens": str(max_tokens),
                "temperature": str(temperature),
            },
        ) as gen:
            collected_content = []
            final_usage = {}
            try:
                async with client.stream("POST", "/v1/chat/completions", json=payload) as resp:
                    resp.raise_for_status()
                    async for line in resp.aiter_lines():
                        if not line.startswith("data: "):
                            continue
                        data = line[6:]
                        if data == "[DONE]":
                            break
                        try:
                            chunk = json.loads(data)
                            delta = chunk.get("choices", [{}])[0].get("delta", {})
                            content = delta.get("content", "")
                            if content:
                                collected_content.append(content)
                            chunk_usage = chunk.get("usage")
                            if chunk_usage:
                                final_usage = chunk_usage
                            yield chunk
                        except json.JSONDecodeError as e:
                            logger.warning("Failed to parse SSE chunk", error=str(e))

                gen.update(
                    output={"role": "assistant", "content": "".join(collected_content)},
                    usage_details={
                        "input": final_usage.get("prompt_tokens", 0),
                        "output": final_usage.get("completion_tokens", 0),
                        "total": final_usage.get("total_tokens", 0),
                    },
                )
            except Exception as e:
                gen.update(level="ERROR", status_message=str(e)[:500])
                logger.error("LLM streaming error", error=str(e))
                raise

    async def embeddings(
        self,
        texts: List[str],
        model: Optional[str] = None,
    ) -> List[List[float]]:
        client = await self._get_client()
        model = model or await self._get_default_embedding_model()
        payload = {"model": model, "input": texts}
        logger.info("Embeddings request", model=model, texts_count=len(texts))

        lf_client = get_client()
        with lf_client.start_as_current_observation(
            as_type="embedding",
            name="embeddings",
            model=model,
            input={"texts_count": len(texts)},
        ) as span:
            try:
                resp = await client.post("/v1/embeddings", json=payload)
                resp.raise_for_status()
                data = resp.json()
                items = data.get("data", [])
                usage = data.get("usage", {})
                span.update(
                    output={"embeddings_count": len(items)},
                    usage_details={
                        "input": usage.get("prompt_tokens", 0),
                        "total": usage.get("total_tokens", 0),
                    },
                )
                return [item["embedding"] for item in items]
            except Exception as e:
                span.update(level="ERROR", status_message=str(e)[:500])
                logger.error("Embeddings request error", error=str(e))
                raise

    @staticmethod
    def _normalize_ocr(data: Dict[str, Any]) -> Dict[str, Any]:
        result = data.get("result") or {}
        pages = result.get("layoutParsingResults") or []
        texts: List[str] = []
        tables: List[Dict[str, Any]] = []
        for page in pages:
            markdown = page.get("markdown") or {}
            text = markdown.get("text") or page.get("text") or ""
            if text:
                texts.append(text)
            page_tables = page.get("tables") or markdown.get("tables") or []
            for table in page_tables:
                if isinstance(table, dict):
                    tables.append(table)
                else:
                    tables.append({"content": table})
        return {
            "fullText": "\n\n".join(texts),
            "tables": tables,
            "pages": len(pages),
            "layoutParsingResults": pages,
        }

    async def ocr(
        self,
        file_content: bytes,
        file_type: str = "pdf",
        visualize: bool = False,
        return_markdown_images: bool = False,
    ) -> Dict[str, Any]:
        client = await self._get_client()
        file_base64 = base64.b64encode(file_content).decode("ascii")
        if len(file_base64) > OCR_MAX_BASE64_BYTES:
            raise ValueError(
                f"OCR payload exceeds 20MB base64 limit "
                f"({len(file_base64)} bytes); document must be split into batches"
            )
        payload = {
            "file": file_base64,
            "fileType": 0 if file_type == "pdf" else 1,
            "visualize": visualize,
            "returnMarkdownImages": return_markdown_images,
        }
        logger.info("OCR request", file_type=file_type, file_size=len(file_content))

        lf_client = get_client()
        with lf_client.start_as_current_observation(
            as_type="span",
            name="ocr",
            input={"file_type": file_type, "file_size": len(file_content)},
        ) as span:
            try:
                resp = await client.post(
                    "/ocr/",
                    json=payload,
                    timeout=httpx.Timeout(self.settings.gpu_ocr_timeout),
                )
                resp.raise_for_status()
                normalized = self._normalize_ocr(resp.json())
                span.update(
                    output={"pages": normalized["pages"], "tables": len(normalized["tables"])},
                )
                logger.info("OCR completed", pages=normalized["pages"], tables=len(normalized["tables"]))
                return normalized
            except Exception as e:
                span.update(level="ERROR", status_message=str(e)[:500])
                logger.error("OCR request error", error=str(e))
                raise

    async def _get_default_model(self) -> str:
        if self.settings.gpu_llm_model_name:
            return self.settings.gpu_llm_model_name
        client = await self._get_client()
        try:
            resp = await client.get("/v1/models")
            resp.raise_for_status()
            models = resp.json().get("data", [])
            if models:
                return models[0]["id"]
            raise ValueError("No models available")
        except Exception as e:
            logger.error("Model discovery failed", error=str(e))
            raise

    async def _get_default_embedding_model(self) -> str:
        client = await self._get_client()
        try:
            resp = await client.get("/v1/models")
            resp.raise_for_status()
            models = resp.json().get("data", [])
            for m in models:
                mid = m.get("id", "")
                if "embed" in mid.lower():
                    return mid
            if models:
                return models[0]["id"]
            raise ValueError("No models available")
        except Exception as e:
            logger.error("Embedding model discovery failed", error=str(e))
            raise


gpu_client = GPUClient()