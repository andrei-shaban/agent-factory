// vm1/spa/scripts/capture-session.mjs
/**
 * Контекст: получение файла сессии периметра для сквозных тестов
 * (interfaces.md v0.3 §12, §15, §18).
 *
 * Роль: открывает видимый браузер, оператор входит через реальную страницу
 * входа, после возврата на панель состояние браузера сохраняется в файл.
 * Этот файл подключается настройкой storageState и переменной E2E_STORAGE_STATE.
 *
 * Ключевые ограничения:
 *  - учётные данные нигде не вводятся в код и не читаются из окружения: вход
 *    выполняет человек на настоящей странице входа, поэтому многофакторная
 *    проверка и корпоративные политики работают как обычно;
 *  - признаки готовности проверяются по факту возврата на периметр: свой origin
 *    и наличие корневого узла панели, которого на странице входа нет;
 *  - сохранение выполняется только после проверки, что профиль действительно
 *    доступен: иначе файл содержал бы бесполезное состояние;
 *  - ignoreHTTPSErrors — только для самоподписанного корпоративного CA стенда;
 *  - файл содержит живые cookie сессии: он не должен попадать в репозиторий.
 *
 * Запуск: node scripts/capture-session.mjs [путь-файла]
 * Ожидание входа без таймаута: темп задаёт человек, прерывание — Ctrl+C.
 */

import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { chromium } from '@playwright/test'

const TARGET = process.env.E2E_BASE_URL ?? 'https://factory.corp.example.com'
const OUTPUT = resolve(process.argv[2] ?? process.env.E2E_STORAGE_STATE ?? '.auth/session.json')
const EXPECTED_ORIGIN = new URL(TARGET).origin

console.log(`Периметр: ${TARGET}`)
console.log(`Файл сессии: ${OUTPUT}`)
console.log('Откроется браузер. Войдите в панели; окно закроется само после сохранения состояния.')

const browser = await chromium.launch({ headless: false })

try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    locale: 'ru-RU',
    timezoneId: 'Asia/Yekaterinburg',
  })
  const page = await context.newPage()

  await page.goto(TARGET, { waitUntil: 'domcontentloaded' })

  await page.waitForFunction(
    (expectedOrigin) =>
      window.location.origin === expectedOrigin && document.querySelector('#root') !== null,
    EXPECTED_ORIGIN,
    { timeout: 0 },
  )

  const profileStatus = await page.evaluate(async () => {
    const response = await fetch('/api/me', { credentials: 'include' })
    return response.status
  })

  if (profileStatus !== 200) {
    throw new Error(
      `Панель открылась, но профиль недоступен (HTTP ${profileStatus}). Сессия не сохранена.`,
    )
  }

  await mkdir(dirname(OUTPUT), { recursive: true })
  await context.storageState({ path: OUTPUT })

  console.log('Сессия сохранена.')
  console.log('Дальше в PowerShell:')
  console.log(`  $env:E2E_STORAGE_STATE = "${OUTPUT}"`)
  console.log('  npx playwright test e2e/visual.spec.ts --update-snapshots')
  console.log('  npm run test:e2e')
  console.log('Файл содержит живые cookie — не добавляйте его в репозиторий.')
} finally {
  await browser.close()
}