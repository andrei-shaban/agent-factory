// vm1/spa/src/i18n/index.ts
/**
 * Контекст: локализация операционной панели (interfaces.md v0.3 §10, §14).
 *
 * Роль: единственный источник строк интерфейса. Словари вкомпилированы в бандл
 * как типизированные TS-объекты — загрузки по сети нет (Air-Gap), ключи
 * проверяются компилятором, состав ru/en обязан совпадать.
 *
 * Ключевые ограничения:
 *  - ключи snake_case, сгруппированы по экранам и словарю состояний (§5);
 *  - язык берётся из стора настроек и меняется вместе с ним; атрибут lang
 *    на <html> выставляет стор, его же читает API-клиент для Accept-Language;
 *  - хардкод строк в компонентах запрещён;
 *  - RTL в текущем скоупе не поддерживается (§14).
 *
 * Группы страниц (catalog/run/hitl/history) пополняются вместе с самими
 * страницами — здесь только оболочка, общие действия и состояния.
 */

import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import { useSettings } from '@/store/settings'

const ru = {
  translation: {
    app: {
      title: 'Фабрика агентов',
      subtitle: 'Операционная панель',
      skip_to_content: 'К основному контенту',
      loading: 'Загрузка панели…',
      noscript: 'Для работы операционной панели требуется JavaScript.',
    },
    nav: {
      workspace: 'Рабочее место',
      service: 'Сервис',
      catalog: 'Каталог сценариев',
      run: 'Активный ран',
      history: 'История ранов',
      states: 'Состояния',
      settings: 'Настройки',
      access_note:
        'Видимость каталога ограничена AD-группами. Принуждение доступа — на воркере.',
    },
    common: {
      cancel: 'Отмена',
      confirm: 'Подтвердить',
      close: 'Закрыть',
      send: 'Отправить',
      retry: 'Повторить',
      open: 'Открыть',
      back: 'Вернуться',
      save: 'Сохранить',
      reset: 'Сбросить',
      online: 'Онлайн',
      trace: 'Открыть в Langfuse',
    },
    auth: {
      unauthorized: 'Сессия истекла — переход на страницу входа',
      no_access: 'Нет доступных сценариев',
      no_access_hint:
        'У профиля нет AD-групп для отображения каталога. Обратитесь к администратору Keycloak/LDAP.',
    },
    states: {
      queued: 'В очереди',
      running: 'Исполняется',
      waiting_hitl: 'Ожидает решения',
      done: 'Завершён',
      failed: 'Ошибка',
      cancelled: 'Отменён',
      offline_alive: 'Идёт без вкладки',
      reconnecting: 'Реконнект',
      loading: 'Загрузка',
      empty: 'Нет данных',
      error: 'Ошибка интерфейса',
      deprecated: 'Устарел',
      pending: 'Ожидает',
      locked: 'Зафиксировано',
      approved: 'Утверждено',
      rejected: 'Отклонено',
    },
    settings: {
      title: 'Настройки оператора',
      appearance: 'Внешний вид',
      data_locale: 'Данные и локаль',
      theme: 'Тема',
      theme_light: 'Светлая',
      theme_dark: 'Тёмная',
      density: 'Плотность',
      density_comfort: 'Comfort',
      density_compact: 'Compact',
      reasoning: 'Показывать размышления',
      autoscroll: 'Автопрокрутка ленты',
      reduce_motion: 'Уменьшить движение',
      language: 'Язык интерфейса',
      number_format: 'Формат чисел',
      timezone: 'Часовой пояс',
      locale_note: 'Локаль UI согласуется с локалью манифестов.',
    },
  },
}

type Resources = typeof ru

const en: Resources = {
  translation: {
    app: {
      title: 'Agent Factory',
      subtitle: 'Operator panel',
      skip_to_content: 'Skip to main content',
      loading: 'Loading panel…',
      noscript: 'The operator panel requires JavaScript.',
    },
    nav: {
      workspace: 'Workspace',
      service: 'Service',
      catalog: 'Scenario catalog',
      run: 'Active run',
      history: 'Run history',
      states: 'States',
      settings: 'Settings',
      access_note:
        'Catalog visibility is limited by AD groups. Access enforcement happens on the worker.',
    },
    common: {
      cancel: 'Cancel',
      confirm: 'Confirm',
      close: 'Close',
      send: 'Send',
      retry: 'Retry',
      open: 'Open',
      back: 'Return',
      save: 'Save',
      reset: 'Reset',
      online: 'Online',
      trace: 'Open in Langfuse',
    },
    auth: {
      unauthorized: 'Session expired — redirecting to sign-in',
      no_access: 'No scenarios available',
      no_access_hint:
        'Your profile has no AD groups for the catalog. Contact the Keycloak/LDAP administrator.',
    },
    states: {
      queued: 'Queued',
      running: 'Running',
      waiting_hitl: 'Awaiting decision',
      done: 'Completed',
      failed: 'Failed',
      cancelled: 'Cancelled',
      offline_alive: 'Running without tab',
      reconnecting: 'Reconnecting',
      loading: 'Loading',
      empty: 'No data',
      error: 'Interface error',
      deprecated: 'Deprecated',
      pending: 'Pending',
      locked: 'Locked',
      approved: 'Approved',
      rejected: 'Rejected',
    },
    settings: {
      title: 'Operator settings',
      appearance: 'Appearance',
      data_locale: 'Data and locale',
      theme: 'Theme',
      theme_light: 'Light',
      theme_dark: 'Dark',
      density: 'Density',
      density_comfort: 'Comfort',
      density_compact: 'Compact',
      reasoning: 'Show reasoning',
      autoscroll: 'Autoscroll feed',
      reduce_motion: 'Reduce motion',
      language: 'Interface language',
      number_format: 'Number format',
      timezone: 'Time zone',
      locale_note: 'UI locale is aligned with manifest locale.',
    },
  },
}

declare module 'react-i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation'
    resources: Resources
  }
}

void i18n.use(initReactI18next).init({
  resources: { ru, en },
  lng: useSettings.getState().locale,
  fallbackLng: 'ru',
  supportedLngs: ['ru', 'en'],
  defaultNS: 'translation',
  interpolation: { escapeValue: false },
})

useSettings.subscribe((state, prev) => {
  if (state.locale !== prev.locale) {
    void i18n.changeLanguage(state.locale)
  }
})

export default i18n