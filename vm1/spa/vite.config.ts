// vm1/spa/vite.config.ts
/**
 * Конфигурация сборки SPA операционной панели.
 *
 * Роль: исходники живут в vm1/spa/, артефакт сборки выводится в vm1/spa/dist/ и
 * раздаётся nginx ВМ №1 как статика (SSOT §2). В проде рантайма сборщика нет —
 * только статические файлы; node:24-slim используется одноразово в CI,
 * на dev — локальный Node 24.
 *
 * Ключевые ограничения:
 *  - outDir считается от каталога этого конфига (vm1/spa/), поэтому './dist'
 *    даёт ровно vm1/spa/dist — то, что монтирует nginx как ./spa/dist;
 *  - Tailwind v4 подключается плагином: globals.css (Приложение A interfaces.md)
 *    использует @import "tailwindcss", @theme, @custom-variant, @layer;
 *  - target сборки — браузерная матрица interfaces.md v0.3 §9;
 *  - Air-Gap: без CDN и внешних шрифтов; системные шрифты заданы в globals.css;
 *  - node_modules находится внутри vm1/ и не должен попадать в контекст сборки
 *    образа Gateway (исключается vm1/.dockerignore);
 *  - dev-прокси идёт через периметр ВМ №1 (браузер → только 443, SSOT §4),
 *    changeOrigin обязателен: nginx маршрутизирует по server_name.
 */

import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// init_project.py writes BASE_DOMAIN to vm1/spa/.env.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const baseDomain = env.BASE_DOMAIN
  if (!baseDomain) throw new Error('BASE_DOMAIN is missing; run python init_project.py')
  const devProxyTarget = `https://factory.${baseDomain}`

  // dev-only: корпоративный CA самоподписанный. В проде прокси нет — только статика.
  const devProxySecure = env.VITE_DEV_PROXY_SECURE === 'true'
  const proxyOptions = {
    target: devProxyTarget,
    changeOrigin: true,
    secure: devProxySecure,
    ws: false,
  } as const

  return {
  plugins: [react(), tailwindcss()],

  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },

  build: {
    outDir: './dist',
    emptyOutDir: true,
    sourcemap: false,
    target: ['chrome111', 'edge111', 'firefox113', 'safari16.2'],
    cssTarget: ['chrome111', 'edge111', 'firefox113', 'safari16.2'],
    reportCompressedSize: true,
    chunkSizeWarningLimit: 800,
  },

  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': proxyOptions,
      '/oauth2': proxyOptions,
      '/auth': proxyOptions,
      '/scenarios.json': proxyOptions,
    },
  },

  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  }
})