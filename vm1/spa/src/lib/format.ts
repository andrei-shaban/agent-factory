// vm1/spa/src/lib/format.ts
/**
 * Контекст: форматирование данных операционной панели (interfaces.md v0.3 §14).
 *
 * Роль: единственный слой приведения чисел, дат, длительностей и размеров
 * к отображению. Локаль и часовой пояс берутся из стора настроек, поэтому
 * смена языка или зоны в настройках немедленно меняет все значения в UI.
 *
 * Ключевые ограничения:
 *  - формат и единицы измерения поставляет Intl (CLDR браузера), а не словарь:
 *    хардкод разделителей, суффиксов «с/м/ч» и «КБ/МБ» запрещён (§14);
 *  - Intl.DurationFormat не используется: он не покрывает браузерную матрицу
 *    (§9 — Chrome 111, Safari 16.2), длительность собирается из unit-форматов;
 *  - Air-Gap: никаких внешних данных, всё вычисляется в браузере;
 *  - чистая фабрика отделена от хука — форматы проверяются модульными тестами
 *    без рендера (§10);
 *  - повреждённая зона или дата не должны ронять страницу: значения
 *    деградируют до прочерка либо до локальной зоны.
 */

import { useMemo } from 'react'

import { useSettings, type NumberLocale } from '@/store/settings'

/** Прочерк для отсутствующих значений: символ, а не строка интерфейса. */
export const EMPTY_VALUE = '—'

export interface Formatters {
  number: (value: number | null | undefined, options?: Intl.NumberFormatOptions) => string
  currency: (value: number | null | undefined, currency?: string) => string
  percent: (value: number | null | undefined) => string
  date: (iso: string | null | undefined) => string
  time: (iso: string | null | undefined) => string
  dateTime: (iso: string | null | undefined) => string
  duration: (seconds: number | null | undefined) => string
  bytes: (value: number | null | undefined) => string
}

function resolveTimeZone(timeZone: string): string | undefined {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return timeZone
  } catch {
    return undefined
  }
}

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const value = new Date(iso)
  return Number.isNaN(value.getTime()) ? null : value
}

export function createFormatters(locale: NumberLocale, timeZone: string): Formatters {
  const zone = resolveTimeZone(timeZone)

  const numberFormat = new Intl.NumberFormat(locale)
  const currencyFormat = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: 2,
  })
  const percentFormat = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  })
  const dateFormat = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
  const timeFormat = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const dateTimeFormat = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

  const hourUnit = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'hour',
    unitDisplay: 'narrow',
    maximumFractionDigits: 0,
  })
  const minuteUnit = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'minute',
    unitDisplay: 'narrow',
    maximumFractionDigits: 0,
  })
  const secondUnit = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'second',
    unitDisplay: 'narrow',
    maximumFractionDigits: 0,
  })

  const byteUnits = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const
  const byteFormats = byteUnits.map(
    (unit) =>
      new Intl.NumberFormat(locale, {
        style: 'unit',
        unit,
        unitDisplay: 'narrow',
        maximumFractionDigits: unit === 'byte' ? 0 : 1,
      }),
  )

  return {
    number: (value, options) => {
      if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY_VALUE
      return options ? new Intl.NumberFormat(locale, options).format(value) : numberFormat.format(value)
    },

    currency: (value, currency = 'RUB') => {
      if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY_VALUE
      if (currency === 'RUB') return currencyFormat.format(value)
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: 2,
      }).format(value)
    },

    percent: (value) => {
      if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY_VALUE
      return percentFormat.format(value)
    },

    date: (iso) => {
      const value = toDate(iso)
      return value ? dateFormat.format(value) : EMPTY_VALUE
    },

    time: (iso) => {
      const value = toDate(iso)
      return value ? timeFormat.format(value) : EMPTY_VALUE
    },

    dateTime: (iso) => {
      const value = toDate(iso)
      return value ? dateTimeFormat.format(value) : EMPTY_VALUE
    },

    duration: (seconds) => {
      if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
        return EMPTY_VALUE
      }
      const total = Math.floor(seconds)
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const rest = total % 60

      const parts: string[] = []
      if (hours > 0) parts.push(hourUnit.format(hours))
      if (hours > 0 || minutes > 0) parts.push(minuteUnit.format(minutes))
      parts.push(secondUnit.format(rest))
      return parts.join(' ')
    },

    bytes: (value) => {
      if (value === null || value === undefined || !Number.isFinite(value) || value < 0) {
        return EMPTY_VALUE
      }
      let index = 0
      let scaled = value
      while (scaled >= 1024 && index < byteFormats.length - 1) {
        scaled /= 1024
        index += 1
      }
      return byteFormats[index].format(scaled)
    },
  }
}

/** Длительность рана: до финиша, либо до текущего момента для активного. */
export function runDurationSeconds(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
  now: Date = new Date(),
): number | null {
  const started = toDate(startedAt)
  if (!started) return null
  const finished = toDate(finishedAt) ?? now
  const seconds = (finished.getTime() - started.getTime()) / 1000
  return seconds >= 0 ? seconds : null
}

export function useFormatters(): Formatters {
  const numberLocale = useSettings((s) => s.numberLocale)
  const timeZone = useSettings((s) => s.timeZone)
  return useMemo(() => createFormatters(numberLocale, timeZone), [numberLocale, timeZone])
}