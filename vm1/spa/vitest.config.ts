// vm1/spa/vitest.config.ts
/**
 * Контекст: конфигурация модульных тестов SPA (interfaces.md v0.3 §10).
 *
 * Роль: проверяет утилиты, сторы, мапперы событий и логику форм без браузера.
 * Сквозные сценарии и аудит доступности идут отдельным Playwright-конфигом (§12).
 *
 * Ключевые ограничения:
 *  - среда jsdom обязательна: стор настроек при импорте проецирует тему,
 *    плотность и lang на <html>, а форматирование читает локаль из него;
 *    в node-среде импорт модулей панели падает на document;
 *  - алиас @ повторяет vite.config.ts и tsconfig.json — тесты импортируют
 *    те же пути, что и приложение;
 *  - URL среды совпадает с origin периметра: same-origin запросы и cookie
 *    сессии в тестах ведут себя как в развёрнутой панели;
 *  - globals отключены: импорты describe/it/expect явные, случайных
 *    зависимостей от глобального окружения нет;
 *  - моки восстанавливаются между тестами — повторный прогон не наследует
 *    состояние предыдущего.
 */

import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],

  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },

  test: {
    environment: 'jsdom',
    environmentOptions: {
      jsdom: {
        url: 'https://factory.corp.example.com/',
      },
    },
    globals: false,
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    clearMocks: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
})