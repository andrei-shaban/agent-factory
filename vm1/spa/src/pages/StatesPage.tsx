// vm1/spa/src/pages/StatesPage.tsx
/**
 * Контекст: экран словаря состояний (interfaces.md v0.3 §4, §5).
 *
 * Роль: живая витрина состояний рана, контроля решения и служебных состояний.
 * Оператор видит, как каждое состояние выглядит и что оно означает, не
 * дожидаясь соответствующего сбоя в проде. Симуляторы переключают состояния
 * локально и не обращаются к серверу.
 *
 * Ключевые ограничения:
 *  - состояния и подписи берутся из словаря i18n, хардкод строк запрещён (§14);
 *  - визуал состояний — только классы globals.css (.badge/.banner/.steps/.hitl/
 *    .gate/.audit/.skeleton/.spinner/.empty-state/.error-boundary), собственные
 *    классы контролов не дублируются (§6);
 *  - клиентское состояние симуляторов локальное (useState), в zustand не
 *    попадает: это витрина, а не рабочее состояние панели (§10);
 *  - доступность: aria-pressed на переключателях, role=alert для ошибок,
 *    видимый фокус, цели не меньше 44px на сенсорных ширинах (§12).
 */

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'

type RunState =
  | 'queued'
  | 'running'
  | 'waiting_hitl'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'offline_alive'

type HitlState = 'pending' | 'locked' | 'approved' | 'rejected'

const RUN_STATES: RunState[] = [
  'queued',
  'running',
  'waiting_hitl',
  'done',
  'failed',
  'cancelled',
  'offline_alive',
]

const HITL_STATES: HitlState[] = ['pending', 'locked', 'approved', 'rejected']

const NODE_NAMES = ['router', 'ocr', 'extract', 'totals', 'approve', 'post'] as const

const RUN_BADGE: Record<RunState, string> = {
  queued: 'queued',
  running: 'running',
  waiting_hitl: 'waiting-hitl',
  done: 'done',
  failed: 'failed',
  cancelled: 'queued',
  offline_alive: 'offline-alive',
}

const RUN_BANNER: Record<RunState, { tone: string; key: RunState } | null> = {
  queued: null,
  running: null,
  waiting_hitl: { tone: 'warning', key: 'waiting_hitl' },
  done: { tone: 'success', key: 'done' },
  failed: { tone: 'danger', key: 'failed' },
  cancelled: { tone: 'info', key: 'cancelled' },
  offline_alive: { tone: 'info', key: 'offline_alive' },
}

/** Состояния шагов графа выводятся из состояния рана, а не хранятся отдельно. */
function stepsFor(state: RunState): string[] {
  switch (state) {
    case 'queued':
      return NODE_NAMES.map(() => 'future')
    case 'running':
    case 'offline_alive':
      return ['done', 'done', 'active', 'future', 'future', 'future']
    case 'waiting_hitl':
      return ['done', 'done', 'done', 'done', 'waiting', 'future']
    case 'done':
      return NODE_NAMES.map(() => 'done')
    case 'failed':
      return ['done', 'done', 'active', 'future', 'future', 'future']
    case 'cancelled':
      return ['done', 'future', 'future', 'future', 'future', 'future']
  }
}

const chipClass = (active: boolean): string =>
  cn(
    'min-h-11 rounded-md border px-3 py-2 text-[12.5px] font-bold transition-colors md:min-h-9',
    active
      ? 'border-primary bg-accent-surface text-primary'
      : 'border-border bg-card text-foreground hover:bg-accent',
  )

const cardClass = 'grid content-start gap-3 rounded-lg border border-border bg-card p-4'

export default function StatesPage() {
  const { t } = useTranslation()
  const [runState, setRunState] = useState<RunState>('waiting_hitl')
  const [hitlState, setHitlState] = useState<HitlState>('pending')
  const [gateChecked, setGateChecked] = useState(false)

  const stepStates = stepsFor(runState)
  const banner = RUN_BANNER[runState]

  function resetSpecimens() {
    setRunState('queued')
    setHitlState('pending')
    setGateChecked(false)
  }

  return (
    <div className="grid gap-4">
      <h1 className="text-[21px] font-extrabold">{t('nav.states')}</h1>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className={cardClass}>
          <h2 className="text-[13px] font-extrabold">{t(`states.${runState}`)}</h2>

          <div className="flex flex-wrap gap-2">
            {RUN_STATES.map((state) => (
              <button
                key={state}
                type="button"
                aria-pressed={runState === state}
                onClick={() => setRunState(state)}
                className={chipClass(runState === state)}
              >
                {t(`states.${state}`)}
              </button>
            ))}
          </div>

          <div>
            <span className="badge" data-state={RUN_BADGE[runState]}>
              {t(`states.${runState}`)}
            </span>
          </div>

          {banner && (
            <p className="banner" data-tone={banner.tone}>
              {t(`states.${banner.key}`)}
            </p>
          )}

          <div className="steps">
            {NODE_NAMES.map((name, index) => (
              <div key={name} className="step" data-state={stepStates[index]}>
                <span className="dot" aria-hidden="true" />
                <span className="num text-left">{name}</span>
                <span className="text-[10px] text-muted-foreground">
                  {stepStates[index] === 'waiting' ? t('states.waiting_hitl') : ''}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="text-[13px] font-extrabold">{t(`states.${hitlState}`)}</h2>

          <div className="flex flex-wrap gap-2">
            {HITL_STATES.map((state) => (
              <button
                key={state}
                type="button"
                aria-pressed={hitlState === state}
                onClick={() => setHitlState(state)}
                className={chipClass(hitlState === state)}
              >
                {t(`states.${state}`)}
              </button>
            ))}
          </div>

          <div className="hitl" data-state={hitlState === 'pending' ? undefined : hitlState}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="badge" data-state={hitlState === 'pending' ? 'waiting-hitl' : hitlState}>
                {t(`states.${hitlState}`)}
              </span>
              <span className="num text-[11px] text-muted-foreground">a2ui/diff</span>
            </div>

            <label className={cn('gate', hitlState !== 'pending' && 'pointer-events-none opacity-60')}>
              <input
                type="checkbox"
                checked={gateChecked}
                disabled={hitlState !== 'pending'}
                onChange={(event) => setGateChecked(event.target.checked)}
              />
              <span>{t('common.confirm')}</span>
            </label>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={hitlState !== 'pending' || !gateChecked}
                onClick={() => setHitlState('locked')}
                className={cn(
                  'min-h-11 rounded-md border border-primary bg-primary px-4 text-[12.5px] font-bold',
                  'text-primary-foreground transition-opacity disabled:opacity-50 md:min-h-9',
                )}
              >
                {t('common.confirm')}
              </button>
              <button
                type="button"
                disabled={hitlState !== 'pending'}
                onClick={() => setHitlState('rejected')}
                className={cn(
                  'min-h-11 rounded-md border border-destructive px-4 text-[12.5px] font-bold',
                  'text-destructive transition-colors hover:bg-accent disabled:opacity-50 md:min-h-9',
                )}
              >
                {t('common.cancel')}
              </button>
            </div>

            <div className="audit">
              hitl_node=approve · idempotency_key=9f8c21ae… · {t(`states.${hitlState}`)}
            </div>
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="text-[13px] font-extrabold">{t('states.reconnecting')}</h2>
          <p className="banner" data-tone="warning">
            <span className="spinner" aria-hidden="true" />
            {t('states.reconnecting')}
          </p>
          <div>
            <span className="badge" data-state="offline-alive">
              {t('states.offline_alive')}
            </span>
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="text-[13px] font-extrabold">{t('states.loading')}</h2>
          <div className="grid gap-2">
            <span className="skeleton w-4/5" aria-hidden="true" />
            <span className="skeleton w-3/5" aria-hidden="true" />
            <span className="skeleton w-11/12" aria-hidden="true" />
          </div>
          <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <span className="spinner" aria-hidden="true" />
            {t('states.loading')}
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="sr-only">{t('auth.no_access')}</h2>
          <div className="empty-state">
            <div className="empty-state-icon" aria-hidden="true">∅</div>
            <div className="empty-state-title">{t('auth.no_access')}</div>
            <div className="empty-state-description">{t('auth.no_access_hint')}</div>
            <button
              type="button"
              onClick={resetSpecimens}
              className="min-h-11 rounded-md border border-border bg-card px-4 text-[12.5px] font-bold transition-colors hover:bg-accent md:min-h-9"
            >
              {t('common.retry')}
            </button>
          </div>
        </section>

        <section className={cardClass}>
          <h2 className="sr-only">{t('states.error')}</h2>
          <div className="error-boundary" role="alert">
            <div className="error-boundary-title">{t('states.error')}</div>
            <div className="error-boundary-message num">run_id=8f21 · thread_id=invoice-1048576</div>
            <button
              type="button"
              onClick={resetSpecimens}
              className="min-h-11 rounded-md border border-border bg-card px-4 text-[12.5px] font-bold transition-colors hover:bg-accent md:min-h-9"
            >
              {t('common.retry')}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}