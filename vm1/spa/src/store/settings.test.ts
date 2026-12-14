// vm1/spa/src/store/settings.test.ts
/**
 * Контекст: модульные тесты стора настроек (interfaces.md v0.3 §10, §12, §14).
 *
 * Роль: фиксирует контракт ключей хранилища с бутстрапом index.html, валидацию
 * мусора в localStorage и проекцию настроек в DOM. Дефект здесь тихо ломает
 * сохранение темы и ручное уменьшение движения — проверяется без рендера.
 *
 * Ключевые ограничения:
 *  - стор — модульный синглтон с побочным эффектом при импорте, поэтому каждый
 *    тест получает свежий модуль через resetModules: иначе состояние течёт
 *    между тестами и порядок прогонов влияет на результат;
 *  - посев хранилища выполняется ДО импорта: чтение значений происходит
 *    при инициализации модуля, после — уже поздно;
 *  - оба хелпера посева принимают ГОЛЫЕ имена настроек, префикс af. добавляет
 *    сам хелпер: передача уже префиксованного ключа даёт двойной префикс и
 *    тест начинает проверять дефолты вместо посева;
 *  - проверяется формат ключей af.<name> и JSON-кодирование: бутстрап читает
 *    именно так, расхождение даёт мигание и сброс темы при перезагрузке;
 *  - недоступное хранилище обязано деградировать, а не ронять панель.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SettingsValues } from './settings'

const DEFAULTS = {
  theme: 'dark',
  density: 'comfort',
  reasoning: true,
  autoscroll: true,
  reduceMotion: false,
  locale: 'ru',
  numberLocale: 'ru-RU',
  timeZone: 'Asia/Yekaterinburg',
} as const satisfies SettingsValues

type SettingsModule = typeof import('./settings')

function cleanDocument(): void {
  const root = document.documentElement
  root.className = ''
  delete root.dataset.density
  delete root.dataset.reduceMotion
  root.lang = 'ru'
}

async function loadFresh(seed: Record<string, unknown> = {}): Promise<SettingsModule> {
  localStorage.clear()
  for (const [key, value] of Object.entries(seed)) {
    localStorage.setItem(`af.${key}`, JSON.stringify(value))
  }
  vi.resetModules()
  return await import('./settings')
}

async function loadRaw(entries: Record<string, string>): Promise<SettingsModule> {
  localStorage.clear()
  for (const [key, raw] of Object.entries(entries)) {
    localStorage.setItem(`af.${key}`, raw)
  }
  vi.resetModules()
  return await import('./settings')
}

let mod: SettingsModule

beforeEach(async () => {
  cleanDocument()
  mod = await loadFresh()
})

describe('проекция настроек в DOM', () => {
  it('тёмная тема ставит класс, светлая снимает', () => {
    mod.applySettingsToDocument({ ...DEFAULTS, theme: 'dark' })
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    mod.applySettingsToDocument({ ...DEFAULTS, theme: 'light' })
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('плотность выставляется атрибутом на html', () => {
    mod.applySettingsToDocument({ ...DEFAULTS, density: 'compact' })
    expect(document.documentElement.dataset.density).toBe('compact')

    mod.applySettingsToDocument({ ...DEFAULTS, density: 'comfort' })
    expect(document.documentElement.dataset.density).toBe('comfort')
  })

  it('уменьшение движения выставляется строкой true/false', () => {
    mod.applySettingsToDocument({ ...DEFAULTS, reduceMotion: true })
    expect(document.documentElement.dataset.reduceMotion).toBe('true')

    mod.applySettingsToDocument({ ...DEFAULTS, reduceMotion: false })
    expect(document.documentElement.dataset.reduceMotion).toBe('false')
  })

  it('локаль интерфейса задаёт язык документа', () => {
    mod.applySettingsToDocument({ ...DEFAULTS, locale: 'en' })
    expect(document.documentElement.lang).toBe('en')
  })

  it('проекция выполняется при инициализации модуля', async () => {
    cleanDocument()
    const fresh = await loadFresh({ theme: 'light', density: 'compact', reduceMotion: true, locale: 'en' })
    expect(fresh.useSettings.getState().theme).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.dataset.density).toBe('compact')
    expect(document.documentElement.dataset.reduceMotion).toBe('true')
    expect(document.documentElement.lang).toBe('en')
  })
})

describe('изменение настроек', () => {
  it('set обновляет состояние, хранилище и DOM', () => {
    mod.useSettings.getState().set('theme', 'light')

    expect(mod.useSettings.getState().theme).toBe('light')
    expect(localStorage.getItem('af.theme')).toBe('"light"')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('toggle инвертирует логическую настройку и сохраняет её', () => {
    mod.useSettings.getState().toggle('reasoning')
    expect(mod.useSettings.getState().reasoning).toBe(false)
    expect(localStorage.getItem('af.reasoning')).toBe('false')

    mod.useSettings.getState().toggle('reasoning')
    expect(mod.useSettings.getState().reasoning).toBe(true)
    expect(localStorage.getItem('af.reasoning')).toBe('true')
  })

  it('уменьшение движения доходит до атрибута через подписку', () => {
    mod.useSettings.getState().set('reduceMotion', true)
    expect(document.documentElement.dataset.reduceMotion).toBe('true')
  })

  it('смена локали меняет язык документа через подписку', () => {
    mod.useSettings.getState().set('locale', 'en')
    expect(document.documentElement.lang).toBe('en')
  })

  it('reset возвращает все значения по умолчанию и записывает их', () => {
    const store = mod.useSettings.getState()
    store.set('theme', 'light')
    store.set('density', 'compact')
    store.set('reasoning', false)
    store.set('locale', 'en')
    store.set('timeZone', 'UTC')

    mod.useSettings.getState().reset()

    const state = mod.useSettings.getState()
    for (const key of Object.keys(DEFAULTS) as (keyof SettingsValues)[]) {
      expect(state[key]).toBe(DEFAULTS[key])
      expect(localStorage.getItem(`af.${key}`)).toBe(JSON.stringify(DEFAULTS[key]))
    }
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.lang).toBe('ru')
  })

  it('в хранилище пишутся только ключи с префиксом af.', () => {
    mod.useSettings.getState().set('density', 'compact')
    mod.useSettings.getState().toggle('autoscroll')

    expect(localStorage.length).toBeGreaterThan(0)
    for (let i = 0; i < localStorage.length; i += 1) {
      expect(localStorage.key(i)?.startsWith('af.')).toBe(true)
    }
  })
})

describe('чтение сохранённых значений', () => {
  it('допустимые значения применяются', async () => {
    const fresh = await loadFresh({
      theme: 'light',
      density: 'compact',
      reasoning: false,
      autoscroll: false,
      reduceMotion: true,
      locale: 'en',
      numberLocale: 'en-US',
      timeZone: 'UTC',
    })
    const state = fresh.useSettings.getState()
    expect(state.theme).toBe('light')
    expect(state.density).toBe('compact')
    expect(state.reasoning).toBe(false)
    expect(state.autoscroll).toBe(false)
    expect(state.reduceMotion).toBe(true)
    expect(state.locale).toBe('en')
    expect(state.numberLocale).toBe('en-US')
    expect(state.timeZone).toBe('UTC')
  })

  it('неизвестная тема откатывается к умолчанию', async () => {
    const fresh = await loadFresh({ theme: 'neon' })
    expect(fresh.useSettings.getState().theme).toBe(DEFAULTS.theme)
  })

  it('неизвестная плотность откатывается к умолчанию', async () => {
    const fresh = await loadFresh({ density: 'ultra' })
    expect(fresh.useSettings.getState().density).toBe(DEFAULTS.density)
  })

  it('неподдерживаемая локаль откатывается к умолчанию', async () => {
    const fresh = await loadFresh({ locale: 'de', numberLocale: 'fr-FR' })
    const state = fresh.useSettings.getState()
    expect(state.locale).toBe(DEFAULTS.locale)
    expect(state.numberLocale).toBe(DEFAULTS.numberLocale)
  })

  it('значение неверного типа откатывается к умолчанию', async () => {
    const fresh = await loadFresh({ theme: 42, reasoning: 'true', density: null })
    const state = fresh.useSettings.getState()
    expect(state.theme).toBe(DEFAULTS.theme)
    expect(state.reasoning).toBe(DEFAULTS.reasoning)
    expect(state.density).toBe(DEFAULTS.density)
  })

  it('повреждённый JSON не роняет инициализацию', async () => {
    const fresh = await loadRaw({ theme: '{не json', density: '"compact"' })
    const state = fresh.useSettings.getState()
    expect(state.theme).toBe(DEFAULTS.theme)
    expect(state.density).toBe('compact')
  })

  it('часовой пояс принимается как есть — список зон не ограничивается', async () => {
    const fresh = await loadFresh({ timeZone: 'Europe/Moscow' })
    expect(fresh.useSettings.getState().timeZone).toBe('Europe/Moscow')
  })

  it('пустое хранилище даёт полный набор значений по умолчанию', () => {
    const state = mod.useSettings.getState()
    for (const key of Object.keys(DEFAULTS) as (keyof SettingsValues)[]) {
      expect(state[key]).toBe(DEFAULTS[key])
    }
  })
})

describe('недоступное хранилище', () => {
  it('чтение с исключением даёт значения по умолчанию', async () => {
    localStorage.clear()
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage disabled')
      },
      setItem: () => undefined,
      clear: () => undefined,
      key: () => null,
      length: 0,
      removeItem: () => undefined,
    })
    vi.resetModules()
    const fresh = await import('./settings')

    expect(fresh.useSettings.getState().theme).toBe(DEFAULTS.theme)
    expect(fresh.useSettings.getState().locale).toBe(DEFAULTS.locale)
    vi.unstubAllGlobals()
  })

  it('запись с исключением не мешает изменению состояния', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota exceeded')
      },
      clear: () => undefined,
      key: () => null,
      length: 0,
      removeItem: () => undefined,
    })

    expect(() => mod.useSettings.getState().set('theme', 'light')).not.toThrow()
    expect(mod.useSettings.getState().theme).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    vi.unstubAllGlobals()
  })
})