// vm1/spa/e2e/visual.spec.ts
/**
 * Контекст: визуальная регрессия ключевых экранов (interfaces.md v0.3 §10, §15).
 *
 * Роль: контроль стилевого слоя скриншотами в обеих темах. Эталоны локальные,
 * в репозитории; облачные сервисы запрещены контуром изоляции.
 *
 * Ключевые ограничения:
 *  - детерминизм обеспечивается тремя мерами: фиксированное время страницы
 *    (иначе тикающие часы настроек и длительность активного рана меняют кадр),
 *    посев настроек до загрузки (тема, плотность, локаль, зона, движение) и
 *    ожидание готовности экрана вместо снимка скелетонов;
 *  - время фиксируется через setFixedTime, а не паузой часов: таймеры остаются
 *    живыми, планировщик React не останавливается, но Date неизменен;
 *  - настройки сеются через addInitScript, чтобы бутстрап index.html прочёл их
 *    до первой отрисовки — иначе тема мигнёт и кадр окажется несопоставимым;
 *  - готовность проверяется признаком конкретного экрана; заголовок первого
 *    уровня проверяется только там, где он предусмотрен разметкой — экран
 *    «не найдено» его не содержит, универсальная проверка давала ложное падение;
 *  - снимается видовая область, а не полная страница: оболочка живёт на высоту
 *    экрана с внутренними скроллами, полный снимок их не раскрывает;
 *  - эталоны платформо- и проекто-зависимы: первый прогон --update-snapshots
 *    создаёт их на той машине, где они будут проверяться.
 *
 * Условия снятия эталонов: сессия периметра задана, стенд «тихий» — нет ранов
 * в ожидании решения (счётчик в навигации иначе меняет кадр) и индекс
 * сценариев не менялся между прогонами.
 *
 * Не покрыто: история и страница рана — их содержимое изменчиво по данным
 * реестра и живого потока; для них нужен посевной эталонный ран, это отдельное
 * решение. Живая лента проверяется модульными тестами редьюсера.
 */

import { expect, test, type Page } from '@playwright/test'

const HAS_SESSION = Boolean(process.env.E2E_STORAGE_STATE)
const FROZEN_TIME = new Date('2026-01-15T12:00:00Z')

const THEMES = ['dark', 'light'] as const

interface Screen {
  name: string
  path: string
  ready: string
  heading: boolean
}

const SCREENS: Screen[] = [
  { name: 'catalog', path: '/catalog', ready: '.scenario-card, .empty-state', heading: true },
  { name: 'states', path: '/states', ready: '.steps', heading: true },
  { name: 'settings', path: '/settings', ready: '#set-theme', heading: true },
  { name: 'not-found', path: '/no-such-screen', ready: '.empty-state', heading: false },
]

async function seedSettings(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.addInitScript((selected) => {
    const entries: Record<string, unknown> = {
      theme: selected,
      density: 'comfort',
      reduceMotion: true,
      locale: 'ru',
      numberLocale: 'ru-RU',
      timeZone: 'Asia/Yekaterinburg',
      reasoning: true,
      autoscroll: true,
    }
    for (const [key, value] of Object.entries(entries)) {
      localStorage.setItem(`af.${key}`, JSON.stringify(value))
    }
  }, theme)
}

test.describe('визуальная регрессия ключевых экранов', () => {
  test.skip(!HAS_SESSION, 'нужен E2E_STORAGE_STATE: без сессии периметр не отдаёт статику')

  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: FROZEN_TIME })
    await page.clock.setFixedTime(FROZEN_TIME)
  })

  for (const theme of THEMES) {
    for (const screen of SCREENS) {
      test(`${screen.name} — ${theme}`, async ({ page }) => {
        await seedSettings(page, theme)
        await page.goto(screen.path)

        if (screen.heading) {
          await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
        }
        await expect(page.locator('header .skeleton')).toHaveCount(0)
        await expect(page.locator(screen.ready).first()).toBeVisible()

        await expect(page).toHaveScreenshot(`${screen.name}-${theme}.png`)
      })
    }
  }
})