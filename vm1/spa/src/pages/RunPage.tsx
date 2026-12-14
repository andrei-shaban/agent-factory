// vm1/spa/src/pages/RunPage.tsx
/**
 * Контекст: страница прогона (interfaces.md v0.3 §4, §7, §8, §18).
 *
 * Роль: живое рабочее место оператора — лента канонических событий, шаги
 * графа, контекст и аудит, точки человеческого контроля и их возобновление.
 *
 * Ключевые ограничения:
 *  - лента принадлежит потоку (lib/ag-ui/stream), реестр — REST-деталям;
 *    два источника не смешиваются: статус берётся из реестра, вывод — из ленты;
 *  - ключ идемпотентности создаётся один раз на форму и переживает ретраи и
 *    двойной клик; повторный отказ сервера показывает исходное решение (§8);
 *  - гейт обязателен для утверждения; после отправки форма блокируется;
 *  - отмена — деструктивное действие с подтверждением и честным текстом:
 *    уже применённые эффекты не откатываются;
 *  - автопрокрутка и размышления уважают настройки оператора, движение —
 *    настройку уменьшения движения (§12);
 *  - строки только через i18n; числа, деньги и даты — через Intl (§14).
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'

import {
  ApiError,
  artifactUrl,
  cancelRun,
  getRun,
  newIdempotencyKey,
  resumeThread,
  type RunStatus,
} from '@/lib/api'
import { queryClient, queryKeys } from '@/lib/queryClient'
import { EMPTY_VALUE, runDurationSeconds, useFormatters } from '@/lib/format'
import { useRunStream } from '@/lib/ag-ui/stream'
import type { FeedItem } from '@/lib/ag-ui/events'
import { cn } from '@/lib/utils'
import { ROUTES } from '@/router'
import { useSettings } from '@/store/settings'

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

const ACTIVE: RunStatus[] = ['QUEUED', 'RUNNING', 'WAITING_HUMAN']

const controlClass = cn(
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 py-2',
  'text-[12.5px] font-bold transition-colors disabled:opacity-50 md:min-h-9',
)
const secondaryClass = cn(controlClass, 'border-border bg-card hover:bg-accent')
const primaryClass = cn(
  controlClass,
  'border-primary bg-primary text-primary-foreground hover:brightness-110',
)
const dangerClass = cn(controlClass, 'border-destructive text-destructive hover:bg-accent')
const cardClass = 'grid content-start gap-3 rounded-lg border border-border bg-card p-4'

function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value.filter((v) => v && typeof v === 'object') as Record<string, unknown>[]) : []
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : EMPTY_VALUE
}

function money(value: unknown, fmt: ReturnType<typeof useFormatters>): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? fmt.currency(parsed) : EMPTY_VALUE
}

function ContextRow({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-dashed border-border py-1.5 last:border-b-0">
      <span className="shrink-0 text-[11px] font-semibold text-muted-foreground">{label}</span>
      <span className="num truncate text-left text-[11.5px]" title={title ?? value}>
        {value}
      </span>
    </div>
  )
}

function ToolCard({ item }: { item: Extract<FeedItem, { kind: 'tool' }> }) {
  const { t } = useTranslation()
  const tone = item.status === 'error' ? 'failed' : item.status === 'done' ? 'done' : 'running'
  return (
    <div className="tool-card">
      <div className="tool-head">
        <span className="truncate">{item.name}</span>
        <span className="badge" data-state={tone}>
          {item.status === 'running' && <span className="spinner" aria-hidden="true" />}
          {t(`states.${item.status === 'done' ? 'done' : item.status === 'error' ? 'failed' : 'running'}`)}
        </span>
      </div>
      {item.rawArgs && (
        <div className="tool-body">
          <b>{t('run.tool_args')}</b>
          {'\n'}
          {item.rawArgs}
        </div>
      )}
      {item.result && (
        <div className="tool-body border-t border-border">
          <b>{t('run.tool_result')}</b>
          {'\n'}
          {item.result}
        </div>
      )}
    </div>
  )
}

function HitlCard({
  item,
  runId,
  threadId,
}: {
  item: Extract<FeedItem, { kind: 'hitl' }>
  runId: string
  threadId: string
}) {
  const { t } = useTranslation()
  const fmt = useFormatters()
  const [gate, setGate] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [conflicted, setConflicted] = useState(false)
  const keyRef = useRef<string>(newIdempotencyKey())

  const args = item.args ?? {}
  const formType = typeof args.form_type === 'string' ? args.form_type : ''
  const interruptId = typeof args.interrupt_id === 'string' ? args.interrupt_id : ''
  const isApproveForm = formType === 'a2ui/approve'
  const isDiffForm = formType === 'a2ui/diff'
  const resolved = item.status !== 'pending' || conflicted
  const rows = asRows(args.diff)
  const summary = (args.summary ?? {}) as Record<string, unknown>

  const resume = useMutation({
    mutationFn: (approved: boolean) =>
      resumeThread(threadId, {
        interrupt_id: interruptId,
        idempotency_key: keyRef.current,
        value: isApproveForm ? { signed: approved } : { approved },
      }),
    onSuccess: () => {
      setFailure(null)
      void queryClient.invalidateQueries({ queryKey: queryKeys.run(runId) })
      void queryClient.invalidateQueries({ queryKey: ['runs'] })
    },
    onError: (error: unknown) => {
      if (error instanceof ApiError && error.conflict) {
        setConflicted(true)
        setFailure(t('hitl.already_decided'))
        void queryClient.invalidateQueries({ queryKey: queryKeys.run(runId) })
        return
      }
      setFailure(error instanceof Error ? error.message : String(error))
    },
  })

  const badgeState =
    item.status === 'approved' ? 'approved' : item.status === 'rejected' ? 'rejected' : item.status === 'locked' || conflicted ? 'waiting-hitl' : 'waiting-hitl'
  const statusKey =
    item.status === 'approved' ? 'states.approved' : item.status === 'rejected' ? 'states.rejected' : item.status === 'locked' || conflicted ? 'states.locked' : 'states.pending'

  return (
    <section className="hitl" data-state={item.status === 'pending' && !conflicted ? undefined : item.status}>
      <header className="flex flex-wrap items-center gap-2">
        <b className="flex-1 text-[13px]">{t('hitl.title')}</b>
        <span className="badge" data-state={badgeState}>{t(statusKey)}</span>
        <span className="num text-[10.5px] text-muted-foreground">{formType || EMPTY_VALUE}</span>
      </header>

      {!isDiffForm && !isApproveForm && (
        <p className="banner" data-tone="warning">{t('hitl.unknown_form')}</p>
      )}

      {isDiffForm && (
        rows.length === 0 ? (
          <p className="banner" data-tone="success">{t('hitl.no_diff')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="diff-table">
              <thead>
                <tr>
                  <th scope="col">{t('hitl.field')}</th>
                  <th scope="col">{t('hitl.expected')}</th>
                  <th scope="col">{t('hitl.actual')}</th>
                  <th scope="col">{t('hitl.difference')}</th>
                  <th scope="col">{t('hitl.reason')}</th>
                  <th scope="col">{t('hitl.confidence')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const position = (row.position ?? {}) as Record<string, unknown>
                  return (
                    <tr key={index}>
                      <td>{text(position.name)}</td>
                      <td className="num diff-add">{money(row.expected_price, fmt)}</td>
                      <td className="num diff-del">{money(row.actual_price, fmt)}</td>
                      <td className="num">{money(row.difference, fmt)}</td>
                      <td>{text(row.reason)}</td>
                      <td className="num">
                        {Number.isFinite(Number(row.confidence)) ? fmt.percent(Number(row.confidence)) : EMPTY_VALUE}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      {isApproveForm && (
        <div className="grid gap-1.5">
          <b className="text-[12px]">{t('hitl.summary')}</b>
          <ContextRow label={t('hitl.extracted')} value={fmt.number(Number(summary.total_positions))} />
          <ContextRow label={t('hitl.no_diff')} value={fmt.number(Number(summary.matched))} />
          <ContextRow label={t('history.col_scenario')} value={text(summary.contract_id)} />
          {typeof args.output_artifact === 'string' && (
            <ContextRow label={t('run.artifacts')} value={args.output_artifact} />
          )}
        </div>
      )}

      <label className={cn('gate', resolved && 'pointer-events-none opacity-60')}>
        <input
          type="checkbox"
          checked={gate}
          disabled={resolved || resume.isPending}
          onChange={(event) => setGate(event.target.checked)}
        />
        <span>{t('hitl.gate')}</span>
      </label>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={primaryClass}
          disabled={resolved || !gate || !interruptId || resume.isPending}
          onClick={() => resume.mutate(true)}
        >
          {resume.isPending && <span className="spinner" aria-hidden="true" />}
          {resume.isPending ? t('hitl.submitting') : t('hitl.approve')}
        </button>
        <button
          type="button"
          className={dangerClass}
          disabled={resolved || !interruptId || resume.isPending}
          onClick={() => resume.mutate(false)}
        >
          {t('hitl.reject')}
        </button>
      </div>

      {failure && (
        <p className="banner" data-tone={conflicted ? 'info' : 'danger'} role="alert">
          <b>{conflicted ? t('hitl.already_decided') : t('hitl.submit_failed')}</b>
          <span className="num text-left">{failure}</span>
        </p>
      )}

      {(item.status === 'locked' || conflicted) && (
        <p className="banner" data-tone="info">{t('hitl.locked_notice')}</p>
      )}

      <div className="audit">
        hitl · interrupt_id={interruptId || EMPTY_VALUE} · idempotency_key={keyRef.current.slice(0, 8)}…
      </div>
    </section>
  )
}

export default function RunPage() {
  const { t } = useTranslation()
  const { runId = '' } = useParams()
  const fmt = useFormatters()

  const reasoning = useSettings((s) => s.reasoning)
  const autoscroll = useSettings((s) => s.autoscroll)
  const reduceMotion = useSettings((s) => s.reduceMotion)

  const [confirmCancel, setConfirmCancel] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const feedRef = useRef<HTMLDivElement | null>(null)

  const detail = useQuery({
    queryKey: queryKeys.run(runId),
    queryFn: () => getRun(runId),
    enabled: Boolean(runId),
  })

  const { feed, connection, error: streamError, reconnect } = useRunStream(runId || null)

  const status = detail.data?.status
  const isActive = status ? ACTIVE.includes(status) : false

  useEffect(() => {
    if (!isActive) return
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [isActive])

  useEffect(() => {
    if (!autoscroll || !feedRef.current) return
    feedRef.current.scrollTo({
      top: feedRef.current.scrollHeight,
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
  }, [feed.items.length, autoscroll, reduceMotion])

  const cancel = useMutation({
    mutationFn: () => cancelRun(runId),
    onSuccess: () => {
      setConfirmCancel(false)
      void queryClient.invalidateQueries({ queryKey: queryKeys.run(runId) })
      void queryClient.invalidateQueries({ queryKey: ['runs'] })
    },
  })

  const traceUrl = useMemo(() => {
    const template = import.meta.env.VITE_LANGFUSE_TRACE_URL_TEMPLATE as string | undefined
    const traceId = detail.data?.trace_id
    return template && traceId ? template.replace('{traceId}', encodeURIComponent(traceId)) : null
  }, [detail.data?.trace_id])

  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404
    return (
      <div className="error-boundary" role="alert">
        <div className="error-boundary-title">
          {notFound ? t('run.not_found') : t('run.load_failed')}
        </div>
        <div className="error-boundary-message">
          {notFound ? t('run.not_found_hint') : (detail.error as Error).message}
        </div>
        <div className="dialog-actions">
          <button type="button" className={primaryClass} onClick={() => void detail.refetch()}>
            {t('common.retry')}
          </button>
          <Link className={secondaryClass} to={ROUTES.history}>
            {t('nav.history')}
          </Link>
        </div>
      </div>
    )
  }

  if (detail.isPending) {
    return (
      <div className="grid gap-3" aria-busy="true">
        <span className="skeleton w-1/3" />
        <span className="skeleton w-full" />
        <span className="skeleton w-4/5" />
        <span className="skeleton w-2/3" />
      </div>
    )
  }

  const run = detail.data
  const seconds = runDurationSeconds(run.started_at, run.finished_at, now)

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-64 flex-1">
          <h1 className="text-[21px] font-extrabold">{t('nav.run')}</h1>
          <p className="mt-1 max-w-2xl text-[12.5px] text-muted-foreground">{t('run.subtitle')}</p>
        </div>
        {status && (
          <span className="badge" data-state={STATUS_BADGE[status]}>
            {t(STATUS_LABEL[status])}
          </span>
        )}
        {isActive && (
          <button type="button" className={dangerClass} onClick={() => setConfirmCancel(true)}>
            {t('run.cancel_run')}
          </button>
        )}
        <Link className={secondaryClass} to={ROUTES.history}>
          {t('common.back')}
        </Link>
      </header>

      {connection === 'reconnecting' && (
        <p className="banner" data-tone="warning" role="status">
          <span className="spinner" aria-hidden="true" />
          <span className="flex-1">{t('run.stream_lost')}</span>
          <button type="button" className={secondaryClass} onClick={reconnect}>
            {t('common.retry')}
          </button>
        </p>
      )}

      {streamError && (
        <p className="banner" data-tone="danger" role="alert">
          <span className="num text-left">{streamError}</span>
        </p>
      )}

      {cancel.isError && (
        <p className="banner" data-tone="danger" role="alert">
          <span className="num text-left">{(cancel.error as Error).message}</span>
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className={cn(cardClass, 'p-0')}>
          <h2 className="border-b border-border px-4 py-3 text-[13px] font-extrabold">
            {t('run.feed')}
          </h2>

          <div ref={feedRef} className="grid max-h-[60vh] content-start gap-3 overflow-y-auto p-4">
            {feed.items.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon" aria-hidden="true">◍</div>
                <div className="empty-state-title">{t('run.no_events')}</div>
                <div className="empty-state-description">{t('run.no_events_hint')}</div>
              </div>
            ) : (
              feed.items.map((item) => {
                if (item.kind === 'message') {
                  return (
                    <div key={item.id} className={cn('msg', item.role === 'user' ? 'user' : 'agent')}>
                      <div className="msg-bubble">
                        {item.text}
                        {item.streaming && <span className="stream-caret" aria-hidden="true" />}
                      </div>
                    </div>
                  )
                }
                if (item.kind === 'reasoning') {
                  return reasoning ? (
                    <div key={item.id} className="thought">
                      <b>{t('run.reasoning')}</b>
                      {'\n'}
                      {item.text}
                    </div>
                  ) : null
                }
                if (item.kind === 'tool') {
                  return <ToolCard key={item.id} item={item} />
                }
                if (item.kind === 'hitl') {
                  return (
                    <HitlCard key={item.id} item={item} runId={runId} threadId={run.thread_id} />
                  )
                }
                return (
                  <p key={item.id} className="banner" data-tone="danger" role="alert">
                    <b>{item.code ?? t('states.error')}</b>
                    <span className="num text-left">{item.message}</span>
                  </p>
                )
              })
            )}
          </div>

          <div className="composer">
            <span aria-hidden="true" className="text-muted-foreground">✎</span>
            <input
              type="text"
              className="min-h-11 rounded-md border border-border bg-card px-3 text-[13px] md:min-h-9"
              placeholder={t('run.composer_placeholder')}
              disabled
              aria-describedby="composer-hint"
            />
            <button type="button" className={primaryClass} disabled>
              {t('common.send')}
            </button>
          </div>
          <p id="composer-hint" className="px-4 pb-3 text-[11px] text-muted-foreground">
            {t('run.composer_locked')}
          </p>
        </section>

        <aside className="grid content-start gap-4">
          <section className={cardClass}>
            <h2 className="text-[13px] font-extrabold">{t('run.context')}</h2>
            <ContextRow label={t('history.col_run')} value={run.run_id} />
            <ContextRow label={t('history.filter_thread')} value={run.thread_id} />
            <ContextRow
              label={t('history.col_scenario')}
              value={run.scenario.id ? `${run.scenario.id}@${run.scenario.version ?? ''}` : EMPTY_VALUE}
            />
            <ContextRow label={t('catalog.digest')} value={run.scenario.digest ?? EMPTY_VALUE} />
            <ContextRow label={t('history.col_operator')} value={run.user} />
            <ContextRow label={t('history.col_created')} value={fmt.dateTime(run.created_at)} />
            <ContextRow label={t('run.finished')} value={fmt.dateTime(run.finished_at)} />
            <ContextRow label={t('history.col_duration')} value={fmt.duration(seconds)} />
            {traceUrl ? (
              <a href={traceUrl} target="_blank" rel="noreferrer" className="trace-link">
                {t('common.trace')}
              </a>
            ) : (
              <span className="num text-left text-[10.5px] text-muted-foreground">
                {run.trace_id ?? t('history.trace_unavailable')}
              </span>
            )}
          </section>

          <section className={cardClass}>
            <h2 className="text-[13px] font-extrabold">{t('run.steps')}</h2>
            {feed.steps.length === 0 ? (
              <span className="text-[12px] text-muted-foreground">{t('states.empty')}</span>
            ) : (
              <div className="steps">
                {feed.steps.map((step) => (
                  <div key={step.name} className="step" data-state={step.state}>
                    <span className="dot" aria-hidden="true" />
                    <span className="num text-left">{step.name}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {t(step.state === 'done' ? 'states.done' : 'states.running')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className={cardClass}>
            <h2 className="text-[13px] font-extrabold">{t('run.artifacts')}</h2>
            {run.artifacts.length === 0 ? (
              <span className="text-[12px] text-muted-foreground">{t('run.artifacts_empty')}</span>
            ) : (
              run.artifacts.map((artifact) => (
                <div key={artifact.artifact_id} className="flex items-center gap-2">
                  <span className="num flex-1 truncate text-left text-[11.5px]" title={artifact.name}>
                    {artifact.name}
                  </span>
                  <span className="num text-[10.5px] text-muted-foreground">
                    {fmt.bytes(artifact.size)}
                  </span>
                  <a className={secondaryClass} href={artifactUrl(runId, artifact.artifact_id)}>
                    {t('run.artifact_download')}
                  </a>
                </div>
              ))
            )}
          </section>

          <section className={cardClass}>
            <h2 className="text-[13px] font-extrabold">{t('run.decisions')}</h2>
            {run.hitl_decisions.length === 0 ? (
              <span className="text-[12px] text-muted-foreground">{t('run.decisions_empty')}</span>
            ) : (
              run.hitl_decisions.map((decision) => (
                <div key={decision.interrupt_id} className="grid gap-1 border-b border-dashed border-border pb-2 last:border-b-0">
                  <span className="text-[11.5px]">
                    <b>{t('run.decided_by')}</b> {decision.user}
                  </span>
                  <span className="num text-left text-[10.5px] text-muted-foreground">
                    {fmt.dateTime(decision.decided_at)}
                  </span>
                  <span className="num text-left text-[10.5px] text-muted-foreground">
                    {JSON.stringify(decision.decision)}
                  </span>
                </div>
              ))
            )}
          </section>
        </aside>
      </div>

      {confirmCancel && (
        <div className="dialog-backdrop" role="presentation" onClick={() => setConfirmCancel(false)}>
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cancel-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="cancel-title" className="dialog-title">{t('run.cancel_title')}</h2>
            <p className="dialog-description">{t('run.cancel_text')}</p>
            <div className="dialog-actions">
              <button type="button" className={secondaryClass} onClick={() => setConfirmCancel(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={dangerClass}
                disabled={cancel.isPending}
                onClick={() => cancel.mutate()}
              >
                {cancel.isPending && <span className="spinner" aria-hidden="true" />}
                {t('common.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}