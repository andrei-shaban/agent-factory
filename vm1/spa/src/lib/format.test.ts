// vm1/spa/src/lib/format.test.ts
/**
 * Контекст: модульные тесты форматирования данных (interfaces.md v0.3 §10, §14).
 *
 * Роль: фиксирует composition длительностей и размеров, выбор единиц, работу
 * с локалью и зоной, деградацию повреждённых значений. Ошибка здесь тихо
 * искажает суммы и сроки в решениях оператора — проверяется без рендера.
 *
 * Ключевые ограничения:
 *  - ожидаемые строки собираются тем же Intl, а не хардкодом: узкие символы
 *    единиц и пробелы различаются между ICU Node и CLDR браузера, жёсткие
 *    литералы дали бы ложные падения на другой машине;
 *  - проверяется логика выбора и порядка частей, а не глифы локали;
 *  - повреждённая зона обязана деградировать до локальной, а не бросать;
 *  - импорты vitest явные: globals в конфиге отключены.
 */

import { describe, expect, it } from 'vitest'

import {
  createFormatters,
  EMPTY_VALUE,
  runDurationSeconds,
  type Formatters,
} from './format'

const ru = createFormatters('ru-RU', 'Asia/Yekaterinburg')
const en = createFormatters('en-US', 'UTC')

function unit(locale: string, name: string, value: number, fractionDigits = 0): string {
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: name,
    unitDisplay: 'narrow',
    maximumFractionDigits: fractionDigits,
  }).format(value)
}

describe('числа, деньги, доли', () => {
  it('отсутствующие и неконечные значения дают прочерк', () => {
    for (const bad of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(ru.number(bad)).toBe(EMPTY_VALUE)
      expect(ru.currency(bad)).toBe(EMPTY_VALUE)
      expect(ru.percent(bad)).toBe(EMPTY_VALUE)
    }
  })

  it('число форматируется выбранной локалью', () => {
    expect(ru.number(120000)).toBe(new Intl.NumberFormat('ru-RU').format(120000))
    expect(en.number(120000)).toBe(new Intl.NumberFormat('en-US').format(120000))
    expect(ru.number(120000)).not.toBe(en.number(120000))
  })

  it('переданные опции переопределяют формат числа', () => {
    expect(ru.number(12.345, { maximumFractionDigits: 0 })).toBe(
      new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(12.345),
    )
  })

  it('деньги по умолчанию в рублях с двумя знаками', () => {
    expect(ru.currency(120000)).toBe(
      new Intl.NumberFormat('ru-RU', {
        style: 'currency',
        currency: 'RUB',
        minimumFractionDigits: 2,
      }).format(120000),
    )
  })

  it('явная валюта уважается', () => {
    expect(ru.currency(99.5, 'USD')).toBe(
      new Intl.NumberFormat('ru-RU', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 2,
      }).format(99.5),
    )
  })

  it('доля форматируется с одним знаком', () => {
    expect(ru.percent(0.905)).toBe(
      new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 }).format(0.905),
    )
  })
})

describe('даты и часовой пояс', () => {
  const instant = '2026-01-15T12:00:00Z'

  it('отсутствующая и повреждённая дата дают прочерк', () => {
    for (const bad of [null, undefined, '', 'не дата']) {
      expect(ru.date(bad)).toBe(EMPTY_VALUE)
      expect(ru.time(bad)).toBe(EMPTY_VALUE)
      expect(ru.dateTime(bad)).toBe(EMPTY_VALUE)
    }
  })

  it('дата и время собираются с выбранной зоной', () => {
    expect(ru.dateTime(instant)).toBe(
      new Intl.DateTimeFormat('ru-RU', {
        timeZone: 'Asia/Yekaterinburg',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(instant)),
    )
    expect(ru.date(instant)).toBe(
      new Intl.DateTimeFormat('ru-RU', {
        timeZone: 'Asia/Yekaterinburg',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }).format(new Date(instant)),
    )
  })

  it('смена зоны меняет отображаемое время одного и того же момента', () => {
    const moscow = createFormatters('ru-RU', 'Europe/Moscow')
    expect(moscow.time(instant)).not.toBe(ru.time(instant))
  })

  it('повреждённая зона деградирует до локальной, а не бросает', () => {
    let broken: Formatters | undefined
    expect(() => {
      broken = createFormatters('ru-RU', 'Not/AZone')
    }).not.toThrow()
    expect(broken?.dateTime(instant)).not.toBe(EMPTY_VALUE)
    expect(broken?.number(1)).toBe(ru.number(1))
  })
})

describe('длительность', () => {
  it('отсутствующая, неконечная и отрицательная длительность дают прочерк', () => {
    for (const bad of [null, undefined, Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      expect(ru.duration(bad)).toBe(EMPTY_VALUE)
    }
  })

  it('меньше минуты — только секунды', () => {
    expect(ru.duration(0)).toBe(unit('ru-RU', 'second', 0))
    expect(ru.duration(59)).toBe(unit('ru-RU', 'second', 59))
  })

  it('ровно минута — минуты и секунды, без часа', () => {
    expect(ru.duration(60)).toBe(
      [unit('ru-RU', 'minute', 1), unit('ru-RU', 'second', 0)].join(' '),
    )
  })

  it('при наличии часа нулевая минута всё равно показывается', () => {
    expect(ru.duration(3600)).toBe(
      [
        unit('ru-RU', 'hour', 1),
        unit('ru-RU', 'minute', 0),
        unit('ru-RU', 'second', 0),
      ].join(' '),
    )
  })

  it('полная длительность сохраняет порядок час-минута-секунда', () => {
    expect(ru.duration(3661)).toBe(
      [
        unit('ru-RU', 'hour', 1),
        unit('ru-RU', 'minute', 1),
        unit('ru-RU', 'second', 1),
      ].join(' '),
    )
  })

  it('дробные секунды отбрасываются, а не округляются вверх', () => {
    expect(ru.duration(59.9)).toBe(unit('ru-RU', 'second', 59))
  })

  it('локаль влияет на отображение единиц', () => {
    expect(en.duration(3661)).toBe(
      [
        unit('en-US', 'hour', 1),
        unit('en-US', 'minute', 1),
        unit('en-US', 'second', 1),
      ].join(' '),
    )
  })
})

describe('размеры', () => {
  it('отсутствующий, неконечный и отрицательный размер дают прочерк', () => {
    for (const bad of [null, undefined, Number.NaN, -1]) {
      expect(ru.bytes(bad)).toBe(EMPTY_VALUE)
    }
  })

  it('до килобайта остаётся в байтах без дробной части', () => {
    expect(ru.bytes(0)).toBe(unit('ru-RU', 'byte', 0))
    expect(ru.bytes(1023)).toBe(unit('ru-RU', 'byte', 1023))
  })

  it('переход по границе 1024 и дробная часть до одного знака', () => {
    expect(ru.bytes(1024)).toBe(unit('ru-RU', 'kilobyte', 1, 1))
    expect(ru.bytes(1536)).toBe(unit('ru-RU', 'kilobyte', 1.5, 1))
    expect(ru.bytes(1024 * 1024)).toBe(unit('ru-RU', 'megabyte', 1, 1))
    expect(ru.bytes(1024 ** 3)).toBe(unit('ru-RU', 'gigabyte', 1, 1))
  })

  it('масштаб ограничен терабайтом и не уходит за список единиц', () => {
    expect(ru.bytes(1024 ** 4)).toBe(unit('ru-RU', 'terabyte', 1, 1))
    expect(ru.bytes(1024 ** 5)).toBe(unit('ru-RU', 'terabyte', 1024, 1))
  })
})

describe('runDurationSeconds', () => {
  const now = new Date('2026-01-15T12:00:00Z')

  it('без старта длительности нет', () => {
    expect(runDurationSeconds(null, null, now)).toBeNull()
    expect(runDurationSeconds('не дата', null, now)).toBeNull()
  })

  it('завершённый ран считается по финишу, а не по текущему моменту', () => {
    expect(
      runDurationSeconds('2026-01-15T11:00:00Z', '2026-01-15T11:05:30Z', now),
    ).toBe(330)
  })

  it('активный ран считается до текущего момента', () => {
    expect(runDurationSeconds('2026-01-15T11:59:00Z', null, now)).toBe(60)
  })

  it('финиш раньше старта даёт null, а не отрицательную длительность', () => {
    expect(
      runDurationSeconds('2026-01-15T12:00:00Z', '2026-01-15T11:00:00Z', now),
    ).toBeNull()
  })

  it('нулевая длительность допустима', () => {
    expect(runDurationSeconds('2026-01-15T12:00:00Z', '2026-01-15T12:00:00Z', now)).toBe(0)
  })

  it('повреждённый финиш трактуется как активный ран', () => {
    expect(runDurationSeconds('2026-01-15T11:59:00Z', 'мусор', now)).toBe(60)
  })
})