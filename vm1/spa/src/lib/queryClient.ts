// vm1/spa/src/lib/queryClient.ts
/**
 * Контекст: конфигурация @tanstack/react-query — владельца серверного
 * состояния панели (interfaces.md v0.3 §10, §18).
 *
 * Роль: единый QueryClient и фабрика ключей. Клиентское состояние (тема,
 * плотность, активный ран) живёт в zustand; серверное — только здесь.
 *
 * Ключевые ограничения:
 *  - живой статус рана приходит из потока AG-UI, а не из опроса REST:
 *    агрессивный polling здесь создал бы второй источник правды для ленты
 *    и спорил бы со снапшотом при реконнекте (§7);
 *  - refetchOnWindowFocus обслуживает сценарий «вкладка была закрыта, ран
 *    продолжался» (§5): при возврате метаданные рана освежаются, а лента
 *    восстанавливается реконнектом по Last-Event-ID;
 *  - 4xx не ретраятся: 401 уже вызывает редирект в api.ts, 409 — это
 *    детерминированный отказ идемпотентности, повтор его не изменит (§8);
 *  - мутации не ретраятся автоматически: повтор утверждения HITL допустим
 *    только с тем же idempotency_key и по решению оператора.
 */

import { QueryClient } from '@tanstack/react-query'

import { ApiError, type RunListQuery } from '@/lib/api'

const MAX_RETRIES = 2

function retryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return false
  }
  return failureCount < MAX_RETRIES
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: retryQuery,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8_000),
    },
    mutations: {
      retry: false,
    },
  },
})

/** Ключи серверного состояния: единственное место их формирования. */
export const queryKeys = {
  me: ['me'] as const,
  scenarios: ['scenarios'] as const,
  runs: (filters: RunListQuery = {}) => ['runs', filters] as const,
  run: (runId: string) => ['run', runId] as const,
}

/**
 * Индекс сценариев — статический артефакт развёртывания: он не меняется
 * в течение сессии, поэтому не перегружается ни по фокусу, ни по реконнекту.
 */
export const scenariosQueryOptions = {
  queryKey: queryKeys.scenarios,
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const