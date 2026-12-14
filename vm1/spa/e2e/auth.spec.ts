// vm1/spa/e2e/auth.spec.ts
/**
 * Контекст: сквозная проверка входа и доступности (interfaces.md v0.3 §12, §18).
 *
 * Роль: фиксирует разделение отказов — API отдаёт «сырой» 401 без перехвата
 * периметром, а статику и навигацию периметр уводит на вход; редирект из
 * приложения выполняет сама панель. Плюс аудит доступности каталога.
 *
 * Ключевые ограничения:
 *  - цель — развёрнутый периметр (playwright.config.ts), стек поднят, SPA собрана;
 *  - без сессии панель не отрисовывается: периметр уводит навигацию на вход,
 *    поэтому проверки интерфейса идут только при E2E_STORAGE_STATE и явно
 *    пропускаются с указанием причины, а не маскируются под успех;
 *  - проверки refusals выполняются всегда и не требуют учётных данных;
 *  - порядок обхода проверяется структурно по DOM, а не нажатием Tab:
 *    в WebKit переход Tab по ссылкам по умолчанию выключен, и проверка
 *    нажатием зависела бы от настройки движка, а не от свойства интерфейса;
 *  - аудит WCAG 2.2 AA: блокирующий порог — serious и critical; полный отчёт
 *    прикладывается к прогону для разбора, облачных сервисов нет (§11, §15).
 */

import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const HAS_SESSION = Boolean(process.env.E2E_STORAGE_STATE)

test.describe('отказ без сессии', () => {
  test.skip(HAS_SESSION, 'прогон идёт с сессией — сценарии отказа неприменимы')

  test('профиль отдаёт сырой 401, а не редирект периметра', async ({ request }) => {
    const response = await request.get('/api/me')

    expect(response.status()).toBe(401)
    expect(response.headers()['location']).toBeUndefined()
    expect(response.headers()['content-type']).toContain('application/json')
    expect(await response.json()).toHaveProperty('detail')
  })

  test('список прогонов отдаёт сырой 401 без подмены страницей входа', async ({ request }) => {
    const response = await request.get('/api/runs')

    expect(response.status()).toBe(401)
    expect(response.headers()['location']).toBeUndefined()
    expect(response.headers()['content-type']).toContain('application/json')
  })

  test('навигация без сессии уводится периметром, панель не монтируется', async ({ page }) => {
    await page.goto('/')

    await expect(page.locator('#root')).toHaveCount(0)
    expect(new URL(page.url()).pathname).not.toBe('/catalog')
  })
})

test.describe('панель с сессией', () => {
  test.skip(!HAS_SESSION, 'нужен E2E_STORAGE_STATE с сохранённой сессией периметра')

  test('пропускная ссылка первая в порядке обхода и переводит фокус на контент', async ({ page }) => {
    await page.goto('/catalog')

    const skipLink = page.getByRole('link', { name: /основному контенту|main content/i })
    await expect(skipLink).toBeAttached()

    const firstFocusableHref = await page.evaluate(() => {
      const candidates = Array.from(
        document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]'),
      )
      const reachable = candidates.filter((element) => {
        const index = element.getAttribute('tabindex')
        if (index !== null && Number(index) < 0) return false
        if (element.hasAttribute('disabled')) return false
        return true
      })
      return reachable[0]?.getAttribute('href') ?? null
    })
    expect(firstFocusableHref).toBe('#main')

    const hidden = await skipLink.boundingBox()
    expect(hidden?.y ?? 0).toBeLessThan(0)

    await skipLink.focus()
    await expect(skipLink).toBeFocused()
    await expect
      .poll(async () => (await skipLink.boundingBox())?.y ?? -1)
      .toBeGreaterThanOrEqual(0)

    await skipLink.press('Enter')
    await expect(page.locator('#main')).toBeFocused()
  })

  test('каталог проходит аудит доступности без блокирующих нарушений', async ({ page }, testInfo) => {
    await page.goto('/catalog')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()

    await testInfo.attach('axe-report.json', {
      body: JSON.stringify(results.violations, null, 2),
      contentType: 'application/json',
    })

    const blocking = results.violations.filter(
      (violation) => violation.impact === 'serious' || violation.impact === 'critical',
    )
    expect(blocking).toEqual([])
  })

  test('переключение темы применяется и переживает перезагрузку', async ({ page }) => {
    await page.goto('/catalog')

    const root = page.locator('html')
    const initial = (await root.getAttribute('class')) ?? ''

    await page.getByRole('button', { name: /^(Тема|Theme)$/ }).click()

    const changed = (await root.getAttribute('class')) ?? ''
    expect(changed).not.toBe(initial)

    await page.reload()
    expect(((await root.getAttribute('class')) ?? '')).toBe(changed)
  })

  test('смена языка меняет документ и заголовки экрана', async ({ page }) => {
    await page.goto('/settings')

    await page.selectOption('#set-locale', 'en')

    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Operator settings')

    await page.selectOption('#set-locale', 'ru')

    await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Настройки оператора')
  })
})