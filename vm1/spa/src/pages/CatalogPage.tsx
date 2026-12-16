// vm1/spa/src/pages/CatalogPage.tsx
/**
 * Контекст: каталог сценариев (interfaces.md v0.3 §4, §18 «Статика каталога»).
 *
 * Роль: входная точка оператора — выбор сценария и запуск рана. Данные приходят
 * из статического индекса scenarios.json, собранного из манифестов при
 * развёртывании; профиль и группы — из GET /api/me.
 *
 * Ключевые ограничения:
 *  - фильтр по группам — только отображение; принуждение доступа выполняет
 *    воркер при запуске (§18), поэтому скрытая карточка не является защитой;
 *  - запуск собирает параметры сценария: ключ документа, вид документа и
 *    договор обязательны по схеме состояния; пустое состояние не отправляется;
 *  - выбор сценария и версии уходит в forwardedProps,principal берётся
 *    периметром из заголовков, клиентом не задаётся;
 *  - поток запуска не читается здесь: тело ответа отменяется сразу после
 *    заголовков, ран продолжает исполняться на воркере, а ленту владеет
 *    страница рана через GET /api/runs/{id}/events — второго источника
 *    состояния ленты не создаётся (§7);
 *  - индекс — статический артефакт: не перегружается по фокусу и реконнекту;
 *  - строки только через i18n (§14), контролы — утилитами Tailwind по ролям
 *    globals.css, стандартные придут из shadcn/ui (§6).
 */

import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'

import { getMe, getScenarios, type ScenarioIndexEntry } from '@/lib/api'
import { queryClient, queryKeys, scenariosQueryOptions } from '@/lib/queryClient'
import { cn } from '@/lib/utils'
import { ROUTES } from '@/router'

type LifecycleFilter = 'all' | 'active' | 'deprecated'
type SortMode = 'id' | 'version'

interface LaunchParams {
  document_key: string
  document_type: string
  contract_id: string
}

const EMPTY_PARAMS: LaunchParams = { document_key: '', document_type: '', contract_id: '' }

const controlClass = cn(
  'min-h-11 rounded-md border border-border bg-card px-3 py-2 text-[13px]',
  'text-foreground transition-colors hover:bg-accent focus-visible:bg-card md:min-h-9',
)

const primaryClass = cn(
  controlClass,
  'inline-flex items-center justify-center gap-2 border-primary bg-primary',
  'font-bold text-primary-foreground hover:brightness-110 disabled:opacity-50',
)

const secondaryClass = cn(controlClass, 'font-bold disabled:opacity-50')

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Создаёт ран и возвращает его идентификатор. Тело SSE отменяется сразу:
 * постановка задачи на воркере происходит до отдачи потока, отмена чтения
 * не отменяет ран (для отмены есть отдельный эндпоинт).
 */
async function launchScenario(input: {
  scenario: ScenarioIndexEntry
  params: LaunchParams
}): Promise<string> {
  const runId = crypto.randomUUID()
  const threadId = crypto.randomUUID()

  const response = await fetch('/api/agent', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'Accept-Language': document.documentElement.lang || 'ru',
    },
    body: JSON.stringify({
      threadId,
      runId,
      messages: [],
      state: {
        document_key: input.params.document_key.trim(),
        document_type: input.params.document_type.trim(),
        contract_id: input.params.contract_id.trim(),
      },
      tools: [],
      context: {},
      forwardedProps: {
        scenarioId: input.scenario.id,
        scenarioVersion: input.scenario.version,
      },
    }),
  })

  if (response.status === 401) {
    const rd = encodeURIComponent(window.location.pathname + window.location.search)
    window.location.assign(`/oauth2/start?rd=${rd}`)
    throw new Error('unauthorized')
  }

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload: unknown = await response.json()
      if (payload && typeof payload === 'object' && 'detail' in payload) {
        const value = (payload as { detail: unknown }).detail
        if (typeof value === 'string') detail = value
      }
    } catch {
      /* тело не JSON — остаётся код статуса */
    }
    throw new Error(detail)
  }

  void response.body?.cancel().catch(() => undefined)
  return runId
}

function Tag({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-[10.5px] font-semibold text-muted-foreground">
      <span className="text-foreground/70">{label}</span>
      <span className="num text-left">{value}</span>
    </span>
  )
}

function LaunchField({
  id,
  label,
  placeholder,
  value,
  invalid,
  requiredHint,
  onChange,
}: {
  id: string
  label: string
  placeholder: string
  value: string
  invalid: boolean
  requiredHint: string
  onChange: (value: string) => void
}) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-[12px] font-semibold">
        {label}
      </label>
      <input
        id={id}
        type="text"
        className={cn(controlClass, 'w-full', invalid && 'border-destructive')}
        value={value}
        placeholder={placeholder}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid && (
        <span id={`${id}-error`} className="text-[11px] font-semibold text-destructive">
          {requiredHint}
        </span>
      )}
    </div>
  )
}

export default function CatalogPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()

  const [query, setQuery] = useState('')
  const [lifecycle, setLifecycle] = useState<LifecycleFilter>('all')
  const [sort, setSort] = useState<SortMode>('id')

  const [launchTarget, setLaunchTarget] = useState<ScenarioIndexEntry | null>(null)
  const [params, setParams] = useState<LaunchParams>(EMPTY_PARAMS)
  const [touched, setTouched] = useState(false)

  const scenarios = useQuery({ ...scenariosQueryOptions, queryFn: getScenarios })
  const profile = useQuery({ queryKey: queryKeys.me, queryFn: getMe })

  const launch = useMutation({
    mutationFn: launchScenario,
    onSuccess: (runId) => {
      setLaunchTarget(null)
      setParams(EMPTY_PARAMS)
      setTouched(false)
      void queryClient.invalidateQueries({ queryKey: ['runs'] })
      navigate(ROUTES.run(runId))
    },
  })

  const all = scenarios.data?.scenarios ?? []
  const groups = profile.data?.groups ?? []

  const visible = useMemo(
    () => all.filter((s) => groups.includes(s.access_group)),
    [all, groups],
  )

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = visible.filter((s) => {
      if (lifecycle !== 'all' && s.lifecycle !== lifecycle) return false
      if (!needle) return true
      return `${s.id} ${s.description} ${s.when_to_use}`.toLowerCase().includes(needle)
    })
    return [...filtered].sort((a, b) =>
      sort === 'id' ? a.id.localeCompare(b.id) : compareVersions(a.version, b.version),
    )
  }, [visible, query, lifecycle, sort])

  const isLoading = scenarios.isPending || profile.isPending
  const failed = scenarios.isError || profile.isError

  const missing = {
    document_key: params.document_key.trim() === '',
    document_type: params.document_type.trim() === '',
    contract_id: params.contract_id.trim() === '',
  }
  const canSubmit = !missing.document_key && !missing.document_type && !missing.contract_id

  function openLaunch(scenario: ScenarioIndexEntry) {
    launch.reset()
    setLaunchTarget(scenario)
    setParams(EMPTY_PARAMS)
    setTouched(false)
  }

  function closeLaunch() {
    if (launch.isPending) return
    setLaunchTarget(null)
    setTouched(false)
  }

  function submitLaunch() {
    setTouched(true)
    if (!launchTarget || !canSubmit) return
    launch.mutate({ scenario: launchTarget, params })
  }

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-64 flex-1">
          <h1 className="text-[21px] font-extrabold">{t('nav.catalog')}</h1>
          <p className="mt-1 max-w-2xl text-[12.5px] text-muted-foreground">
            {t('catalog.subtitle')}
          </p>
        </div>
        <span className="badge" data-state="gold" aria-live="polite">
          {t('catalog.visible', { shown: visible.length, total: all.length })}
        </span>
      </header>

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid min-w-64 flex-1 gap-1.5">
          <label htmlFor="cat-search" className="text-[12px] font-semibold">
            {t('catalog.search')}
          </label>
          <input
            id="cat-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('catalog.search')}
            className={cn(controlClass, 'w-full')}
          />
        </div>

        <div className="grid gap-1.5">
          <label htmlFor="cat-lifecycle" className="text-[12px] font-semibold">
            {t('catalog.filter_lifecycle')}
          </label>
          <select
            id="cat-lifecycle"
            className={controlClass}
            value={lifecycle}
            onChange={(e) => setLifecycle(e.target.value as LifecycleFilter)}
          >
            <option value="all">{t('catalog.filter_all')}</option>
            <option value="active">{t('catalog.filter_active')}</option>
            <option value="deprecated">{t('catalog.filter_deprecated')}</option>
          </select>
        </div>

        <div className="grid gap-1.5">
          <label htmlFor="cat-sort" className="text-[12px] font-semibold">
            {t('catalog.sort')}
          </label>
          <select
            id="cat-sort"
            className={controlClass}
            value={sort}
            onChange={(e) => setSort(e.target.value as SortMode)}
          >
            <option value="id">{t('catalog.sort_id')}</option>
            <option value="version">{t('catalog.sort_version')}</option>
          </select>
        </div>
      </div>

      {failed ? (
        <div className="error-boundary" role="alert">
          <div className="error-boundary-title">{t('states.error')}</div>
          <div className="error-boundary-message">
            {((scenarios.error ?? profile.error) as Error | null)?.message}
          </div>
          <button
            type="button"
            onClick={() => {
              void scenarios.refetch()
              void profile.refetch()
            }}
            className={secondaryClass}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : isLoading ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="scenario-card grid gap-3 p-4">
              <span className="skeleton w-2/3" />
              <span className="skeleton w-full" />
              <span className="skeleton w-4/5" />
              <span className="skeleton w-1/2" />
            </div>
          ))}
        </div>
      ) : all.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon" aria-hidden="true">▤</div>
          <div className="empty-state-title">{t('catalog.empty_index')}</div>
          <div className="empty-state-description">{t('catalog.empty_index_hint')}</div>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon" aria-hidden="true">∅</div>
          <div className="empty-state-title">{t('auth.no_access')}</div>
          <div className="empty-state-description">{t('auth.no_access_hint')}</div>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon" aria-hidden="true">⌕</div>
          <div className="empty-state-title">{t('catalog.no_results')}</div>
          <div className="empty-state-description">{t('catalog.no_results_hint')}</div>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((s) => {
            const deprecated = s.lifecycle === 'deprecated'
            return (
              <article
                key={`${s.id}@${s.version}`}
                className={cn('scenario-card grid content-start gap-3 p-4', deprecated && 'opacity-75')}
              >
                <header className="flex flex-wrap items-center gap-2">
                  <h2 className="num flex-1 text-left text-[15px] font-extrabold">{s.id}</h2>
                  <span className="badge" data-state={deprecated ? 'deprecated' : 'done'}>
                    {deprecated ? t('states.deprecated') : t('catalog.lifecycle_active')}
                  </span>
                </header>

                <p className="text-[12.5px] leading-snug text-muted-foreground">{s.description}</p>

                <dl className="grid gap-1 text-[11.5px]">
                  <div className="flex gap-2">
                    <dt className="shrink-0 font-semibold">{t('catalog.when_to_use')}</dt>
                    <dd className="text-muted-foreground">{s.when_to_use}</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="shrink-0 font-semibold">{t('catalog.when_not_to_use')}</dt>
                    <dd className="text-muted-foreground">{s.when_not_to_use}</dd>
                  </div>
                </dl>

                <div className="flex flex-wrap gap-1.5">
                  <Tag label={t('catalog.version')} value={s.version} />
                  <Tag label={t('catalog.group')} value={s.access_group} />
                  <Tag label={t('catalog.trigger')} value={s.trigger_mode} />
                  {s.requires_model_profiles.length > 0 && (
                    <Tag label={t('catalog.models')} value={s.requires_model_profiles.join(' / ')} />
                  )}
                  {s.hitl_forms.length > 0 && (
                    <Tag label={t('catalog.forms')} value={s.hitl_forms.join(', ')} />
                  )}
                </div>

                <div className="num text-left text-[10.5px] text-muted-foreground" title={s.digest}>
                  {t('catalog.digest')}: {s.digest.slice(0, 26)}…
                </div>

                <footer className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                  {deprecated ? (
                    <>
                      <span className="badge" data-state="deprecated">
                        {t('catalog.deprecated_notice')}
                      </span>
                      {s.supersedes && (
                        <span className="num text-[10.5px] text-muted-foreground">
                          {t('catalog.supersedes')}: {s.supersedes}
                        </span>
                      )}
                    </>
                  ) : (
                    <button type="button" onClick={() => openLaunch(s)} className={primaryClass}>
                      {t('catalog.launch')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate(ROUTES.history)}
                    className={secondaryClass}
                  >
                    {t('catalog.history')}
                  </button>
                </footer>
              </article>
            )
          })}
        </div>
      )}

      {launchTarget && (
        <div className="dialog-backdrop" role="presentation" onClick={closeLaunch}>
          <form
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="launch-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              submitLaunch()
            }}
          >
            <h2 id="launch-title" className="dialog-title">{t('catalog.launch_title')}</h2>
            <p className="dialog-description">{t('catalog.launch_subtitle')}</p>

            <div className="num mb-4 text-left text-[12px] font-bold">
              {launchTarget.id}@{launchTarget.version}
            </div>

            <div className="grid gap-3">
              <LaunchField
                id="launch-document-key"
                label={t('catalog.launch_document_key')}
                placeholder={t('catalog.launch_document_key_placeholder')}
                value={params.document_key}
                invalid={touched && missing.document_key}
                requiredHint={t('catalog.launch_required')}
                onChange={(value) => setParams((p) => ({ ...p, document_key: value }))}
              />
              <LaunchField
                id="launch-document-type"
                label={t('catalog.launch_document_type')}
                placeholder={t('catalog.launch_document_type_placeholder')}
                value={params.document_type}
                invalid={touched && missing.document_type}
                requiredHint={t('catalog.launch_required')}
                onChange={(value) => setParams((p) => ({ ...p, document_type: value }))}
              />
              <LaunchField
                id="launch-contract-id"
                label={t('catalog.launch_contract_id')}
                placeholder={t('catalog.launch_contract_id_placeholder')}
                value={params.contract_id}
                invalid={touched && missing.contract_id}
                requiredHint={t('catalog.launch_required')}
                onChange={(value) => setParams((p) => ({ ...p, contract_id: value }))}
              />
            </div>

            {launch.isError && (
              <p className="banner mt-3" data-tone="danger" role="alert">
                <b>{t('catalog.launch_failed')}</b>
                <span className="num text-left">{(launch.error as Error).message}</span>
              </p>
            )}

            <div className="dialog-actions mt-4">
              <button
                type="button"
                className={secondaryClass}
                disabled={launch.isPending}
                onClick={closeLaunch}
              >
                {t('common.cancel')}
              </button>
              <button type="submit" className={primaryClass} disabled={launch.isPending}>
                {launch.isPending && <span className="spinner" aria-hidden="true" />}
                {launch.isPending ? t('catalog.launching') : t('catalog.launch_submit')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}