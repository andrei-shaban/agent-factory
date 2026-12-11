// vm1/spa/src/lib/api.ts
/**
 * Контекст: REST-клиент операционной панели к AG-UI Gateway (ВМ №1).
 *
 * Роль: единственный слой обращения к эндпоинтам §18 interfaces.md v0.3 —
 * профиль, список прогонов, детали прогона, отмена, возобновление HITL,
 * артефакты и статический индекс сценариев. Серверное состояние поверх этого
 * слоя держит @tanstack/react-query; локальное — zustand (§10).
 *
 * Ключевые ограничения:
 *  - запросы same-origin: nginx ВМ №1 раздаёт SPA и проксирует /api, поэтому
 *    базовый URL не конфигурируется; в dev тот же путь идёт через vite-прокси;
 *  - сессия — cookie периметра, credentials: 'include';
 *  - 401 отдаётся «сырым» (решение 8): редирект на вход выполняет панель,
 *    а не периметр — здесь это единственная точка такого редиректа;
 *  - SSE здесь нет: лента событий идёт через HttpAgent (@ag-ui/client),
 *    запуск POST /api/agent тоже отдаёт поток — оба относятся к AG-UI-слою
 *    (§3.5 SSOT), дублировать источник состояния запрещено;
 *  - Air-Gap: только fetch, без внешних сервисов и телеметрии (§11).
 */

export type RunStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'WAITING_HUMAN'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'

export interface Me {
  user: string
  groups: string[]
  email: string
}

export interface ScenarioIndexEntry {
  id: string
  version: string
  access_group: string
  lifecycle: string
  description: string
  when_to_use: string
  when_not_to_use: string
  trigger_mode: string
  requires_model_profiles: string[]
  hitl_forms: string[]
  digest: string
  supersedes?: string
}

export interface ScenariosIndex {
  scenarios: ScenarioIndexEntry[]
}

export interface RunListItem {
  run_id: string
  thread_id: string
  status: RunStatus
  user: string
  scenario_id: string | null
  scenario_version: string | null
  trace_id: string | null
  created_at: string | null
  updated_at: string | null
  started_at: string | null
  finished_at: string | null
}

export interface RunListPage {
  items: RunListItem[]
  total: number
  limit: number
  offset: number
}

export interface HitlDecision {
  interrupt_id: string
  idempotency_key: string
  user: string
  decision: Record<string, unknown>
  decided_at: string | null
}

export interface RunArtifact {
  artifact_id: string
  document_type: string
  name: string
  size: number | null
  hash: string | null
  uploaded_at: string | null
}

export interface RunDetail extends RunListItem {
  interrupt_id: string | null
  graph_version: string | null
  graph_name: string | null
  scenario: {
    id: string | null
    version: string | null
    digest: string | null
  }
  error: string | null
  hitl_decisions: HitlDecision[]
  artifacts: RunArtifact[]
}

export interface RunListQuery {
  status?: RunStatus
  scenario_id?: string
  thread_id?: string
  limit?: number
  offset?: number
}

export interface ResumePayload {
  interrupt_id: string
  idempotency_key: string
  value: Record<string, unknown>
}

/** Детали конфликта идемпотентности: сервер возвращает исходное решение. */
export interface IdempotencyConflict {
  code: 'idempotency_conflict'
  detail: string
  run_id?: string
  interrupt_id?: string
  user?: string
  decision?: Record<string, unknown>
  decided_at?: string | null
}

export class ApiError extends Error {
  readonly status: number
  readonly detail: unknown

  constructor(status: number, detail: unknown, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }

  get isConflict(): boolean {
    return this.status === 409
  }

  get conflict(): IdempotencyConflict | null {
    if (this.status !== 409 || typeof this.detail !== 'object' || this.detail === null) {
      return null
    }
    const candidate = this.detail as Partial<IdempotencyConflict>
    return candidate.code === 'idempotency_conflict' ? (candidate as IdempotencyConflict) : null
  }
}

/** Ключ идемпотентности: клиент генерирует один раз на решение (§8). */
export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

/** Редирект на вход выполняет панель: периметр отдаёт «сырой» 401. */
function redirectToLogin(): never {
  const rd = encodeURIComponent(window.location.pathname + window.location.search)
  window.location.assign(`/oauth2/start?rd=${rd}`)
  throw new ApiError(401, 'unauthorized', 'Сессия истекла — переход на страницу входа')
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      Accept: 'application/json',
      'Accept-Language': document.documentElement.lang || 'ru',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })

  if (response.status === 401) {
    redirectToLogin()
  }

  const text = await response.text()
  const payload: unknown = text ? JSON.parse(text) : null

  if (!response.ok) {
    const detail =
      typeof payload === 'object' && payload !== null && 'detail' in payload
        ? (payload as { detail: unknown }).detail
        : payload
    const message =
      typeof detail === 'string'
        ? detail
        : typeof detail === 'object' && detail !== null && 'detail' in detail
          ? String((detail as { detail: unknown }).detail)
          : `Запрос завершился с ошибкой ${response.status}`
    throw new ApiError(response.status, detail, message)
  }

  return payload as T
}

export function getMe(): Promise<Me> {
  return request<Me>('/api/me')
}

export function getScenarios(): Promise<ScenariosIndex> {
  return request<ScenariosIndex>('/scenarios.json')
}

export function listRuns(query: RunListQuery = {}): Promise<RunListPage> {
  const params = new URLSearchParams()
  if (query.status) params.set('status', query.status)
  if (query.scenario_id) params.set('scenario_id', query.scenario_id)
  if (query.thread_id) params.set('thread_id', query.thread_id)
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.offset !== undefined) params.set('offset', String(query.offset))
  const suffix = params.size > 0 ? `?${params.toString()}` : ''
  return request<RunListPage>(`/api/runs${suffix}`)
}

export function getRun(runId: string): Promise<RunDetail> {
  return request<RunDetail>(`/api/runs/${encodeURIComponent(runId)}`)
}

export function cancelRun(runId: string): Promise<{ status: string; run_id: string }> {
  return request(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' })
}

export function resumeThread(
  threadId: string,
  payload: ResumePayload,
): Promise<{ status: string; thread_id: string }> {
  return request(`/api/threads/${encodeURIComponent(threadId)}/resume`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/**
 * Адрес скачивания артефакта: браузер идёт на периметр, Gateway проксирует
 * объект из хранилища (§18). Отдельный fetch не нужен — cookie сессии применяется
 * к навигации, файл отдаётся с Content-Disposition.
 */
export function artifactUrl(runId: string, artifactId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}`
}