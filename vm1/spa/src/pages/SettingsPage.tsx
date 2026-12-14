// vm1/spa/src/pages/SettingsPage.tsx
/**
 * Контекст: экран настроек оператора (interfaces.md v0.3 §4, зона «Настройки»).
 *
 * Роль: единственное место управления клиентским отображением — тема,
 * плотность, размышления, автопрокрутка, уменьшение движения, локаль,
 * формат чисел и часовой пояс. Все изменения применяются немедленно
 * и сохраняются стором настроек.
 *
 * Ключевые ограничения:
 *  - настройки не влияют на безопасность и доступы (§17);
 *  - строки только через i18n (§14), формат чисел и времени — через Intl
 *    из выбранной локали, без хардкода разделителей;
 *  - контролы рисуются утилитами Tailwind по ролям globals.css; стандартные
 *    компоненты придут из shadcn/ui и заменят их без изменения логики (§6);
 *  - доступность: связка label/control, aria-pressed на переключателях,
 *    группировка через fieldset/legend, видимый фокус (§12).
 */

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'
import {
  useSettings,
  type Density,
  type Locale,
  type NumberLocale,
  type Theme,
} from '@/store/settings'

const TIME_ZONES = ['Asia/Yekaterinburg', 'Europe/Moscow', 'UTC'] as const

const controlClass = cn(
  'w-full rounded-md border border-border bg-card px-3 py-2 text-[13px]',
  'text-foreground transition-colors hover:bg-accent focus-visible:bg-card',
)

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-[12px] font-semibold">
        {label}
      </label>
      {children}
      {hint && <span className="num text-[11px] text-muted-foreground">{hint}</span>}
    </div>
  )
}

function Toggle({
  label,
  pressed,
  onToggle,
}: {
  label: string
  pressed: boolean
  onToggle: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-dashed border-border py-2.5 last:border-b-0">
      <span className="text-[13px]">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={pressed}
        aria-label={label}
        onClick={onToggle}
        className={cn(
          'relative h-6 w-11 shrink-0 rounded-full border transition-colors',
          pressed ? 'border-primary bg-accent-surface' : 'border-border bg-muted',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-0.5 size-4.5 rounded-full transition-transform',
            pressed ? 'translate-x-5.5 bg-primary' : 'translate-x-0.5 bg-muted-foreground',
          )}
        />
      </button>
    </div>
  )
}

export default function SettingsPage() {
  const { t } = useTranslation()
  const settings = useSettings()

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const numberPreview = new Intl.NumberFormat(settings.numberLocale, {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: 2,
  }).format(120000)

  const timePreview = new Intl.DateTimeFormat(settings.numberLocale, {
    timeZone: settings.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(now)

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-start gap-3">
        <h1 className="flex-1 text-[21px] font-extrabold">{t('settings.title')}</h1>
        <button
          type="button"
          onClick={settings.reset}
          className="min-h-11 rounded-md border border-border bg-card px-4 text-[12.5px] font-bold transition-colors hover:bg-accent md:min-h-9"
        >
          {t('common.reset')}
        </button>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <fieldset className="grid content-start gap-3 rounded-lg border border-border bg-card p-4">
          <legend className="px-1 text-[13px] font-extrabold">
            {t('settings.appearance')}
          </legend>

          <Field id="set-theme" label={t('settings.theme')}>
            <select
              id="set-theme"
              className={controlClass}
              value={settings.theme}
              onChange={(e) => settings.set('theme', e.target.value as Theme)}
            >
              <option value="light">{t('settings.theme_light')}</option>
              <option value="dark">{t('settings.theme_dark')}</option>
            </select>
          </Field>

          <Field id="set-density" label={t('settings.density')}>
            <select
              id="set-density"
              className={controlClass}
              value={settings.density}
              onChange={(e) => settings.set('density', e.target.value as Density)}
            >
              <option value="comfort">{t('settings.density_comfort')}</option>
              <option value="compact">{t('settings.density_compact')}</option>
            </select>
          </Field>

          <div className="mt-1">
            <Toggle
              label={t('settings.reasoning')}
              pressed={settings.reasoning}
              onToggle={() => settings.toggle('reasoning')}
            />
            <Toggle
              label={t('settings.autoscroll')}
              pressed={settings.autoscroll}
              onToggle={() => settings.toggle('autoscroll')}
            />
            <Toggle
              label={t('settings.reduce_motion')}
              pressed={settings.reduceMotion}
              onToggle={() => settings.toggle('reduceMotion')}
            />
          </div>
        </fieldset>

        <fieldset className="grid content-start gap-3 rounded-lg border border-border bg-card p-4">
          <legend className="px-1 text-[13px] font-extrabold">
            {t('settings.data_locale')}
          </legend>

          <Field id="set-locale" label={t('settings.language')}>
            <select
              id="set-locale"
              className={controlClass}
              value={settings.locale}
              onChange={(e) => settings.set('locale', e.target.value as Locale)}
            >
              <option value="ru">Русский (ru-RU)</option>
              <option value="en">English (en-US)</option>
            </select>
          </Field>

          <Field
            id="set-number"
            label={t('settings.number_format')}
            hint={numberPreview}
          >
            <select
              id="set-number"
              className={controlClass}
              value={settings.numberLocale}
              onChange={(e) => settings.set('numberLocale', e.target.value as NumberLocale)}
            >
              <option value="ru-RU">ru-RU</option>
              <option value="en-US">en-US</option>
            </select>
          </Field>

          <Field id="set-tz" label={t('settings.timezone')} hint={timePreview}>
            <select
              id="set-tz"
              className={controlClass}
              value={settings.timeZone}
              onChange={(e) => settings.set('timeZone', e.target.value)}
            >
              {TIME_ZONES.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </Field>

          <p className="banner mt-1" data-tone="info">
            {t('settings.locale_note')}
          </p>
        </fieldset>
      </div>
    </div>
  )
}