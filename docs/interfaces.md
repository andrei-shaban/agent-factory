<!-- # docs/interfaces.md
Контекст файла: утверждённое приложение к источнику истины (readme.md, Production
Blueprint v5.3.1). Определяет интерфейсный контракт операционной панели: состав
зон, словарь состояний, маппинг канонических событий протокола на состояния,
доставку и возобновление форм человеческого контроля, минимальный набор
эндпоинтов шлюза, фронтенд-стек и пайплайн сборки. Файл не исполняет граф и не
задаёт инфраструктуру — только контракт фронтенд ↔ шлюз. При любом расхождении
приоритет у readme.md. Отдельный Changelog не ведётся: принятые решения
вплетены в текст разделов.
-->

# ИНТЕРФЕЙСЫ

## Операционная панель для управления агентами · v0.3

### Статус: Утверждённое приложение к SSOT (readme.md v5.3.1)

---

## 1. Назначение

Единое рабочее место оператора фабрики агентов: запуск сценариев, наблюдение за живыми ранами, человеческие подтверждения, просмотр результатов и история. Панель предметно-независима: подходит для документов, согласований, отчётности и любых сценариев фабрики.

Настоящий документ уточняет способ реализации требований источника истины для интерфейсного слоя и не вводит новых архитектурных норм. События генерирует адаптер в воркере, шлюз — прозрачный релей, граф в шлюзе не исполняется.

---

## 2. Роль: рабочее место оператора

Оператор не «пользователь чата», а диспетчер производства:

- выбирает и запускает сценарий из каталога;
- наблюдает стрим выполнения: текст, размышления, инструменты, шаги;
- принимает решения в точках человеческого контроля: сравнение, расхождения, утверждение/отклонение;
- видит последствия: что исполнено, какой эффект, кто и когда утвердил;
- управляет долгими ранами: реконнект, возврат к ожиданиям;
- работает с историей и настройками.

---

## 3. Принципы

1. **Состояния важнее декора.** Каждый блок всегда показывает, что с ним происходит.
2. **Живой процесс, а не страница.** Стрим, шаги, реконнект, паузы ожидания — первоклассные объекты.
3. **Доказательность решений.** В точках контроля видны источник, извлечённое, расхождение и последствия.
4. **Один эффект на действие.** Повторное утверждение визуально и функционально блокируется; идемпотентность обеспечивается отдельным ключом.
5. **Совместимость со стеком.** Стили читаются shadcn и ассистент-компонентами без ручного «прикручивания».
6. **Операторская плотность.** Клавиатура, компактный режим, табличные числа, никакого лишнего движения.
7. **Доказательность через трейс.** Из любого рана — прямой переход в наблюдаемость по идентификатору трейса; аудит контроля и доступа к корпоративным данным виден в UI.
8. **Живучесть состояния.** Реконнект, офлайн-вкладка, рестарт воркера — UI показывает, что происходит, и не теряет контекст оператора.
9. **Готовность к локализации.** Все строки — через словарь; формат чисел, дат и валют — из локали.
10. **Бюджеты производительности.** Метрики загрузки и интерактивности зафиксированы как критерий готовности релиза.

---

## 4. Состав панели

| Зона | Назначение | Этап |
| --- | --- | --- |
| Вход и доступ | Загрузка, 401-редирект, «нет доступа», пустой каталог | v1 |
| Каталог сценариев | Карточки/строки, статусы, фильтры, запуск, история | v1 |
| Ран / чат | Лента, стрим, размышления, инструменты, шаги, композер | v1 |
| Формы контроля | Сравнение, гейт, утверждение/отклонение, аудит | v1 |
| История ранов | Список, статусы, фильтры, возврат к паузам | v1 |
| Боковая панель | Текущий ран, шаги, источники, аудит, действия | v1 |
| Настройки | Тема, плотность, размышления, автопрокрутка, формат | v1 |
| Служебные состояния | Скелетоны, ошибки, пусто, реконнект, офлайн-но-жив | v1 |
| Уведомления | Реконнект, ошибки, завершение ранов, события контроля | v1 |
| Подтверждения | Модальные подтверждения деструктивных действий | v1 |
| Ссылка на трейс | Переход в систему наблюдаемости из рана | v1 |
| Сводка | Агрегированная картина смены | отложено |
| Командная палитра | Быстрый переход без мыши | отложено |
| Панель трейса | Встроенный просмотр спанов | отложено |
| Сухой прогон | План исполнения без побочных эффектов | отложено (§16) |

---

## 5. Словарь состояний

### Ран

- `queued` — задача в шине, воркер ещё не взял.
- `running` — граф исполняется, события идут в стрим.
- `waiting-hitl` — граф остановлен на паузе ожидания, ждёт решения оператора.
- `paused` — зарезервировано; операторской паузы в v1 нет, пауза процесса возможна только как ожидание решения.
- `done` — граф завершился успешно.
- `failed` — граф завершился с ошибкой.
- `cancelled` — оператор отменил ран.
- `offline-alive` — вкладка закрыта/свернута, ран идёт на бэкенде; при возврате — реконнект по последнему идентификатору события плюс снапшот.

### Стрим

- `streaming` — модель генерирует токены.
- `thinking` — фаза размышления; доставляется каноническим пользовательским событием.
- `tool-running` — инструмент исполняется.
- `tool-done` — инструмент завершился успешно.
- `tool-error` — инструмент завершился с ошибкой.

### Контроль решения

- `pending` — форма показана, решение не принято.
- `locked` — утверждение в процессе; ключ идемпотентности зафиксирован.
- `approved` — оператор утвердил, эффект применён.
- `rejected` — оператор отклонил.
- `danger` — форма содержит расхождения, требующие внимания.
- `audit` — показан аудит: кто, когда, что утвердил.

### Служебные

- `loading` — первичная загрузка данных.
- `empty` — нет данных.
- `error` — некритичная ошибка интерфейса.
- `reconnecting` — соединение потеряно, идёт реконнект.
- `no-access` — у пользователя нет доступа ни к одному сценарию.
- `deprecated` — сценарий помечен как устаревший.

---

## 6. Стилевой слой: роль `globals.css`

`globals.css` — стилевое приложение панели, не библиотека контролов. Содержит бренд-токены, роли совместимого набора, системные токены, специфичные компоненты проекта и режимы темы/плотности/доступности. Стандартные контролы — только через компонентную библиотеку; `globals.css` их классы не дублирует.

Ограничения: без внешних шрифтов и сетей (изоляция), числа табличные, фокус видим всегда, целевой уровень доступности — двойное соответствие.

---

## 7. Маппинг событий → состояния

События генерирует адаптер в воркере в каноническом виде протокола версии 1.0.0; шлюз отдаёт их прозрачно. Маппинг — единственный источник истины для интерфейсного слоя. Нестандартные преобразования и служебные конверты из контракта исключены.

| Событие | Состояние | Действие интерфейса |
| --- | --- | --- |
| Начало прогона | `running` | показать стрим, скрыть форму контроля |
| Начало / содержимое / конец текстового сообщения | `streaming` | открыть/дописать/зафиксировать пузырь агента |
| Пользовательское событие «размышление» | `thinking` | раскрыть/свернуть блок размышления |
| Начало вызова / аргументы | `tool-running` | открыть карточку инструмента, показать спиннер и аргументы |
| Конец вызова / результат | `tool-done` | закрыть карточку, показать результат |
| Результат с ошибкой / ошибка прогона | `tool-error` / `failed` | показать предупреждающий баннер и ссылку на трейс |
| Вызов формы контроля | `waiting-hitl` | отрисовать форму контроля (§8) |
| Снимок / дельта состояния | восстановление | перерисовать ленту из снапшота / применить дельту |
| Начало / конец шага | активный / завершённый шаг | подсветить/погасить шаг |
| Завершение прогона | `done` | показать итог, разблокировать композер |

### Реконнект

1. Потеря соединения → состояние реконнекта, предупреждающий баннер.
2. Повторная подписка с последним идентификатором события.
3. Если буфер обрезан — запрос снапшота из чекпоинта.
4. Дедупликация по идентификатору потока, перерисовка ленты.
5. Возврат к живому хвосту.

Порядок «живой хвост → снапшот → дедуп» обязателен и соответствует источнику истины.

### Рендер контроля решения

Экспериментальный механизм пауз клиентского адаптера не используется. Форма доставляется каноническими событиями вызова инструмента и рендерится собственным компонентом ленты — поддерживаемым механизмом отображения инструментов. Продолжение исполнения — серверное, через эндпоинт возобновления, а не через клиентское продолжение инструмента. Приёмка — на эталонном графе.

---

## 8. Контракт форм контроля

### Доставка формы

Перед паузой ожидания (в отдельной ноде графа) воркер эмитит канонические события вызова инструмента с именем формы. Аргументы включают: тип формы, идентификатор прерывания, ключ идемпотентности, схему возобновления, исходные данные, извлечённые данные и массив расхождений. Дополнительно передаётся снимок состояния с идентификатором треда.

### Рендер

- Компонент каталога форм по типу; первый — форма сравнения.
- Клиентская валидация — через утверждённый валидатор; валидация полезной нагрузки возобновления по схеме манифеста выполняется на воркере.
- Таблица сравнения с подсветкой добавлений/удалений, гейт подтверждения, аудит-бейдж.
- Состояния: ожидает → заблокировано после отправки → утверждено/отклонено; повторное утверждение заблокировано.

### Возобновление

Запрос возобновления принимает идентификатор потока, идентификатор прерывания, ключ идемпотентности и значение решения. Ключ генерирует клиент один раз на решение; он стабилен при ретраях и двойном клике. Сервер дедуплицирует по ключу: повтор возвращает детерминированный отказ и исходное решение, давая ровно один эффект.

После возобновления воркер эмитит результат вызова формы и продолжает граф каноническими событиями.

### Аудит

Кто, когда и что утвердил — извлекается из решений в данных прогона и показывается в аудит-бейдже.

### Расширения

Новые типы форм регистрируются в компонентном каталоге и маппятся по типу. Каталог компонентов — опционален и не блокирует релиз.

---

## 9. Браузерная матрица и поддержка

| Браузер | Минимальная версия | Обоснование |
| --- | --- | --- |
| Хром | 111+ | смешение цветов, контейнерные запросы, слои |
| Эдж | 111+ | на том же движке |
| Фаерфокс | 113+ | смешение цветов, контейнерные запросы |
| Сафари | 16.2+ | смешение цветов |
| Сафари для устройств | 16.2+ | аналогично |

Запрещено: внешние сети и телеметрия вендоров, экспериментальные флаги вне критериев готовности.

Обязательная поддержка: смешение цветов, слои. Опциональная: контейнерные запросы, селектор наличия. Проверка — через сквозные тесты по матрице и аудит бюджетов.

---

## 10. Технический стек фронтенда

### Базовый и утверждённый стек

| Слой | Технология / Пакеты | Статус | Примечание |
| :--- | :--- | :--- | :--- |
| **Ядро и язык** | React 19, TypeScript (strict mode) | Утверждено | Базовый фреймворк приложения |
| **Стилизация** | Tailwind CSS v4 | Утверждено | Конфигурация через `@theme` в `globals.css` (см. Приложение A) |
| **UI-компоненты** | `shadcn/ui` (на базе Radix UI) | Утверждено | Исходный код компонентов хранится локально в репозитории |
| **Ассистент-UI и стрим** | `@assistant-ui/react` + клиент протокола (SSE / Fetch) | Утверждено | Маппинг канонических событий протокола v1.0.0 в UI (§7) |
| **Клиентское состояние** | `zustand` | Утверждено | Глобальное состояние UI, сессии, настроек и активного рана |
| **Серверное состояние** | `@tanstack/react-query` | Утверждено | Запросы к REST-эндпоинтам, кэширование, инвалидация (§18) |
| **Формы и валидация** | `react-hook-form` + `zod` | Утверждено | Валидация параметров запуска и форм контроля (HITL) |
| **Локализация (i18n)** | `react-i18next` (`i18next`) | Утверждено | Строгая типизация ключей, без загрузки словарей по сети (§14) |
| **Маршрутизация** | `react-router` (v7, library mode) или `@tanstack/react-router` | Утверждено | Клиентский роутинг с поддержкой deep-links на конкретный ран/шаг |
| **Модульные тесты** | `vitest` + `@testing-library/react` | Утверждено | Покрытие утилит, сторов, мапперов событий и логики форм |
| **E2E и доступность** | `@playwright/test` + `@axe-core/playwright` | Утверждено | Сквозные сценарии по браузерной матрице (§9) и аудит WCAG AA (§12) |

### Опциональные инструменты и отложенные решения

| Слой | Решение | Статус | Примечание |
| :--- | :--- | :--- | :--- |
| **Каталог компонентов** | Storybook (локальная сборка) | Опционально | Инструмент разработки, не блокирует релиз v1 |
| **Визуальная регрессия** | Playwright `toHaveScreenshot()` | Утверждено для v1 | Локальные эталонные скриншоты в репозитории; облачные сервисы запрещены |
| **Мониторинг ошибок (RUM)** | Локальный `ErrorBoundary` + логирование в консоль/UI | Отложено | Внешние трекеры (Sentry и аналоги) запрещены контуром изоляции (§11) |

### Архитектурные ограничения и запреты

1. **Запрет альтернативных стейт-менеджеров:** использование `Redux` (`@reduxjs/toolkit`), `MobX`, `Effector` и других библиотек управления состоянием поверх `zustand` и `@tanstack/react-query` запрещено.
2. **Запрет сторонних UI-фреймворков и CSS-in-JS:** запрещено подключать Material UI, Ant Design, Chakra UI, а также библиотеки рантайм-стилизации (`styled-components`, `@emotion/*`).
3. **Запрет внешних рантайм-зависимостей (Изоляция):** запрещена загрузка любых скриптов, стилей, шрифтов или иконок с внешних CDN в рантайме. Все пакеты устанавливаются исключительно из внутреннего корпоративного зеркала npm с фиксацией версий в lock-файле (§19).
4. **Запрет микрофронтендов:** панель собирается как единое монолитное SPA-приложение; использование Module Federation и встраивание сторонних UI-рантаймов не допускается.
---

## 11. Наблюдаемость в интерфейсе

### Трейс

- Из любого рана — переход в систему наблюдаемости по идентификатору трейса.
- Идентификатор треда передаётся в снимке состояния и в деталях прогона.
- Хост и формат ссылки — конфигурируемы и соответствуют реальному развёрнутому инстансу; идентификатор проекта берётся из конфигурации шлюза.

### Ошибки интерфейса

Отслеживание ошибок в текущем этапе отсутствует. Ошибки отображаются локальным ограничителем с контекстом пользователя, прогона, треда и последнего события; внешняя отправка не выполняется.

### Метрики интерфейса

Веб-метрики не отправляются в систему наблюдаемости (её приём защищён сертификатом воркера) и не во внешний сервис ошибок. В текущем этапе используются метрики производительности в браузере и бюджеты в конвейере; внешняя телеметрия отложена.

---

## 12. Доступность

Целевой уровень — двойное соответствие. Требования: контраст текста и компонентов, клавиатурная навигация, видимый фокус, пропускные ссылки, атрибуты ролей и состояний, уважение к уменьшению движения, поддержка высококонтрастного режима, проверка с программами чтения экрана. Проверка в конвейере: аудит доступности в сквозных тестах и оценка по бюджетам.

---

## 13. Бюджеты производительности

Бюджеты фиксируются как критерий готовности релиза и измеряются в конвейере. Метрики загрузки, интерактивности, сдвига макета, времени до первого байта, размера пакета и первой отрисовки имеют предельные значения. Измерение — аудит в конвейере и утверждения в сквозных тестах; внешняя телеметрия не используется. При превышении бюджета слияние блокируется; исключение — только с утверждением архитектора.

---

## 14. Локализация

Все строки — через словари поддерживаемых локалей; формат чисел, дат и валют — из локали. Ключи — змеиный регистр, группировка по экранам; хардкод строк в компонентах запрещён. Переключение — из настроек с сохранением и пробросом в заголовке; направление справа-налево в текущем скоупе не поддерживается.

---

## 15. Каталог компонентов и визуальная регрессия

Каталог компонентов — опциональный инструмент разработки и не блокирует первый релиз. Визуальная регрессия как облачный сервис удалена из-за несовместимости с изоляцией; саморазмещаемая альтернатива допускается только отдельным решением. Контроль стилей в текущем этапе — скриншоты ключевых экранов в обеих темах в сквозных тестах плюс ревью.

---

## 16. Сухой прогон — отложено

Бэкенд-поддержки сухого прогона в текущем этапе нет; режим не реализуется. Терминология требований сценария приведена к источнику истины: профили модели, корпоративные зависимости, инструменты. Возврат к режиму — отдельным решением вместе с бэкенд-контрактом.

---

## 17. Границы

Панель не управляет доступами, обучением моделей, инфраструктурой и манифестами. Панель не является админкой инфраструктуры, конструктором сценариев и самоцельным чатом.

---

## 18. Контракты и события

### Входной контракт

Запуск принимает каноническую запись: идентификаторы потока и прогона, состояние, сообщения, инструменты, контекст, перенаправленные свойства. Выбор сценария, версии и эндпоинта передаётся в перенаправленных свойствах. Контекст пользователя берётся из заголовков пересылки, а не от клиента; принуждение доступа выполняется на воркере.

### Событийный поток

Эндпоинт событий прогона отдаёт перепроигрывание и живой поток по идентификатору прогона; заголовок последнего события поддерживается; идентификатор кадра соответствует идентификатору потока; данные — каноническое событие. Периодический без данных кадр поддерживается для удержания соединения.

### Минимальный набор эндпоинтов

| Метод | Путь | Назначение |
| --- | --- | --- |
| Получить | профиль | пользователь и группы из заголовков пересылки; без сессии — отказ |
| Получить | список прогонов | фильтры по статусу, сценарию, потоку; пагинация |
| Получить | детали прогона | статус, сценарий и дайджест, поток, трейс, решения, артефакты |
| Получить | события прогона | событийный поток по идентификатору прогона |
| Получить | артефакт прогона | прокси-скачивание из хранилища |
| Отправить | возобновление потока | прерывание, ключ идемпотентности, значение; дедуп по ключу |
| Отправить | запуск прогона | каноническая запись запуска |
| Отправить | отмена прогона | отмена |
| Получить | здоровье | проверка живости |

Межсерверный маршрут от шлюза к хранилищу уже присутствует в матрице; добавляется только эндпоинт прокси, новых портов не требуется.

### Статика каталога

Индекс сценариев генерируется из манифестов при развёртывании и раздаётся периметром как статика. Поля: идентификатор, версия, группа доступа, описание, когда применять и не применять, режим запуска, профили модели, формы контроля, жизненный цикл, дайджест. Панель фильтрует по группам только для отображения; принуждение — на воркере.

### Отказ без сессии

Эндпоинты отдают «сырой» отказ без перехвата периметром; редирект на вход выполняет сама панель. Для статики и навигации сохраняется редирект периметра.

### Отложено

Сухой прогон, операторская пауза, агрегации сводки, поиск командной палитры, встроенные спаны трейса.

---

## 19. Размещение и сборка

- Исходники — в корневой папке интерфейса, вне папки узла, чтобы зависимости сборки не попадали в директорию узла.
- Артефакт сборки размещается в целевой директории узла периметра и раздаётся как статика.
- Разработка — локальная сборка под актуальным рантаймом узла; конвейер и прод — одноразовый контейнер сборки.
- Изоляция: пакеты из внутреннего зеркала, внешние сети и шрифты запрещены.
- Пины зависимостей фиксируются лок-файлом; базовый образ сборки пинится по дайджесту во внутреннем реестре.

---

## Приложение A. `globals.css`

```css
/* ============================================================
   globals.css — «Операционная панель для управления агентами»
   Производная исходной темы (шоколад/золото).
   Содержит:
   - бренд-токены;
   - роли совместимого набора (фон/текст/карточка/основной/приглушённый/граница/кольцо);
   - системные токены (z-индекс, тени, плавность, длительность, типографика);
   - специфичные компоненты проекта (лента, контроль, сравнение, шаги,
     стрим, сценарии, задачи, композер, разметка, сводка, уведомление,
     диалог, палитра, пустое состояние, ограничитель ошибок);
   - состояния через атрибуты данных;
   - режимы: светлая/тёмная, компактный, уменьшение движения, печать,
     высококонтрастный.
   Стандартные контролы — только через шацн/юай.
   ============================================================ */

@import "tailwindcss";

@custom-variant dark (&:where(.dark, .dark *));

/* 1. БРЕНД-ТОКЕНЫ */
@theme {
  --color-bg-primary: #f6f6f6;
  --color-bg-secondary: #ffffff;
  --color-bg-tertiary: #eaeaea;
  --color-text-primary: #202020;
  --color-text-secondary: #5b5b66;
  --color-border: #cccccc;
  --color-accent: #7a6748;
  --color-accent-hover: #6b5a40;
  --color-gold-soft: #c9a674;
  --color-success: #4a6b4a;
  --color-warning: #96551d;
  --color-danger: #8a3a3a;
  --color-info: #35688a;
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 16px;
}

/* 2. РОЛИ (совместимость с шацн) */
:root {
  color-scheme: light;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --background: var(--color-bg-primary);
  --foreground: var(--color-text-primary);
  --card: var(--color-bg-secondary);
  --card-foreground: var(--color-text-primary);
  --muted: var(--color-bg-tertiary);
  --muted-foreground: var(--color-text-secondary);
  --border: var(--color-border);
  --input: var(--color-border);
  --primary: var(--color-accent);
  --primary-foreground: #ffffff;
  --secondary: var(--color-bg-tertiary);
  --secondary-foreground: var(--color-text-primary);
  --accent-surface: color-mix(in srgb, var(--color-accent) 12%, var(--color-bg-secondary));
  --accent-surface-foreground: var(--color-text-primary);
  --destructive: var(--color-danger);
  --destructive-foreground: #ffffff;
  --success: var(--color-success);
  --warning: var(--color-warning);
  --info: var(--color-info);
  --ring: var(--color-accent);
  --z-dropdown: 100;
  --z-sticky: 200;
  --z-fixed: 300;
  --z-modal-backdrop: 400;
  --z-modal: 500;
  --z-popover: 600;
  --z-tooltip: 700;
  --z-toast: 800;
  --shadow-xs: 0 1px 2px rgb(0 0 0 / .05);
  --shadow-sm: 0 2px 4px rgb(0 0 0 / .08);
  --shadow-md: 0 4px 8px rgb(0 0 0 / .12);
  --shadow-lg: 0 8px 16px rgb(0 0 0 / .16);
  --shadow-xl: 0 12px 24px rgb(0 0 0 / .20);
  --ease-in: cubic-bezier(0.4, 0, 1, 1);
  --ease-out: cubic-bezier(0, 0, 0.2, 1);
  --ease-in-out: cubic-bezier(0.4, 0, 0.2, 1);
  --ease-bounce: cubic-bezier(0.68, -0.55, 0.265, 1.55);
  --duration-fast: 100ms;
  --duration-normal: 150ms;
  --duration-slow: 250ms;
  --duration-slower: 350ms;
  --text-xs: 11px;
  --text-sm: 12.5px;
  --text-base: 13.5px;
  --text-md: 14px;
  --text-lg: 16px;
  --text-xl: 18px;
  --text-2xl: 20px;
  --text-3xl: 24px;
}

.dark {
  color-scheme: dark;
  --color-bg-primary: #0f0e0d;
  --color-bg-secondary: #1a1816;
  --color-bg-tertiary: #252220;
  --color-text-primary: #f0ece6;
  --color-text-secondary: #a09688;
  --color-border: #3d352d;
  --color-accent: #b08d57;
  --color-accent-hover: #c9a674;
  --color-gold-soft: #8a6d3d;
  --color-success: #86c07a;
  --color-warning: #e0a33e;
  --color-danger: #e07a6a;
  --color-info: #7cc0e8;
  --primary-foreground: #171310;
  --destructive-foreground: #241110;
  --accent-surface: color-mix(in srgb, var(--color-accent) 14%, var(--color-bg-secondary));
}

[data-density="compact"] {
  --space-1: 3px;
  --space-2: 6px;
  --space-3: 8px;
  --space-4: 10px;
  --space-5: 14px;
  --radius-md: 10px;
  --radius-lg: 12px;
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-accent-surface: var(--accent-surface);
  --color-accent-surface-foreground: var(--accent-surface-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-success: var(--success);
  --color-warning: var(--warning);
  --color-info: var(--info);
  --color-ring: var(--ring);
}

/* 3. БАЗА */
@layer base {
  body {
    @apply bg-background text-foreground antialiased;
    font-family: ui-sans-serif, system-ui, sans-serif;
    line-height: 1.5;
  }
  :focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
    border-radius: 6px;
  }
  ::selection {
    background: color-mix(in srgb, var(--color-accent) 30%, transparent);
  }
  .num {
    font-variant-numeric: tabular-nums;
    text-align: right;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: .92em;
  }
}

/* 4. КОМПОНЕНТЫ */
@layer components {
  .badge {
    @apply inline-flex items-center gap-1.5 rounded-full border font-bold;
    padding: 3px 10px;
    font-size: var(--text-xs);
    letter-spacing: .02em;
    white-space: nowrap;
  }
  .badge::before {
    content: "";
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  .badge[data-state="running"] {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 11%, transparent);
    border-color: color-mix(in srgb, var(--info) 34%, transparent);
  }
  .badge[data-state="waiting"],
  .badge[data-state="waiting-hitl"],
  .badge[data-state="paused"] {
    color: var(--warning);
    background: color-mix(in srgb, var(--warning) 11%, transparent);
    border-color: color-mix(in srgb, var(--warning) 36%, transparent);
  }
  .badge[data-state="done"],
  .badge[data-state="approved"],
  .badge[data-state="success"] {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 11%, transparent);
    border-color: color-mix(in srgb, var(--success) 34%, transparent);
  }
  .badge[data-state="failed"],
  .badge[data-state="rejected"],
  .badge[data-state="error"],
  .badge[data-state="danger"] {
    color: var(--destructive);
    background: color-mix(in srgb, var(--destructive) 11%, transparent);
    border-color: color-mix(in srgb, var(--destructive) 36%, transparent);
  }
  .badge[data-state="queued"],
  .badge[data-state="muted"],
  .badge[data-state="deprecated"] {
    color: var(--muted-foreground);
    background: var(--muted);
    border-color: var(--border);
  }
  .badge[data-state="gold"],
  .badge[data-state="offline-alive"] {
    color: var(--color-accent);
    background: color-mix(in srgb, var(--color-accent) 13%, transparent);
    border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
  }

  .banner {
    @apply flex items-start gap-2 border;
    border-radius: var(--radius-md);
    padding: 10px var(--space-3);
    font-size: var(--text-base);
  }
  .banner[data-tone="info"] {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 10%, transparent);
    border-color: color-mix(in srgb, var(--info) 34%, transparent);
  }
  .banner[data-tone="warning"] {
    color: var(--warning);
    background: color-mix(in srgb, var(--warning) 10%, transparent);
    border-color: color-mix(in srgb, var(--warning) 36%, transparent);
  }
  .banner[data-tone="danger"] {
    color: var(--destructive);
    background: color-mix(in srgb, var(--destructive) 10%, transparent);
    border-color: color-mix(in srgb, var(--destructive) 36%, transparent);
  }
  .banner[data-tone="success"] {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 10%, transparent);
    border-color: color-mix(in srgb, var(--success) 34%, transparent);
  }

  .steps { display: grid; gap: 10px; }
  .step {
    display: grid;
    grid-template-columns: 14px 1fr auto;
    gap: 10px;
    align-items: center;
    font-size: var(--text-base);
  }
  .step .dot { width: 12px; height: 12px; border-radius: 50%; background: var(--border); }
  .step[data-state="done"] .dot { background: var(--success); }
  .step[data-state="active"] .dot {
    background: var(--info);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--info) 18%, transparent);
  }
  .step[data-state="waiting"] .dot {
    background: var(--warning);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--warning) 18%, transparent);
  }
  .step[data-state="future"] { color: var(--muted-foreground); }

  .msg { display: grid; gap: 6px; max-width: min(92%, 820px); }
  .msg.user { align-self: flex-end; margin-left: auto; }
  .msg.agent { align-self: flex-start; }
  .msg-bubble {
    @apply bg-card border border-border;
    border-radius: var(--radius-lg);
    padding: var(--space-3);
  }
  .msg.user .msg-bubble { background: color-mix(in srgb, var(--primary) 12%, var(--card)); }
  .msg-meta {
    display: flex; gap: 8px; flex-wrap: wrap;
    font-size: var(--text-xs); color: var(--muted-foreground);
  }

  .thought {
    @apply text-muted-foreground border border-dashed border-border bg-muted;
    border-radius: var(--radius-md);
    padding: 10px var(--space-3);
    font-size: var(--text-base);
  }

  .tool-card {
    @apply border border-border bg-card overflow-hidden;
    border-radius: var(--radius-md);
  }
  .tool-head {
    @apply flex items-center justify-between gap-2 bg-muted border-b border-border;
    padding: 9px var(--space-3);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: var(--text-sm);
  }
  .tool-body {
    padding: 10px var(--space-3);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: var(--text-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--muted-foreground);
  }

  .hitl {
    @apply bg-card border;
    display: grid;
    gap: var(--space-3);
    border-radius: var(--radius-lg);
    padding: var(--space-3);
    border-color: color-mix(in srgb, var(--warning) 42%, var(--border));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--warning) 9%, transparent);
  }
  .hitl[data-state="approved"] {
    border-color: color-mix(in srgb, var(--success) 42%, var(--border));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 9%, transparent);
  }
  .hitl[data-state="rejected"] {
    border-color: color-mix(in srgb, var(--destructive) 42%, var(--border));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--destructive) 9%, transparent);
  }
  .hitl[data-state="locked"] { opacity: .92; }

  .diff-table { width: 100%; border-collapse: collapse; font-size: var(--text-base); }
  .diff-table th, .diff-table td {
    border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
    padding: 8px 10px;
    vertical-align: top;
  }
  .diff-table th {
    @apply bg-muted text-muted-foreground text-left;
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: .04em;
  }
  .diff-add {
    background: color-mix(in srgb, var(--success) 14%, transparent);
    color: var(--success);
    font-weight: 700;
  }
  .diff-del {
    background: color-mix(in srgb, var(--destructive) 12%, transparent);
    color: var(--destructive);
    text-decoration: line-through;
  }

  .gate {
    @apply flex items-start gap-2.5 border border-dashed border-border text-foreground;
    border-radius: var(--radius-md);
    padding: 10px var(--space-3);
    font-size: var(--text-base);
    cursor: pointer;
    user-select: none;
  }
  .gate input { margin-top: 2px; accent-color: var(--primary); }
  .gate.error {
    border-color: var(--destructive);
    animation: shake var(--duration-slow) var(--ease-in-out);
  }
  @keyframes shake {
    25% { transform: translateX(-3px); }
    75% { transform: translateX(3px); }
  }

  .audit {
    @apply text-muted-foreground border border-dashed border-border;
    width: max-content;
    max-width: 100%;
    border-radius: 999px;
    padding: 6px 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: var(--text-xs);
  }

  .stream-caret {
    display: inline-block;
    width: 8px; height: 1em;
    margin-left: 3px;
    vertical-align: -2px;
    background: var(--color-accent);
    animation: blink 1s steps(2) infinite;
  }
  @keyframes blink { 50% { opacity: 0; } }

  .skeleton {
    height: 12px;
    border-radius: 8px;
    background: linear-gradient(90deg, var(--muted), color-mix(in srgb, var(--border) 55%, var(--muted)), var(--muted));
    background-size: 200% 100%;
    animation: shimmer 1.3s linear infinite;
  }
  @keyframes shimmer { to { background-position: -200% 0; } }

  .spinner {
    width: 14px; height: 14px;
    border-radius: 50%;
    border: 2px solid currentColor;
    border-top-color: transparent;
    animation: spin .7s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }

  .scenario-card {
    @apply bg-card border border-border;
    border-radius: var(--radius-lg);
  }
  .scenario-button {
    @apply w-full flex items-center gap-3 text-left hover:bg-accent-surface;
    padding: var(--space-3);
    border-radius: var(--radius-md);
    transition: background-color var(--duration-normal) var(--ease-in-out);
  }
  .scenario-button[aria-current="true"] {
    background: color-mix(in srgb, var(--color-accent) 12%, var(--card));
    box-shadow: inset 2px 0 0 var(--color-accent);
  }
  .scenario-button.is-disabled { opacity: .6; pointer-events: none; }

  .task-item {
    @apply w-full flex items-center gap-3 border-l-2 border-transparent bg-card hover:bg-accent-surface;
    border-radius: var(--radius-sm);
    padding: var(--space-2) var(--space-3);
    margin-bottom: var(--space-1);
    font-size: var(--text-base);
    cursor: pointer;
    transition:
      background-color var(--duration-normal) var(--ease-in-out),
      border-color var(--duration-normal) var(--ease-in-out);
  }
  .task-item[data-active="true"] {
    border-left-color: var(--color-accent);
    background: color-mix(in srgb, var(--color-accent) 10%, var(--muted));
    font-weight: 700;
  }

  .composer {
    @apply bg-card border-t border-border;
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: var(--space-2);
    align-items: center;
    padding: var(--space-3);
  }

  .markdown-body-clean { font-size: var(--text-md); line-height: 1.6; overflow-wrap: anywhere; }
  .markdown-body-clean :where(h1,h2,h3,h4,h5,h6) { @apply font-bold text-foreground; margin: var(--space-4) 0 var(--space-2); }
  .markdown-body-clean h2 { font-size: var(--text-xl); border-bottom: 1px solid var(--border); padding-bottom: 4px; }
  .markdown-body-clean h3 { font-size: var(--text-lg); color: var(--color-accent); }
  .markdown-body-clean p { margin-bottom: var(--space-3); }
  .markdown-body-clean ul { list-style: disc; padding-left: 22px; margin-bottom: var(--space-3); }
  .markdown-body-clean ol { list-style: decimal; padding-left: 22px; margin-bottom: var(--space-3); }
  .markdown-body-clean li { margin-top: 4px; }
  .markdown-body-clean a { color: var(--color-accent); text-decoration: underline; text-underline-offset: 3px; }
  .markdown-body-clean code { @apply bg-muted font-mono; padding: 2px 6px; border-radius: 6px; font-size: .9em; }
  .markdown-body-clean pre { @apply bg-muted border border-border overflow-x-auto; border-radius: var(--radius-md); padding: var(--space-3); margin: var(--space-2) 0 var(--space-3); font-size: var(--text-sm); }
  .markdown-body-clean pre code { padding: 0; background: transparent; }
  .markdown-body-clean blockquote { @apply text-muted-foreground border-l-2 italic; border-left-color: var(--color-accent); padding-left: var(--space-3); margin: var(--space-3) 0; }
  .markdown-body-clean table { display: block; width: max-content; max-width: 100%; overflow-x: auto; border-collapse: collapse; border: 1px solid var(--border); border-radius: var(--radius-md); margin: var(--space-2) 0 var(--space-3); font-size: var(--text-base); }
  .markdown-body-clean th { @apply bg-muted font-bold text-left; padding: 8px 12px; border-bottom: 1px solid var(--border); white-space: nowrap; }
  .markdown-body-clean td { padding: 8px 12px; border-bottom: 1px solid var(--border); }
  .markdown-body-clean tr:last-child td { border-bottom: 0; }
  .markdown-body-clean li:has(> input[type="checkbox"]) { list-style: none; margin-left: -1.25rem; }
  .markdown-body-clean input[type="checkbox"] { accent-color: var(--primary); margin-right: 8px; }

  .empty-state {
    @apply flex flex-col items-center justify-center text-center;
    padding: var(--space-5) var(--space-4);
    gap: var(--space-3);
  }
  .empty-state-icon { @apply text-muted-foreground; width: 48px; height: 48px; }
  .empty-state-title { @apply font-semibold text-foreground; font-size: var(--text-lg); }
  .empty-state-description { @apply text-muted-foreground; font-size: var(--text-base); max-width: 400px; }

  .error-boundary {
    @apply flex flex-col items-center justify-center text-center;
    padding: var(--space-5) var(--space-4);
    gap: var(--space-3);
    background: color-mix(in srgb, var(--destructive) 5%, var(--card));
    border: 1px solid color-mix(in srgb, var(--destructive) 20%, var(--border));
    border-radius: var(--radius-lg);
  }
  .error-boundary-title { @apply font-semibold text-destructive; font-size: var(--text-lg); }
  .error-boundary-message { @apply text-muted-foreground; font-size: var(--text-base); max-width: 500px; }

  .toast-container {
    position: fixed;
    bottom: var(--space-4);
    right: var(--space-4);
    z-index: var(--z-toast);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    max-width: 400px;
  }
  .toast {
    @apply bg-card border border-border;
    border-radius: var(--radius-md);
    padding: var(--space-3);
    box-shadow: var(--shadow-lg);
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    animation: slide-in var(--duration-slow) var(--ease-out);
  }
  @keyframes slide-in {
    from { transform: translateX(100%); opacity: 0; }
    to { transform: translateX(0); opacity: 1; }
  }
  .toast[data-tone="success"] { border-left: 3px solid var(--success); }
  .toast[data-tone="warning"] { border-left: 3px solid var(--warning); }
  .toast[data-tone="danger"] { border-left: 3px solid var(--destructive); }
  .toast[data-tone="info"] { border-left: 3px solid var(--info); }

  .dialog-backdrop {
    position: fixed; inset: 0;
    background: rgb(0 0 0 / .5);
    z-index: var(--z-modal-backdrop);
    display: flex;
    align-items: center;
    justify-content: center;
    animation: fade-in var(--duration-normal) var(--ease-out);
  }
  @keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
  .dialog {
    @apply bg-card border border-border;
    border-radius: var(--radius-lg);
    padding: var(--space-4);
    box-shadow: var(--shadow-xl);
    z-index: var(--z-modal);
    max-width: 500px;
    width: 90%;
    animation: scale-in var(--duration-normal) var(--ease-in-out);
  }
  @keyframes scale-in {
    from { transform: scale(0.95); opacity: 0; }
    to { transform: scale(1); opacity: 1; }
  }
  .dialog-title { @apply font-semibold text-foreground; font-size: var(--text-xl); margin-bottom: var(--space-3); }
  .dialog-description { @apply text-muted-foreground; font-size: var(--text-base); margin-bottom: var(--space-4); }
  .dialog-actions { display: flex; gap: var(--space-2); justify-content: flex-end; }

  .kbd {
    @apply inline-flex items-center justify-center border border-border bg-muted;
    border-radius: 6px;
    padding: 2px 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: var(--text-xs);
    font-weight: 600;
    box-shadow: var(--shadow-xs);
  }

  .progress { width: 100%; height: 8px; background: var(--muted); border-radius: 999px; overflow: hidden; }
  .progress-bar { height: 100%; background: var(--primary); transition: width var(--duration-slow) var(--ease-in-out); }

  .command-palette {
    position: fixed;
    top: 20%; left: 50%;
    transform: translateX(-50%);
    z-index: var(--z-modal);
    @apply bg-card border border-border;
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-xl);
    width: 90%;
    max-width: 600px;
    max-height: 70vh;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .command-palette-input { @apply w-full bg-transparent border-b border-border; padding: var(--space-3); font-size: var(--text-md); }
  .command-palette-list { overflow-y: auto; padding: var(--space-2); }
  .command-palette-item {
    @apply flex items-center gap-3 hover:bg-accent-surface;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: background-color var(--duration-fast) var(--ease-in-out);
  }

  .dashboard-card { @apply bg-card border border-border; border-radius: var(--radius-lg); padding: var(--space-4); }
  .dashboard-card-title { @apply font-semibold text-foreground; font-size: var(--text-lg); margin-bottom: var(--space-2); }
  .dashboard-card-value { @apply font-bold text-foreground; font-size: var(--text-3xl); font-variant-numeric: tabular-nums; }
  .dashboard-card-description { @apply text-muted-foreground; font-size: var(--text-sm); margin-top: var(--space-1); }

  .trace-link {
    @apply inline-flex items-center gap-1.5 text-info hover:underline;
    font-size: var(--text-sm);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  .split-view { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
  @media (max-width: 768px) { .split-view { grid-template-columns: 1fr; } }
}

/* 5. СКРОЛЛБАР */
* { scrollbar-width: thin; scrollbar-color: var(--border) transparent; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb {
  background: var(--border);
  border-radius: 999px;
  border: 2px solid transparent;
  background-clip: content-box;
}
::-webkit-scrollbar-thumb:hover { background: var(--color-accent); background-clip: content-box; }
::-webkit-scrollbar-track { background: transparent; }

/* 6. УВАЖЕНИЕ К ДВИЖЕНИЮ */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
  }
}

/* 7. ПЕЧАТЬ */
@media print {
  body { background: white; color: black; }
  .no-print, .composer, .toast-container, .command-palette, .dialog-backdrop { display: none !important; }
  .card, .dashboard-card, .hitl, .tool-card {
    break-inside: avoid;
    box-shadow: none;
    border: 1px solid #ccc;
  }
  .diff-add { background: #d4edda; color: #155724; }
  .diff-del { background: #f8d7da; color: #721c24; }
  a { text-decoration: underline; }
  a[href]::after { content: " (" attr(href) ")"; font-size: 0.8em; color: #666; }
}

/* 8. ВЫСОКОКОНТРАСТНЫЙ РЕЖИМ */
@media (forced-colors: active) {
  .badge::before, .step .dot { forced-color-adjust: none; }
  .btn, .badge, .banner, .card, .hitl, .dialog { border: 1px solid ButtonText; }
  :focus-visible { outline: 2px solid Highlight; }
}
```
