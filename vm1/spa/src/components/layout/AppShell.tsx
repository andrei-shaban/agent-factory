// vm1/spa/src/components/layout/AppShell.tsx
/**
 * Контекст: корневая оболочка операционной панели (router.tsx, элемент корня).
 *
 * Роль: постоянная шапка, навигация по зонам v1 (§4 interfaces.md), профиль
 * оператора и Outlet для страниц. Отложенные зоны (сводка, палитра, сухой
 * прогон, панель трейса) в навигацию не попадают.
 *
 * Ключевые ограничения:
 *  - клиентское состояние (тема, плотность) — zustand; серверное (профиль,
 *    очередь решений) — @tanstack/react-query поверх lib/api (§10);
 *  - строки только через i18n, хардкод запрещён (§14);
 *  - контролы рисуются утилитами Tailwind по ролям globals.css; собственные
 *    классы контролов не дублируются (§6) — стандартные придут из shadcn/ui;
 *  - доступность: пропускная ссылка, aria-current, aria-pressed, видимый фокус,
 *    цели не меньше 44px на сенсорных ширинах (§12);
 *  - навигация остаётся досягаемой на узких ширинах: на мобильных она
 *    превращается в горизонтальную полосу, а не прячется в недоступное меню.
 */

import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { getMe, listRuns } from '@/lib/api'
import { queryKeys } from '@/lib/queryClient'
import { cn } from '@/lib/utils'
import { ROUTES } from '@/router'
import { useSettings } from '@/store/settings'

function initialsOf(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean)
  if (parts.length === 0) return '··'
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

const navLinkClass = ({ isActive }: { isActive: boolean }): string =>
  cn(
    'flex min-h-11 items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2',
    'text-[13px] font-semibold transition-colors',
    isActive
      ? 'bg-accent-surface text-primary'
      : 'text-foreground hover:bg-accent hover:text-accent-foreground',
  )

export default function AppShell() {
  const { t } = useTranslation()
  const location = useLocation()

  const theme = useSettings((s) => s.theme)
  const density = useSettings((s) => s.density)
  const setSetting = useSettings((s) => s.set)

  const profile = useQuery({ queryKey: queryKeys.me, queryFn: getMe })

  const pending = useQuery({
    queryKey: queryKeys.runs({ status: 'WAITING_HUMAN', limit: 1 }),
    queryFn: () => listRuns({ status: 'WAITING_HUMAN', limit: 1 }),
  })

  const latest = useQuery({
    queryKey: queryKeys.runs({ limit: 1 }),
    queryFn: () => listRuns({ limit: 1 }),
  })

  const pendingCount = pending.data?.total ?? 0
  const runTarget =
    pending.data?.items[0]?.run_id ?? latest.data?.items[0]?.run_id ?? null
  const runSectionActive = location.pathname.startsWith('/runs/')

  const groups = profile.data?.groups ?? []

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <a
        href="#main"
        className={cn(
          'absolute left-0 top-0 z-[var(--z-toast)] -translate-y-full rounded-br-md',
          'bg-primary px-4 py-2 text-[13px] font-semibold text-primary-foreground',
          'transition-transform focus:translate-y-0',
        )}
      >
        {t('app.skip_to_content')}
      </a>

      <header
        className={cn(
          'z-[var(--z-sticky)] flex shrink-0 items-center gap-3 border-b border-border',
          'bg-card/85 px-4 py-2.5 backdrop-blur',
        )}
      >
        <Link to={ROUTES.catalog} className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="grid size-8 place-items-center rounded-[9px] bg-linear-to-br from-primary to-[var(--color-gold-soft)] text-[15px] text-primary-foreground"
          >
            ⚙
          </span>
          <span className="leading-tight">
            <span className="block text-[14px] font-extrabold">{t('app.title')}</span>
            <span className="block text-[11px] font-semibold text-muted-foreground">
              {t('app.subtitle')}
            </span>
          </span>
        </Link>

        <div className="flex-1" />

        <button
          type="button"
          onClick={() => setSetting('theme', theme === 'dark' ? 'light' : 'dark')}
          aria-pressed={theme === 'dark'}
          title={t('settings.theme')}
          aria-label={t('settings.theme')}
          className="grid size-11 place-items-center rounded-md border border-border bg-card text-[15px] transition-colors hover:bg-accent md:size-9"
        >
          <span aria-hidden="true">{theme === 'dark' ? '☾' : '☀'}</span>
        </button>

        <button
          type="button"
          onClick={() => setSetting('density', density === 'compact' ? 'comfort' : 'compact')}
          aria-pressed={density === 'compact'}
          title={t('settings.density')}
          aria-label={t('settings.density')}
          className={cn(
            'grid size-11 place-items-center rounded-md border text-[15px] transition-colors md:size-9',
            density === 'compact'
              ? 'border-primary bg-accent-surface text-primary'
              : 'border-border bg-card hover:bg-accent',
          )}
        >
          <span aria-hidden="true">▦</span>
        </button>

        {profile.data ? (
          <span className="flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-[12px]">
            <span
              aria-hidden="true"
              className="grid size-6 place-items-center rounded-full bg-linear-to-br from-info to-primary text-[10px] font-bold text-primary-foreground"
            >
              {initialsOf(profile.data.user)}
            </span>
            <span className="hidden sm:inline">
              <b className="font-bold">{profile.data.user}</b>
              {groups.length > 0 && (
                <span className="text-muted-foreground">
                  {' · '}
                  {groups[0]}
                  {groups.length > 1 && ` +${groups.length - 1}`}
                </span>
              )}
            </span>
          </span>
        ) : (
          <span className="skeleton w-28" aria-hidden="true" />
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav
          aria-label={t('nav.workspace')}
          className={cn(
            'flex shrink-0 gap-1 overflow-x-auto border-b border-border p-2',
            'md:w-60 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r md:p-3',
          )}
        >
          <span className="hidden px-2 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground md:block">
            {t('nav.workspace')}
          </span>

          <NavLink to={ROUTES.catalog} className={navLinkClass}>
            <span aria-hidden="true" className="w-4 text-center">▥</span>
            {t('nav.catalog')}
          </NavLink>

          {runTarget ? (
            <Link
              to={ROUTES.run(runTarget)}
              aria-current={runSectionActive ? 'page' : undefined}
              className={cn(
                'flex min-h-11 items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2',
                'text-[13px] font-semibold transition-colors',
                runSectionActive
                  ? 'bg-accent-surface text-primary'
                  : 'text-foreground hover:bg-accent hover:text-accent-foreground',
              )}
            >
              <span aria-hidden="true" className="w-4 text-center">▶</span>
              {t('nav.run')}
              {pendingCount > 0 && (
                <span className="badge ml-auto" data-state="waiting-hitl">
                  <span className="num">{pendingCount}</span>
                </span>
              )}
            </Link>
          ) : (
            <span
              aria-disabled="true"
              className="flex min-h-11 items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2 text-[13px] font-semibold text-muted-foreground opacity-60"
            >
              <span aria-hidden="true" className="w-4 text-center">▶</span>
              {t('nav.run')}
            </span>
          )}

          <NavLink to={ROUTES.history} className={navLinkClass}>
            <span aria-hidden="true" className="w-4 text-center">≡</span>
            {t('nav.history')}
          </NavLink>

          <span className="hidden px-2 pb-1 pt-4 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground md:block">
            {t('nav.service')}
          </span>

          <NavLink to={ROUTES.states} className={navLinkClass}>
            <span aria-hidden="true" className="w-4 text-center">◍</span>
            {t('nav.states')}
          </NavLink>

          <NavLink to={ROUTES.settings} className={navLinkClass}>
            <span aria-hidden="true" className="w-4 text-center">⚙</span>
            {t('nav.settings')}
          </NavLink>

          <p className="mt-4 hidden rounded-md border border-dashed border-border p-2.5 text-[11px] leading-snug text-muted-foreground md:block">
            {t('nav.access_note')}
          </p>
        </nav>

        <main
          id="main"
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto p-4 outline-none md:p-6"
        >
          <Outlet />
        </main>
      </div>

      <ScrollRestoration />
    </div>
  )
}