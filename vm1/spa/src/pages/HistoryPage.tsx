// vm1/spa/src/pages/HistoryPage.tsx
/**
 * Контекст: история ранов (interfaces.md v0.3 §4, §18 «список прогонов»).
 *
 * Роль: реестр прогонов фабрики с фильтрами по статусу, сценарию и потоку,
 * пагинацией и возвратом к рану, ожидающему решения. Живая лента принадлежит
 * странице рана — здесь только реестр и метаданные.
 *
 * Ключевые ограничения:
 *  - серверное состояние — @tanstack/react-query поверх lib/api; предыдущая
 *    страница удерживается на время загрузки следующей, чтобы таблица не
 *    «схлопывалась» при пагинации;
 *  - длительность и даты форматирует lib/format из локали и зоны настроек,
 *    суффиксы единиц не хардкодятся (§14);
 *  - ссылка на трейс конфигурируется шаблоном сборки (§11): без шаблона
 *    показывается идентификатор, а не выдуманный адрес;
 *  - смена фильтра сбрасывает смещение; поток применяется с задержкой, чтобы
 *    не отправлять запрос на каждое нажатие клавиши;
 *  - строки только через i18n, контролы — утилитами Tailwind по ролям
 *    globals.css; стандартные придут из shadcn/ui (§6).
 */

import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { getScenarios, listRuns, type RunStatus } from '@/lib/api'
import { queryKeys, scenariosQueryOptions } from '@/lib/queryClient'
import { runDurationSeconds, useFormatters } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ROUTES } from '@/router'

const STATUS_OPTIONS: RunStatus[] = [
  'QUEUED',
  'RUNNING',
  'WAITING_HUMAN',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
]

const STATUS_BADGE: Record<RunStatus, string> = {
  QUEUED: 'queued',
  RUNNING: 'running',
  WAITING_HUMAN: 'waiting-hitl',
  SUCCEEDED: 'done',
  FAILED: 'failed',
  CANCELLED: 'queued',
}

const STATUS_LABEL: Record<RunStatus, string> = {
  QUEUED: 'states.queued',
  RUNNING: 'states.running',
  WAITING_HUMAN: 'states.waiting_hitl',
  SUCCEEDED: 'states.done',
  FAILED: 'states.failed',
  CANCELLED: 'states.cancelled',
}

const ACTIVE_STATUSES: RunStatus[] = ['QUEUED', 'RUNNING', 'WAITING_HUMAN']
const PAGE_SIZES = [25, 50, 100]
const THREAD_DEBOUNCE_MS = 400

const controlClass = cn(
  'min-h-11 rounded-md border border-border bg-card px-3 py-2 text-[13px]',
  'text-foreground transition-colors hover:bg-accent focus-visible:bg-card md:min-h-9',
)

const buttonClass = cn(controlClass, 'font-bold disabled:opacity-50')

function shortId(value: string): string {
  return value.length > 8 ? `${value.slice(0, 8)}…` : value
}

export default function HistoryPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const fmt = useFormatters()

  const [status, setStatus] = useState<RunStatus | ''>('')
  const [scenario, setScenario] = useState('')
  const [threadInput, setThreadInput] = useState('')
  const [thread, setThread] = useState('')
  const [limit, setLimit] = useState(25)
  const [offset, setOffset] = useState(0)
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const timer = window.setTimeout(() => setThread(threadInput.trim()), THREAD_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [threadInput])

  useEffect(() => {
    setOffset(0)
  }, [status, scenario, thread, limit])

  const filters = useMemo(
    () => ({
      ...(status ? { status } : {}),
      ...(scenario ? { scenario_id: scenario } : {}),
      ...(thread ? { thread_id: thread } : {}),
      limit,
      offset,
    }),
    [status, scenario, thread, limit, offset],
  )

  const runs = useQuery({
    queryKey: queryKeys.runs(filters),
    queryFn: () => listRuns(filters),
    placeholderData: keepPreviousData,
  })

  const scenarios = useQuery({ ...scenariosQueryOptions, queryFn: getScenarios })

  const items = runs.data?.items ?? []
  const total = runs.data?.total ?? 0
  const hasFilters = Boolean(status || scenario || thread)
  const hasActive = items.some((r) => ACTIVE_STATUSES.includes(r.status))

  useEffect(() => {
    if (!hasActive) return
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [hasActive])

  const scenarioIds = useMemo(() => {
    const ids = new Set((scenarios.data?.scenarios ?? []).map((s) => s.id))
    return [...ids].sort((a, b) => a.localeCompare(b))
  }, [scenarios.data])

  const traceTemplate = import.meta.env.VITE_LANGFUSE_TRACE_URL_TEMPLATE as string | undefined

  function resetFilters() {
    setStatus('')
    setScenario('')
    setThreadInput('')
    setThread('')
    setOffset(0)
  }

  const from = total === 0 ? 0 : offset + 1
  const to = Math.min(offset + limit, total)

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-64 flex-1">
          <h1 className="text-[21px] font-extrabold">{t('nav.history')}</h1>
          <p className="mt-1 max-w-2xl text-[12.5px] text-muted-foreground">
            {t('history.subtitle')}
          </p>
        </div>
        <button type="button" onClick={resetFilters} className={buttonClass} disabled={!hasFilters}>
          {t('common.reset')}
        </button>
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <label htmlFor="hist-status" className="text-[12px] font-semibold">
            {t('history.filter_status')}
          </label>
          <select
            id="hist-status"
            className={controlClass}
            value={status}
            onChange={(e) => setStatus(e.target.value as RunStatus | '')}
          >
            <option value="">{t('history.filter_all')}</option>
            {STATUS_OPTIONS.map((value) => (
              <option key={value} value={value}>
                {t(STATUS_LABEL[value])}
              </option>
            ))}
          </select>
        </div>

        <div className="grid gap-1.5">
          <label htmlFor="hist-scenario" className="text-[12px] font-semibold">
            {t('history.filter_scenario')}
          </label>
          <select
            id="hist-scenario"
            className={controlClass}
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
          >
            <option value="">{t('history.filter_scenario_all')}</option>
            {scenarioIds.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </div>

        <div className="grid min-w-56 flex-1 gap-1.5">
          <label htmlFor="hist-thread" className="text-[12px] font-semibold">
            {t('history.filter_thread')}
          </label>
          <input
            id="hist-thread"
            type="search"
            className={cn(controlClass, 'w-full')}
            value={threadInput}
            placeholder={t('history.filter_thread_placeholder')}
            onChange={(e) => setThreadInput(e.target.value)}
          />
        </div>

        <div className="grid gap-1.5">
          <label htmlFor="hist-size" className="text-[12px] font-semibold">
            {t('history.page_size')}
          </label>
          <select
            id="hist-size"
            className={controlClass}
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
      </div>

      {runs.isError ? (
        <div className="error-boundary" role="alert">
          <div className="error-boundary-title">{t('states.error')}</div>
          <div className="error-boundary-message">{(runs.error as Error).message}</div>
          <button type="button" onClick={() => void runs.refetch()} className={buttonClass}>
            {t('common.retry')}
          </button>
        </div>
      ) : runs.isPending ? (
        <div className="grid gap-2 rounded-lg border border-border bg-card p-4" aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} className="skeleton w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon" aria-hidden="true">≡</div>
          <div className="empty-state-title">
            {hasFilters ? t('history.no_results') : t('history.empty')}
          </div>
          <div className="empty-state-description">
            {hasFilters ? t('history.no_results_hint') : t('history.empty_hint')}
          </div>
          {hasFilters ? (
            <button type="button" onClick={resetFilters} className={buttonClass}>
              {t('common.reset')}
            </button>
          ) : (
            <button type="button" onClick={() => navigate(ROUTES.catalog)} className={buttonClass}>
              {t('nav.catalog')}
            </button>
          )}
        </div>
      ) : (
        <div
          className="overflow-x-auto rounded-lg border border-border bg-card"
          aria-busy={runs.isFetching}
        >
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="bg-muted text-left text-[10.5px] uppercase tracking-[0.05em] text-muted-foreground">
                <th scope="col" className="px-3 py-2.5 font-bold">{t('history.col_run')}</th>
                <th scope="col" className="px-3 py-2.5 font-bold">{t('history.col_scenario')}</th>
                <th scope="col" className="px-3 py-2.5 font-bold">{t('history.filter_status')}</th>
                <th scope="col" className="hidden px-3 py-2.5 font-bold lg:table-cell">
                  {t('history.col_operator')}
                </th>
                <th scope="col" className="hidden px-3 py-2.5 font-bold md:table-cell">
                  {t('history.col_created')}
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-bold">
                  {t('history.col_duration')}
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-bold">
                  {t('history.col_actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((run) => {
                const seconds = runDurationSeconds(run.started_at, run.finished_at, now)
                const traceUrl =
                  traceTemplate && run.trace_id
                    ? traceTemplate.replace('{traceId}', encodeURIComponent(run.trace_id))
                    : null
                return (
                  <tr key={run.run_id} className="border-t border-border align-middle">
                    <td className="px-3 py-2.5">
                      <div className="num text-left font-bold" title={run.run_id}>
                        {shortId(run.run_id)}
                      </div>
                      <div className="num text-left text-[10.5px] text-muted-foreground" title={run.thread_id}>
                        {shortId(run.thread_id)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {run.scenario_id ? (
                        <>
                          <div className="num text-left">{run.scenario_id}</div>
                          <div className="text-[10.5px] text-muted-foreground">
                            {t('catalog.version')}: {run.scenario_version ?? '—'}
                          </div>
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="badge" data-state={STATUS_BADGE[run.status]}>
                        {t(STATUS_LABEL[run.status])}
                      </span>
                    </td>
                    <td className="hidden px-3 py-2.5 lg:table-cell">{run.user}</td>
                    <td className="num hidden px-3 py-2.5 text-left md:table-cell">
                      {fmt.dateTime(run.created_at)}
                    </td>
                    <td className="num px-3 py-2.5">{fmt.duration(seconds)}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {traceUrl ? (
                          <a
                            href={traceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="trace-link"
                            title={run.trace_id ?? undefined}
                          >
                            {t('common.trace')}
                          </a>
                        ) : (
                          <span
                            className="num text-[10.5px] text-muted-foreground"
                            title={run.trace_id ?? t('history.trace_unavailable')}
                          >
                            {run.trace_id ? shortId(run.trace_id) : t('history.trace_unavailable')}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => navigate(ROUTES.run(run.run_id))}
                          className={buttonClass}
                        >
                          {t('common.open')}
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > 0 && (
        <nav className="flex flex-wrap items-center justify-end gap-3" aria-label={t('nav.history')}>
          <span className="num text-[12px] text-muted-foreground" aria-live="polite">
            {t('history.range', { from, to, total })}
          </span>
          <button
            type="button"
            className={buttonClass}
            disabled={offset === 0 || runs.isFetching}
            onClick={() => setOffset(Math.max(0, offset - limit))}
          >
            {t('history.prev_page')}
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={offset + limit >= total || runs.isFetching}
            onClick={() => setOffset(offset + limit)}
          >
            {t('history.next_page')}
          </button>
        </nav>
      )}
    </div>
  )
}