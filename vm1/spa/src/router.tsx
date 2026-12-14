// vm1/spa/src/router.tsx
/**
 * Контекст: дерево маршрутов операционной панели (react-router 8, library mode).
 *
 * Роль: единственный источник адресов панели. Корневой маршрут монтирует
 * оболочку (шапка + навигация + Outlet), дочерние — экраны v1 из §4
 * interfaces.md. Отложенные зоны (сводка, палитра, сухой прогон, панель
 * трейса) маршрутов не получают.
 *
 * Ключевые ограничения:
 *  - только клиентский роутинг: SPA собирается в статику и раздаётся nginx,
 *    Node-рантайма в проде нет (SSOT §2, §19); deep-links на /runs/{id}
 *    поддержаны try_files $uri $uri/ /index.html в nginx.conf;
 *  - framework-экспорты роутера (ServerRouter, Scripts, RSC) не используются;
 *  - errorElement — локальный ограничитель: внешняя отправка ошибок запрещена
 *    контуром изоляции (§11);
 *  - контролы рисуются утилитами Tailwind по ролям globals.css: собственного
 *    класса .btn в стилевом слое нет и не появляется (§6);
 *  - строки — только через словарь i18n, хардкод запрещён (§14).
 */

import {
  createBrowserRouter,
  isRouteErrorResponse,
  Link,
  Navigate,
  useLocation,
  useRouteError,
} from 'react-router'
import { useTranslation } from 'react-i18next'

import AppShell from '@/components/layout/AppShell'
import { cn } from '@/lib/utils'
import CatalogPage from '@/pages/CatalogPage'
import HistoryPage from '@/pages/HistoryPage'
import RunPage from '@/pages/RunPage'
import SettingsPage from '@/pages/SettingsPage'
import StatesPage from '@/pages/StatesPage'

/** Адреса панели: единое место формирования ссылок и навигации. */
export const ROUTES = {
  catalog: '/catalog',
  history: '/history',
  states: '/states',
  settings: '/settings',
  run: (runId: string) => `/runs/${encodeURIComponent(runId)}`,
} as const

const controlClass = cn(
  'inline-flex min-h-11 items-center justify-center rounded-md border px-4 py-2',
  'text-[12.5px] font-bold transition-colors md:min-h-9',
)

const secondaryClass = cn(
  controlClass,
  'border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground',
)

const primaryClass = cn(
  controlClass,
  'border-primary bg-primary text-primary-foreground hover:brightness-110',
)

function describeError(error: unknown): string {
  if (isRouteErrorResponse(error)) {
    return `${error.status} ${error.statusText}`
  }
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

/** Локальный ограничитель ошибок маршрута: без внешней телеметрии (§11). */
function RouteErrorBoundary() {
  const { t } = useTranslation()
  const error = useRouteError()

  return (
    <main className="error-boundary" role="alert">
      <h1 className="error-boundary-title">{t('states.error')}</h1>
      <p className="error-boundary-message num">{describeError(error)}</p>
      <div className="dialog-actions">
        <button type="button" className={primaryClass} onClick={() => window.location.reload()}>
          {t('common.retry')}
        </button>
        <Link className={secondaryClass} to={ROUTES.catalog}>
          {t('common.back')}
        </Link>
      </div>
    </main>
  )
}

function NotFound() {
  const { t } = useTranslation()
  const location = useLocation()

  return (
    <div className="empty-state">
      <div className="empty-state-icon" aria-hidden="true">∅</div>
      <div className="empty-state-title">{t('states.empty')}</div>
      <div className="empty-state-description num">{location.pathname}</div>
      <Link className={secondaryClass} to={ROUTES.catalog}>
        {t('common.back')}
      </Link>
    </div>
  )
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    errorElement: <RouteErrorBoundary />,
    children: [
      { index: true, element: <Navigate to={ROUTES.catalog} replace /> },
      { path: 'catalog', element: <CatalogPage /> },
      { path: 'runs/:runId', element: <RunPage /> },
      { path: 'history', element: <HistoryPage /> },
      { path: 'states', element: <StatesPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: '*', element: <NotFound /> },
    ],
  },
])