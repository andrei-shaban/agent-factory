// vm1/spa/src/store/settings.ts
/**
 * Контекст: стор настроек оператора (zustand) — единственный источник
 * клиентского состояния UI (interfaces.md v0.3 §10).
 *
 * Роль: тема, плотность, размышления, автопрокрутка, уменьшение движения,
 * локаль, формат чисел и часовой пояс. Настройки не влияют на безопасность
 * и доступы (§17) — только на отображение.
 *
 * Ключевые ограничения:
 *  - ключи хранилища af.<name> совпадают с бутстрапом index.html: иначе тема
 *    и плотность сбрасываются при перезагрузке;
 *  - значения хранятся как JSON, чтение валидируется по допустимым наборам —
 *    мусор в localStorage не должен ломать панель;
 *  - атрибуты ставятся на <html>: селекторы globals.css не привязаны к элементу,
 *    переменные каскадируются на всё дерево;
 *  - data-reduce-motion реализует ручной переключатель поверх системного
 *    prefers-reduced-motion (§12);
 *  - серверное состояние сюда не попадает — им владеет @tanstack/react-query.
 */

import { create } from 'zustand'

export type Theme = 'light' | 'dark'
export type Density = 'comfort' | 'compact'
export type Locale = 'ru' | 'en'
export type NumberLocale = 'ru-RU' | 'en-US'

export interface SettingsValues {
  theme: Theme
  density: Density
  reasoning: boolean
  autoscroll: boolean
  reduceMotion: boolean
  locale: Locale
  numberLocale: NumberLocale
  timeZone: string
}

type BooleanSettingKey = {
  [K in keyof SettingsValues]: SettingsValues[K] extends boolean ? K : never
}[keyof SettingsValues]

const STORAGE_PREFIX = 'af.'

const DEFAULTS: SettingsValues = {
  theme: 'dark',
  density: 'comfort',
  reasoning: true,
  autoscroll: true,
  reduceMotion: false,
  locale: 'ru',
  numberLocale: 'ru-RU',
  timeZone: 'Asia/Yekaterinburg',
}

function readStored<K extends keyof SettingsValues>(
  key: K,
  allowed?: readonly SettingsValues[K][],
): SettingsValues[K] {
  const fallback = DEFAULTS[key]
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key)
    if (raw === null) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== typeof fallback) return fallback
    if (allowed && !allowed.includes(parsed as SettingsValues[K])) return fallback
    return parsed as SettingsValues[K]
  } catch {
    return fallback
  }
}

function writeStored<K extends keyof SettingsValues>(key: K, value: SettingsValues[K]): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value))
  } catch {
    /* приватный режим / отключённое хранилище — настройка живёт до перезагрузки */
  }
}

function initialValues(): SettingsValues {
  return {
    theme: readStored('theme', ['light', 'dark'] as const),
    density: readStored('density', ['comfort', 'compact'] as const),
    reasoning: readStored('reasoning'),
    autoscroll: readStored('autoscroll'),
    reduceMotion: readStored('reduceMotion'),
    locale: readStored('locale', ['ru', 'en'] as const),
    numberLocale: readStored('numberLocale', ['ru-RU', 'en-US'] as const),
    timeZone: readStored('timeZone'),
  }
}

export interface SettingsStore extends SettingsValues {
  set: <K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) => void
  toggle: (key: BooleanSettingKey) => void
  reset: () => void
}

export const useSettings = create<SettingsStore>((set, get) => ({
  ...initialValues(),

  set: (key, value) => {
    writeStored(key, value)
    set({ [key]: value } as Pick<SettingsValues, typeof key>)
  },

  toggle: (key) => {
    const next = !get()[key]
    writeStored(key, next)
    set({ [key]: next } as Pick<SettingsValues, typeof key>)
  },

  reset: () => {
    for (const key of Object.keys(DEFAULTS) as (keyof SettingsValues)[]) {
      writeStored(key, DEFAULTS[key])
    }
    set({ ...DEFAULTS })
  },
}))

/** Проекция настроек в DOM: тема, плотность, движение, язык документа. */
export function applySettingsToDocument(values: SettingsValues): void {
  const root = document.documentElement
  root.classList.toggle('dark', values.theme === 'dark')
  root.dataset.density = values.density
  root.dataset.reduceMotion = String(values.reduceMotion)
  root.lang = values.locale
}

applySettingsToDocument(useSettings.getState())
useSettings.subscribe((state) => applySettingsToDocument(state))