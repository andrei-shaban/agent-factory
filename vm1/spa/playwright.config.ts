// vm1/spa/playwright.config.ts
/**
 * Контекст: сквозные тесты операционной панели (interfaces.md v0.3 §9, §12, §13, §15).
 *
 * Роль: прогон сценариев по браузерной матрице, аудит доступности (axe — в самих
 * спеках) и скриншоты ключевых экранов в обеих темах. Отчёты и эталоны — только
 * локальные, облачные сервисы запрещены контуром изоляции.
 *
 * Ключевые ограничения:
 *  - цель прогонов — развёрнутый периметр, а не vite dev-сервер: cookie OIDC
 *    привязана к домену периметра и через dev-прокси не живёт; стек должен быть
 *    поднят, SPA собрана в vm1/spa/dist. Адрес переопределяется E2E_BASE_URL;
 *  - сессия для авторизованных сценариев подключается файлом storageState через
 *    E2E_STORAGE_STATE; без него тесты идут без сессии — сценарии отказов и
 *    редиректа на вход проверяемы как есть, выдуманных учётных данных нет;
 *  - ignoreHTTPSErrors — только для самоподписанного корпоративного CA стенда;
 *  - Air-Gap: браузерные бинарники ставятся из внутреннего зеркала
 *    (PLAYWRIGHT_BROWSERS_PATH), msedge использует системный Edge;
 *  - скриншоты детерминированы: анимации остановлены, каретка скрыта,
 *    масштаб css, локаль и зона зафиксированы под дефолты панели; эталоны
 *    платформо-зависимы — CI генерирует свои первым прогоном --update-snapshots;
 *  - проекты повторяют матрицу §9: Chrome, Edge, Firefox, Safari desktop и
 *    Safari на устройствах; лишних платформ не добавлено.
 */

import { loadEnv } from 'vite'
import { defineConfig, devices } from '@playwright/test'

const env = loadEnv('test', process.cwd(), '')
const BASE_DOMAIN = env.BASE_DOMAIN
if (!BASE_DOMAIN) throw new Error('BASE_DOMAIN is missing; run python init_project.py')
const BASE_URL = `https://factory.${BASE_DOMAIN}`
const STORAGE_STATE = process.env.E2E_STORAGE_STATE

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  timeout: 30_000,
  reporter: [['list'], ['html', { open: 'never' }]],

  expect: {
    timeout: 5_000,
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      maxDiffPixelRatio: 0.01,
    },
  },

  use: {
    baseURL: BASE_URL,
    ignoreHTTPSErrors: true,
    storageState: STORAGE_STATE,
    locale: 'ru-RU',
    timezoneId: 'Asia/Yekaterinburg',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'msedge', use: { ...devices['Desktop Edge'], channel: 'msedge' } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'mobile-safari', use: { ...devices['iPhone 13'] } },
  ],
})