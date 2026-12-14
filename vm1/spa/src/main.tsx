// vm1/spa/src/main.tsx
/**
 * Контекст: точка входа SPA операционной панели (vm1/spa/index.html).
 *
 * Роль: монтирование дерева приложения — серверное состояние
 * (@tanstack/react-query) поверх клиента роутера (react-router 8, library mode).
 * Артефакт сборки уходит в vm1/spa/dist/ и раздаётся nginx ВМ №1 как статика
 * (SSOT §2, interfaces.md v0.3 §19).
 *
 * Ключевые ограничения:
 *  - порядок побочных импортов значим: стилевой слой подключается первым,
 *    затем локализация — она инициализирует стор настроек, который выставляет
 *    тему, плотность, движение и lang на <html> до первого рендера;
 *  - роутер только клиентский: framework-режим с SSR-рантаймом исключён,
 *    deep-links обслуживает try_files периметра;
 *  - отсутствие корневого узла — фатальная ошибка сборки страницы, а не
 *    тихий пустой экран;
 *  - ошибки маршрутов перехватывает errorElement дерева маршрутов локально,
 *    внешняя отправка запрещена контуром изоляции (§11).
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'

import '@/styles/globals.css'
import '@/i18n'

import { queryClient } from '@/lib/queryClient'
import { router } from '@/router'

const container = document.getElementById('root')

if (!container) {
  throw new Error('Root container #root is missing in index.html')
}

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)