# vm2/worker/app/integrations/corp_pg_client.py
from typing import Any, Dict, List, Optional, Tuple

import psycopg
import psycopg.rows
import structlog
from langfuse import get_client
from psycopg_pool import AsyncConnectionPool

from worker.app.settings import Settings, get_settings

logger = structlog.get_logger()


def _mask_conninfo(url: str) -> str:
    if "@" in url:
        return url.split("@", 1)[-1]
    return url


class CorpPGClient:
    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()
        self._pool: Optional[AsyncConnectionPool] = None

    async def _get_pool(self) -> AsyncConnectionPool:
        if self._pool is None:
            self._pool = AsyncConnectionPool(
                conninfo=self.settings.corp_pg_url,
                min_size=2,
                max_size=10,
                timeout=30,
                kwargs={
                    "options": "-c default_transaction_read_only=on"
                },
            )
            await self._pool.open()
            logger.info(
                "Corp PG pool initialized",
                url=_mask_conninfo(self.settings.corp_pg_url),
            )
        return self._pool

    async def close(self) -> None:
        if self._pool:
            await self._pool.close()
            self._pool = None

    async def fetch_all(
            self,
            query: str,
            params: Optional[Tuple[Any, ...]] = None,
            operation_name: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        pool = await self._get_pool()
        op = operation_name or "corp_pg.fetch_all"
        lf_client = get_client()
        with lf_client.start_as_current_observation(
            as_type="span",
            name=op,
            input={"params_count": len(params or ())},
        ) as span:
            try:
                logger.info("Executing query", operation=op, params_count=len(params or ()))
                async with pool.connection() as conn:
                    async with conn.cursor(row_factory=psycopg.rows.dict_row) as cur:
                        await cur.execute(query, params)
                        rows = await cur.fetchall()
                span.update(output={"rows": len(rows)})
                return rows
            except Exception as e:
                span.update(level="ERROR", status_message=str(e)[:500])
                logger.error("Corp PG query failed", operation=op, error=str(e))
                raise

    async def fetch_one(
            self,
            query: str,
            params: Optional[Tuple[Any, ...]] = None,
            operation_name: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        pool = await self._get_pool()
        op = operation_name or "corp_pg.fetch_one"
        lf_client = get_client()
        with lf_client.start_as_current_observation(
            as_type="span",
            name=op,
            input={"params_count": len(params or ())},
        ) as span:
            try:
                logger.info("Executing query", operation=op, params_count=len(params or ()))
                async with pool.connection() as conn:
                    async with conn.cursor(row_factory=psycopg.rows.dict_row) as cur:
                        await cur.execute(query, params)
                        row = await cur.fetchone()
                span.update(output={"found": row is not None})
                return row
            except Exception as e:
                span.update(level="ERROR", status_message=str(e)[:500])
                logger.error("Corp PG query failed", operation=op, error=str(e))
                raise

    async def fetch_value(
            self,
            query: str,
            params: Optional[Tuple[Any, ...]] = None,
            operation_name: Optional[str] = None,
    ) -> Optional[Any]:
        pool = await self._get_pool()
        op = operation_name or "corp_pg.fetch_value"
        lf_client = get_client()
        with lf_client.start_as_current_observation(
            as_type="span",
            name=op,
            input={"params_count": len(params or ())},
        ) as span:
            try:
                logger.info("Executing query", operation=op, params_count=len(params or ()))
                async with pool.connection() as conn:
                    async with conn.cursor() as cur:
                        await cur.execute(query, params)
                        row = await cur.fetchone()
                result = row[0] if row else None
                span.update(output={"found": result is not None})
                return result
            except Exception as e:
                span.update(level="ERROR", status_message=str(e)[:500])
                logger.error("Corp PG query failed", operation=op, error=str(e))
                raise

    async def get_contract(self, contract_id: str) -> Optional[Dict[str, Any]]:
        query = """
            SELECT id, contract_number, contractor_name, signed_at, status
            FROM contracts
            WHERE id = %s
        """
        return await self.fetch_one(
            query, (contract_id,), operation_name="corp_pg.get_contract"
        )

    async def get_rates_for_contract(
            self, contract_id: str, as_of_date: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        query = """
            SELECT id, item_name, unit, price, valid_from, valid_to
            FROM rates
            WHERE contract_id = %s
              AND valid_from <= %s::date
              AND (valid_to IS NULL OR valid_to >= %s::date)
            ORDER BY item_name
        """
        from datetime import date
        as_of = as_of_date or date.today().isoformat()
        return await self.fetch_all(
            query, (contract_id, as_of, as_of),
            operation_name="corp_pg.get_rates_for_contract",
        )

    async def get_contractors(self, search: Optional[str] = None) -> List[Dict[str, Any]]:
        if search:
            query = """
                SELECT id, name, inn, kpp
                FROM contractors
                WHERE name ILIKE %s
                ORDER BY similarity(name, %s) DESC
                LIMIT 50
            """
            pattern = f"%{search}%"
            return await self.fetch_all(
                query, (pattern, search), operation_name="corp_pg.get_contractors"
            )
        else:
            query = """
                SELECT id, name, inn, kpp
                FROM contractors
                ORDER BY name
                LIMIT 100
            """
            return await self.fetch_all(
                query, operation_name="corp_pg.get_contractors"
            )


corp_pg_client = CorpPGClient()